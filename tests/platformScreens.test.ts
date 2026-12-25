import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { bytes, bytesToGib, count, gibToBytes, lastMonths, nextReset, wholeNumber } from '../src/platform/format.ts';
import { isOwnPage } from '../src/platform/session.ts';

const plain = (text: string) => text.replace(/[\u202f\u00a0]/g, ' ');

test('tailles et nombres, comme les écrans de consommation les montrent', () => {
  assert.equal(plain(bytes(0)), '0 octet');
  assert.equal(plain(bytes(5 * 1024 ** 3)), '5 Gio');
  assert.equal(plain(count(500_000)), '500 000');
});

test('une limite tapée se relit telle qu’elle est affichée', () => {
  for (const value of [0, 1, 500_000, 12_345_678]) assert.equal(wholeNumber(count(value)), value);
  for (const value of [0, 1024 ** 3, 2.5 * 1024 ** 3, 5 * 1024 ** 3]) assert.equal(gibToBytes(bytesToGib(value)), value);
});

test('une limite illisible ne devient jamais zéro ni « sans limite »', () => {
  for (const text of ['', 'abc', '-5', '1e9', '12.5.3', 'NaN', 'Infinity']) {
    assert.equal(wholeNumber(text), null, `« ${text} » en jetons`);
    if (text !== '') assert.equal(gibToBytes(text), null, `« ${text} » en Gio`);
  }
});

test('les mois passent l’année, et la remise à zéro est le premier du mois suivant', () => {
  const months = lastMonths(12);
  assert.equal(months.length, 12);
  assert.equal(new Set(months.map((month) => month.value)).size, 12);
  for (const { value } of months) assert.match(value, /^\d{4}-(0[1-9]|1[0-2])$/);
  assert.match(plain(nextReset()), /^1/);
});

test('après la connexion, on ne revient que vers une page de l’application', () => {
  for (const page of ['index.html', 'index.html?fichier=0f-a1&version=b2', 'site.html', 'chantier.html#/p/123/plans']) assert.ok(isOwnPage(page), page);
  for (const page of ['https://exemple.fr', '//exemple.fr', 'javascript:alert(1)', 'compte.html', '../index.html', 'index.html?x=//exemple.fr', 'index.html\nhttps://exemple.fr', 'chantier.html#https://exemple.fr', 'index.html#/a:b']) assert.ok(!isOwnPage(page), page);
});

test('chaque appel des écrans existe dans la liste des routes du contrat', () => {
  const source = (path: string) => readFileSync(new URL(`../src/platform/${path}`, import.meta.url), 'utf8');
  const shape = (path: string) => path.replace(/\$\{seg\(.*?\)\}|:\w+/g, '*').replace(/\?.*/, '');
  const known = new Set([...source('contract.ts').matchAll(/^(GET|POST|PATCH|DELETE|PUT)\s+(\/\S+)/gm)].map(([, method, path]) => `${method} ${shape(path)}`));
  assert.ok(known.size > 50);
  let calls = 0;
  for (const file of readdirSync(new URL('../src/platform/', import.meta.url)).filter((name) => name.endsWith('.ts'))) {
    for (const [, method, , path] of source(file).matchAll(/\bapi(?:<[^(]*>)?\('(GET|POST|PATCH|DELETE|PUT)', (['`])(\/.*?)\2/g)) {
      // Une route composée d'une variable (« /changes » ou rien, l'action choisie) est vérifiée à l'usage.
      if (shape(path).includes('${')) continue;
      calls++;
      assert.ok(known.has(`${method} ${shape(path)}`), `${file} : ${method} ${path}`);
    }
  }
  assert.ok(calls > 40, `${calls} appels trouvés`);
});
