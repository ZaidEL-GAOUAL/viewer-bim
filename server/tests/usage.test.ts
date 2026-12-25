// Ce que chacun voit de la consommation : l'administrateur toute l'entreprise, un membre la sienne, l'hébergeur les totaux.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_LIMITS, GIB, PERSONAL_LIMITS, type InstanceCompany, type Meter, type UsageReport } from '../../src/platform/contract.ts';
import { companyOf, newProject, personalOf, storageEnv, testServer, upload, type Person } from './helpers.ts';

const usage = (person: Person, company: string, month = '') => person.ok<UsageReport>('GET', `/companies/${company}/usage${month ? `?month=${month}` : ''}`);
const short = (rows: { name: string; tokens: number; calls: number; storage: number }[]) => rows.map((row) => [row.name, row.tokens, row.calls, row.storage]);

test('le rapport d’une entreprise, et la part de chacun', async () => {
  const server = await testServer({ env: storageEnv() });
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice);
  const marie = await server.member(alice, dupont, 'Marie', 'member'), paul = await server.member(alice, dupont, 'Paul', 'member');
  const ingrid = await server.person('Ingrid');
  const [tower, bridge] = [(await newProject(alice, dupont, 'Tour A')).id, (await newProject(alice, dupont, 'Pont')).id];
  for (const person of [marie, ingrid]) await alice.ok('POST', `/projects/${tower}/members`, { email: person.email, role: 'editor' });
  await upload(alice, tower, 'a.pdf', 'a'.repeat(10));
  const file = await upload(marie, tower, 'b.pdf', 'b'.repeat(20));
  await upload(ingrid, tower, 'c.pdf', 'c'.repeat(30));
  await upload(marie, (await newProject(marie, personalOf(marie), 'Essais')).id, 'd.pdf', 'd'.repeat(40));
  await marie.ok('DELETE', `/files/${file.id}`);
  const call = (person: Person, project: string | null, tokens: number, at = 'now()', estimated = false) => server.sql(
    `insert into public.ai_calls (organisation_id, project_id, user_id, provider, model, input, output, estimated, pending, at) values ($1, $2, $3, 'p', 'm', $4 - 1, 1, $5, false, ${at})`, [dupont, project, person.id, tokens, estimated]);
  await call(alice, tower, 100);
  await call(marie, bridge, 50, 'now()', true);
  await call(marie, null, 7);
  await call(alice, tower, 1000, `date_trunc('month', now(), 'UTC') - interval '1 second'`);
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { tokenLimit: 500, storageLimit: GIB });
  await alice.ok('PATCH', `/projects/${tower}`, { tokenLimit: 300 });

  const report = await usage(alice, dupont);
  assert.equal(report.month, new Date().toISOString().slice(0, 7));
  assert.deepEqual(report.tokens, { used: 157, limit: DEFAULT_LIMITS.tokens, input: 154, output: 3, calls: 3, estimated: 50 });
  assert.deepEqual(report.storage, { used: 60, limit: DEFAULT_LIMITS.storage, trash: 20 });
  assert.deepEqual(short(report.byUser).sort(), [['Alice', 100, 1, 10], ['Marie', 57, 2, 20], ['Paul', 0, 0, 0], ['Personnes hors de l’entreprise', 0, 0, 30]]);
  const her = report.byUser.find((row) => row.userId === marie.id)!;
  assert.deepEqual([her.tokenLimit, her.storageLimit], [500, GIB]);
  assert.deepEqual(short(report.byProject), [['Pont', 50, 1, 0], ['Tour A', 100, 1, 60], ['Sans projet', 7, 1, 0]]);
  assert.equal(report.byProject.find((row) => row.projectId === tower)!.tokenLimit, 300);
  assert.deepEqual(report.byDay, [{ day: new Date().toISOString().slice(0, 10), tokens: 157, calls: 3 }]);

  // Le mois d'avant : ses jetons, et l'espace d'aujourd'hui.
  const start = new Date();
  const before = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 0)).toISOString();
  const last = await usage(alice, dupont, before.slice(0, 7));
  assert.deepEqual([last.tokens.used, last.byDay, last.storage.used], [1000, [{ day: before.slice(0, 10), tokens: 1000, calls: 1 }], 60]);
  for (const month of ['2026-13', '12-2026', '2026']) await alice.refused('invalid', 'GET', `/companies/${dupont}/usage?month=${month}`);

  // Un membre simple : la sienne, avec sa limite, sans un nom de collègue ni un projet qu'il ne voit pas.
  const mine = await usage(marie, dupont);
  assert.deepEqual([mine.tokens.used, mine.tokens.limit, mine.storage], [57, 500, { used: 20, limit: GIB, trash: 20 }]);
  assert.deepEqual(short(mine.byUser), [['Marie', 57, 2, 20]]);
  assert.deepEqual(short(mine.byProject), [['Tour A', 0, 0, 20], ['Autres projets', 50, 1, 0], ['Sans projet', 7, 1, 0]]);
  assert.ok(!/Alice|Paul|Pont|Ingrid/.test(JSON.stringify(mine)));
  assert.deepEqual(short((await usage(paul, dupont)).byUser), [['Paul', 0, 0, 0]]);
  await ingrid.refused('not-found', 'GET', `/companies/${dupont}/usage`);

  // Toutes entreprises confondues, espace personnel compris.
  assert.deepEqual(await marie.ok('GET', '/me/usage'), { tokens: { used: 57, limit: 500 }, storage: 60 });
  assert.deepEqual((await ingrid.ok<{ tokens: Meter }>('GET', '/me/usage')).tokens, { used: 0, limit: null });
  assert.equal((await usage(marie, personalOf(marie))).storage.limit, PERSONAL_LIMITS.storage);

  // L'hébergeur voit les totaux.
  const shown = (await (await server.admin()).ok<InstanceCompany[]>('GET', '/instance/companies')).find((company) => company.id === dupont)!;
  assert.deepEqual([shown.storage, shown.tokens], [{ used: 60, limit: DEFAULT_LIMITS.storage }, { used: 157, limit: DEFAULT_LIMITS.tokens }]);

  // Un compte et un projet supprimés : ce qui a été consommé reste compté.
  await alice.ok('DELETE', `/projects/${bridge}`);
  await marie.ok('DELETE', '/me', { password: 'correct cheval pile agrafe' });
  const after = await usage(alice, dupont);
  assert.deepEqual([after.tokens.used, after.storage.used], [157, 60]);
  assert.deepEqual(short(after.byUser).filter(([name]) => name === 'Comptes supprimés'), [['Comptes supprimés', 57, 2, 20]]);
  assert.deepEqual(short(after.byProject).map(([name, tokens]) => [name, tokens]), [['Tour A', 100], ['Projets supprimés', 50], ['Sans projet', 7]]);
});
