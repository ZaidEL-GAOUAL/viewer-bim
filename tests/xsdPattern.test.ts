import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TEXT, PatternError, compilePattern, patternWork } from '../src/data/xsdPattern.ts';

const accepts = (pattern: string, ...texts: string[]) => {
  const matches = compilePattern(pattern);
  for (const text of texts) assert.equal(matches(text), true, `« ${pattern} » doit accepter « ${text} »`);
};
const rejects = (pattern: string, ...texts: string[]) => {
  const matches = compilePattern(pattern);
  for (const text of texts) assert.equal(matches(text), false, `« ${pattern} » doit refuser « ${text} »`);
};

test('un motif porte sur toute la valeur, comme les exemples de la documentation IDS', () => {
  accepts('DT01', 'DT01');
  rejects('DT01', 'DT012', 'xDT01', 'dt01', '');
  accepts('DT.', 'DT1', 'DTA');
  rejects('DT.', 'DT01', 'DT');
  accepts('DT.*', 'DT', 'DT-quelque chose');
  accepts('.*DT.*', 'DT', 'xDTx');
  accepts('DT[0-9]*', 'DT', 'DT123');
  rejects('DT[0-9]*', 'DTA');
  accepts('DT[0-9]{2}', 'DT12');
  rejects('DT[0-9]{2}', 'DT1', 'DT123');
});

test('alternatives, groupes et répétitions', () => {
  accepts('(R|EI|REI) ?(30|60|120)', 'REI 120', 'EI60', 'R 30');
  rejects('(R|EI|REI) ?(30|60|120)', 'REI 90', 'REI  60');
  accepts('a|bc|', 'a', 'bc', '');
  rejects('a|bc|', 'ab', 'abc');
  accepts('(ab){2,3}', 'abab', 'ababab');
  rejects('(ab){2,3}', 'ab', 'abababab', 'aba');
  accepts('x{2,}', 'xx', 'xxxxx');
  rejects('x{2,}', 'x');
  accepts('x{0}y', 'y');
  accepts('((a*)*b?)+', '', 'aab', 'bbab');
  accepts('', '');
  rejects('', 'a');
});

test('classes de caractères : intervalles, négation, soustraction, échappements propres à XSD', () => {
  accepts('[A-Z]{2}-[^0-9]', 'AB-x');
  rejects('[A-Z]{2}-[^0-9]', 'AB-1', 'Ab-x');
  accepts('[a-z-[aeiou]]+', 'bcd');
  rejects('[a-z-[aeiou]]+', 'bad');
  accepts('[^a-c-[x-z]]', 'd', 'É');
  rejects('[^a-c-[x-z]]', 'a', 'y');
  accepts('[-+]?[.,\\-\\]]', '-.', '+,', ']', '-');
  accepts('[a-]+', 'a-a');
  accepts('\\i\\c*', '_Mur-1.2', 'élément', 'a:b');
  rejects('\\i\\c*', '1mur', 'mur 1', '-a');
  accepts('\\I\\C', '1 ', '- ');
  accepts('\\d+', '12', '٣');
  accepts('\\w+', 'Étage2');
  rejects('\\w+', 'a_b', 'a b', 'a-b');
  accepts('\\W', '_', ' ', '-');
  accepts('a\\sb', 'a b', 'a\tb', 'a\nb');
  rejects('a\\sb', 'a\u00a0b');
  accepts('\\S\\D', 'ab');
  accepts('\\p{Lu}\\p{Ll}+\\P{L}', 'Étage1');
  accepts('[\\p{N}\\p{Zs}]+', '1 2');
  accepts('\\p{IsBasicLatin}+', 'REI 60');
  rejects('\\p{IsBasicLatin}+', 'Résistance');
  rejects('.', '\n', '\r');
  accepts('.', '\u{1F3E0}');
  accepts('\\(\\)\\[\\]\\{\\}\\.\\*\\+\\?\\|\\^\\$\\/\\\\', '()[]{}.*+?|^$/\\');
});

test('ce qui n’est pas un motif XSD, ou dont le sens n’est pas sûr, est refusé avec sa raison', () => {
  const refused: [string, RegExp][] = [
    ['^REI.*', /ancre/], ['REI.*$', /ancre/], ['(a|^b)', /ancre/], ['(a$|b)', /ancre/],
    ['\\bmur\\b', /\\b/], ['(a)\\1', /\\1/], ['(?:a)', /\(\?/], ['(?=a)', /\(\?/], ['a+?', /répétition/], ['a**', /répétition/], ['*a', /répétition/],
    ['a{,3}', /répétition/], ['a{3,1}', /répétition/], ['a{x}', /répétition/], ['(a', /parenthèse/], ['a)', /parenthèse/], ['[a', /crochet/], ['a]', /crochet/], ['[]', /crochet/],
    ['[z-a]', /intervalle/], ['[a-c-e]', /tiret/], ['[\\d-z]', /tiret/], ['a}', /accolade/], ['\\p{Foo}', /Foo/], ['\\p{IsGreek}', /IsGreek/], ['\\p', /\\p/], ['a\\', /\\/],
  ];
  for (const [pattern, reason] of refused) assert.throws(() => compilePattern(pattern), (error: unknown) => error instanceof PatternError && reason.test(error.message), pattern);
  // Au milieu, « ^ » et « $ » sont des caractères comme les autres en XSD.
  accepts('a^b', 'a^b');
  accepts('10$ HT', '10$ HT');
});

test('un motif hostile ne fige rien : pas de retour en arrière, taille du motif et de la valeur bornées', () => {
  const start = performance.now();
  for (const pattern of ['(a+)+b', '(a|a)*b', '(a|aa)+b', '(.*)*(.*)*(.*)*b', '([a-z]+)*b', '((a*)*)*b']) rejects(pattern, 'a'.repeat(MAX_TEXT));
  assert.ok(performance.now() - start < 1500, `${Math.round(performance.now() - start)} ms`);
  assert.equal(compilePattern('.*')('a'.repeat(MAX_TEXT + 1)), null, 'une valeur trop longue n’est pas jugée');
  for (const pattern of ['a{100000}', '((a{100}){100}){100}', '((((){1000}){1000}){1000}){1000}', 'a'.repeat(100_000), '('.repeat(50_000)]) assert.throws(() => compilePattern(pattern), /trop long/, pattern.slice(0, 20));
  const before = patternWork.steps;
  compilePattern('(a|b)*c')('ab'.repeat(50));
  assert.ok(patternWork.steps > before, 'le travail fait est compté, pour que le contrôle sache quand rendre la main');
});
