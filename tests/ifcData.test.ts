import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { flattenProperties, type FlatProps } from '../src/data/metadata.ts';
import { IfcReadError, MAX_IFC_DATA_BYTES, readIfcData, type IfcData } from '../src/ifc/ifcData.ts';
import { decodeText } from '../src/ifc/step.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const plain = (props: FlatProps) => ({ ...props });

/** Un IFC minimal : les instructions données, avec un en-tête et des unités en millimètres. */
const file = (statements: string, schema = 'IFC4', end = 'ENDSEC;\nEND-ISO-10303-21;\n') => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('essai.ifc','2026-03-02T10:20:30',(''),(''),'preproc','Autodesk Revit 24.1',$);
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0project00000000000000',$,'Projet',$,$,$,$,(#9),#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.VOLUMEUNIT.,.DECI.,.CUBIC_METRE.);
${statements}
${end}`;
const find = (data: IfcData, key: string) => data.elements.find((element) => element.key === key)!;

test('ifc-demo.ifc donne les mêmes éléments, propriétés, position et niveaux que la conversion par IfcOpenShell', async () => {
  const expected = JSON.parse(readFileSync('tests/fixtures/ifc-demo.json', 'utf8'));
  const data = await readIfcData(readFileSync('public/samples/ifc-demo.ifc'));
  assert.equal(data.schema, 'IFC4');
  assert.equal(data.truncated, false);
  // Les deux locaux sont lus aussi ; la conversion en 3D ne les dessine pas.
  assert.deepEqual([data.elements.length, data.counts.elements, data.counts.spaces], [28, 26, 2]);
  for (const [key, entry] of Object.entries<{ label: string; properties: Record<string, unknown> }>(expected.elements)) {
    const element = find(data, key);
    assert.equal(element.label, entry.label);
    assert.deepEqual(plain(element.properties), flattenProperties(entry.properties), key);
  }
  const { northGiven, ...position } = data.georeference!;
  assert.equal(northGiven, true);
  assert.deepEqual(position, expected.georeference);
  assert.deepEqual(data.levels, [{ name: 'RDC', elevation: 35 }, { name: 'R+1', elevation: 38 }]);
  assert.deepEqual(data.duplicates, []);
  assert.equal(data.counts.withoutLevel, 0);
});

test('le résultat ne dépend pas de l’endroit où le flux est coupé', async () => {
  const source = readFileSync('public/samples/ifc-demo.ifc');
  const expected = await readIfcData(source);
  for (const chunk of [1, 7, 61, 4099]) {
    const data = await readIfcData(source, undefined, chunk);
    assert.deepEqual(data.elements.map((element) => plain(element.properties)), expected.elements.map((element) => plain(element.properties)), `morceaux de ${chunk}`);
    assert.deepEqual([data.levels, data.georeference, data.counts], [expected.levels, expected.georeference, expected.counts]);
  }
  const blob = await readIfcData(new Blob([source]));
  assert.deepEqual(blob.paths(), expected.paths());
});

test('le texte STEP : apostrophes, échappements, octets UTF-8 ou Windows-1252 écrits tels quels', () => {
  const decode = (raw: Uint8Array) => decodeText(raw, 0, raw.length);
  assert.equal(decode(bytes("l''acier \\\\ x")), "l'acier \\ x");
  assert.equal(decode(bytes('\\X2\\00C9\\X0\\l\\X2\\00E900E8\\X0\\ments')), 'Éléèments');
  assert.equal(decode(bytes('\\X\\E9t\\S\\i')), 'été');
  assert.equal(decode(bytes('\\PB\\\\S\\1')), 'ą');
  assert.equal(decode(bytes('\\X4\\0001F3D7\\X0\\')), '🏗');
  assert.equal(decode(bytes('béton à “20”')), 'béton à “20”');
  assert.equal(decode(Uint8Array.of(0x62, 0xe9, 0x74, 0x6f, 0x6e, 0x20, 0x80)), 'béton €');
});

test('les propriétés de l’élément complètent et remplacent celles de son type ; les mesures sont ramenées au mètre', async () => {
  const data = await readIfcData(bytes(file(`
#10=IFCWALLSTANDARDCASE('0mur000000000000000001',$,'Mur; #1 (nord) /* pas un commentaire */',$,'Basic Wall',$,$,'1234');
#11=IFCWALLTYPE('0type00000000000000001',$,'Voile 200',$,$,(#12),$,$,$,.SOLIDWALL.);
#12=IFCPROPERTYSET('0pset00000000000000001',$,'Pset_WallCommon',$,(#13,#14,#15));
#13=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#14=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 60'),$);
#15=IFCPROPERTYSINGLEVALUE('AcousticRating',$,$,$);
#16=IFCRELDEFINESBYTYPE('0rel000000000000000001',$,$,$,(#10),#11);
#17=IFCPROPERTYSET('0pset00000000000000002',$,'Pset_WallCommon',$,(#18));
#18=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#19=IFCRELDEFINESBYPROPERTIES('0rel000000000000000002',$,$,$,(#10),#17);
#20=IFCPROPERTYSET('0pset00000000000000003',$,'Autres / divers',$,(#21,#22,#23,#24,#25,#26,#27));
#21=IFCPROPERTYSINGLEVALUE('Longueur',$,IFCLENGTHMEASURE(5600.),$);
#22=IFCPROPERTYSINGLEVALUE('En pieds',$,IFCPOSITIVELENGTHMEASURE(10.),#30);
#23=IFCPROPERTYENUMERATEDVALUE('Statut',$,(IFCLABEL('NEW')),$);
#24=IFCPROPERTYLISTVALUE('Phases',$,(IFCLABEL('A'),IFCLABEL('B')),$);
#25=IFCPROPERTYBOUNDEDVALUE('Plage',$,IFCREAL(5.),IFCREAL(1.),$,$);
#26=IFCCOMPLEXPROPERTY('Composé',$,'usage',(#14));
#27=IFCPROPERTYSINGLEVALUE('Volume',$,IFCVOLUMEMEASURE(2500.),$);
#28=IFCRELDEFINESBYPROPERTIES('0rel000000000000000003',$,$,$,(#10),#20);
#30=IFCCONVERSIONBASEDUNIT(#31,.LENGTHUNIT.,'FOOT',#32);
#31=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#32=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#3);`, 'IFC4')));
  const wall = data.elements[0];
  assert.equal(wall.className, 'IfcWallStandardCase');
  assert.equal(wall.label, 'Mur; #1 (nord) /* pas un commentaire */');
  assert.deepEqual(plain(wall.properties), {
    'Classe IFC': 'IfcWallStandardCase', Nom: 'Mur; #1 (nord) /* pas un commentaire */', Type: 'Voile 200', 'Type prédéfini': 'SOLIDWALL', "Type d'objet": 'Basic Wall', 'Repère': '1234',
    'Pset_WallCommon / IsExternal': true, 'Pset_WallCommon / FireRating': 'REI 60', 'Pset_WallCommon / AcousticRating': null,
    'Autres / divers / Longueur': 5600, 'Autres / divers / En pieds': 10, 'Autres / divers / Statut': 'NEW', 'Autres / divers / Phases': 'A, B',
    'Autres / divers / Plage / UpperBoundValue': 5, 'Autres / divers / Plage / LowerBoundValue': 1, 'Autres / divers / Composé / properties / FireRating': 'REI 60',
    'Autres / divers / Volume': 2500,
  });
  const [length, feet, volume, missing] = data.columns(['Autres / divers / Longueur', 'Autres / divers / En pieds', 'Autres / divers / Volume', 'Autres / rien']);
  assert.deepEqual([length.codes[0], length.values], [1, [{ value: 5600, type: 'IFCLENGTHMEASURE', kind: 'length', si: 5.6 }]]);
  assert.ok(Math.abs(feet.values[0].si! - 3.048) < 1e-12);
  assert.ok(Math.abs(volume.values[0].si! - 2.5) < 1e-12);
  assert.deepEqual([missing.codes[0], missing.values], [0, []]);
});

test('IFC2X3 : le type passe par IfcRelDefinesByType, un mur n’a pas de type prédéfini, un élément sans niveau est compté', async () => {
  const data = await readIfcData(bytes(file(`
#10=IFCWALLSTANDARDCASE('0mur000000000000000001',$,$,$,$,$,$,'77');
#11=IFCSLAB('0dal000000000000000001',$,'Dalle',$,$,$,$,$,.FLOOR.);
#12=IFCBUILDINGSTOREY('0niv000000000000000001',$,'Rez-de-chauss\\S\\ie',$,$,$,$,$,.ELEMENT.,1500.);
#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('0rel000000000000000001',$,$,$,(#11),#12);
#14=IFCBUILDINGELEMENTPROXY('0pro000000000000000001',$,'Objet',$,$,$,$,$,.ELEMENT.);
#15=IFCRELNESTS('0rel000000000000000002',$,$,$,#11,(#14));`, 'IFC2X3')));
  assert.equal(data.schema, 'IFC2X3');
  assert.deepEqual(data.elements.map((element) => [element.className, element.label, element.properties['Type prédéfini'], element.properties['Niveau']]), [
    ['IfcWallStandardCase', 'IfcWallStandardCase 77', undefined, undefined],
    ['IfcSlab', 'Dalle', 'FLOOR', 'Rez-de-chaussée'],
    ['IfcBuildingElementProxy', 'Objet', undefined, 'Rez-de-chaussée'],
  ]);
  assert.equal(data.counts.withoutLevel, 1);
  // Sans placement, l'altitude est l'attribut Elevation.
  assert.deepEqual(data.levels, [{ name: 'Rez-de-chaussée', elevation: 1.5 }]);
  assert.equal(data.georeference, null);
});

test('un identifiant en double, une classification, un local et un fichier coupé sont relevés', async () => {
  const data = await readIfcData(bytes(file(`
#10=IFCWALL('0mur000000000000000001',$,'Mur A',$,$,$,$,$,$);
#11=IFCDOOR('0mur000000000000000001',$,'Porte B',$,$,$,$,$,$,$,$,$,$);
#12=IFCSPACE('0loc000000000000000001',$,'101',$,$,$,$,'Bureau',$,$,$);
#13=IFCBUILDINGSTOREY('0niv000000000000000001',$,'R+1',$,$,$,$,$,$,3000.);
#14=IFCRELAGGREGATES('0rel000000000000000001',$,$,$,#13,(#12));
#15=IFCCLASSIFICATION('RICS',$,$,'Uniformat',$,$,$);
#16=IFCCLASSIFICATIONREFERENCE($,'B2010','Murs ext.',#15,$,$);
#17=IFCRELASSOCIATESCLASSIFICATION('0rel000000000000000002',$,$,$,(#10),#16);`, 'IFC4X3_ADD2', '#18=IFCWALL(')));
  assert.equal(data.schema, 'IFC4X3');
  assert.equal(data.truncated, true);
  assert.deepEqual(data.duplicates, [{ key: '0mur000000000000000001', objects: ['IfcWall · Mur A', 'IfcDoor · Porte B'] }]);
  assert.deepEqual(data.classifications, ['Uniformat']);
  assert.equal(data.elements[0].properties['Classification / Uniformat'], 'B2010');
  assert.deepEqual([data.counts.elements, data.counts.spaces, data.counts.classified], [2, 1, 1]);
  assert.equal(data.elements[2].properties['Niveau'], 'R+1');
});

test('des numéros dans le désordre, des renvois en avant et des commentaires se lisent pareil', async () => {
  const data = await readIfcData(bytes(file(`
#500 = IFCWALL ( '0mur000000000000000001' , $ ,
   'Mur' , $ , $ , #90 , $ , $ , $ ) ;
/* un commentaire ; avec #12=IFCWALL('x') dedans */
#90=IFCLOCALPLACEMENT(#91,#92);#40=IFCBUILDINGSTOREY('0niv000000000000000001',$,'R+1',$,$,#91,$,$,.ELEMENT.,99.);
#91=IFCLOCALPLACEMENT($,#93);
#92=IFCAXIS2PLACEMENT3D(#94,$,$);
#93=IFCAXIS2PLACEMENT3D(#95,$,$);
#95=IFCCARTESIANPOINT((0.,0.,3200.));
#94=IFCCARTESIANPOINT((1.,2.,3.));
#30=ifcrelcontainedinspatialstructure('0rel000000000000000001',$,$,$,(#500),#40);`)), undefined, 50);
  assert.deepEqual(data.levels, [{ name: 'R+1', elevation: 3.2 }]);
  assert.equal(data.elements[0].properties['Niveau'], 'R+1');
  assert.equal(data.application, 'Autodesk Revit 24.1');
  assert.equal(data.written, '2026-03-02T10:20:30');
});

test('les propriétés présentes et leur nombre d’éléments', async () => {
  const data = await readIfcData(readFileSync('public/samples/ifc-demo.ifc'));
  const counts = new Map(data.paths().map(({ path, count }) => [path, count]));
  const expected = new Map<string, number>();
  for (const element of data.elements) for (const path of Object.keys(element.properties)) expected.set(path, (expected.get(path) ?? 0) + 1);
  assert.deepEqual([...counts].sort(), [...expected].sort());
  // Une colonne dit la même chose que les propriétés, élément par élément.
  const paths = [...counts.keys()];
  data.columns(paths).forEach((column, c) => data.elements.forEach((element, i) => {
    assert.equal(column.codes[i] === 0 ? undefined : column.values[column.codes[i] - 1].value, element.properties[paths[c]], `${paths[c]} ${element.key}`);
  }));
});

test('ce qui n’est pas un IFC lisible est refusé avec une phrase', async () => {
  const refuse = (input: Uint8Array | Blob, message: RegExp) => assert.rejects(readIfcData(input), (error: Error) => error instanceof IfcReadError && message.test(error.message));
  await refuse(bytes('PK\u0003\u0004…'), /archive/);
  await refuse(bytes('<?xml version="1.0"?><ifc/>'), /XML/);
  await refuse(bytes('bonjour'), /pas un IFC/);
  await refuse(new Uint8Array(0), /pas un IFC/);
  await refuse(bytes("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;"), /AUTOMOTIVE_DESIGN/);
  const huge = new Blob([]);
  Object.defineProperty(huge, 'size', { value: MAX_IFC_DATA_BYTES + 5e8 });
  await refuse(huge, /1,5 Go/);
});

test('toute mesure dont l’unité est écrite est ramenée au système international ; sans unité écrite, rien n’est supposé', async () => {
  const wall = "#20=IFCWALL('0mur000000000000000001',$,'Mur',$,$,$,$,'1',.STANDARD.);\n#30=IFCRELDEFINESBYPROPERTIES('0rel000000000000000001',$,$,$,(#20),#31);";
  const units = `#2=IFCUNITASSIGNMENT((#3,#4,#5,#6,#7,#8,#10,#13));
#6=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#7=IFCSIUNIT(*,.POWERUNIT.,.KILO.,.WATT.);
#8=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#10=IFCDERIVEDUNIT((#11,#12,#14),.THERMALTRANSMITTANCEUNIT.,$,$);
#11=IFCDERIVEDUNITELEMENT(#7,1);
#12=IFCDERIVEDUNITELEMENT(#3,-2);
#13=IFCDERIVEDUNIT((#15,#16),.MASSDENSITYUNIT.,$,$);
#14=IFCDERIVEDUNITELEMENT(#8,-1);
#15=IFCDERIVEDUNITELEMENT(#6,1);
#16=IFCDERIVEDUNITELEMENT(#17,-3);
#17=IFCSIUNIT(*,.LENGTHUNIT.,.DECI.,.METRE.);`;
  const values = ['IFCPOWERMEASURE(1.5)', 'IFCTHERMODYNAMICTEMPERATUREMEASURE(20.)', 'IFCTHERMALTRANSMITTANCEMEASURE(2.E-10)', 'IFCMASSDENSITYMEASURE(2.4)', 'IFCMASSMEASURE(12.)', 'IFCPRESSUREMEASURE(5.)', 'IFCREAL(5.)', 'IFCRATIOMEASURE(0.5)', "IFCLABEL('5')"];
  const text = file(`${wall}\n#31=IFCPROPERTYSET('0set000000000000000001',$,'Mesures',$,(${values.map((_, i) => `#${40 + i}`).join()}));\n${values.map((value, i) => `#${40 + i}=IFCPROPERTYSINGLEVALUE('v${i}',$,${value},$);`).join('\n')}`).replace(/#2=IFCUNITASSIGNMENT.*\n/, `${units}\n`);
  const data = await readIfcData(bytes(text));
  const read = data.columns(values.map((_, i) => `Mesures / v${i}`)).map((column) => column.values[column.codes[0] - 1]);
  assert.deepEqual(read, [
    { value: 1.5, kind: 'power', si: 1500 }, { value: 20, kind: 'thermodynamictemperature', si: 293.15 }, { value: 2e-10, kind: 'thermaltransmittance', si: 0.2 },
    { value: 2.4, kind: 'massdensity', si: 2400 }, { value: 12, kind: 'mass', si: 12 }, { value: 5, kind: 'pressure' }, { value: 5 }, { value: 0.5 }, { value: '5' },
  ].map((value, i) => ({ ...value, type: values[i].split('(')[0] })));
});

test('une propriété à plusieurs valeurs garde chacune d’elles ; un matériau, ses couches et leurs catégories ; un élément, la présence de ses jeux', async () => {
  const data = await readIfcData(bytes(file(`#20=IFCWALL('0mur000000000000000001',$,'Mur',$,$,$,$,'1',.STANDARD.);
#21=IFCWALL('0mur000000000000000002',$,'Mur 2',$,$,$,$,'2',.STANDARD.);
#30=IFCRELDEFINESBYPROPERTIES('0rel000000000000000001',$,$,$,(#20),#31);
#31=IFCPROPERTYSET('0set000000000000000001',$,'Jeu',$,(#32,#33));
#32=IFCPROPERTYENUMERATEDVALUE('Etat',$,(IFCLABEL('NEW'),IFCLABEL('A, B')),$);
#33=IFCPROPERTYLISTVALUE('Longueurs',$,(IFCLENGTHMEASURE(200.),IFCLENGTHMEASURE(300.)),$);
#40=IFCRELASSOCIATESMATERIAL('0rel000000000000000002',$,$,$,(#20),#41);
#41=IFCMATERIALLAYERSET((#42),'Paroi',$);
#42=IFCMATERIALLAYER(#43,200.,$,'Porteur',$,'LoadBearing',$);
#43=IFCMATERIAL('C25/30',$,'concrete');`)));
  const read = (path: string) => {
    const [column] = data.columns([path]);
    return [...column.codes].map((code) => (code ? column.values[code - 1] : undefined));
  };
  assert.deepEqual(read('Jeu / Etat')[0], { value: 'NEW, A, B', items: [{ value: 'NEW', type: 'IFCLABEL' }, { value: 'A, B', type: 'IFCLABEL' }] });
  assert.deepEqual(read('Jeu / Longueurs')[0]!.items, [{ value: 200, type: 'IFCLENGTHMEASURE', kind: 'length', si: 0.2 }, { value: 300, type: 'IFCLENGTHMEASURE', kind: 'length', si: 0.3 }]);
  assert.equal(read('Matériaux')[0]!.value, 'C25/30');
  assert.deepEqual(read('Matériaux')[0]!.items!.map(({ value }) => value).sort(), ['C25/30', 'LoadBearing', 'Paroi', 'Porteur', 'concrete']);
  assert.deepEqual(read('Jeu / ').map((value) => value !== undefined), [true, false]);
});
