// Projets, activité, administration du serveur : un rôle admis, un rôle refusé, quelqu'un d'une autre entreprise.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GIB, type ActivityEntry, type CreatedInvitation, type InstanceCompany, type InstanceUser, type Me, type ProjectMember, type ProjectSummary } from '../../src/platform/contract.ts';
import { csvCell } from '../src/activity.ts';
import { openDatabase } from '../src/db.ts';
import { sweep } from '../src/sweeper.ts';
import { companyOf, detail, newProject, PASSWORD, personalOf, sameAsUnknown, testConfig, testServer, tokenOf, unknownId, type Person, type TestServer } from './helpers.ts';

/** Dupont : alice propriétaire, marie membre et administratrice de « Tour A », gaston invité de l'extérieur ; Martin : bob. */
async function site(server: TestServer) {
  const alice = await server.person('Alice', 'Dupont'), bob = await server.person('Bob', 'Martin'), gaston = await server.person('Gaston');
  const dupont = companyOf(alice), martin = companyOf(bob);
  const marie = await server.member(alice, dupont, 'Marie', 'member');
  const project = await newProject(marie, dupont, 'Tour A');
  await marie.ok('POST', `/projects/${project.id}/members`, { email: gaston.email, role: 'guest', company: 'Durand' });
  return { alice, bob, gaston, marie, dupont, martin, project };
}
const list = (person: Person) => person.ok<ProjectSummary[]>('GET', '/projects');
const members = (person: Person, project: string) => person.ok<ProjectMember[]>('GET', `/projects/${project}/members`);

test('créer, lire, changer, supprimer un projet', async () => {
  const server = await testServer();
  const { alice, bob, gaston, marie, dupont, project } = await site(server);
  assert.deepEqual([project.name, project.companyName, project.role, project.files, project.bytes, project.modulesOff], ['Tour A', 'Dupont', 'admin', 0, 0, []]);
  assert.deepEqual((await list(gaston)).map((item) => [item.name, item.role]), [['Tour A', 'guest']]);
  assert.deepEqual(await list(bob), []);

  await sameAsUnknown(bob, 'POST', (id) => `/companies/${id}/projects`, dupont, { name: 'x' });
  // Un invité d'un projet n'est pas de l'entreprise.
  await sameAsUnknown(gaston, 'POST', (id) => `/companies/${id}/projects`, dupont, { name: 'x' });
  await alice.ok('PATCH', `/companies/${dupont}`, { memberProjects: false });
  await marie.refused('forbidden', 'POST', `/companies/${dupont}/projects`, { name: 'x' });
  await marie.refused('forbidden', 'POST', '/chantier/push', { table: 'projects', id: unknownId(), op: 'insert', fields: { organisation_id: dupont, name: 'x' } });
  await newProject(alice, dupont, 'Halle');

  const changed = await marie.ok<ProjectSummary>('PATCH', `/projects/${project.id}`, { name: 'Tour B', modulesOff: ['conflits'] });
  assert.deepEqual([changed.name, changed.modulesOff], ['Tour B', ['conflits']]);
  // Les limites d'un projet se règlent dans l'entreprise.
  await marie.refused('forbidden', 'PATCH', `/projects/${project.id}`, { tokenLimit: 5 });
  await alice.ok('PATCH', `/projects/${project.id}`, { tokenLimit: 5, storageLimit: GIB });
  await marie.ok('PATCH', `/projects/${project.id}`, { name: 'Tour A' });
  await gaston.refused('forbidden', 'PATCH', `/projects/${project.id}`, { name: 'x' });
  await gaston.refused('forbidden', 'DELETE', `/projects/${project.id}`);
  await sameAsUnknown(bob, 'PATCH', (id) => `/projects/${id}`, project.id, { name: 'x' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/projects/${id}`, project.id);

  await marie.ok('DELETE', `/projects/${project.id}`);
  assert.deepEqual((await list(alice)).map((item) => item.name), ['Halle']);
  await sameAsUnknown(alice, 'PATCH', (id) => `/projects/${id}`, project.id, { name: 'x' });
  // Le suivi de chantier doit apprendre qu'il est supprimé.
  const rows = await marie.ok<{ id: string; deleted_at: string | null }[]>('GET', '/chantier/projects');
  assert.ok(rows.find((row) => row.id === project.id)!.deleted_at);
  assert.equal((await detail(alice, dupont)).projects, 1);
});

test('les personnes d’un projet, et d’où vient leur accès', async () => {
  const server = await testServer();
  const { alice, bob, gaston, marie, dupont, project } = await site(server);
  const path = `/projects/${project.id}/members`;
  const pending = await marie.ok<ProjectMember>('POST', path, { email: 'Futur@Exemple.fr', role: 'editor' });
  assert.deepEqual([pending.email, pending.pending, pending.displayName, pending.via], ['futur@exemple.fr', true, null, 'direct']);
  assert.deepEqual((await members(marie, project.id)).map((item) => [item.email, item.role, item.via, item.company, item.pending]), [
    ['alice@exemple.fr', 'admin', 'company', 'Dupont', false], ['futur@exemple.fr', 'editor', 'direct', '', true],
    ['gaston@exemple.fr', 'guest', 'direct', 'Durand', true], ['marie@exemple.fr', 'admin', 'direct', '', false]]);
  // Un invité ne voit que lui. Il vient d'ailleurs : son nom apparaît une fois qu'il est entré.
  assert.deepEqual((await members(gaston, project.id)).map((item) => item.email), [gaston.email]);
  assert.deepEqual((await members(marie, project.id)).filter((item) => item.email === gaston.email).map((item) => [item.displayName, item.pending]), [['Gaston', false]]);

  await marie.refused('conflict', 'POST', path, { email: gaston.email, role: 'editor' });
  await marie.refused('invalid', 'POST', path, { email: 'x@exemple.fr', role: 'owner' });
  await gaston.refused('forbidden', 'POST', path, { email: 'x@exemple.fr', role: 'guest' });
  await sameAsUnknown(bob, 'GET', (id) => `/projects/${id}/members`, project.id);
  await sameAsUnknown(bob, 'POST', (id) => `/projects/${id}/members`, project.id, { email: 'x@exemple.fr', role: 'guest' });

  const everyone = await members(marie, project.id);
  const idOf = (email: string) => everyone.find((item) => item.email === email)!.id;
  const promoted = await marie.ok<ProjectMember>('PATCH', `${path}/${idOf(gaston.email)}`, { role: 'editor', company: 'Durand & Cie' });
  assert.deepEqual([promoted.role, promoted.company], ['editor', 'Durand & Cie']);
  await marie.refused('forbidden', 'PATCH', `${path}/${idOf(marie.email)}`, { role: 'guest' });
  await marie.refused('conflict', 'DELETE', `${path}/${idOf(alice.email)}`);
  await gaston.refused('forbidden', 'PATCH', `${path}/${idOf('futur@exemple.fr')}`, { role: 'guest' });
  await gaston.refused('forbidden', 'DELETE', `${path}/${idOf('futur@exemple.fr')}`);
  await sameAsUnknown(bob, 'PATCH', (id) => `/projects/${id}/members/${idOf(gaston.email)}`, project.id, { role: 'guest' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/projects/${id}/members/${idOf(gaston.email)}`, project.id);
  // Une adhésion d'un autre projet, demandée par celui-ci.
  const other = await newProject(alice, dupont, 'Halle');
  await alice.ok('POST', `/projects/${other.id}/members`, { email: 'z@exemple.fr', role: 'guest' });
  const foreign = (await members(alice, other.id)).find((item) => item.email === 'z@exemple.fr')!.id;
  await sameAsUnknown(marie, 'DELETE', (id) => `${path}/${id}`, foreign);

  await marie.ok('DELETE', `${path}/${idOf(gaston.email)}`);
  assert.deepEqual(await list(gaston), []);
});

test('une entreprise suspendue : plus aucun projet, plus aucun réglage, et elle le dit', async () => {
  const server = await testServer();
  const { alice, gaston, marie, dupont, project } = await site(server);
  const admin = await server.admin();
  await alice.refused('forbidden', 'PATCH', `/instance/companies/${dupont}`, { suspended: false });
  assert.equal((await admin.ok<InstanceCompany>('PATCH', `/instance/companies/${dupont}`, { suspended: true })).suspended, true);
  for (const person of [alice, marie, gaston]) {
    assert.deepEqual(await list(person), []);
    await person.refused('not-found', 'GET', `/chantier/topics?projectId=${project.id}`);
  }
  assert.equal((await alice.ok<Me>('GET', '/me')).companies.find((company) => company.id === dupont)!.suspended, true);
  assert.equal((await detail(alice, dupont)).suspended, true);
  for (const [method, path, body] of [['PATCH', '', { name: 'x' }], ['GET', '/members'], ['GET', '/activity'], ['POST', '/projects', { name: 'x' }], ['DELETE', '', { password: PASSWORD }]] as const) {
    assert.match((await alice.refused('forbidden', method, `/companies/${dupont}${path}`, body)).error, /suspendue/);
  }
  await admin.ok('PATCH', `/instance/companies/${dupont}`, { suspended: false });
  assert.equal((await list(gaston)).length, 1);
});

test('un compte suspendu perd tout aussitôt', async () => {
  const server = await testServer();
  const { gaston, project } = await site(server);
  const admin = await server.admin();
  const kept = new Map(gaston.cookies);
  await admin.ok('POST', `/instance/users/${gaston.id}/suspend`);
  await gaston.refused('auth', 'GET', '/projects');
  await gaston.refused('auth', 'POST', '/auth/login', { email: gaston.email, password: 'pas le bon du tout' });
  assert.match((await gaston.refused('forbidden', 'POST', '/auth/login', { email: gaston.email, password: PASSWORD })).error, /suspendu/);
  // Même si une ligne de session survivait, la base ne lui donnerait plus rien.
  const database = openDatabase(testConfig(server.database), () => {});
  const seen = () => database.asUser(gaston.id, (db) => db.rows('select id from public.projects where id = $1', [project.id]));
  assert.deepEqual(await seen(), []);
  await admin.refused('conflict', 'POST', `/instance/users/${gaston.id}/reset-link`);
  await admin.ok('POST', `/instance/users/${gaston.id}/resume`);
  assert.equal((await seen()).length, 1);
  await database.close();
  // Et une session ouverte ne vaut rien tant que le compte est suspendu, même si seule la base a changé.
  const phone = server.browser();
  await phone.ok('POST', '/auth/login', { email: gaston.email, password: PASSWORD });
  await server.sql('update auth.users set suspended_at = now() where id = $1', [gaston.id]);
  await phone.refused('auth', 'GET', '/me');
  await server.sql('update auth.users set suspended_at = null where id = $1', [gaston.id]);
  gaston.cookies = kept;
  await gaston.refused('auth', 'GET', '/projects');
  await admin.refused('conflict', 'POST', `/instance/users/${admin.id}/suspend`);
});

test('l’administration du serveur : comptes et entreprises, pour lui seul', async () => {
  const server = await testServer();
  const { alice, bob, gaston, dupont } = await site(server);
  const admin = await server.admin();
  for (const [method, path] of [['GET', '/instance/users'], ['GET', '/instance/companies'], ['POST', `/instance/users/${bob.id}/suspend`], ['POST', `/instance/users/${bob.id}/resume`], ['POST', `/instance/users/${bob.id}/reject`], ['POST', `/instance/users/${bob.id}/reset-link`]] as const) {
    await alice.refused('forbidden', method, path);
  }
  const users = await admin.ok<InstanceUser[]>('GET', '/instance/users');
  assert.deepEqual(users.map((user) => [user.displayName, user.companyName, user.status, user.instanceAdmin]).sort(), [
    ['Admin', 'Hébergeur', 'active', true], ['Alice', 'Dupont', 'active', false], ['Bob', 'Martin', 'active', false], ['Gaston', null, 'active', false], ['Marie', 'Dupont', 'active', false]]);
  const companies = await admin.ok<InstanceCompany[]>('GET', '/instance/companies');
  assert.deepEqual(companies.map((company) => [company.name, company.members, company.projects]), [['Dupont', 2, 1], ['Hébergeur', 1, 0], ['Martin', 1, 0]]);

  // Le maximum abaissé vaut tout de suite, même sous la limite que l'entreprise avait choisie.
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { tokens: 400_000 } });
  const lowered = await admin.ok<InstanceCompany>('PATCH', `/instance/companies/${dupont}`, { tokensMax: 1000, storageMax: 10 * GIB });
  assert.deepEqual([lowered.tokensMax, lowered.tokens.limit, lowered.storageMax, lowered.storage.limit], [1000, 1000, 10 * GIB, 10 * GIB]);
  assert.equal((await detail(alice, dupont)).limits.tokens, 1000);
  await admin.refused('not-found', 'PATCH', `/instance/companies/${unknownId()}`, { suspended: true });
  await admin.refused('not-found', 'POST', `/instance/users/${unknownId()}/approve`, { waiting: [] });

  const { link } = await admin.ok<{ link: string }>('POST', `/instance/users/${gaston.id}/reset-link`);
  await server.browser().ok('POST', '/auth/reset', { token: tokenOf(link), password: 'un nouveau mot de passe' });
  await gaston.refused('auth', 'GET', '/me');
  await gaston.ok('POST', '/auth/login', { email: gaston.email, password: 'un nouveau mot de passe' });

  await server.browser().ok('POST', '/auth/register', { displayName: 'Indésirable', email: 'indesirable@exemple.fr', password: PASSWORD });
  const pending = (await admin.ok<InstanceUser[]>('GET', '/instance/users'))[0]!;
  await admin.refused('conflict', 'POST', `/instance/users/${pending.id}/reset-link`);
  await admin.refused('conflict', 'POST', `/instance/users/${gaston.id}/reject`);
  await admin.ok('POST', `/instance/users/${pending.id}/reject`);
  await admin.refused('not-found', 'POST', `/instance/users/${pending.id}/approve`, { waiting: [] });
  const [left] = await server.sql<{ n: number }>('select count(*)::int as n from public.organisations o where not exists (select 1 from public.organisation_members m where m.organisation_id = o.id)');
  assert.equal(left!.n, 0);
});

test('l’activité : écrite par le serveur, lue par les administrateurs', async () => {
  const server = await testServer();
  const { alice, bob, gaston, marie, dupont, project } = await site(server);
  const path = `/companies/${dupont}/activity`;
  await marie.ok('PATCH', `/projects/${project.id}`, { name: 'Tour B' });
  // Par le suivi de chantier aussi : ce chemin n'évite pas l'activité.
  await marie.ok('POST', '/chantier/push', { table: 'memberships', id: unknownId(), op: 'insert', fields: { project_id: project.id, email: 'autre@exemple.fr', role: 'guest', company: '' } });
  await alice.ok('PATCH', `/companies/${dupont}`, { aiEnabled: true, limits: { tokens: 10 } });
  const entries = await alice.ok<ActivityEntry[]>('GET', path);
  const said = entries.map((entry) => [entry.actor, entry.action, entry.projectName, entry.subject]);
  assert.deepEqual(said, [
    ['Alice', 'company.update', null, 'Dupont'], ['Alice', 'limit.update', null, 'Dupont'],
    ['Marie', 'project.member', 'Tour B', 'autre@exemple.fr'], ['Marie', 'project.update', 'Tour B', 'Tour B'],
    ['Marie', 'project.member', 'Tour A', 'gaston@exemple.fr'], ['Marie', 'project.create', 'Tour A', 'Tour A'],
    ['Marie', 'sign-in', null, 'marie@exemple.fr'], ['Marie', 'member.join', null, 'marie@exemple.fr'], ['Alice', 'member.invite', null, 'marie@exemple.fr'],
    ['Alice', 'sign-in', null, 'alice@exemple.fr'], ['Alice', 'company.create', null, 'Dupont'],
  ].sort((a, b) => said.findIndex((item) => String(item) === String(a)) - said.findIndex((item) => String(item) === String(b))));
  assert.deepEqual([entries[0]!.details, entries.find((entry) => entry.action === 'member.join')!.details], [entries[0]!.action === 'company.update' ? { fields: 'ai_enabled' } : { tokens: 10 }, { role: 'member' }]);

  // Page après page, sans trou ni doublon.
  const pages: ActivityEntry[] = [];
  for (let page: ActivityEntry[] = []; ; pages.push(...page)) {
    page = await alice.ok<ActivityEntry[]>('GET', `${path}?limit=3${pages.length ? `&before=${pages.at(-1)!.id}` : ''}`);
    if (page.length === 0) break;
  }
  assert.deepEqual(pages, entries);
  assert.equal((await alice.ok<ActivityEntry[]>('GET', `${path}?projectId=${project.id}&userId=${marie.id}&action=project.create`)).length, 1);
  await alice.refused('invalid', 'GET', `${path}?action=inconnue`);
  await alice.refused('invalid', 'GET', `${path}?limit=100000`);

  for (const suffix of ['', '.csv']) {
    await marie.refused('forbidden', 'GET', path + suffix);
    await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}/activity${suffix}`, dupont);
    await sameAsUnknown(gaston, 'GET', (id) => `/companies/${id}/activity${suffix}`, dupont);
  }
  // Un espace personnel : lu par sa seule personne.
  await newProject(gaston, personalOf(gaston), 'Maison');
  assert.deepEqual((await gaston.ok<ActivityEntry[]>('GET', `/companies/${personalOf(gaston)}/activity`)).map((entry) => entry.action), ['project.create']);

  // Une ligne écrite ne change plus, même pour la connexion propriétaire.
  await assert.rejects(server.sql(`update public.activity set subject = 'autre'`), /ne se modifie pas/);
  await assert.rejects(server.sql(`update public.activity set actor_name = 'autre'`), /ne se modifie pas/);
});

test('l’export CSV s’ouvre dans un tableur sans rien calculer', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont');
  await newProject(alice, companyOf(alice), '=1+1;"x"');
  const answer = await alice.send<string>('GET', `/companies/${companyOf(alice)}/activity.csv`);
  assert.match(answer.headers.get('content-type')!, /^text\/csv/);
  assert.match(answer.headers.get('content-disposition')!, /^attachment; filename="activite-\d{4}-\d\d-\d\d\.csv"$/);
  assert.ok(answer.body.includes(`;Alice;Projet créé;"'=1+1;""x""";"'=1+1;""x""";`), answer.body);
  assert.deepEqual(['a', '-2', '@x', 'a\nb'].map(csvCell), ['a', `'-2`, `'@x`, '"a\nb"']);
});

test('le ménage retire ce qui est périmé, et rien d’autre', async () => {
  const server = await testServer();
  const { alice, dupont } = await site(server);
  await server.browser().ok('POST', '/auth/register', { displayName: 'Vieux', email: 'vieux@exemple.fr', password: PASSWORD });
  await alice.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: 'x@exemple.fr', role: 'member' });
  const before = await server.sql<{ n: number }>('select count(*)::int as n from public.activity');
  await server.sql(`insert into public.activity (organisation_id, action, at) values ($1, 'sign-in', now() - interval '13 months')`, [dupont]);
  await server.sql(`update auth.users set created_at = now() - interval '31 days'`);
  await server.sql('update public.invitations set expires_at = now()');
  await server.sql(`update auth.sessions set expires_at = now() where user_id <> $1`, [alice.id]);
  await server.sql(`insert into auth.attempts (key, at) values ('x', now() - interval '2 hours')`);
  const database = openDatabase(testConfig(server.database), () => {});
  await sweep(database, () => {});
  await database.close();
  const count = async (sql: string) => (await server.sql<{ n: number }>(`select count(*)::int as n from ${sql}`))[0]!.n;
  assert.deepEqual([await count('auth.sessions'), await count('public.invitations'), await count(`auth.attempts where key = 'x'`), await count(`auth.users where email = 'vieux@exemple.fr'`), await count('auth.users')], [1, 0, 0, 0, 5]);
  assert.equal(await count('public.activity'), before[0]!.n);
  assert.equal((await alice.send('GET', '/me')).status, 200);
});
