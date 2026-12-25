import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupPaths, quantitySheets, type QuantityRow } from '../src/data/quantitySheets.ts';
import type { ElementQuantities } from '../src/engine/quantities.ts';

const quantities = (volume: number, exact = true): ElementQuantities => ({ length: 4, width: 0.2, height: 3, footprint: 0.8, sideArea: 12, outerArea: 26, volume, exact });
const row = (key: string, level: string, type: string, value: ElementQuantities | null): QuantityRow => ({ key, label: `Mur ${key}`, level, category: 'Murs', type, quantities: value });
const rows = [row('a', 'R+1', 'Mur 20', quantities(2.4)), row('b', 'RDC', 'Mur 20', quantities(2.400000001)), row('c', 'RDC', 'Mur 10', quantities(1.2, false)), row('d', 'RDC', 'Mur 20', quantities(1)), row('e', '', 'Mur 20', null)];

test('une feuille de détail et une feuille de totaux par niveau et type, les unités dans les en-têtes', () => {
  const [detail, totals] = quantitySheets(rows, ['Sous-sol', 'RDC', 'R+1']);
  assert.equal(detail.name, 'Détail');
  assert.deepEqual(detail.columns.map((column) => column.header), ['Niveau', 'Catégorie', 'Type', 'Élément', 'Identifiant', 'Longueur (m)', 'Largeur (m)', 'Hauteur (m)', 'Emprise au sol (m²)', 'Surface latérale (m²)', 'Surface extérieure (m²)', 'Volume (m³)', 'Fiabilité']);
  // Les niveaux du plus bas au plus haut, ce qui n'a pas de niveau à la fin.
  assert.deepEqual(detail.rows.map((line) => [line[0], line[2], line[4]]), [['RDC', 'Mur 10', 'c'], ['RDC', 'Mur 20', 'b'], ['RDC', 'Mur 20', 'd'], ['R+1', 'Mur 20', 'a'], ['(non défini)', 'Mur 20', 'e']]);
  assert.equal(detail.rows[1][11], 2.4, 'le bruit du calcul est arrondi');
  assert.deepEqual(detail.rows[4].slice(5), [null, null, null, null, null, null, null, 'sans forme']);
  assert.deepEqual(totals.columns.map((column) => column.header), ['Niveau', 'Catégorie', 'Type', 'Nombre', 'Longueur (m)', 'Emprise au sol (m²)', 'Surface latérale (m²)', 'Surface extérieure (m²)', 'Volume (m³)', 'Dont valeurs indicatives', 'Dont sans forme']);
  assert.deepEqual(totals.rows, [
    ['RDC', 'Murs', 'Mur 10', 1, 4, 0.8, 12, 26, 1.2, 1, 0],
    ['RDC', 'Murs', 'Mur 20', 2, 8, 1.6, 24, 52, 3.4, 0, 0],
    ['R+1', 'Murs', 'Mur 20', 1, 4, 0.8, 12, 26, 2.4, 0, 0],
    ['(non défini)', 'Murs', 'Mur 20', 1, 0, 0, 0, 0, 0, 0, 1],
  ]);
});

test('une largeur ou une hauteur ne s’additionne pas', () => {
  const [detail] = quantitySheets(rows, []);
  assert.deepEqual(detail.columns.filter((column) => column.format === 'number' && column.total === false).map((column) => column.header), ['Largeur (m)', 'Hauteur (m)']);
});

test('sans altitudes, les niveaux suivent l’ordre naturel', () => {
  const [, totals] = quantitySheets([row('a', 'R+10', 't', quantities(1)), row('b', 'R+2', 't', quantities(1))], []);
  assert.deepEqual(totals.rows.map((line) => line[0]), ['R+2', 'R+10']);
});

test('le niveau, la catégorie et le type sont trouvés sous leurs noms courants', () => {
  assert.deepEqual(groupPaths(['Classe IFC', 'Nom', 'Type', 'Niveau']), { level: 'Niveau', category: 'Classe IFC', type: 'Type' });
  assert.deepEqual(groupPaths(['Contraintes / Niveau', 'Category', 'Nom']), { level: 'Contraintes / Niveau', category: 'Category', type: undefined });
});
