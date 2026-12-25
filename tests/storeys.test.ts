import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTree } from '../src/data/grouping.ts';
import { PropertyStore, UNDEFINED_LABEL } from '../src/data/metadata.ts';
import { isStoreyPath, sortedStoreys, storeyOrder, storeyRank } from '../src/data/storeys.ts';

const shuffled = ['R+1', 'R+10', 'R+2', 'RDC', 'Toiture', UNDEFINED_LABEL, 'Sous-sol'];

test('les étages se reconnaissent à leur nom, du sous-sol à la toiture', () => {
  assert.deepEqual(['Fondations', 'SS2', 'Sous-sol', 'R-1', 'RDC', 'Rez-de-chaussée', 'Entresol', 'R+1 - Courant', 'Étage 2', '3e étage', 'Niveau 4', 'Combles', 'Toiture-terrasse'].map(storeyRank),
    [-1000, -2, -1, -1, 0, 0, 0.5, 1, 2, 3, 4, 1001, 1002]);
  assert.deepEqual(['Béton', 'Dalle 20', 'Porte', 'Accessoire', ''].map(storeyRank), [null, null, null, null, null]);
});

test('sans niveaux ni hauteurs, les noms donnent l’ordre ; les éléments sans étage viennent en dernier', () => {
  assert.deepEqual([...shuffled].sort(storeyOrder(shuffled, [])!), ['Sous-sol', 'RDC', 'R+1', 'R+2', 'R+10', 'Toiture', UNDEFINED_LABEL]);
  assert.deepEqual(sortedStoreys(['R+2', 'RDC', 'R+2', 'R+1']), ['RDC', 'R+1', 'R+2']);
});

test('l’altitude des niveaux du fichier passe avant les noms, la hauteur des éléments complète un niveau absent', () => {
  const levels = [{ name: 'RDC', elevation: 35 }, { name: 'R+1', elevation: 38 }, { name: 'Dalle haute', elevation: 44 }];
  const labels = ['Dalle haute', 'R+1', 'Local technique', 'rdc'];
  const heights: Record<string, number> = { 'Local technique': 41, 'R+1': 0 };
  assert.deepEqual([...labels].sort(storeyOrder(labels, levels, (label) => heights[label] ?? null)!), ['rdc', 'R+1', 'Local technique', 'Dalle haute']);
});

test('une propriété qui n’est pas un étage garde l’ordre naturel', () => {
  assert.equal(storeyOrder(['LOD 200', 'LOD 300', 'LOD 400'], []), null);
  assert.equal(storeyOrder([], []), null);
  assert.deepEqual(sortedStoreys(['Zone 10', 'Zone 2']), ['Zone 2', 'Zone 10']);
  assert.ok(['Niveau', 'Étage', 'Contraintes / Niveau de référence', 'Reference Level', 'Contraintes / Contrainte inférieure'].every(isStoreyPath));
  assert.ok(!['Niveau de sécurité', 'Type', 'Niveau acoustique'].some(isStoreyPath));
});

test('l’arbre et les listes de valeurs suivent l’ordre que donne le magasin', () => {
  const store = new PropertyStore(4);
  ['R+1', 'R+2', 'RDC', 'R+1'].forEach((level, i) => store.set(i, { Niveau: level, Type: i % 2 ? 'Mur' : 'Dalle' }));
  store.finalize();
  assert.deepEqual([...store.groups('Niveau').keys()], ['R+1', 'R+2', 'RDC'], 'sans rien savoir : ordre naturel');
  store.finalize();
  const natural = store.orderOf('Type');
  store.orderOf = (path) => (path === 'Niveau' ? storeyOrder(['R+1', 'R+2', 'RDC'], [])! : natural);
  assert.deepEqual([...store.groups('Niveau').keys()], ['RDC', 'R+1', 'R+2']);
  assert.deepEqual(buildTree(store, ['Type', 'Niveau'], [0, 1, 2, 3]).map((group) => [group.label, group.children.map((child) => child.label)]), [['Dalle', ['RDC', 'R+1']], ['Mur', ['R+1', 'R+2']]]);
});
