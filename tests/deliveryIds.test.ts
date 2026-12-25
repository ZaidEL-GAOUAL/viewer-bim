// Un IDS vérifié sur la maquette Revit d'essai et sur des IFC écrits ici : restrictions, cardinalités, unités, et ce qui reste non vérifié.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ifcPreset from '../src/data/presets/quantites-ifc.json' with { type: 'json' };
import { checkDelivery, checkDeliveryJob, exportSide, neededPaths, storeSide, type DeliveryResult, type DeliverySide } from '../src/data/delivery.ts';
import { QUESTIONS, STATUS_LABELS, deliveryLayer, deliveryQuestions, deliverySheets, deliverySummary, notApplied } from '../src/data/deliveryGroups.ts';
import { flattenProperties, type FlatProps } from '../src/data/metadata.ts';
import type { NamePair } from '../src/data/propertyNames.ts';
import { parseIds, type IdsMapping, type RequirementRule } from '../src/data/requirements.ts';
import { IFC_CLASSES } from '../src/ifc/classes.ts';
import { readIfcData } from '../src/ifc/ifcData.ts';
import { initSync, readRevit } from '../src/revit/pkg/revit.js';

initSync({ module: readFileSync('src/revit/pkg/revit_bg.wasm') });
const revit = JSON.parse(readRevit(new Uint8Array(readFileSync('public/samples/revit-demo.rvt'))).metadata as string) as { elements: Record<string, { label: string; properties: Record<string, unknown> }>; levels: { name: string; elevation: number }[] };
const WALL = '3V7WWv02fDhAgcYNgjNamZ', FIRE = 'Texte / Résistance au feu';

/** Le mur de la maquette d'essai, avec ces propriétés en plus. */
const wallModel = (change: FlatProps = {}): DeliverySide => storeSide({ name: 'revit-demo.rvt', keys: [WALL], label: () => 'Mur', props: () => ({ ...flattenProperties(revit.elements[WALL].properties), ...change }), levels: revit.levels, georeference: null });

interface Written { key?: string; className?: string; name?: string; psets?: Record<string, Record<string, string>>; extra?: string }
/** Un IFC en millimètres. Les valeurs sont du texte STEP ; une propriété qui n'est pas une valeur simple s'écrit en entier, avec « @ » pour son nom. */
const ifc = (...elements: Written[]): Uint8Array => ifcIn('IFC4', ...elements);
function ifcIn(schema: string, ...elements: Written[]): Uint8Array {
  const lines = ['IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)', 'IFCUNITASSIGNMENT((#1))', "IFCPROJECT('0projet000000000000001',$,'Projet',$,$,$,$,$,#2)"];
  const add = (text: string) => lines.push(text), guid = () => `9ids${String(lines.length).padStart(18, '0')}`;
  elements.forEach(({ key = WALL, className = 'IfcWall', name = 'Mur', psets = {}, extra }) => {
    const element = add(`${className.toUpperCase()}('${key}',$,'${name}',$,$,$,$,'1'${/Window|Door/.test(className) ? ',$,$,$,$,$' : ',$'})`);
    for (const [set, values] of Object.entries(psets)) {
      const ids = Object.entries(values).map(([property, value]) => `#${add(value.startsWith('IFCPROPERTY') ? value.replace('@', property) : `IFCPROPERTYSINGLEVALUE('${property}',$,${value},$)`)}`);
      add(`IFCPROPERTYSET('${guid()}',$,'${set}',$,(${ids.join()}))`);
      add(`IFCRELDEFINESBYPROPERTIES('${guid()}',$,$,$,(#${element}),#${lines.length})`);
    }
    if (extra) for (const line of extra.split(';\n')) add(line.replaceAll('@', `#${element}`).replaceAll('^', `#${lines.length}`));
  });
  return new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('essai.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${lines.map((line, i) => `#${i + 1}=${line};`).join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

const v = (value: string) => `<ids:simpleValue>${value}</ids:simpleValue>`;
const r = (...facets: [string, string][]) => `<xs:restriction base="xs:string">${facets.map(([name, value]) => `<xs:${name} value="${value}"/>`).join('')}</xs:restriction>`;
const property = (set: string, name: string, value = '', attributes = '') => `<ids:property ${attributes}><ids:propertySet>${set}</ids:propertySet><ids:baseName>${name}</ids:baseName>${value && `<ids:value>${value}</ids:value>`}</ids:property>`;
const fire = (value = '', attributes = 'dataType="IFCLABEL"') => property(v('Pset_WallCommon'), v('FireRating'), value, attributes);
const entity = (name: string) => `<ids:entity><ids:name>${name}</ids:name></ids:entity>`;
const WALLS = entity(v('IFCWALL'));
const ids = (requirements: string, applicability = WALLS, occurs = 'minOccurs="0" maxOccurs="unbounded"', versions = 'ifcVersion="IFC4"') => `<ids:ids xmlns:ids="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema"><ids:info><ids:title>Essai</ids:title></ids:info><ids:specifications><ids:specification name="Murs" ${versions}><ids:applicability ${occurs}>${applicability}</ids:applicability>${requirements && `<ids:requirements>${requirements}</ids:requirements>`}</ids:specification></ids:specifications></ids:ids>`;

const preset = ifcPreset as IdsMapping;
const parse = (xml: string) => parseIds(xml, { ...preset, attributes: { ...preset.attributes, Name: 'Nom' }, materialProperty: 'Matériaux', classificationProperty: 'Classification' }, { classes: IFC_CLASSES.map(({ name, kind }) => ({ name, seen: kind === 'element' || name === 'IfcSpace' })) });
async function check(xml: string, source: DeliverySide | null, file: Uint8Array | null, pairs: NamePair[] = []): Promise<DeliveryResult> {
  const { rules } = parse(xml);
  return checkDelivery({ source, export: file && await sideOf(file, rules, source, pairs), rules, pairs });
}
async function sideOf(file: Uint8Array, rules: RequirementRule[], source: DeliverySide | null, pairs: NamePair[] = []) {
  const data = await readIfcData(file), paths = data.paths().map(({ path }) => path);
  return exportSide({ name: 'essai.ifc', ...data, keys: data.elements.map((e) => e.key), labels: data.elements.map((e) => e.label), paths }, data.columns(neededPaths(rules, pairs, source, paths)));
}
const counted = (result: DeliveryResult) => Object.fromEntries(Object.entries(result.counts).filter(([, count]) => count > 0));
const wallWith = (value: string, name = 'FireRating', set = 'Pset_WallCommon') => ifc({ psets: { [set]: { [name]: value } } });

test('la même règle de valeur juge l’IFC et le paramètre Revit qui lui correspond', async () => {
  const pattern = ids(fire(r(['pattern', 'REI ?(60|120)'])));
  assert.deepEqual(counted(await check(pattern, wallModel({ [FIRE]: 'REI 60' }), wallWith("IFCLABEL('REI 60')"))), { ok: 1 });
  const wrong = await check(pattern, wallModel({ [FIRE]: 'EI 30' }), wallWith("IFCLABEL('EI 30')"));
  assert.deepEqual(counted(wrong), { wrong: 1 });
  assert.equal(wrong.detail(wrong.findings[0]).required, 'motif REI ?(60|120)');
  // La maquette répond à la règle, pas l'IFC : c'est l'export qui s'en écarte.
  assert.deepEqual(counted(await check(pattern, wallModel({ [FIRE]: 'REI 120' }), wallWith("IFCLABEL('EI 30')"))), { different: 1 });
  assert.deepEqual(counted(await check(pattern, wallModel({ [FIRE]: 'REI 120' }), ifc({}))), { lost: 1 });
  assert.deepEqual(counted(await check(pattern, wallModel(), ifc({}))), { 'missing-source': 1 });
  // Revit seul.
  assert.deepEqual(counted(await check(pattern, wallModel({ [FIRE]: 'REI 120' }), null)), { ok: 1 });
  assert.deepEqual(counted(await check(pattern, wallModel({ [FIRE]: 'EI 30' }), null)), { wrong: 1 });
  const list = ids(fire(r(['enumeration', 'REI 60'], ['enumeration', 'REI 120'])));
  assert.deepEqual(counted(await check(list, null, wallWith("IFCLABEL('rei120')"))), { ok: 1 });
  assert.deepEqual(counted(await check(list, null, wallWith("IFCLABEL('REI 90')"))), { wrong: 1 });
  assert.deepEqual(counted(await check(ids(fire(r(['minLength', '3'], ['maxLength', '5']))), null, wallWith("IFCLABEL('REI 60')"))), { wrong: 1 });
});

test('les nombres se comparent au système international, quelle que soit l’unité du projet et celle de Revit', async () => {
  const width = (value: string) => ids(property(v('Cotes'), v('Largeur'), value, 'dataType="IFCLENGTHMEASURE"'));
  const file = (value: string) => wallWith(value, 'Largeur', 'Cotes');
  const bounds = width(r(['minInclusive', '0.2'], ['maxExclusive', '0.3']));
  assert.deepEqual(counted(await check(bounds, null, file('IFCLENGTHMEASURE(200.)'))), { ok: 1 });
  const wide = await check(bounds, null, file('IFCLENGTHMEASURE(300.)'));
  assert.deepEqual(counted(wide), { wrong: 1 });
  assert.deepEqual([wide.detail(wide.findings[0]).required, wide.detail(wide.findings[0]).exportValue], ['au moins 0,2 m et moins de 0,3 m', '300 (0,3 m)']);
  assert.deepEqual(counted(await check(width(v('0.2')), null, file('IFCLENGTHMEASURE(200.)'))), { ok: 1 });
  assert.deepEqual(counted(await check(width(v('200')), null, file('IFCLENGTHMEASURE(200.)'))), { wrong: 1 }, '200 mm ne sont pas 200 m');
  // Une unité que rien ne dit n'accuse personne.
  const unsure = await check(ids(property(v('Cotes'), v('Largeur'), r(['minInclusive', '0.2']), 'dataType="IFCAREAMEASURE"')), null, file('IFCAREAMEASURE(200.)'));
  assert.deepEqual(counted(unsure), { unknown: 1 });
  assert.match(unsure.detail(unsure.findings[0]).note, /unité/);
  // Revit : l'unité est dans le nom du paramètre, ou elle n'est pas dite.
  assert.deepEqual(counted(await check(bounds, wallModel({ 'Cotes / Largeur (cm)': 25 }), null)), { ok: 1 });
  assert.deepEqual(counted(await check(bounds, wallModel({ 'Cotes / Largeur (cm)': 35 }), null)), { wrong: 1 });
  assert.deepEqual(counted(await check(bounds, wallModel({ 'Cotes / Largeur': 25 }), null)), { unknown: 1 });
});

test('un nom donné par une restriction : toutes les propriétés désignées doivent convenir', async () => {
  const any = ids(property(r(['pattern', 'Pset_.*']), v('FireRating'), v('REI 60'), 'dataType="IFCLABEL"'));
  const file = (...psets: [string, string][]) => ifc({ psets: Object.fromEntries(psets.map(([set, value]) => [set, { [value ? 'FireRating' : 'Autre']: `IFCLABEL('${value || 'x'}')` }])) });
  assert.deepEqual(counted(await check(any, null, file(['Pset_WallCommon', 'REI 60'], ['Pset_B', 'REI60'], ['Autre', 'non']))), { ok: 1 });
  const second = await check(any, null, file(['Pset_WallCommon', 'REI 60'], ['Pset_B', 'non']));
  assert.deepEqual(counted(second), { wrong: 1 });
  assert.match(second.detail(second.findings[0]).note, /Pset_B \/ FireRating/, 'la propriété en cause est nommée');
  assert.deepEqual(counted(await check(any, null, file(['Pset_WallCommon', 'REI 60'], ['Pset_B', '']))), { missing: 1 }, 'un jeu désigné sans la propriété');
  assert.deepEqual(counted(await check(any, null, file(['Autre', 'REI 60']))), { missing: 1 });
  // La maquette : la correspondance livrée s'applique au jeu désigné de la classe.
  const common = ids(property(r(['pattern', 'Pset_.*Common']), v('FireRating'), r(['pattern', 'REI.*']), 'dataType="IFCLABEL"'));
  assert.deepEqual(counted(await check(common, wallModel({ [FIRE]: 'REI 60' }), wallWith("IFCLABEL('REI 60')"))), { ok: 1 });
  assert.deepEqual(counted(await check(common, wallModel({ [FIRE]: 'REI 60' }), ifc({}))), { lost: 1 });
  assert.deepEqual(counted(await check(common, wallModel(), ifc({}))), { 'missing-source': 1 });
  assert.deepEqual(counted(await check(common, wallModel({ [FIRE]: 'EI 60' }), null)), { wrong: 1 });
  const sets = ids(property(r(['enumeration', 'Pset_WallCommon'], ['enumeration', 'Pset_SlabCommon']), v('FireRating')));
  assert.deepEqual(counted(await check(sets, wallModel({ [FIRE]: 'REI 60' }), wallWith("IFCLABEL('REI 60')"))), { ok: 1 });
  // Un mur qui n'est que dans la maquette : sa classe déduite tranche, écrite en une valeur, en liste ou en motif.
  const elsewhere = ifc({ key: '2porte0000000000000002', className: 'IfcDoor' });
  for (const name of [v('IFCDOOR'), r(['enumeration', 'IFCWINDOW'], ['enumeration', 'IFCDOOR']), r(['pattern', 'IFC(DOOR|WINDOW)'])]) {
    assert.deepEqual(counted(await check(ids(fire(), entity(name)), wallModel(), elsewhere)), { missing: 1 }, name);
    assert.deepEqual(counted(await check(ids(fire(), entity(name)), wallModel(), null)), {}, name);
  }
  for (const name of [v('IFCWALL'), r(['enumeration', 'IFCWALL'], ['enumeration', 'IFCSLAB']), r(['pattern', 'IFCW.*'])]) {
    assert.deepEqual(counted(await check(ids(fire(), entity(name)), wallModel(), elsewhere)), { 'not-exported': 1 }, name);
    assert.deepEqual(counted(await check(ids(fire(), entity(name)), wallModel({ [FIRE]: 'REI 60' }), null)), { ok: 1 }, name);
  }
  // Classe et type prédéfini.
  const doors = { key: '2porte0000000000000001', className: 'IfcDoor', name: 'Porte' };
  assert.equal((await check(ids(fire(), entity(r(['pattern', 'IFC(WALL|SLAB)']))), null, ifc({}, doors))).rules[0].elements, 1);
  assert.equal((await check(ids(fire(), entity(r(['enumeration', 'IFCWALL'], ['enumeration', 'IFCDOOR']))), null, ifc({ className: 'IfcWallStandardCase' }, doors))).rules[0].elements, 2);
});

test('une correspondance inconnue le reste, et se choisit aussi pour un nom donné par un motif', async () => {
  const rule = ids(property(v('Client'), r(['pattern', 'Zone.*']), r(['pattern', 'Z[0-9]']), 'dataType="IFCLABEL"'));
  const from = wallModel({ 'Texte / Compartiment': 'Z1' });
  const present = wallWith("IFCLABEL('Z1')", 'Zone feu', 'Client');
  const unknown = await check(rule, from, present);
  assert.deepEqual(counted(unknown), { unknown: 1 });
  assert.match(unknown.detail(unknown.findings[0]).note, /correspondance inconnue/i);
  assert.equal((await check(rule, from, ifc({}))).findings[0].reason, 'no-match');
  const pairs = [{ required: unknown.unknownNames[0].property, source: 'Texte / Compartiment' }];
  assert.deepEqual(counted(await check(rule, from, present, pairs)), { ok: 1 });
  assert.deepEqual(counted(await check(rule, from, ifc({}), pairs)), { lost: 1 });
  // Une exigence facultative ou une interdiction sur la maquette seule : sans correspondance, rien n'est conforme.
  for (const cardinality of ['optional', 'prohibited']) assert.deepEqual(counted(await check(ids(property(v('Client'), v('Zone'), '', `cardinality="${cardinality}"`)), from, null)), { unknown: 1 }, cardinality);
});

test('facultative : vérifiée si elle est là ; interdite : présente, elle est signalée, même vide', async () => {
  const optional = ids(fire(r(['pattern', 'REI.*']), 'cardinality="optional" dataType="IFCLABEL"'));
  assert.deepEqual(counted(await check(optional, null, ifc({}))), { ok: 1 });
  assert.deepEqual(counted(await check(optional, null, wallWith("IFCLABEL('REI 60')"))), { ok: 1 });
  assert.deepEqual(counted(await check(optional, null, wallWith("IFCLABEL('EI 60')"))), { wrong: 1 });
  const prohibited = ids(fire('', 'cardinality="prohibited"'));
  assert.deepEqual(counted(await check(prohibited, null, ifc({}))), { ok: 1 });
  assert.deepEqual(counted(await check(prohibited, null, wallWith("IFCLABEL('REI 60')"))), { forbidden: 1 });
  assert.deepEqual(counted(await check(prohibited, null, wallWith('$'))), { forbidden: 1 });
  const named = ids(property(r(['pattern', 'Client.*']), r(['pattern', '.*']), '', 'cardinality="prohibited"'));
  assert.deepEqual(counted(await check(named, null, wallWith("IFCLABEL('x')", 'A', 'Client 1'))), { forbidden: 1 });
  assert.deepEqual(counted(await check(named, null, wallWith("IFCLABEL('x')"))), { ok: 1 });
});

test('le nombre d’éléments demandé par la règle', async () => {
  const occurs = (min: number | string, max: number | string) => `minOccurs="${min}" maxOccurs="${max}"`;
  const doors = entity(v('IFCDOOR'));
  const line = (result: DeliveryResult) => result.general.find(({ id }) => id === 'rule-count');
  const none = await check(ids(fire(), doors, occurs(1, 'unbounded')), null, ifc({}));
  assert.deepEqual([line(none)!.level, line(none)!.lines], ['attention', ['« Murs » : au moins 1 élément demandé, aucun trouvé dans l’IFC']]);
  assert.match(deliverySummary(none, deliveryQuestions(none, true)).sentence, /1 règle/);
  assert.equal(line(await check(ids(fire(), WALLS, occurs(1, 'unbounded')), null, ifc({})))!.level, 'ok');
  assert.equal(line(await check(ids(fire(), doors, occurs(0, 'unbounded')), null, ifc({}))), undefined);
  assert.equal(line(await check(ids('', WALLS, occurs(1, 'unbounded')), null, ifc({})))!.level, 'ok', 'une règle sans exigence compte quand même');
  // Interdit : chaque élément trouvé est signalé, les exigences sont ignorées.
  const forbidden = await check(ids(fire(), WALLS, occurs(0, 0)), null, ifc({}));
  assert.deepEqual(counted(forbidden), { forbidden: 1 });
  assert.match(forbidden.detail(forbidden.findings[0]).required, /aucun élément/);
  assert.deepEqual(counted(await check(ids(fire(), doors, occurs(0, 0)), null, ifc({}))), {});
  assert.equal(deliverySheets(forbidden, true, [], [])[0].rows.length, 1);
  // La maquette seule ne prouve pas ce que l'IFC contiendra.
  assert.equal(line(await check(ids(fire(), doors, occurs(1, 'unbounded')), wallModel(), null))!.level, 'info');
  // Des objets que le contrôle ne regarde pas : la règle est écartée et nommée, pas déclarée sans élément.
  const storeys = parse(ids(fire(), entity(v('IFCBUILDINGSTOREY')), occurs(1, 'unbounded')));
  assert.deepEqual([storeys.rules.length, storeys.skipped], [0, 1]);
  assert.match(storeys.unsupported.join(), /ouvrages/);
});

test('ce que le navigateur ne peut pas évaluer est « non vérifié » avec sa raison, jamais conforme ni manquant', async () => {
  for (const [value, reason] of [[r(['pattern', '^REI']), /ancre/], [r(['pattern', '(a']), /parenthèse/], [r(['pattern', '\\p{IsGreek}']), /IsGreek/], [r(['fractionDigits', '2']), /fractionDigits/]] as const) {
    for (const file of [wallWith("IFCLABEL('REI 60')"), ifc({})]) for (const source of [null, wallModel(), wallModel({ [FIRE]: 'REI 60' })]) {
      const result = await check(ids(fire(value)), source, file);
      assert.deepEqual(counted(result), { unknown: 1 });
      assert.match(result.detail(result.findings[0]).note, reason);
    }
  }
  const relation = await check(ids(`<ids:partOf relation="IFCRELAGGREGATES">${entity(v('IFCROOF'))}</ids:partOf>${fire()}`), null, wallWith("IFCLABEL('REI 60')"));
  assert.deepEqual(counted(relation), { ok: 1, unknown: 1 });
  assert.match(relation.detail(relation.findings[0]).note, /partOf/);
  // Une plage de valeurs : présente, mais pas comparée.
  const range = "IFCPROPERTYBOUNDEDVALUE('@',$,IFCLENGTHMEASURE(300.),IFCLENGTHMEASURE(200.),$,$)";
  const width = (value: string) => ids(property(v('Cotes'), v('Largeur'), value, 'dataType="IFCLENGTHMEASURE"'));
  assert.deepEqual(counted(await check(width(''), null, wallWith(range, 'Largeur', 'Cotes'))), { ok: 1 });
  assert.deepEqual(counted(await check(width(r(['minInclusive', '0.1'])), null, wallWith(range, 'Largeur', 'Cotes'))), { unknown: 1 });
});

test('l’applicabilité par une valeur : en unités du système international, et dite non vérifiée quand elle ne se tranche pas', async () => {
  const thick = `${WALLS}${property(v('Cotes'), v('Largeur'), r(['minInclusive', '0.2']), 'dataType="IFCLENGTHMEASURE"')}`;
  const elements = async (value: string) => check(ids(fire(), thick), null, wallWith(value, 'Largeur', 'Cotes'));
  assert.deepEqual(counted(await elements('IFCLENGTHMEASURE(250.)')), { missing: 1 });
  assert.deepEqual(counted(await elements('IFCLENGTHMEASURE(150.)')), {});
  const area = thick.replace('IFCLENGTHMEASURE', 'IFCAREAMEASURE');
  const unsure = await check(ids(fire(), area), null, wallWith('IFCAREAMEASURE(250.)', 'Largeur', 'Cotes'));
  assert.deepEqual(counted(unsure), { unknown: 1 });
  assert.match(unsure.detail(unsure.findings[0]).note, /concerne/);
  // La maquette seule : la condition passe par la correspondance ; sans elle, rien ne dit si le mur est concerné.
  const external = (value: string) => ids(fire(), `${WALLS}${property(v('Pset_WallCommon'), v('IsExternal'), v(value), 'dataType="IFCBOOLEAN"')}`);
  const own = wallModel({ 'Construction / Fonction (type)': 'Extérieur' });
  assert.deepEqual(counted(await check(external('true'), own, null)), { 'missing-source': 1 });
  assert.deepEqual(counted(await check(external('false'), own, null)), {});
  assert.deepEqual(counted(await check(ids(fire(), `${WALLS}${property(v('Client'), v('Lot'))}`), own, null)), { unknown: 1 });
});

test('matériaux et classifications : un seul conforme suffit, la catégorie du matériau compte', async () => {
  const material = (value: string) => ids(`<ids:material><ids:value>${value}</ids:value></ids:material>`);
  const file = ifc({ extra: "IFCRELASSOCIATESMATERIAL('9mat000000000000000001',$,$,$,(@),#6);\nIFCMATERIALLAYERSET((#7,#8),'Paroi',$);\nIFCMATERIALLAYER(#9,200.,$,$,$,$,$);\nIFCMATERIALLAYER(#10,50.,$,$,$,$,$);\nIFCMATERIAL('C25/30',$,'concrete');\nIFCMATERIAL('Laine de roche',$,$)" });
  for (const [value, status] of [[v('concrete'), 'ok'], [r(['pattern', 'C[0-9]+/[0-9]+']), 'ok'], [r(['enumeration', 'Laine de roche'], ['enumeration', 'x']), 'ok'], [r(['pattern', 'Bois.*']), 'wrong']] as const) assert.deepEqual(counted(await check(material(value), null, file)), { [status]: 1 }, value);
  const classified = ifc({ extra: "IFCCLASSIFICATION($,$,$,'Uniclass',$,$,$);\nIFCCLASSIFICATIONREFERENCE($,'EF_25_10','Murs',^,$,$);\nIFCRELASSOCIATESCLASSIFICATION('9cla000000000000000001',$,$,$,(@),^)" });
  const classification = (system: string, value = '') => ids(`<ids:classification>${value && `<ids:value>${value}</ids:value>`}<ids:system>${system}</ids:system></ids:classification>`);
  for (const [xml, status] of [[classification(v('Uniclass'), r(['pattern', 'EF_25.*'])), 'ok'], [classification(v('Uniclass'), r(['pattern', 'SS.*'])), 'wrong'], [classification(r(['pattern', 'Uni.*'])), 'ok'], [classification(r(['pattern', 'Omni.*'])), 'missing']] as const) assert.deepEqual(counted(await check(xml, null, classified)), { [status]: 1 }, xml);
});

test('un motif hostile n’allonge pas une tranche de travail', async () => {
  const keys = Array.from({ length: 400 }, (_, i) => `2mur${String(i).padStart(18, '0')}`);
  const file = ifc(...keys.map((key, i) => ({ key, psets: { Pset_WallCommon: { FireRating: `IFCLABEL('${'ab'.repeat(400)}${i}')` } } })));
  const { rules } = parse(ids(fire(r(['pattern', '(a|b)*a(a|b){200}(a|b)*c']))));
  const job = checkDeliveryJob({ source: null, export: await sideOf(file, rules, null), rules, pairs: [] }, 1e9);
  let longest = 0, pauses = 0;
  for (;;) {
    const start = performance.now(), next = job.next();
    longest = Math.max(longest, performance.now() - start);
    if (next.done) {
      assert.equal(next.value.counts.wrong, 400);
      break;
    }
    pauses++;
  }
  assert.ok(pauses > 50, `${pauses} pauses`);
  assert.ok(longest < 200, `${Math.round(longest)} ms`);
});

// ------------------------------------------------------------------ type de donnée

const note = (result: DeliveryResult) => result.detail(result.findings[0]);
const typed = (dataType: string, value = '', cardinality = 'required') => ids(fire(value, `dataType="${dataType}" cardinality="${cardinality}"`));

test('bonne valeur, mauvais type de donnée : un défaut à part, qui renvoie à l’export IFC', async () => {
  const label = typed('IFCLABEL', v('REI 60'));
  assert.deepEqual(counted(await check(label, null, wallWith("IFCLABEL('REI 60')"))), { ok: 1 });
  const wrong = await check(label, null, wallWith("IFCTEXT('REI 60')"));
  assert.deepEqual(counted(wrong), { 'wrong-type': 1 });
  assert.deepEqual([note(wrong).required, note(wrong).exportValue], ['REI 60, de type IfcLabel (texte court)', 'IfcText (texte long) : REI 60']);
  assert.doesNotMatch(note(wrong).note, /comparée/);
  const [question] = deliveryQuestions(wrong, true);
  assert.equal(question.id, 'type');
  assert.match(QUESTIONS.type.action, /export IFC/);
  assert.match(deliverySummary(wrong, [question]).sentence, /1 type de donnée à régler dans l’export IFC/);
  // La seule présence, un motif, une liste, une exigence facultative : le type est demandé aussi.
  for (const xml of [typed('IFCLABEL'), typed('IFCLABEL', r(['pattern', 'REI.*'])), typed('IFCLABEL', r(['enumeration', 'REI 60'])), typed('IFCLABEL', v('REI 60'), 'optional'), typed('ifclabel')]) assert.deepEqual(counted(await check(xml, null, wallWith("IFCTEXT('REI 60')"))), { 'wrong-type': 1 }, xml);
  // Sans valeur, elle manque : ce n'est pas une erreur de type.
  for (const file of [ifc({}), wallWith('$'), wallWith("IFCTEXT('')")]) assert.deepEqual(counted(await check(label, null, file)), { missing: 1 });
  assert.deepEqual(counted(await check(typed('IFCLABEL', '', 'optional'), null, ifc({}))), { ok: 1 });
  // Une autre valeur reste une autre valeur, comptée une fois ; son type est dit en plus.
  const both = await check(label, null, wallWith("IFCTEXT('EI 30')"));
  assert.deepEqual(counted(both), { wrong: 1 });
  assert.match(note(both).note, /type.*IfcText.*IfcLabel/);
  // Une propriété interdite l'est quel que soit son type.
  assert.deepEqual(counted(await check(ids(fire('', 'cardinality="prohibited"')), null, wallWith("IFCTEXT('x')"))), { forbidden: 1 });
  // Interdite sous un type précis : sous un autre, l'IDS ne dit pas ce qu'il faut en penser.
  const banned = (value: string) => ids(fire(value, 'dataType="IFCLABEL" cardinality="prohibited"'));
  for (const value of ['', v('REI 60')]) {
    assert.deepEqual(counted(await check(banned(value), null, wallWith("IFCLABEL('REI 60')"))), { forbidden: 1 });
    const other = await check(banned(value), null, wallWith("IFCTEXT('REI 60')"));
    assert.deepEqual(counted(other), { unknown: 1 });
    assert.match(note(other).note, /IfcLabel.*sous un autre/);
    assert.equal(note(other).exportValue, 'IfcText (texte long) : REI 60');
    assert.deepEqual(counted(await check(banned(value), null, ifc({}))), { ok: 1 });
  }
  assert.deepEqual(counted(await check(banned(v('REI 60')), null, wallWith("IFCTEXT('EI 30')"))), { ok: 1 });
  // Sans type demandé, rien ne change.
  assert.deepEqual(counted(await check(ids(fire('', '')), null, wallWith("IFCTEXT('REI 60')"))), { ok: 1 });
});

test('le type d’une mesure est celui écrit, sans équivalence supposée ; une valeur sans unité n’est pas dite bonne', async () => {
  const width = (dataType: string, value = '') => ids(property(v('Cotes'), v('Largeur'), value, `dataType="${dataType}"`));
  const file = (value: string) => wallWith(value, 'Largeur', 'Cotes');
  assert.deepEqual(counted(await check(width('IFCLENGTHMEASURE', v('0.2')), null, file('IFCPOSITIVELENGTHMEASURE(200.)'))), { 'wrong-type': 1 });
  assert.deepEqual(counted(await check(width('IFCINTEGER', v('3')), null, file('IFCREAL(3.)'))), { 'wrong-type': 1 });
  const real = await check(width('IFCLENGTHMEASURE', r(['minInclusive', '0.2'])), null, file('IFCREAL(200.)'));
  assert.deepEqual(counted(real), { 'wrong-type': 1 });
  assert.match(note(real).note, /n’a pas pu être comparée/);
  assert.doesNotMatch(STATUS_LABELS['wrong-type'], /bonne/i);
});

test('la maquette Revit n’a pas de type IFC : elle n’est jamais mise en cause par un type demandé', async () => {
  const label = typed('IFCLABEL', v('REI 60')), text = wallWith("IFCTEXT('REI 60')");
  for (const source of [wallModel({ [FIRE]: 'REI 60' }), wallModel()]) {
    const result = await check(label, source, text);
    assert.deepEqual(counted(result), { 'wrong-type': 1 });
    assert.deepEqual(deliveryQuestions(result, false).map(({ id }) => id), ['type']);
  }
  assert.deepEqual(counted(await check(label, wallModel({ [FIRE]: 'EI 30' }), text)), { different: 1 });
  assert.deepEqual(counted(await check(label, wallModel({ [FIRE]: 'REI 60' }), ifc({}))), { lost: 1 });
  // Une correspondance inconnue n'empêche pas de constater le type dans l'IFC.
  assert.deepEqual(counted(await check(ids(property(v('Client'), v('Zone'), '', 'dataType="IFCLABEL"')), wallModel(), wallWith("IFCTEXT('Z1')", 'Zone', 'Client'))), { 'wrong-type': 1 });
  // Revit seul : la valeur est jugée, et le résultat dit que le type ne l'est pas.
  const alone = await check(label, wallModel({ [FIRE]: 'REI 60' }), null);
  assert.deepEqual(counted(alone), { ok: 1 });
  assert.match(alone.notes.join(), /type de donnée.*IFC/);
  assert.deepEqual((await check(label, wallModel({ [FIRE]: 'REI 60' }), text)).notes, []);
});

test('listes, plages, tableaux et quantités : leur type se vérifie quand l’IFC le donne, sinon « non vérifié »', async () => {
  const width = (dataType: string, value = '') => ids(property(v('Cotes'), v('Largeur'), value, `dataType="${dataType}"`));
  const of = async (value: string, dataType: string, wanted = '') => counted(await check(width(dataType, wanted), null, wallWith(value, 'Largeur', 'Cotes')));
  const choice = "IFCPROPERTYENUMERATEDVALUE('@',$,(IFCLABEL('A'),IFCLABEL('B')),$)", list = "IFCPROPERTYLISTVALUE('@',$,(IFCTEXT('A'),IFCTEXT('B')),$)";
  assert.deepEqual([await of(choice, 'IFCLABEL', v('A')), await of(choice, 'IFCTEXT', v('A')), await of(list, 'IFCTEXT', v('B')), await of(list, 'IFCLABEL', v('B'))], [{ ok: 1 }, { 'wrong-type': 1 }, { ok: 1 }, { 'wrong-type': 1 }]);
  assert.deepEqual(await of("IFCPROPERTYLISTVALUE('@',$,(IFCTEXT('A')),$)", 'IFCLABEL'), { 'wrong-type': 1 }, 'une seule valeur');
  const range = "IFCPROPERTYBOUNDEDVALUE('@',$,IFCLENGTHMEASURE(300.),IFCLENGTHMEASURE(200.),$,$)", half = "IFCPROPERTYBOUNDEDVALUE('@',$,IFCREAL(3.),$,$,$)";
  assert.deepEqual([await of(range, 'IFCLENGTHMEASURE'), await of(range, 'IFCREAL'), await of(half, 'IFCREAL'), await of(half, 'IFCLENGTHMEASURE')], [{ ok: 1 }, { 'wrong-type': 1 }, { ok: 1 }, { 'wrong-type': 1 }]);
  assert.deepEqual([await of(range, 'IFCLENGTHMEASURE', v('0.25')), await of(range, 'IFCREAL', v('0.25'))], [{ unknown: 1 }, { 'wrong-type': 1 }]);
  // Un tableau a deux colonnes : l'une ou l'autre peut porter le type demandé.
  const table = "IFCPROPERTYTABLEVALUE('@',$,(IFCLABEL('a'),IFCLABEL('b')),(IFCREAL(1.),IFCREAL(2.)),$,$,$,$)";
  assert.deepEqual([await of(table, 'IFCLABEL'), await of(table, 'IFCREAL'), await of(table, 'IFCTEXT')], [{ ok: 1 }, { ok: 1 }, { 'wrong-type': 1 }]);
  // Le type d'une quantité est fixé par la norme d'après sa classe.
  const quantities = ifc({ extra: "IFCQUANTITYLENGTH('Largeur',$,$,200.,$);\nIFCQUANTITYCOUNT('Trous',$,$,3.,$);\nIFCELEMENTQUANTITY('9qto000000000000000001',$,'Cotes',$,$,(#5,#6));\nIFCRELDEFINESBYPROPERTIES('9qto000000000000000002',$,$,$,(@),^)" });
  const quantity = async (name: string, dataType: string, value = '') => counted(await check(ids(property(v('Cotes'), v(name), value, `dataType="${dataType}"`)), null, quantities));
  assert.deepEqual([await quantity('Largeur', 'IFCLENGTHMEASURE', v('0.2')), await quantity('Largeur', 'IFCAREAMEASURE'), await quantity('Trous', 'IFCCOUNTMEASURE'), await quantity('Trous', 'IFCINTEGER')], [{ ok: 1 }, { 'wrong-type': 1 }, { ok: 1 }, { 'wrong-type': 1 }]);
  // L'IFC n'écrit pas le type : un renvoi à un autre objet, un ensemble de propriétés, un attribut.
  const complex = ifc({ extra: "IFCPROPERTYSINGLEVALUE('a',$,IFCLABEL('x'),$);\nIFCCOMPLEXPROPERTY('Largeur',$,'usage',(^));\nIFCPROPERTYSET('9cpx000000000000000001',$,'Cotes',$,(^));\nIFCRELDEFINESBYPROPERTIES('9cpx000000000000000002',$,$,$,(@),^)" });
  const name = `<ids:attribute dataType="IFCLABEL"><ids:name>${v('Name')}</ids:name><ids:value>${v('Mur')}</ids:value></ids:attribute>`;
  for (const [xml, file] of [[width('IFCLABEL'), wallWith("IFCPROPERTYREFERENCEVALUE('@',$,$,#3)", 'Largeur', 'Cotes')], [width('IFCLABEL'), complex], [ids(name), ifc({})]] as const) {
    const result = await check(xml, null, file);
    assert.deepEqual(counted(result), { unknown: 1 }, xml);
    assert.match(note(result).note, /type/);
  }
  assert.deepEqual(counted(await check(ids(name), null, ifc({ name: 'Voile' }))), { wrong: 1 });
});

test('un type de donnée inconnu est « non vérifié » avec sa raison ; une valeur absente reste absente', async () => {
  const xml = typed('IFCETIQUETTE', v('REI 60'));
  for (const value of ["IFCLABEL('REI 60')", "IFCLABEL('EI 30')"]) {
    const result = await check(xml, null, wallWith(value));
    assert.deepEqual(counted(result), { unknown: 1 });
    assert.match(note(result).note, /IFCETIQUETTE/);
  }
  assert.deepEqual(counted(await check(xml, null, ifc({}))), { missing: 1 });
  assert.match(parse(xml).unsupported.join(), /IFCETIQUETTE/);
  assert.deepEqual(parse(typed('IFCLABEL', v('x'))).unsupported, [], 'un type vérifié n’est plus dans « À savoir »');
});

test('une règle dont la condition porte un type : les éléments écartés par leur seul type sont dits', async () => {
  const zone = `${WALLS}${property(v('Client'), v('Zone'), v('Z1'), 'dataType="IFCLABEL"')}`;
  const line = (result: DeliveryResult) => result.general.find(({ id }) => id === 'rule-type');
  const concerned = await check(ids(fire(), zone), null, wallWith("IFCLABEL('Z1')", 'Zone', 'Client'));
  assert.deepEqual([counted(concerned), line(concerned)], [{ missing: 1 }, undefined]);
  const aside = await check(ids(fire(), zone), null, wallWith("IFCTEXT('Z1')", 'Zone', 'Client'));
  assert.deepEqual(counted(aside), {});
  assert.deepEqual([line(aside)!.level, line(aside)!.export], ['attention', [0]]);
  assert.match(line(aside)!.lines.join(), /« Murs ».*1 élément.*Client \/ Zone.*IfcText.*IfcLabel/);
  assert.equal(aside.rules[0].idle, false);
  assert.match(deliverySummary(aside, []).sentence, /type de donnée/, 'le bilan ne se contente pas de dire que rien n’est concerné');
  // Une autre valeur : la règle ne le concerne pas, et le type n'y est pour rien.
  assert.equal(line(await check(ids(fire(), zone), null, wallWith("IFCTEXT('Z2')", 'Zone', 'Client'))), undefined);
});

test('les sorties connaissent le nouveau constat : couleurs, tableau, bilan', async () => {
  const result = await check(typed('IFCLABEL', v('REI 60')), wallModel({ [FIRE]: 'REI 60' }), wallWith("IFCTEXT('REI 60')"));
  const questions = deliveryQuestions(result, false);
  assert.equal(deliveryLayer(questions, [0], ({ source }) => source).get(0)?.color, QUESTIONS.type.color);
  assert.equal(new Set(Object.values(QUESTIONS).map(({ color }) => color)).size, Object.keys(QUESTIONS).length - 1, 'la maquette et le fichier seul partagent la leur');
  const [rows, rules] = deliverySheets(result, false, [], []);
  assert.deepEqual(rows.rows[0].slice(0, 2), [QUESTIONS.type.action, STATUS_LABELS['wrong-type']]);
  assert.ok(rows.rows[0].some((cell) => /IfcLabel/.test(String(cell))) && rows.rows[0].some((cell) => /IfcText/.test(String(cell))));
  const column = rules.columns.findIndex(({ header }) => header === STATUS_LABELS['wrong-type']);
  assert.equal(rules.rows[0][column], 1);
});

// ------------------------------------------------------------------ version d'IFC

test('une règle prévue pour une autre version d’IFC est nommée et n’est pas jugée', async () => {
  const xml = (versions: string) => ids(fire(v('REI 60')), WALLS, 'minOccurs="1" maxOccurs="unbounded"', versions);
  const wrong = { psets: { Pset_WallCommon: { FireRating: "IFCTEXT('EI 30')" } } };
  const other = await check(xml('ifcVersion="IFC4"'), wallModel(), ifcIn('IFC2X3', wrong));
  assert.deepEqual([counted(other), other.rules[0].elements, other.rules[0].idle, other.rules[0].notApplied], [{}, 0, false, 'prévue pour IFC4, ce fichier est en IFC2X3']);
  assert.equal(other.general.some(({ id }) => id === 'rule-count'), false);
  assert.match(deliverySummary(other, []).sentence, /^Aucune règle.*prévue.*IFC4.*IFC2X3/);
  assert.deepEqual(notApplied(other), ['« Murs » : prévue pour IFC4, ce fichier est en IFC2X3. Elle n’a pas été appliquée.']);
  assert.ok(deliverySheets(other, true, [], [])[1].rows[0].includes('Non appliquée : prévue pour IFC4, ce fichier est en IFC2X3'));
  // La même version, écrite avec son additif ou non, seule ou dans une liste.
  for (const [versions, schema] of [['IFC4', 'IFC4'], ['IFC2X3 IFC4', 'IFC2X3'], ['IFC4X3_ADD2', 'IFC4X3'], ['IFC4X3_ADD2', 'IFC4X3_ADD2'], ['IFC4', 'IFC4_ADD2'], ['ifc4', 'IFC4']]) {
    const result = await check(xml(`ifcVersion="${versions}"`), null, ifcIn(schema, wrong));
    assert.deepEqual([counted(result), notApplied(result)], [{ wrong: 1 }, []], `${versions} / ${schema}`);
  }
  assert.deepEqual(notApplied(await check(xml('ifcVersion="IFC4"'), null, ifcIn('IFC4X3', wrong))).length, 1);
  // Une règle écartée parmi d'autres : le bilan ne dit pas que tout est là.
  const two = xml('ifcVersion="IFC4"').replace('</ids:specifications>', `${/<ids:specification .*<\/ids:specification>/.exec(xml('ifcVersion="IFC2X3"'))![0].replace('"Murs"', '"Murs 2X3"')}</ids:specifications>`);
  const mixed = await check(two, null, wallWith("IFCLABEL('REI 60')"));
  assert.deepEqual([counted(mixed), notApplied(mixed)], [{ ok: 1 }, ['« Murs 2X3 » : prévue pour IFC2X3, ce fichier est en IFC4. Elle n’a pas été appliquée.']]);
  assert.match(deliverySummary(mixed, []).sentence, /a pu être vérifié.*1 règle/);
});

test('version d’IFC inconnue : les règles s’appliquent, et le résultat le dit', async () => {
  const xml = ids(fire(v('REI 60')));
  const strange = await check(xml, null, ifcIn('IFC', { psets: { Pset_WallCommon: { FireRating: "IFCLABEL('EI 30')" } } }));
  assert.deepEqual([counted(strange), notApplied(strange)], [{ wrong: 1 }, []]);
  assert.match(strange.notes.join(), /version.*IFC4/);
  assert.match((await check(xml, wallModel({ [FIRE]: 'REI 60' }), null)).notes.join(), /version.*IFC4/, 'la maquette seule n’a pas de version d’IFC');
  // Une règle qui ne dit pas sa version : appliquée, et dite.
  const silent = ids(fire(v('REI 60')), WALLS, undefined, '');
  assert.deepEqual(counted(await check(silent, null, wallWith("IFCLABEL('REI 60')"))), { ok: 1 });
  assert.match(parse(silent).unsupported.join(), /version/);
});
