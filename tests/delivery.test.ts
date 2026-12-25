import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import starter from '../src/data/presets/controles-livraison.json' with { type: 'json' };
import { checkDelivery, exportSide, neededPaths, storeSide, type DeliveryFinding, type DeliveryResult, type DeliveryStatus, type ExportSide } from '../src/data/delivery.ts';
import { flattenProperties, ownValue, type FlatProps } from '../src/data/metadata.ts';
import { type NamePair } from '../src/data/propertyNames.ts';
import { parseRequirementList, type RequirementRule } from '../src/data/requirements.ts';
import { readIfcData, type IfcData } from '../src/ifc/ifcData.ts';
import { initSync, readRevit } from '../src/revit/pkg/revit.js';

initSync({ module: readFileSync('src/revit/pkg/revit_bg.wasm') });
const revit = JSON.parse(readRevit(new Uint8Array(readFileSync('public/samples/revit-demo.rvt'))).metadata as string) as { elements: Record<string, { label: string; properties: Record<string, unknown> }>; levels: { name: string; elevation: number }[] };
const keys = Object.keys(revit.elements);
const props = keys.map((key) => flattenProperties(revit.elements[key].properties));
const WALL = '3V7WWv02fDhAgcYNgjNamZ', CURTAIN = '3OOdCvLSvFDe7fMwMvOp1Y';
const windows = keys.filter((_, i) => props[i]['Classe IFC'] === 'IfcWindow'), plates = keys.filter((_, i) => props[i]['Classe IFC'] === 'IfcPlate');

/** La maquette d'essai, avec d'autres valeurs pour certains éléments : `change` part des vraies propriétés lues dans le .rvt. */
const source = (change: Record<string, FlatProps> = {}) => {
  const changed = props.map((own, i) => ({ ...own, ...change[keys[i]] }));
  return storeSide({ name: 'revit-demo.rvt', keys, label: (i) => revit.elements[keys[i]].label, props: (i) => changed[i], levels: revit.levels, georeference: null });
};

interface Written { key: string; className: string; name: string; type?: string; psets?: Record<string, Record<string, string>>; level?: boolean; after?: string }

/** Un IFC écrit par l'essai, avec les identifiants donnés. Les valeurs sont du texte STEP : « IFCLABEL('REI 120') ». */
function ifc(elements: Written[], level = 'Level 1'): Uint8Array {
  const lines: string[] = [];
  const add = (text: string) => lines.push(`#${lines.length + 1}=${text};`);
  const guid = (n: number) => `9essai${String(n).padStart(16, '0')}`;
  add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)");
  add('IFCUNITASSIGNMENT((#1))');
  add(`IFCPROJECT('${guid(1)}',$,'Projet',$,$,$,$,$,#2)`);
  add(`IFCBUILDINGSTOREY('${guid(2)}',$,'${level}',$,$,$,$,$,.ELEMENT.,0.)`);
  const contained: number[] = [];
  for (const { key, className, name, type, psets, level: inLevel, after } of elements) {
    add(`${className.toUpperCase()}('${key}',$,'${name}',$,$,$,$,'1'${after ?? ',$'})`);
    const element = lines.length;
    if (inLevel !== false) contained.push(element);
    if (type) {
      add(`IFCBUILDINGELEMENTPROXYTYPE('${guid(lines.length)}',$,'${type}',$,$,$,$,$,$,.NOTDEFINED.)`);
      add(`IFCRELDEFINESBYTYPE('${guid(lines.length)}',$,$,$,(#${element}),#${lines.length})`);
    }
    for (const [set, values] of Object.entries(psets ?? {})) {
      const ids = Object.entries(values).map(([property, value]) => {
        add(`IFCPROPERTYSINGLEVALUE('${property}',$,${value},$)`);
        return `#${lines.length}`;
      });
      add(`IFCPROPERTYSET('${guid(lines.length)}',$,'${set}',$,(${ids.join()}))`);
      add(`IFCRELDEFINESBYPROPERTIES('${guid(lines.length)}',$,$,$,(#${element}),#${lines.length})`);
    }
  }
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(3)}',$,$,$,(${contained.map((id) => `#${id}`).join()}),#4)`);
  return new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('essai.ifc','2026-01-01T00:00:00',(''),(''),'','Autodesk Revit 2023','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

/** Le côté IFC, avec les seules colonnes que le contrôle demande : comme dans la page. */
const side = (data: IfcData, rules: RequirementRule[], from: ReturnType<typeof source> | null, pairs: NamePair[] = []): ExportSide => {
  const paths = data.paths().map(({ path }) => path);
  return exportSide({ name: 'essai.ifc', ...data, keys: data.elements.map((e) => e.key), labels: data.elements.map((e) => e.label), paths }, data.columns(neededPaths(rules, pairs, from, paths)));
};

const statusOf = (result: DeliveryResult, key: string, property: string): DeliveryStatus | undefined => result.findings.find((finding) => result.keyOf(finding) === key && result.detail(finding).property === property)?.status;
const counted = (result: DeliveryResult) => Object.fromEntries(Object.entries(result.counts).filter(([, count]) => count > 0));
const only = (result: DeliveryResult): [DeliveryFinding, ReturnType<DeliveryResult['detail']>][] => result.findings.map((finding) => [finding, result.detail(finding)]);

test('chaque écart connu entre la maquette Revit et son IFC tombe dans son cas', async () => {
  const [windowA, windowB] = windows;
  const from = source({
    [WALL]: { "Données d'identification / Résistance au feu (type)": 'REI 120', 'Structure / Structurel': true },
    [windowA]: { 'Construction / Fonction (type)': 'Extérieur' },
    [windowB]: { 'Construction / Fonction (type)': 'Extérieur' },
  });
  const rules = parseRequirementList(`
Classe IFC = IfcWall -> Pset_WallCommon / IsExternal ; Pset_WallCommon / LoadBearing ; Pset_WallCommon / FireRating ; Pset_WallCommon / ThermalTransmittance ; Pset_WallCommon / AcousticRating
Classe IFC = IfcCurtainWall -> Pset_CurtainWallCommon / IsExternal ; Pset_CurtainWallCommon / FireRating
Classe IFC = IfcWindow -> Pset_WindowCommon / IsExternal
Classe IFC = IfcPlate -> Matériaux`);
  const data = await readIfcData(ifc([
    // IsExternal est retiré, FireRating réécrit autrement, LoadBearing rangé sous un autre nom, ThermalTransmittance vide des deux côtés.
    { key: WALL, className: 'IfcWallStandardCase', name: 'Basic Wall:Wall 1:285330', type: 'Basic Wall:Wall 1', psets: { Pset_WallCommon: { FireRating: "IFCLABEL('rei120')" }, 'Structure': { Structurel: 'IFCBOOLEAN(.T.)' } } },
    { key: CURTAIN, className: 'IfcCurtainWall', name: 'Curtain Wall:285331', psets: { Pset_CurtainWallCommon: { IsExternal: 'IFCBOOLEAN(.F.)' } } },
    // La première fenêtre a un identifiant en double ; la seconde manque.
    { key: windowA, className: 'IfcWindow', name: 'Fenêtre', after: ',$,$,$,$,$' },
    { key: windowA, className: 'IfcDoor', name: 'Porte', after: ',$,$,$,$,$' },
    ...plates.slice(1).map((key) => ({ key, className: 'IfcPlate', name: 'Family1' })),
  ]));
  const result = checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] });

  assert.equal(statusOf(result, WALL, 'Pset_WallCommon / IsExternal'), 'lost');
  assert.equal(statusOf(result, WALL, 'Pset_WallCommon / FireRating'), undefined, 'REI 120 = rei120 : conforme, sans ligne');
  assert.equal(statusOf(result, WALL, 'Pset_WallCommon / LoadBearing'), 'lost');
  const renamed = result.detail(result.findings.find((finding) => result.detail(finding).property === 'Pset_WallCommon / LoadBearing')!);
  assert.match(renamed.note, /Structure \/ Structurel/, 'la valeur est dans l’IFC, sous un autre nom : c’est dit');
  assert.equal(statusOf(result, WALL, 'Pset_WallCommon / ThermalTransmittance'), 'missing-source');
  assert.equal(statusOf(result, WALL, 'Pset_WallCommon / AcousticRating'), 'unknown');
  assert.match(only(result).find(([, detail]) => detail.property.endsWith('AcousticRating'))![1].note, /correspondance inconnue/i);
  assert.equal(statusOf(result, CURTAIN, 'Pset_CurtainWallCommon / IsExternal'), 'different');
  assert.equal(statusOf(result, CURTAIN, 'Pset_CurtainWallCommon / FireRating'), 'missing-source');
  assert.equal(statusOf(result, windowA, 'Pset_WindowCommon / IsExternal'), 'unknown');
  assert.equal(statusOf(result, windowB, 'Pset_WindowCommon / IsExternal'), 'not-exported');
  assert.equal(statusOf(result, plates[0], 'Matériaux'), 'not-exported');
  // Les vitrages n'ont pas de matériau dans Revit.
  assert.equal(counted(result)['missing-source'], 2 + plates.length - 1);
  assert.deepEqual(result.general.find((check) => check.id === 'duplicates')!.level, 'attention');
  assert.equal(result.onlySource.length, 2);
  assert.equal(Object.values(result.counts).reduce((sum, count) => sum + count, 0), 5 + 2 + 2 + plates.length, 'un couple (élément, propriété) compté une fois');
});

test('la liste livrée donne un résultat utile sur la maquette d’essai, sans aucune fausse alerte pour un IFC complet', async () => {
  const rules = parseRequirementList(starter.lines.join('\n'));
  const from = source({ [WALL]: { 'Données d’identification / Résistance au feu (type)': 'EI 60', Matériaux: 'Béton' } });
  // « Résistance au feu » et « Matériaux » n'existent pas dans le fichier : ajoutés ici pour que l'IFC puisse être complet.
  const elements = keys.map((key, i): Written => ({ key, className: String(props[i]['Classe IFC']), name: `X:${i}`, type: `Famille:${props[i].Type}`, after: props[i]['Classe IFC'] === 'IfcWindow' ? ',$,$,$,$,$' : ',$',
    psets: key === WALL ? { Pset_WallCommon: { IsExternal: 'IFCBOOLEAN(.T.)', LoadBearing: 'IFCBOOLEAN(.F.)', FireRating: "IFCLABEL('EI-60')" } } : props[i]['Classe IFC'] === 'IfcWindow' ? { Pset_WindowCommon: { IsExternal: 'IFCBOOLEAN(.T.)' } } : {} }));
  const data = await readIfcData(ifc(elements));
  const result = checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] });
  // Il ne reste que le matériau du mur, que cet IFC n'écrit pas.
  assert.deepEqual(only(result).map(([finding, detail]) => [finding.status, result.keyOf(finding), detail.property]), [['lost', WALL, 'Matériaux']]);
  assert.equal(result.counts.ok, 28 * 4 + 4 - 1 + 2);
  assert.equal(result.general.find((check) => check.id === 'levels')!.level, 'ok');

  // Revit seul : ce qui manque dans la maquette, sans rien dire de l'export.
  const alone = checkDelivery({ source: source(), export: null, rules, pairs: [] });
  assert.deepEqual(Object.keys(counted(alone)).sort(), ['missing-source', 'ok']);
  assert.equal(statusOf(alone, WALL, 'Pset_WallCommon / FireRating'), 'missing-source');
  // Un IFC seul : ce qui manque dans le fichier, sans dire d'où cela vient.
  const file = checkDelivery({ source: null, export: side(data, rules, null), rules, pairs: [] });
  assert.deepEqual(counted(file), { ok: 28 * 4 + 3 + 2, missing: 1 });
  assert.equal(file.general.some((check) => /Revit/.test(check.text)), false);
});

test('une valeur demandée : non conforme dans la maquette, ou changée par l’export', async () => {
  const rules = parseRequirementList('Classe IFC = IfcWall -> Pset_WallCommon / FireRating = REI 120 ; Pset_WallCommon / IsExternal = Oui');
  const run = async (fire: string | null, written: string) => {
    const from = source(fire === null ? {} : { [WALL]: { 'Texte / Résistance au feu': fire } });
    const data = await readIfcData(ifc([{ key: WALL, className: 'IfcWall', name: 'Mur', psets: { Pset_WallCommon: { FireRating: written, IsExternal: "IFCLABEL('TRUE')" } } }]));
    const result = checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] });
    return [statusOf(result, WALL, 'Pset_WallCommon / FireRating') ?? 'ok', statusOf(result, WALL, 'Pset_WallCommon / IsExternal') ?? 'ok'];
  };
  assert.deepEqual(await run('REI120', "IFCLABEL('REI 120')"), ['ok', 'ok']);
  assert.deepEqual(await run('REI 60', "IFCLABEL('REI 60')"), ['wrong', 'ok']);
  assert.deepEqual(await run('REI 120', "IFCLABEL('REI 60')"), ['different', 'ok']);
  assert.deepEqual(await run(null, "IFCLABEL('REI 60')"), ['wrong', 'ok']);
});

test('une correspondance inconnue n’accuse personne ; choisie par l’utilisateur, elle est vérifiée', async () => {
  const rules = parseRequirementList('Classe IFC = IfcWall -> Mon jeu / Zone feu');
  const from = source({ [WALL]: { 'Texte / Compartiment': 'C1' } });
  const run = async (psets: Written['psets'], pairs: NamePair[]) => {
    const data = await readIfcData(ifc([{ key: WALL, className: 'IfcWall', name: 'Mur', psets }]));
    return checkDelivery({ source: from, export: side(data, rules, from, pairs), rules, pairs });
  };
  const pairs = [{ required: 'Mon jeu / Zone feu', source: 'Texte / Compartiment' }];
  const absent = await run({}, []);
  assert.deepEqual(counted(absent), { unknown: 1 });
  assert.deepEqual(absent.unknownNames, [{ property: 'Mon jeu / Zone feu', present: 0, absent: 1 }]);
  const present = await run({ 'Mon jeu': { 'Zone feu': "IFCLABEL('C1')" } }, []);
  assert.deepEqual(counted(present), { unknown: 1 });
  assert.deepEqual(present.unknownNames, [{ property: 'Mon jeu / Zone feu', present: 1, absent: 0 }]);
  assert.match(present.detail(present.findings[0]).note, /présent dans l’IFC/i);
  assert.deepEqual(counted(await run({}, pairs)), { lost: 1 });
  assert.deepEqual(counted(await run({ 'Mon jeu': { 'Zone feu': "IFCLABEL('c1')" } }, pairs)), { ok: 1 });
});

test('la même exigence écrite dans deux règles n’est comptée qu’une fois ; une unité inconnue n’est pas une erreur', async () => {
  const rules = parseRequirementList('* -> Cotes / Hauteur calculée\nClasse IFC = IfcWall -> Cotes / Hauteur calculée ; Cotes / Épaisseur');
  const from = source();
  const data = await readIfcData(ifc([{ key: WALL, className: 'IfcWall', name: 'Mur', psets: { Cotes: { 'Hauteur calculée': 'IFCLENGTHMEASURE(2998.60831889)', 'Épaisseur': 'IFCREAL(200.)' } } }]));
  const result = checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] });
  assert.equal(statusOf(result, WALL, 'Cotes / Hauteur calculée'), undefined);
  assert.equal(statusOf(result, WALL, 'Cotes / Épaisseur'), 'unknown');
  assert.match(only(result).find(([, detail]) => detail.property === 'Cotes / Épaisseur')![1].note, /unité/);
  assert.equal(Object.values(result.counts).reduce((sum, count) => sum + count, 0), 28 + 1);
});

test('les contrôles généraux : objets sans classe précise, sans niveau, niveaux et position qui diffèrent, éléments en plus', async () => {
  const rules = parseRequirementList('* -> Nom');
  const from = { ...source(), georeference: { latitude: 48.8584, longitude: 2.2945, trueNorth: [0, 1] as [number, number] } };
  const data = await readIfcData(ifc([
    { key: WALL, className: 'IfcBuildingElementProxy', name: 'Mur' },
    { key: CURTAIN, className: 'IfcCurtainWall', name: 'Rideau', level: false },
    { key: '0autre0000000000000001', className: 'IfcColumn', name: 'Poteau en plus' },
  ], 'RDC'));
  data.georeference = { latitude: 48.8594, longitude: 2.2945, elevation: 0, origin: [0, 0, 0], trueNorth: [Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)], northGiven: true, source: 'IfcSite' };
  data.levels = [{ name: 'RDC', elevation: 35 }];
  const result = checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] });
  const check = (id: string) => result.general.find((item) => item.id === id)!;
  assert.deepEqual([check('proxies').level, check('proxies').export], ['attention', [0]]);
  assert.deepEqual(check('without-level').export, [1]);
  assert.match(check('levels').text, /RDC/);
  assert.match(check('levels').text, /Level 1/);
  assert.match(check('position').text, /111 m/);
  assert.match(check('position').text, /30/);
  assert.deepEqual(check('only-export').export, [2]);
  assert.equal(check('only-source').source.length, 26);
  assert.match(check('class').text, /1 élément/);
  assert.equal(check('classification').level, 'info');
  // Rien de tout cela ne compte comme une valeur manquante.
  assert.deepEqual(Object.keys(counted(result)).sort(), ['not-exported', 'ok']);
});

test('un décalage constant entre les altitudes est dit comme tel', async () => {
  const rules = parseRequirementList('* -> Nom');
  const from = { ...source(), levels: [{ name: 'RDC', elevation: 0 }, { name: 'R+1', elevation: 3 }] };
  const data = await readIfcData(ifc([{ key: WALL, className: 'IfcWall', name: 'Mur' }]));
  data.levels = [{ name: 'RDC', elevation: 35 }, { name: 'R+1', elevation: 38.0004 }];
  const levels = () => checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] }).general.find((item) => item.id === 'levels')!;
  assert.match(levels().text, /décalage constant de 35 m/);
  data.levels[1].elevation = 38.2;
  assert.match(levels().lines.join(), /R\+1.*3 m.*38,2 m/);
});

test('les éléments écartés (pièces d’un découpage) et les locaux ne sont pas contrôlés par « * »', async () => {
  const rules = parseRequirementList('* -> Nom ; Type');
  const base = source();
  const from = { ...base, ignored: (i: number) => i > 0 };
  const text = new TextDecoder().decode(ifc([{ key: keys[0], className: 'IfcWall', name: 'Mur', type: 'Wall 1' }])).replace('ENDSEC;\nEND-ISO', "#900=IFCSPACE('0local0000000000000001',$,'101',$,$,$,$,$,$,$,$);\nENDSEC;\nEND-ISO");
  const data = await readIfcData(new TextEncoder().encode(text));
  const result = checkDelivery({ source: from, export: side(data, rules, from), rules, pairs: [] });
  assert.equal(Object.values(result.counts).reduce((sum, count) => sum + count, 0), 2);
  assert.match(result.general.find((item) => item.id === 'only-export')!.text, /1 local/);
  assert.equal(ownValue(props[0], 'Classe IFC') !== undefined, true);
});
