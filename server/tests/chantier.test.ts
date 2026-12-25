// Le suivi de chantier par l'API : les mêmes lignes et les mêmes refus qu'avec Supabase.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiError } from '../../src/platform/contract.ts';
import { companyOf, newProject, restrict, sameAsUnknown, testServer, unknownId, type Person, type TestServer } from './helpers.ts';

type Row = Record<string, unknown> & { id: string };
const push = (person: Person, table: string, op: string, id: string, fields: object = {}) => person.send<ApiError>('POST', '/chantier/push', { table, op, id, fields });
const pushed = async (person: Person, table: string, op: string, id: string, fields: object = {}) => {
  const answer = await push(person, table, op, id, fields);
  assert.deepEqual([answer.status, answer.body], [200, { ok: true }]);
};
const pull = (person: Person, table: string, query = '') => person.ok<Row[]>('GET', `/chantier/${table}${query}`);

async function site(server: TestServer) {
  const alice = await server.person('Alice', 'Dupont'), bob = await server.person('Bob', 'Martin'), gaston = await server.person('Gaston');
  const project = await newProject(alice, companyOf(alice), 'Tour A');
  await alice.ok('POST', `/projects/${project.id}/members`, { email: gaston.email, role: 'guest', company: 'Durand' });
  return { alice, bob, gaston, project: project.id };
}

test('une ligne revient comme elle est partie', async () => {
  const server = await testServer();
  const { alice, project } = await site(server);
  const id = unknownId();
  const extra = { elements: ['2O2Fr$t4X7Zf8NOew3FLOH'], pin: { x: 0.1, y: -2.5e-7, z: 3 }, vide: [], rien: null, texte: 'é « ’ » \\ " 𝄞', oui: true };
  const topic = {
    project_id: project, number: 7, type: 'Défaut', status: 'Ouverte', title: 'Joint à reprendre', priority: null, labels: ['Gros œuvre', 'a,b', '{c}', '"d"', ''], stage: null, assigned_to: 'Durand', due_date: '2026-02-28',
    description: 'Ligne 1\nLigne 2', creation_date: '2025-06-01T10:11:12.345678+02:00', creation_author: 'Alice', modified_author: null, extra, deleted_at: null,
    // Posées par la base, quoi qu'envoie l'appareil.
    created_by: unknownId(), created_at: '2001-01-01T00:00:00Z', updated_at: '2001-01-01T00:00:00Z',
  };
  await pushed(alice, 'topics', 'insert', id, topic);
  const [row] = await pull(alice, 'topics', `?projectId=${project}`);
  const { created_by, created_at, updated_at, creation_date, ...rest } = row!;
  const { created_by: _by, created_at: _at, updated_at: _up, creation_date: _date, ...sent } = topic;
  assert.deepEqual(rest, { id, ...sent });
  assert.equal(creation_date, '2025-06-01T08:11:12.345678+00:00');
  assert.equal(created_by, alice.id);
  assert.ok(Date.parse(created_at as string) > Date.now() - 60_000 && updated_at === created_at);

  await pushed(alice, 'topics', 'update', id, { labels: [], due_date: null, extra: {}, priority: 'Haute' });
  const [after] = await pull(alice, 'topics', `?projectId=${project}`);
  assert.deepEqual([after!.labels, after!.due_date, after!.extra, after!.priority, after!.title], [[], null, {}, 'Haute', 'Joint à reprendre']);
  const events = await pull(alice, 'events', `?projectId=${project}`);
  assert.deepEqual(events.map((event) => [event.action, event.fields, event.actor_name]), [['insert', null, 'Alice'], ['update', ['due_date', 'extra', 'labels', 'priority'], 'Alice']]);

  // `bigint` en nombre, et les colonnes exactes de chaque table.
  const sha256 = 'a'.repeat(64);
  await pushed(alice, 'photos', 'insert', unknownId(), { project_id: project, topic_id: id, viewpoint_id: null, filename: 'joint.jpg', path: `${project}/${id}/${sha256}.jpg`, mime: 'image/jpeg', size: 10485760, sha256, deleted_at: null });
  assert.equal((await pull(alice, 'photos', `?projectId=${project}`))[0]!.size, 10485760);
  assert.deepEqual(Object.keys((await pull(alice, 'projects'))[0]!), ['id', 'organisation_id', 'name', 'lists', 'created_at', 'updated_at', 'deleted_at']);
  assert.deepEqual(Object.keys((await pull(alice, 'organisations'))[0]!), ['id', 'name', 'created_by', 'created_at', 'updated_at']);
  assert.deepEqual(Object.keys((await pull(alice, 'profiles'))[0]!), ['id', 'display_name', 'company', 'created_at', 'updated_at']);
});

test('le même envoi deux fois ne fait qu’une ligne ; un projet créé hors ligne arrive avec son administrateur', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont');
  const id = unknownId(), comment = unknownId(), topic = unknownId();
  const project = { organisation_id: companyOf(alice), name: 'Hors ligne', lists: { statuses: ['Ouverte'] }, deleted_at: null };
  for (let i = 0; i < 2; i++) await pushed(alice, 'projects', 'insert', id, project);
  assert.deepEqual((await pull(alice, 'memberships', `?projectId=${id}`)).map((row) => [row.email, row.role]), [[alice.email, 'admin']]);
  assert.deepEqual((await pull(alice, 'projects', `?projectId=${id}`))[0]!.lists, { statuses: ['Ouverte'] });
  await pushed(alice, 'topics', 'insert', topic, { project_id: id, title: 'x' });
  for (let i = 0; i < 2; i++) await pushed(alice, 'comments', 'insert', comment, { project_id: id, topic_id: topic, author: 'Alice', text: 'Vu', viewpoint_id: null });
  assert.equal((await pull(alice, 'comments', `?projectId=${id}`)).length, 1);
  // Retirer deux fois un membre : la seconde n'a plus rien à faire.
  const member = unknownId();
  await pushed(alice, 'memberships', 'insert', member, { project_id: id, email: 'x@exemple.fr', role: 'guest', company: '' });
  for (let i = 0; i < 2; i++) await pushed(alice, 'memberships', 'delete', member);
});

test('par pages de 1000, depuis une date à la microseconde', async () => {
  const server = await testServer();
  const { alice, project } = await site(server);
  await server.sql(`insert into public.topics (id, project_id, title, number) select gen_random_uuid(), $1, 'n' || g, g from generate_series(1, 1205) g`, [project]);
  const first = await pull(alice, 'topics', `?projectId=${project}`), second = await pull(alice, 'topics', `?projectId=${project}&offset=1000`);
  assert.deepEqual([first.length, second.length, new Set([...first, ...second].map((row) => row.id)).size], [1000, 205, 1205]);
  const id = unknownId();
  await pushed(alice, 'topics', 'insert', id, { project_id: project, title: 'nouveau' });
  const last = (await pull(alice, 'topics', `?projectId=${project}&offset=1205`))[0]!;
  // La date rendue est celle de la base, sans arrondi à la milliseconde (les zéros de la fin ne sont pas écrits).
  assert.deepEqual(await server.sql('select 1 as same from public.topics where id = $1 and updated_at = $2::timestamptz', [id, last.updated_at]), [{ same: 1 }]);
  assert.deepEqual((await pull(alice, 'topics', `?projectId=${project}&since=${encodeURIComponent(last.updated_at as string)}`)).map((row) => row.id), [id]);
  await alice.refused('invalid', 'GET', '/chantier/topics?since=hier');
  await alice.refused('invalid', 'GET', '/chantier/topics?offset=-1');
});

test('un invité : ce qui lui est attribué, et le statut seulement', async () => {
  const server = await testServer();
  const { alice, gaston, project } = await site(server);
  const mine = unknownId(), hidden = unknownId();
  await pushed(alice, 'topics', 'insert', mine, { project_id: project, title: 'Pour Durand', status: 'Ouverte', assigned_to: 'durand' });
  await pushed(alice, 'topics', 'insert', hidden, { project_id: project, title: 'Pour personne', status: 'Ouverte' });
  assert.deepEqual((await pull(gaston, 'topics', `?projectId=${project}`)).map((row) => row.title), ['Pour Durand']);
  // Écrire « Durand » ou « Dupont » dans son propre profil n'ouvre rien : seule l'adhésion compte.
  await pushed(gaston, 'profiles', 'update', gaston.id, { company: 'Dupont' });
  assert.equal((await pull(gaston, 'topics')).length, 1);
  await pushed(gaston, 'topics', 'update', mine, { status: 'Résolue', modified_author: 'Gaston' });
  const refused = await push(gaston, 'topics', 'update', mine, { title: 'x' });
  assert.deepEqual([refused.status, refused.body], [403, { error: 'Un invité ne peut changer que le statut d’une observation.', code: 'forbidden' }]);
  assert.equal((await push(gaston, 'topics', 'update', hidden, { status: 'x' })).status, 404);
  assert.equal((await push(gaston, 'topics', 'insert', unknownId(), { project_id: project, title: 'x' })).status, 403);
  await pushed(gaston, 'comments', 'insert', unknownId(), { project_id: project, topic_id: mine, author: 'Gaston', text: 'Repris' });
  assert.equal((await push(gaston, 'comments', 'insert', unknownId(), { project_id: project, topic_id: hidden, text: 'x' })).status, 403);
  assert.equal((await push(gaston, 'projects', 'update', project, { name: 'x' })).status, 403);
});

test('seulement les tables et les colonnes permises, et aucun nom venu de la requête dans le SQL', async () => {
  const server = await testServer();
  const { alice, project } = await site(server);
  const id = unknownId();
  await pushed(alice, 'topics', 'insert', id, { project_id: project, title: 'x' });
  for (const table of ['users', 'activity', 'organisation_members', 'topics"; drop table public.topics; --', '__proto__', 'constructor', '']) {
    assert.equal((await push(alice, table, 'insert', unknownId())).status, 404, table);
  }
  assert.equal((await alice.send('GET', '/chantier/activity')).status, 404);
  const injected = await push(alice, 'topics', 'update', id, { 'title" = \'x\' where true; --': 1 });
  assert.deepEqual([injected.status, injected.body.error], [403, 'Un des champs ne peut pas être écrit.']);
  for (const [table, op, target, fields] of [
    ['topics', 'update', id, { number: 9 }], ['topics', 'update', id, { project_id: unknownId() }], ['topics', 'update', id, { created_by: null }], ['topics', 'delete', id, {}],
    ['comments', 'update', unknownId(), { text: 'x' }], ['events', 'insert', unknownId(), { project_id: project }], ['profiles', 'insert', unknownId(), { display_name: 'x' }],
    ['projects', 'insert', unknownId(), { organisation_id: companyOf(alice), name: 'x', token_limit: 1 }], ['projects', 'update', project, { modules_off: [] }],
    // Une observation inconnue, ou d'un autre projet : la règle d'accès refuse avant la clé étrangère.
    ['viewpoints', 'insert', unknownId(), { project_id: project, topic_id: unknownId(), data: {} }],
    ['organisations', 'insert', unknownId(), { name: 'x', kind: 'personal' }], ['organisations', 'update', companyOf(alice), { tokens_max: 1 }],
  ] as const) assert.equal((await push(alice, table, op, target, fields)).status, 403, `${table} ${op} ${JSON.stringify(fields)}`);
  for (const [table, op, target, fields] of [
    ['topics', 'update', id, {}], ['topics', 'update', id, { title: 'x'.repeat(501) }], ['topics', 'update', id, { due_date: 'demain' }], ['topics', 'update', id, { extra: [] }], ['topics', 'update', id, { status: null }],
    ['topics', 'insert', 'pas-un-uuid', { project_id: project }], ['topics', 'efface', id, {}], ['memberships', 'insert', unknownId(), { project_id: project, email: 'X', role: 'admin' }],
  ] as const) assert.equal((await push(alice, table, op, target, fields)).status, 400, `${table} ${op} ${JSON.stringify(fields)}`);
  assert.equal((await pull(alice, 'topics')).length, 1);
});

test('une autre entreprise : rien à lire, rien à écrire, et la même réponse que pour un identifiant inventé', async () => {
  const server = await testServer();
  const { alice, bob, project } = await site(server);
  const topic = unknownId();
  await pushed(alice, 'topics', 'insert', topic, { project_id: project, title: 'Secret' });
  for (const table of ['projects', 'topics', 'comments', 'viewpoints', 'photos', 'plans', 'memberships', 'events']) assert.deepEqual(await pull(bob, table), []);
  await sameAsUnknown(bob, 'GET', (id) => `/chantier/topics?projectId=${id}`, project);
  const same = async (table: string, op: string, make: (id: string) => [string, object], theirs: string) => {
    const [real, invented] = await Promise.all([theirs, unknownId()].map((id) => push(bob, table, op, ...make(id))));
    assert.ok(real!.status === 403 || real!.status === 404 || real!.status === 200, `${table} ${op} ${real!.status}`);
    assert.deepEqual([real!.status, real!.body], [invented!.status, invented!.body], `${table} ${op}`);
  };
  await same('topics', 'insert', (id) => [unknownId(), { project_id: id, title: 'x' }], project);
  await same('topics', 'update', (id) => [id, { title: 'x' }], topic);
  await same('projects', 'update', (id) => [id, { name: 'x' }], project);
  await same('memberships', 'insert', (id) => [unknownId(), { project_id: id, email: bob.email, role: 'admin' }], project);
  await same('projects', 'insert', (id) => [unknownId(), { organisation_id: id, name: 'x' }], companyOf(alice));
  await same('organisations', 'update', (id) => [id, { name: 'x' }], companyOf(alice));
  const [member] = await server.sql<{ id: string }>('select id from public.memberships where project_id = $1 limit 1', [project]);
  await same('memberships', 'delete', (id) => [id, {}], member!.id);
  assert.deepEqual((await pull(alice, 'topics')).map((row) => row.title), ['Secret']);
  assert.equal((await pull(alice, 'memberships', `?projectId=${project}`)).length, 2);
});

test('module Chantier fermé : le serveur le refuse, par l’entreprise comme par le projet', async () => {
  const server = await testServer();
  const { alice, project } = await site(server);
  const id = unknownId();
  await pushed(alice, 'topics', 'insert', id, { project_id: project, title: 'x' });
  for (const [path, off] of [[`/companies/${companyOf(alice)}`, ['chantier']], [`/projects/${project}`, ['chantier']]] as const) {
    await alice.ok('PATCH', path, { modulesOff: off });
    await alice.refused('module-off', 'GET', `/chantier/topics?projectId=${project}`);
    assert.deepEqual(await pull(alice, 'topics'), []);
    assert.equal((await push(alice, 'topics', 'update', id, { title: 'y' })).body.code, 'module-off');
    assert.equal((await push(alice, 'topics', 'insert', unknownId(), { project_id: project, title: 'y' })).body.code, 'module-off');
    // Le projet et ses membres ne sont pas du suivi de chantier : ils restent lisibles.
    assert.equal((await pull(alice, 'projects')).length, 1);
    await alice.ok('PATCH', path, { modulesOff: [] });
  }
  assert.equal((await pull(alice, 'topics')).length, 1);
});

test('module Chantier fermé par le profil : pour cette personne seulement, et seulement dans cette entreprise', async () => {
  const server = await testServer();
  const { alice, bob, project } = await site(server);
  const dupont = companyOf(alice), marie = await server.member(alice, dupont, 'Marie', 'member');
  const theirs = (await newProject(bob, companyOf(bob), 'Pont')).id, own = (await newProject(marie, marie.me.companies.find((company) => company.kind === 'personal')!.id, 'Maison')).id;
  await alice.ok('POST', `/projects/${project}/members`, { email: marie.email, role: 'editor' });
  await bob.ok('POST', `/projects/${theirs}/members`, { email: marie.email, role: 'editor' });
  const id = unknownId();
  await pushed(marie, 'topics', 'insert', id, { project_id: project, title: 'x' });
  await restrict(alice, dupont, marie, 'chantier');

  assert.match((await marie.refused('module-off', 'GET', `/chantier/topics?projectId=${project}`)).error, /Votre profil/);
  for (const [table, op, at, fields] of [['topics', 'update', id, { title: 'y' }], ['topics', 'insert', unknownId(), { project_id: project, title: 'y' }], ['comments', 'insert', unknownId(), { project_id: project, topic_id: id, text: 'y' }]] as const) {
    assert.equal((await push(marie, table, op, at, fields)).body.code, 'module-off', `${table} ${op}`);
  }
  assert.equal((await pull(alice, `topics`, `?projectId=${project}`)).length, 1);
  // Le profil de Dupont ne dit rien des projets d'une autre entreprise, ni des siens.
  for (const other of [theirs, own]) await pushed(marie, 'topics', 'insert', unknownId(), { project_id: other, title: 'z' });
  assert.deepEqual((await pull(marie, 'topics')).map((row) => row.project_id).sort(), [theirs, own].sort());
  // Une administratrice que son profil ferme n'a pas l'outil non plus.
  await restrict(alice, dupont, alice, 'chantier', 'planning');
  await alice.refused('module-off', 'GET', `/chantier/topics?projectId=${project}`);
});
