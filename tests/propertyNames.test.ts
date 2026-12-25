import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchProperty, parseMappingFile, parsePairs, resolveProperty, sameValue } from '../src/data/propertyNames.ts';

const REVIT = ['Catégorie', 'Type', 'Niveau', 'Matériaux', "Données d'identification / Résistance au feu", "Données d'identification / Résistance au feu (type)", 'Construction / Fonction (type)', 'Structure / Structurel', 'Cotes / Hauteur calculée (m)', "Données d'identification / Repère", 'Identifiant Revit', 'Texte / Degré CF'];
const IFC = ['Classe IFC', 'Nom', 'Type', 'Niveau', 'Pset_WallCommon / FireRating', 'Pset_DoorCommon / FireRating', 'Pset_WallCommon / IsExternal', "Données d'identification / Résistance au feu", 'Autres / Hauteur_Calculée'];

test('l’ordre : la correspondance choisie, le même chemin, la table livrée, puis le même nom', () => {
  assert.equal(matchProperty('Pset_WallCommon / FireRating', 'revit', REVIT, [{ required: 'Pset_WallCommon / FireRating', source: 'Texte / Degré CF' }]), 'Texte / Degré CF');
  assert.equal(matchProperty('Niveau', 'revit', REVIT, []), 'Niveau');
  assert.equal(matchProperty('Pset_WallCommon / FireRating', 'revit', REVIT, []), "Données d'identification / Résistance au feu", 'l’élément avant son type');
  assert.equal(matchProperty('Pset_SlabCommon / IsExternal', 'revit', REVIT, []), 'Construction / Fonction (type)');
  assert.equal(matchProperty('Mon jeu / hauteur calculee', 'revit', REVIT, []), 'Cotes / Hauteur calculée (m)');
  assert.equal(matchProperty('Pset_WallCommon / AcousticRating', 'revit', REVIT, []), null);
  // Un repère IFC (Tag) n'est pas le « Repère » de Revit : la table passe avant le même nom.
  assert.equal(matchProperty('Repère', 'revit', REVIT, []), 'Identifiant Revit');
});

test('côté IFC : le chemin exact, casse et accents ignorés ; un nom Revit mène au Pset, élément par élément', () => {
  assert.equal(matchProperty('pset_wallcommon / firerating', 'ifc', IFC, []), 'Pset_WallCommon / FireRating');
  assert.equal(matchProperty('Résistance au feu', 'ifc', IFC, []), "Données d'identification / Résistance au feu");
  assert.deepEqual(resolveProperty('Résistance au feu', 'ifc', IFC, []).matches.map((match) => match.path), ["Données d'identification / Résistance au feu", 'Pset_WallCommon / FireRating', 'Pset_DoorCommon / FireRating']);
  assert.equal(matchProperty('Hauteur calculée', 'ifc', IFC, []), 'Autres / Hauteur_Calculée');
  // Un chemin complet absent de l'IFC se retrouve sous un autre jeu : dit « ailleurs », jamais pris pour le bon.
  const elsewhere = resolveProperty('Pset_SlabCommon / FireRating', 'ifc', IFC, []);
  assert.deepEqual(elsewhere.matches.map((match) => match.exact), elsewhere.matches.map(() => false));
  assert.ok(elsewhere.matches.length > 0);
});

test('une correspondance connue sans aucune valeur n’est pas une correspondance inconnue', () => {
  assert.deepEqual([resolveProperty('Pset_WallCommon / FireRating', 'revit', ['Type'], []).known, resolveProperty('Pset_WallCommon / FireRating', 'revit', ['Type'], []).matches], [true, []]);
  assert.equal(resolveProperty('Pset_WallCommon / AcousticRating', 'revit', ['Type'], []).known, false);
  assert.equal(resolveProperty('A / B', 'revit', ['Type'], [{ required: 'A / B', source: 'Rien' }]).known, true);
});

test('la valeur Revit est traduite quand la table sait le faire', () => {
  const [external] = resolveProperty('Pset_WallCommon / IsExternal', 'revit', REVIT, []).matches;
  assert.equal(external.translate!('Extérieur'), true);
  assert.equal(external.translate!('interieur'), false);
  assert.equal(external.translate!('Fondation'), undefined);
  // Une correspondance choisie par l'utilisateur se compare telle quelle.
  assert.equal(resolveProperty('Pset_WallCommon / IsExternal', 'revit', REVIT, [{ required: 'Pset_WallCommon / IsExternal', source: 'Structure / Structurel' }]).matches[0].translate, undefined);
});

test('la même valeur écrite autrement est la même', () => {
  const same = (a: unknown, b: unknown, message = '') => assert.equal(sameValue(a as never, b as never), 'same', message || `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
  same({ value: 'REI 120' }, { value: 'rei120' });
  same({ value: 'EI-30' }, { value: 'EI 30' });
  same({ value: 'Coupe-feu  1h' }, { value: 'coupe feu 1 h' });
  same({ value: 'Oui' }, { value: true });
  same({ value: 'TRUE' }, { value: 'vrai' });
  same({ value: false }, { value: 'Non' });
  same({ value: 0 }, { value: false });
  same({ value: 0.2, unit: 'm' }, { value: '200 mm' });
  same({ value: 0.2, unit: 'm' }, { value: 200, kind: 'length', si: 0.2 });
  same({ value: 2.99860831889, unit: 'm' }, { value: 2998.6083, kind: 'length', si: 2.9986083 });
  same({ value: 12.5, unit: 'm²' }, { value: '12,5 m2' });
  same({ value: '1 234,5' }, { value: 1234.5 });
  same({ value: 'Façade “A”' }, { value: 'facade "A"' });
  same({ value: 200 }, { value: 200, kind: 'length', si: 0.2 }, 'une valeur requise sans unité se lit dans l’unité du fichier');
  same({ value: 0 }, { value: 0, kind: 'length', si: 0 });
});

test('des valeurs différentes le restent ; une unité inconnue n’est pas une différence prouvée', () => {
  const verdict = (a: unknown, b: unknown) => sameValue(a as never, b as never);
  assert.equal(verdict({ value: 'REI 120' }, { value: 'REI 60' }), 'different');
  assert.equal(verdict({ value: '1 20' }, { value: '120 A' }), 'different');
  assert.equal(verdict({ value: true }, { value: 'REI 60' }), 'different');
  assert.equal(verdict({ value: 0.2, unit: 'm' }, { value: 180, kind: 'length', si: 0.18 }), 'different');
  assert.equal(verdict({ value: 0.2, unit: 'm' }, { value: 200 }), 'unit');
  assert.equal(verdict({ value: 0.2, unit: 'm' }, { value: 0.3 }), 'different');
  assert.equal(verdict({ value: 'EI 30' }, { value: 30 }), 'different');
});

test('le fichier de correspondances de Revit est lu, quel que soit son encodage', () => {
  const text = '#\n# User Defined PropertySet Definition File\n#\nPropertySet:\tMon jeu\tI\tIfcWall,IfcDoor\n\tDegréCF\tLabel\tDegré CF\n\tLot\tText\n#\tIgnoré\tText\nPropertySet:\tAutre\tT\tIfcSlab\n\tClasse\tLabel\tClasse béton\n';
  const expected = [{ required: 'Mon jeu / DegréCF', source: 'Degré CF' }, { required: 'Mon jeu / Lot', source: 'Lot' }, { required: 'Autre / Classe', source: 'Classe béton' }];
  const utf16 = new Uint8Array(2 + text.length * 2);
  utf16.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) new DataView(utf16.buffer).setUint16(2 + i * 2, text.charCodeAt(i), true);
  const ansi = Uint8Array.from(text, (char) => char.charCodeAt(0));
  for (const bytes of [new TextEncoder().encode(text), utf16, ansi]) assert.deepEqual(parseMappingFile(bytes), expected);
  // La table « jeu, propriété IFC, paramètre Revit », sans ligne « PropertySet: ».
  assert.deepEqual(parseMappingFile(new TextEncoder().encode('Pset_WallCommon\tFireRating\tDegré CF\n')), [{ required: 'Pset_WallCommon / FireRating', source: 'Degré CF' }]);
  assert.throws(() => parseMappingFile(new TextEncoder().encode('bonjour')), /correspondance/);
});

test('des correspondances enregistrées se relisent ; ce qui n’en est pas est écarté', () => {
  assert.deepEqual(parsePairs('{"version":1,"pairs":[{"required":"a / b","source":"c"},{"required":""},3]}'), [{ required: 'a / b', source: 'c' }]);
  assert.throws(() => parsePairs('[1]'), /correspondance/);
});
