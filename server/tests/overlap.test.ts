// Deux demandes au même moment (voir `overlap` dans helpers.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCompany } from '../src/accounts.ts';
import { openDatabase, type Db } from '../src/db.ts';
import { issueToken, useToken } from '../src/tokens.ts';
import { atEnd, companyOf, overlap, testConfig, testServer, type Transaction } from './helpers.ts';

test('deux propriétaires se retirent l’un l’autre : le second attend, puis est refusé', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice);
  const marie = await server.member(alice, dupont, 'Marie', 'owner');
  const database = openDatabase(testConfig(server.database), () => {});
  atEnd(() => database.close());
  const demote = (id: string) => (db: Db) => db.run(`update public.organisation_members set role = 'member' where organisation_id = $1 and user_id = $2`, [dupont, id]);
  const result = await overlap(server, [(work) => database.asUser(alice.id, work), demote(marie.id)], [(work) => database.asUser(marie.id, work), demote(alice.id)]);
  assert.equal(result.status, 'rejected');
  assert.match(String((result as PromiseRejectedResult).reason), /garde toujours un propriétaire/);
});

test('deux entreprises créées ensemble par la même personne : la seconde est refusée', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const database = openDatabase(testConfig(server.database), () => {});
  atEnd(() => database.close());
  const asAlice: Transaction = (work) => database.asUser(alice.id, work);
  const result = await overlap(server, [asAlice, (db) => createCompany(db, 'Un', 'autre')], [asAlice, (db) => createCompany(db, 'Deux', 'autre')]);
  assert.equal(result.status, 'rejected');
  assert.match(String((result as PromiseRejectedResult).reason), /déjà une entreprise/);
});

test('un lien ouvert deux fois ensemble ne sert qu’une fois', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const database = openDatabase(testConfig(server.database), () => {});
  atEnd(() => database.close());
  const token = await database.system((db) => issueToken(db, 'reset', 1, alice.id));
  const use = (db: Db) => useToken(db, 'reset', token);
  const system: Transaction = (work) => database.system(work);
  const result = await overlap(server, [system, use], [system, use]);
  assert.equal(result.status, 'rejected');
  assert.match(String((result as PromiseRejectedResult).reason), /plus valable/);
});
