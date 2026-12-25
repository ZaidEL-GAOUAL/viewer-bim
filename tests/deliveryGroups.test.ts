import assert from 'node:assert/strict';
import { test } from 'node:test';
import starter from '../src/data/presets/controles-livraison.json' with { type: 'json' };
import { checkDelivery, exportSide, storeSide, type DeliverySide, type ExportSide } from '../src/data/delivery.ts';
import { QUESTIONS, deliveryLayer, deliveryQuestions, deliverySheets, deliverySummary, oncePerElement, parseTitledList } from '../src/data/deliveryGroups.ts';
import type { FlatProps } from '../src/data/metadata.ts';

const props: FlatProps[] = [
  { 'Classe IFC': 'IfcWall', 'Texte / Résistance au feu': 'REI 60', 'Identifiant Revit': 101, Niveau: 'RDC' },
  { 'Classe IFC': 'IfcWall', 'Identifiant Revit': 102, Niveau: 'RDC' },
  { 'Classe IFC': 'IfcWall', 'Texte / Résistance au feu': 'REI 30', 'Identifiant Revit': 103, Niveau: 'RDC' },
];
const source: DeliverySide = storeSide({ name: 'a.rvt', keys: ['A', 'B', 'C'], label: (i) => `Mur ${i + 1}`, props: (i) => props[i], levels: [], georeference: null });
const exported: ExportSide = exportSide({ name: 'a.ifc', schema: 'IFC4', truncated: false, keys: ['A', 'B'], labels: ['Mur 1', 'Mur 2'], paths: ['Classe IFC'], levels: [], georeference: null, duplicates: [], classifications: [], counts: { elements: 2, spaces: 0, withoutLevel: 2, classified: 0 } },
  [{ path: 'Classe IFC', codes: [1, 1], values: [{ value: 'IfcWall' }] }]);
const rules = parseTitledList('# Murs\nClasse IFC = IfcWall -> Pset_WallCommon / FireRating ; Mon jeu / Zone\n\n* -> Classe IFC');
const result = checkDelivery({ source, export: exported, rules, pairs: [] });
const questions = deliveryQuestions(result, false);

test('une liste tapée : la ligne « # Titre » nomme les règles qui la suivent', () => {
  assert.deepEqual(rules.map((rule) => rule.name), ['Murs', '* -> Classe IFC']);
  assert.deepEqual(parseTitledList(starter.lines.join('\n')).map((rule) => rule.name), ['Tous les éléments', 'Murs', 'Dalles', 'Portes', 'Fenêtres', 'Poteaux', 'Poutres']);
});

test('les constats sont rangés par question ; un élément absent de l’IFC n’est dit qu’une fois', () => {
  assert.deepEqual(questions.map(({ id, count, elements }) => [id, count, elements]), [['model', 1, 1], ['export', 4, 2], ['unknown', 2, 2]]);
  const [, exportQuestion] = questions;
  assert.deepEqual(exportQuestion.groups.map(({ status, rule, elements, findings }) => [status, rule, elements, findings.length]), [['lost', 'Murs', 1, 1], ['not-exported', '', 1, 3]]);
  assert.equal(oncePerElement(exportQuestion.groups[1].findings).length, 1);
  assert.equal(deliverySummary(result, questions).sentence, '1 valeur à corriger dans la maquette, 4 valeurs à vérifier dans l’export IFC.');
  // Sans maquette, le même manque est celui du fichier.
  const alone = checkDelivery({ source: null, export: exported, rules, pairs: [] });
  assert.deepEqual(deliveryQuestions(alone, true).map(({ id, count }) => [id, count]), [['file', 4]]);
});

test('la vue : une couleur par question, les éléments conformes estompés', () => {
  const layer = deliveryLayer(questions, [0, 1, 2, 3], (finding) => (finding.source >= 0 ? finding.source : undefined));
  // Le premier mur a une valeur perdue et une non vérifiée : la première question l'emporte.
  assert.deepEqual([0, 1, 2].map((i) => layer.get(i)!.color), [QUESTIONS.export.color, QUESTIONS.model.color, QUESTIONS.export.color]);
  assert.ok(layer.get(3)!.opacity! < 1);
});

test('le fichier Excel : une ligne par constat, ce qui est à corriger d’abord, avec le numéro Revit', () => {
  const [findings, byRule, general, files] = deliverySheets(result, false, [['IFC', 'a.ifc']], ['Lecture partielle.']);
  assert.equal(findings.rows.length, 7);
  assert.deepEqual(findings.rows[0].slice(0, 8), ['À corriger dans la maquette', 'Absent ou vide dans la maquette', 'Murs', 'Mur 2', '102', 'B', 'IfcWall', 'RDC']);
  for (const sheet of [findings, byRule, general, files]) for (const row of sheet.rows) assert.equal(row.length, sheet.columns.length);
  assert.deepEqual(byRule.rows[0].slice(0, 3), ['Murs', 3, 0]);
  assert.deepEqual(files.rows.at(-1), ['À savoir', 'Lecture partielle.']);
});
