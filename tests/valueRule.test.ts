import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Comparable } from '../src/data/propertyNames.ts';
import { matchesName, readRule, ruleText, testValue } from '../src/data/valueRule.ts';
import { child, parseXml } from '../src/data/xml.ts';

/** Une valeur d'IDS : ce qui est entre <value> et </value>, et le type de données annoncé. */
const rule = (content: string, dataType?: string) => readRule(child(parseXml(`<ids:value xmlns:ids="i" xmlns:xs="x">${content}</ids:value>`), 'value')!, dataType);
const restriction = (facets: string, dataType?: string, base = 'xs:string') => rule(`<xs:restriction base="${base}">${facets}</xs:restriction>`, dataType);
const facets = (...list: [string, string][]) => list.map(([name, value]) => `<xs:${name} value="${value}"/>`).join('');
const verdict = (of: ReturnType<typeof readRule>, found: Comparable | Comparable['value']) => testValue(of, typeof found === 'object' && found !== null ? found : { value: found }).verdict;
const metres = (value: number, scale = 1): Comparable => ({ value, kind: 'length', si: value * scale });

test('valeur simple et énumération : la même valeur écrite autrement convient', () => {
  assert.equal(verdict(rule('<ids:simpleValue>REI 120</ids:simpleValue>', 'IFCLABEL'), 'rei120'), 'same');
  const list = restriction(facets(['enumeration', 'REI 60'], ['enumeration', 'REI 120']), 'IFCLABEL');
  assert.equal(verdict(list, 'REI120'), 'same');
  assert.equal(verdict(list, 'REI 90'), 'different');
  assert.equal(ruleText(list), 'REI 60 ou REI 120');
  assert.equal(verdict(rule('<ids:simpleValue>true</ids:simpleValue>', 'IFCBOOLEAN'), true), 'same');
  assert.equal(verdict(rule('<ids:simpleValue>true</ids:simpleValue>', 'IFCBOOLEAN'), 'Non'), 'different');
  // Un texte qui ressemble à un nombre reste un texte.
  assert.equal(verdict(rule('<ids:simpleValue>01</ids:simpleValue>', 'IFCLABEL'), '1'), 'different');
  assert.equal(verdict(rule('<ids:simpleValue>42</ids:simpleValue>', 'IFCINTEGER'), 42), 'same');
});

test('les nombres se comparent dans l’unité du système international, avec la tolérance d’IDS', () => {
  const wanted = rule('<ids:simpleValue>0.2</ids:simpleValue>', 'IFCLENGTHMEASURE');
  assert.equal(verdict(wanted, metres(200, 1e-3)), 'same');
  assert.equal(verdict(wanted, metres(0.2)), 'same');
  assert.equal(verdict(wanted, metres(0.2, 1e-3)), 'different', '0,2 mm n’est pas 0,2 m');
  assert.equal(verdict(wanted, metres(0.2000005)), 'same');
  assert.equal(verdict(wanted, metres(0.20001)), 'different');
  assert.equal(verdict(wanted, { value: 0.2, kind: 'length' }), 'unit', 'l’unité n’est pas dite : rien n’est prouvé');
  assert.equal(verdict(wanted, { value: 0.2 }), 'unit');
  assert.equal(verdict(wanted, { value: 20, unit: 'cm' }), 'same');
  assert.equal(verdict(wanted, '200 mm'), 'same');
  assert.equal(ruleText(wanted), '0,2 m');
  const list = restriction(facets(['enumeration', '0.2'], ['enumeration', '0.3']), 'IFCLENGTHMEASURE', 'xs:double');
  assert.equal(verdict(list, metres(300, 1e-3)), 'same');
  assert.equal(verdict(list, metres(250, 1e-3)), 'different');
});

test('bornes : comprises ou non, sans tolérance, comme le dit la documentation d’IDS', () => {
  const closed = restriction(facets(['minInclusive', '0.2'], ['maxInclusive', '0.4']), 'IFCLENGTHMEASURE', 'xs:double');
  for (const [value, expected] of [[200, 'same'], [400, 'same'], [199.99, 'different'], [401, 'different']] as const) assert.equal(verdict(closed, metres(value, 1e-3)), expected, String(value));
  assert.equal(ruleText(closed), 'au moins 0,2 m et au plus 0,4 m');
  const open = restriction(facets(['minExclusive', '0'], ['maxExclusive', '1']), 'IFCREAL', 'xs:double');
  for (const [value, expected] of [[0, 'different'], [0.5, 'same'], [1, 'different']] as const) assert.equal(verdict(open, value), expected, String(value));
  assert.equal(ruleText(open), 'plus de 0 et moins de 1');
  assert.equal(verdict(open, 'beaucoup'), 'different', 'un texte n’est pas dans un intervalle');
  assert.equal(verdict(open, '0,5'), 'same');
  assert.equal(verdict(closed, { value: 0.3, kind: 'length' }), 'unit');
});

test('motifs et longueurs : sur le texte exact, plusieurs motifs sont des alternatives', () => {
  const patterns = restriction(facets(['pattern', 'REI [0-9]+'], ['pattern', 'EI [0-9]+']), 'IFCLABEL');
  assert.equal(verdict(patterns, 'EI 60'), 'same');
  assert.equal(verdict(patterns, 'REI 60'), 'same');
  assert.equal(verdict(patterns, 'REI60'), 'different');
  assert.equal(verdict(patterns, 'REI 60 min'), 'different');
  assert.equal(ruleText(patterns), 'motif REI [0-9]+ ou EI [0-9]+');
  assert.equal(verdict(patterns, 12), 'unknown', 'un motif porte sur un texte');
  assert.match(testValue(patterns, { value: 12 }).why!, /texte/);
  const length = restriction(facets(['minLength', '2'], ['maxLength', '3']), 'IFCLABEL');
  for (const [value, expected] of [['A', 'different'], ['AB', 'same'], ['É🏠b', 'same'], ['ABCD', 'different']] as const) assert.equal(verdict(length, value), expected, value);
  assert.equal(ruleText(length), 'au moins 2 caractères et au plus 3 caractères');
  assert.equal(verdict(restriction(facets(['length', '4'])), 'abcd'), 'same');
  // Des facettes de sortes différentes s'ajoutent.
  const both = restriction(facets(['pattern', '[A-Z]+'], ['maxLength', '3']));
  assert.equal(verdict(both, 'ABCD'), 'different');
  assert.equal(verdict(both, 'ABC'), 'same');
  assert.equal(verdict(restriction(facets(['pattern', '.*'])), 'a'.repeat(5000)), 'unknown');
  assert.equal(verdict(restriction(''), 'n’importe quoi'), 'same');
});

test('plusieurs valeurs dans une propriété : une seule suffit pour une valeur simple, toutes pour des bornes', () => {
  const items = (...values: Comparable[]): Comparable => ({ value: values.map(({ value }) => value).join(', '), items: values });
  const simple = rule('<ids:simpleValue>NEW</ids:simpleValue>', 'IFCLABEL');
  assert.equal(verdict(simple, items({ value: 'OLD' }, { value: 'NEW' })), 'same');
  assert.equal(verdict(simple, items({ value: 'OLD' }, { value: 'USED' })), 'different');
  const bounds = restriction(facets(['minInclusive', '0.2']), 'IFCLENGTHMEASURE');
  assert.equal(verdict(bounds, items(metres(0.3), metres(0.4))), 'same');
  assert.equal(verdict(bounds, items(metres(0.1), metres(0.4))), 'different');
  // La documentation ne dit rien d'une liste dont certaines valeurs seulement répondent au motif.
  const pattern = restriction(facets(['pattern', 'N.*']));
  assert.equal(verdict(pattern, items({ value: 'NEW' }, { value: 'OLD' })), 'unknown');
  assert.equal(verdict(pattern, items({ value: 'USED' }, { value: 'OLD' })), 'different');
  // Un matériau parmi d'autres suffit.
  assert.equal(testValue(pattern, items({ value: 'NEW' }, { value: 'OLD' }), true).verdict, 'same');
});

test('ce qui ne peut pas être évalué porte sa raison', () => {
  const why = (of: ReturnType<typeof readRule>) => of.unverified ?? '';
  assert.match(why(restriction(facets(['pattern', '^REI'])), ), /ancre/);
  assert.match(why(restriction(facets(['pattern', 'ok'], ['pattern', '\\p{IsGreek}'])), ), /IsGreek/);
  assert.match(why(restriction(facets(['fractionDigits', '2']))), /fractionDigits/);
  assert.match(why(restriction(facets(['minInclusive', '2024-01-01']), 'IFCDATE', 'xs:date')), /2024-01-01/);
  assert.match(why(restriction(facets(['maxLength', 'deux']))), /maxLength/);
  assert.match(why(rule('')), /valeur/);
  assert.match(why(rule('<xs:union/>')), /union/);
  assert.equal(why(restriction('<xs:annotation><xs:documentation>aide</xs:documentation></xs:annotation>' + facets(['pattern', 'a']))), '');
});

test('un nom : énumération sans casse ni accents, motif sur le nom exact', () => {
  assert.equal(matchesName(restriction(facets(['enumeration', 'Pset_WallCommon'], ['enumeration', 'Pset_SlabCommon'])), 'pset_slabcommon'), true);
  assert.equal(matchesName(restriction(facets(['pattern', 'Pset_.*Common'])), 'Pset_WallCommon'), true);
  assert.equal(matchesName(restriction(facets(['pattern', 'Pset_.*Common'])), 'Pset_Wall'), false);
});
