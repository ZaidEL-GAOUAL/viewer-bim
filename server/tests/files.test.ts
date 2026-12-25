// Les fichiers d'un projet, contre un vrai stockage S3 : envoyer, relire, versions, modifications, corbeille, droits, place.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GIB, type ActivityEntry, type DownloadLink, type ProjectFile, type ProjectFileDetail, type ProjectSummary, type UploadTicket, type UsageReport } from '../../src/platform/contract.ts';
import { openDatabase } from '../src/db.ts';
import { checkSpace } from '../src/space.ts';
import { attachment, openStorage, partsOf } from '../src/storage.ts';
import { emptyStorage, STORAGE_LOCK, sweep } from '../src/sweeper.ts';
import { atEnd, companyOf, newProject, overlap, PASSWORD, personalOf, putParts, restrict, sameAsUnknown, startUpload, storageEnv, testConfig, testServer, upload, withClient, type Person, type TestServer } from './helpers.ts';
import { storageGate } from './storage.ts';

const bytesOf = (text: string) => new TextEncoder().encode(text);
const quiet = () => {};

/** Dupont : Alice la dirige, Marie y travaille, Ingrid est invitée du projet. Karim est ailleurs. */
async function site(env: Record<string, string> = storageEnv()) {
  const server = await testServer({ env });
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice);
  const marie = await server.member(alice, dupont, 'Marie', 'member');
  const ingrid = await server.person('Ingrid'), karim = await server.person('Karim', 'Martin');
  const tower = await newProject(alice, dupont, 'Tour A');
  await alice.ok('POST', `/projects/${tower.id}/members`, { email: marie.email, role: 'editor' });
  await alice.ok('POST', `/projects/${tower.id}/members`, { email: ingrid.email, role: 'guest' });
  return { server, alice, marie, ingrid, karim, dupont, tower: tower.id };
}

const list = (person: Person, project: string, trash = false) => person.ok<ProjectFile[]>('GET', `/projects/${project}/files${trash ? '?trash=1' : ''}`);
const linkOf = (person: Person, version: string, what = '') => person.ok<DownloadLink>('POST', `/versions/${version}${what}/link`, {});
async function read(link: DownloadLink): Promise<string> {
  const response = await fetch(link.url);
  assert.equal(response.status, 200);
  return response.text();
}
async function saveChanges(person: Person, version: string, content: string, basedOn: string | null): Promise<ProjectFileDetail> {
  const bytes = bytesOf(content);
  const ticket = await person.ok<UploadTicket>('POST', `/versions/${version}/changes`, { size: bytes.byteLength, basedOn });
  assert.deepEqual(await putParts(ticket, bytes), [200]);
  return person.ok<ProjectFileDetail>('POST', `/versions/${version}/changes/complete`, { basedOn });
}
const keys = async (server: TestServer) => (await server.sql<{ key: string }>('select key from public.stored_objects order by key')).map((row) => row.key);
/** Un passage du ménage, tel que le serveur le fait toutes les dix minutes. */
async function clean(server: TestServer, gate: Awaited<ReturnType<typeof storageGate>>): Promise<void> {
  const database = openDatabase(testConfig(server.database), quiet);
  try {
    await sweep(database, quiet);
    await emptyStorage(database, gate.direct, quiet);
  } finally {
    await database.close();
  }
}

test('envoyer un fichier, le relire, en enregistrer une nouvelle version', async () => {
  const { server, alice, marie, ingrid, dupont, tower } = await site();
  const first = await upload(marie, tower, 'Maquette étage 1.IFC', 'première');
  assert.deepEqual([first.name, first.extension, first.bytes, first.latest.number, first.latest.createdBy, first.deletedAt], ['Maquette étage 1.IFC', 'ifc', 9, 1, 'Marie', null]);
  // Le même nom, en d'autres capitales et avec l'accent en deux caractères, comme l'envoie macOS.
  const second = await upload(alice, tower, 'maquette e\u0301tage 1.ifc', 'seconde version');
  assert.equal(second.id, first.id);
  assert.deepEqual(second.versions.map((version) => [version.number, version.size, version.createdBy]), [[1, 9, 'Marie'], [2, 15, 'Alice']]);
  assert.deepEqual([second.name, second.bytes, second.latest.number], ['Maquette étage 1.IFC', 24, 2]);

  const [shown, ...others] = await list(ingrid, tower);
  assert.deepEqual([others.length, shown!.id, shown!.versions, shown!.latest.id], [0, first.id, 2, second.latest.id]);
  const old = await linkOf(ingrid, first.latest.id);
  assert.deepEqual([old.name, old.size], ['Maquette étage 1.IFC', 9]);
  assert.equal(await read(old), 'première');
  assert.equal(await read(await linkOf(marie, second.latest.id)), 'seconde version');

  // Toujours un fichier à enregistrer, sous son vrai nom, jamais une page.
  const response = await fetch(old.url);
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.match(response.headers.get('content-disposition')!, /^attachment; .*filename\*=UTF-8''Maquette%20%C3%A9tage%201\.IFC$/);
  // Le lien n'ouvre que cet objet, et rien sans sa signature.
  assert.equal((await fetch(old.url.split('?')[0]!)).status, 403);
  assert.equal((await fetch(old.url, { method: 'DELETE' })).status, 403);

  const project = (await alice.ok<ProjectSummary[]>('GET', '/projects')).find((item) => item.id === tower)!;
  assert.deepEqual([project.files, project.bytes, project.updatedAt >= second.updatedAt], [1, 24, true]);
  assert.match((await keys(server))[0]!, new RegExp(`^${dupont}/${tower}/${first.id}/[0-9a-f-]{36}/original$`));
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?projectId=${tower}`);
  assert.deepEqual(activity.filter((entry) => entry.action.startsWith('file.')).map((entry) => [entry.action, entry.actor, entry.subject, entry.details.version]).reverse(), [
    ['file.save', 'Marie', 'Maquette étage 1.IFC', 1], ['file.save', 'Alice', 'Maquette étage 1.IFC', 2],
    ['file.open', 'Ingrid', 'Maquette étage 1.IFC', 1], ['file.open', 'Marie', 'Maquette étage 1.IFC', 2],
  ]);
});

test('la taille annoncée est tenue : ni plus, ni moins, ni une partie manquante', async () => {
  const { marie, alice, tower } = await site();
  const content = new Uint8Array(33 * 1024 * 1024).map((_, index) => index % 253);
  const ticket = await startUpload(marie, tower, 'gros.ifc', content);
  assert.deepEqual(ticket.parts.map(({ start, size }) => [start, size]), [[0, 32 * 1024 * 1024], [32 * 1024 * 1024, 1024 * 1024]]);
  const complete = `/versions/${ticket.versionId}/complete`;
  await marie.refused('invalid', 'POST', complete, {});
  const put = (part: number, body: Uint8Array<ArrayBuffer>) => fetch(ticket.parts[part]!.url, { method: 'PUT', body }).then((response) => response.status);
  assert.equal(await put(1, content.slice(0, 1024 * 1024 + 1)), 403);
  assert.equal(await put(1, content.slice(0, 1024)), 403);
  assert.equal(await put(1, content.slice(32 * 1024 * 1024)), 200);
  assert.match((await marie.refused('invalid', 'POST', complete, {})).error, /incomplet/);
  // Rien ne se voit tant que ce n'est pas fini, pas même pour qui envoie.
  assert.deepEqual(await list(marie, tower), []);
  assert.equal(await put(0, content.slice(0, 32 * 1024 * 1024)), 200);
  const done = await marie.ok<ProjectFileDetail>('POST', complete, {});
  assert.equal(done.latest.size, content.byteLength);
  // La réponse s'est perdue, le navigateur redemande : la même version, pas une de plus. L'abandon arrivé trop tard ne retire rien.
  assert.deepEqual(await marie.ok('POST', complete, {}), done);
  await marie.ok('POST', `/versions/${ticket.versionId}/abort`, {});
  assert.equal((await list(alice, tower)).length, 1);
  // Les liens d'envoi, encore signés, ne mènent plus nulle part.
  assert.equal(await put(1, content.slice(0, 1024 * 1024)), 404);
  const back = new Uint8Array(await (await fetch((await linkOf(alice, done.latest.id)).url)).arrayBuffer());
  assert.ok(Buffer.from(back).equals(Buffer.from(content)));
});

test('les parties : 32 Mio, davantage quand il en faudrait plus de 10 000', () => {
  const MIB = 1024 ** 2;
  assert.deepEqual(partsOf(1), [{ start: 0, size: 1 }]);
  assert.deepEqual(partsOf(32 * MIB), [{ start: 0, size: 32 * MIB }]);
  assert.deepEqual(partsOf(64 * MIB + 1).map((part) => part.size), [32 * MIB, 32 * MIB, 1]);
  const huge = partsOf(400 * GIB);
  assert.ok(huge.length <= 10_000);
  assert.equal(huge.reduce((sum, part) => sum + part.size, 0), 400 * GIB);
});

test('le nom d’un téléchargement ne sort pas de son en-tête', () => {
  assert.equal(attachment('a"b\\c\r\n%.ifc'), `attachment; filename="a_b_c___.ifc"; filename*=UTF-8''a%22b%5Cc%0D%0A%25.ifc`);
});

test('ce qui est refusé à l’envoi : noms, types, tailles', async () => {
  const { marie, tower } = await site({ ...storageEnv(), MAX_FILE_GB: '1' });
  const send = (body: object, code: 'invalid' | 'limit' = 'invalid') => marie.refused(code, 'POST', `/projects/${tower}/uploads`, { name: 'a.ifc', size: 10, ...body });
  for (const name of ['', 'sans-extension', '.ifc', 'virus.exe', 'page.html', 'image.svg', '../a.ifc', 'a\\b.ifc', `${'a'.repeat(200)}.ifc`, 3]) await send({ name });
  for (const size of [0, -1, 1.5, '10', null, Number.MAX_SAFE_INTEGER + 1]) await send({ size });
  await send({ sha256: 'abc' });
  assert.match((await send({ size: GIB + 1 }, 'limit')).error, /1 Gio au plus par fichier/);
  assert.deepEqual(await list(marie, tower), []);
});

test('les droits : invité, éditeur, administrateur, étranger', async () => {
  const { server, alice, marie, ingrid, karim, tower } = await site();
  const file = await upload(marie, tower, 'plan.pdf', 'plan'), version = file.latest.id;
  await saveChanges(marie, version, '{}', null);

  // L'invitée lit tout, n'écrit rien.
  await ingrid.ok('GET', `/files/${file.id}`);
  assert.equal(await read(await linkOf(ingrid, version, '/changes')), '{}');
  const writes: [string, string, object?][] = [
    ['POST', `/projects/${tower}/uploads`, { name: 'a.ifc', size: 1 }], ['POST', `/versions/${version}/changes`, { size: 1, basedOn: null }],
    ['PATCH', `/files/${file.id}`, { name: 'autre.pdf' }], ['DELETE', `/files/${file.id}`], ['POST', `/files/${file.id}/restore`, {}], ['DELETE', `/files/${file.id}/forever`],
  ];
  for (const [method, path, body] of writes) await ingrid.refused('forbidden', method, path, body);
  await marie.refused('forbidden', 'DELETE', `/files/${file.id}/forever`);

  // D'une autre entreprise : comme si rien n'existait.
  await sameAsUnknown(karim, 'GET', (id) => `/projects/${id}/files`, tower);
  await sameAsUnknown(karim, 'POST', (id) => `/projects/${id}/uploads`, tower, { name: 'a.ifc', size: 1 });
  for (const [method, end, body] of [['GET', ''], ['PATCH', '', { name: 'b.pdf' }], ['DELETE', ''], ['POST', '/restore', {}], ['DELETE', '/forever']] as const) await sameAsUnknown(karim, method, (id) => `/files/${id}${end}`, file.id, body);
  for (const [end, body] of [['/complete', {}], ['/abort', {}], ['/link', {}], ['/changes', { size: 1, basedOn: null }], ['/changes/complete', { basedOn: null }], ['/changes/link', {}]] as const) await sameAsUnknown(karim, 'POST', (id) => `/versions/${id}${end}`, version, body);

  // Un envoi en cours n'existe que pour qui l'a commencé.
  const pending = await startUpload(marie, tower, 'autre.pdf', bytesOf('x'));
  for (const end of ['complete', 'abort', 'link']) await sameAsUnknown(alice, 'POST', (id) => `/versions/${id}/${end}`, pending.versionId, {});
  await sameAsUnknown(alice, 'GET', (id) => `/files/${id}`, pending.fileId);
  await sameAsUnknown(alice, 'PATCH', (id) => `/files/${id}`, pending.fileId, { name: 'pris.pdf' });
  await sameAsUnknown(alice, 'DELETE', (id) => `/files/${id}`, pending.fileId);

  // Retirée pendant son envoi : elle ne peut plus le finir.
  assert.deepEqual(await putParts(pending, bytesOf('x')), [200]);
  await alice.ok('DELETE', `/companies/${companyOf(alice)}/members/${marie.id}`);
  await sameAsUnknown(marie, 'POST', (id) => `/versions/${id}/complete`, pending.versionId, {});
  assert.equal((await list(alice, tower)).length, 1);
  assert.equal((await server.sql('select 1 from public.file_versions where number is not null')).length, 1);
});

test('sans les routes, la base refuse d’elle-même', async () => {
  const { server, alice, marie, ingrid, karim, tower } = await site();
  const done = await upload(marie, tower, 'plan.pdf', 'plan'), pending = await startUpload(marie, tower, 'autre.pdf', bytesOf('x'));
  const database = openDatabase(testConfig(server.database), quiet);
  atEnd(() => database.close());
  const seen = (person: Person, table: string) => database.asUser(person.id, async (db) => (await db.rows(`select 1 from public.${table} where project_id = $1`, [tower])).length);
  assert.deepEqual([await seen(marie, 'file_versions'), await seen(alice, 'file_versions'), await seen(ingrid, 'file_versions')], [2, 1, 1]);
  for (const table of ['files', 'file_versions', 'stored_objects']) assert.equal(await seen(karim, table), 0);
  // Finir l'envoi d'une autre personne, renuméroter une version finie : aucune ligne à changer.
  const number = (person: Person, version: string) => database.asUser(person.id, (db) => db.run('update public.file_versions set number = 9 where id = $1', [version]));
  assert.deepEqual([await number(alice, pending.versionId), await number(marie, done.latest.id)], [0, 0]);
  await assert.rejects(database.asUser(ingrid.id, (db) => db.run(`insert into public.files (id, project_id, name, extension) values (gen_random_uuid(), $1, 'a.pdf', 'pdf')`, [tower])), /row-level security/);
});

test('le module Fichiers désactivé, fermé par le profil, l’entreprise suspendue : tout est fermé', async () => {
  const { server, alice, marie, ingrid, dupont, tower } = await site();
  const file = await upload(marie, tower, 'plan.pdf', 'plan'), version = file.latest.id;
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: ['fichiers'] });
  const all: [string, string, object?][] = [
    ['GET', `/projects/${tower}/files`], ['POST', `/projects/${tower}/uploads`, { name: 'a.ifc', size: 1 }], ['GET', `/files/${file.id}`], ['PATCH', `/files/${file.id}`, { name: 'b.pdf' }],
    ['DELETE', `/files/${file.id}`], ['POST', `/versions/${version}/link`, {}], ['POST', `/versions/${version}/changes`, { size: 1, basedOn: null }], ['POST', `/versions/${version}/changes/link`, {}],
  ];
  for (const [method, path, body] of all) await marie.refused('module-off', method, path, body);
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: [] });
  await marie.ok('GET', `/files/${file.id}`);
  // Par son profil : à cette personne seulement, y compris un envoi commencé avant.
  const ticket = await startUpload(marie, tower, 'avant.pdf', bytesOf('avant'));
  await restrict(alice, dupont, marie, 'fichiers');
  for (const [method, path, body] of [...all, ['POST', `/versions/${ticket.versionId}/complete`, {}] as const]) assert.match((await marie.refused('module-off', method, path, body)).error, /Votre profil/);
  await alice.ok('GET', `/files/${file.id}`);
  await ingrid.ok('GET', `/files/${file.id}`);
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { profileId: null });
  await marie.ok('GET', `/files/${file.id}`);
  await (await server.admin()).ok('PATCH', `/instance/companies/${dupont}`, { suspended: true });
  for (const [method, path, body] of all) await marie.refused('not-found', method, path, body);
});

test('renommer, mettre à la corbeille, restaurer, supprimer définitivement', async () => {
  const gate = await storageGate();
  const { server, alice, marie, dupont, tower } = await site(gate.env);
  const file = await upload(marie, tower, 'plan.pdf', 'plan'), [key] = await keys(server);
  await marie.refused('invalid', 'PATCH', `/files/${file.id}`, { name: 'plan.ifc' });
  assert.equal((await marie.ok<ProjectFileDetail>('PATCH', `/files/${file.id}`, { name: 'Plan RDC.PDF' })).name, 'Plan RDC.PDF');
  await upload(marie, tower, 'autre.pdf', 'autre');
  assert.match((await marie.refused('conflict', 'PATCH', `/files/${file.id}`, { name: 'AUTRE.pdf' })).error, /existe déjà/);
  await marie.ok('PATCH', `/files/${file.id}`, { name: 'plan.pdf' });

  await alice.refused('conflict', 'DELETE', `/files/${file.id}/forever`);
  await marie.ok('DELETE', `/files/${file.id}`);
  assert.deepEqual((await list(marie, tower)).map((item) => item.name), ['autre.pdf']);
  const [binned] = await list(marie, tower, true);
  assert.deepEqual([binned!.id, binned!.deletedAt !== null], [file.id, true]);
  // À la corbeille, il ne s'ouvre ni ne change plus, mais prend toujours sa place.
  for (const [method, path, body] of [['POST', `/versions/${file.latest.id}/link`, {}], ['POST', `/versions/${file.latest.id}/changes`, { size: 1, basedOn: null }], ['PATCH', `/files/${file.id}`, { name: 'x.pdf' }]] as const) await marie.refused('conflict', method, path, body);
  const project = async () => (await alice.ok<ProjectSummary[]>('GET', '/projects')).find((item) => item.id === tower)!;
  assert.deepEqual([(await project()).files, (await project()).bytes], [1, 9]);

  // Le même nom depuis : un autre fichier. Restaurer le premier demande de choisir.
  const replaced = await upload(marie, tower, 'plan.pdf', 'nouveau');
  assert.notEqual(replaced.id, file.id);
  await marie.refused('conflict', 'POST', `/files/${file.id}/restore`, {});
  await marie.ok('PATCH', `/files/${replaced.id}`, { name: 'plan 2.pdf' });
  assert.equal((await marie.ok<ProjectFileDetail>('POST', `/files/${file.id}/restore`, {})).deletedAt, null);
  assert.equal(await read(await linkOf(marie, file.latest.id)), 'plan');

  await marie.ok('DELETE', `/files/${file.id}`);
  await alice.ok('DELETE', `/files/${file.id}/forever`);
  await alice.refused('not-found', 'GET', `/files/${file.id}`);
  assert.equal((await project()).bytes, 12);
  // Le contenu part au ménage suivant, pas avant que la suppression soit validée.
  assert.equal(await gate.direct.sizeOf(key!), 4);
  await clean(server, gate);
  assert.equal(await gate.direct.sizeOf(key!), null);
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?projectId=${tower}&limit=200`);
  const seen = activity.filter((entry) => entry.action.startsWith('file.')).map((entry) => entry.action).reverse();
  assert.deepEqual(seen.filter((action) => action !== 'file.save'), ['file.rename', 'file.rename', 'file.trash', 'file.rename', 'file.restore', 'file.open', 'file.trash', 'file.delete']);
  assert.deepEqual(activity.find((entry) => entry.action === 'file.rename')!.details, { from: 'plan.pdf' });
});

test('un fichier mis à la corbeille pendant l’envoi d’une version', async () => {
  const { alice, marie, tower } = await site();
  const file = await upload(alice, tower, 'plan.pdf', 'un');
  const ticket = await startUpload(marie, tower, 'plan.pdf', bytesOf('deux'));
  await putParts(ticket, bytesOf('deux'));
  await alice.ok('DELETE', `/files/${file.id}`);
  assert.match((await marie.refused('conflict', 'POST', `/versions/${ticket.versionId}/complete`, {})).error, /corbeille/);
  // Restauré, l'envoi se finit : rien n'est perdu.
  await alice.ok('POST', `/files/${file.id}/restore`, {});
  assert.equal((await marie.ok<ProjectFileDetail>('POST', `/versions/${ticket.versionId}/complete`, {})).versions.length, 2);
});

test('les modifications d’une version : un seul jeu, et personne n’écrase l’autre', async () => {
  const gate = await storageGate();
  const { server, alice, marie, dupont, tower } = await site(gate.env);
  const version = (await upload(marie, tower, 'plan.ifc', 'maquette')).latest.id;
  await marie.refused('not-found', 'POST', `/versions/${version}/changes/link`, {});
  for (const body of [{ size: 1 }, { size: 1, basedOn: 'hier' }, { size: 0, basedOn: null }]) await marie.refused('invalid', 'POST', `/versions/${version}/changes`, body);

  const first = await saveChanges(marie, version, '{"a":1}', null);
  const seen = first.latest.changes!;
  assert.deepEqual([seen.size, seen.updatedBy, first.bytes], [7, 'Marie', 8]);
  const link = await linkOf(alice, version, '/changes');
  assert.deepEqual([link.name, link.size, await read(link)], ['plan - modifications.json', 7, '{"a":1}']);

  // Alice n'a pas vu celles de Marie : refusée avant d'envoyer.
  await alice.refused('conflict', 'POST', `/versions/${version}/changes`, { size: 2, basedOn: null });
  const [old] = (await keys(server)).filter((key) => key.includes('/changes/'));
  const second = await saveChanges(alice, version, '{"a":1,"b":2}', seen.updatedAt);
  assert.deepEqual([second.latest.changes!.updatedBy, second.versions.length], ['Alice', 1]);
  // L'ancien contenu disparaît, et lui seul.
  await clean(server, gate);
  assert.equal(await gate.direct.sizeOf(old!), null);
  assert.equal(await read(await linkOf(marie, version, '/changes')), '{"a":1,"b":2}');

  // Parties du même état toutes les deux : la première finie l'emporte, la seconde est refusée et rend sa place.
  const basedOn = second.latest.changes!.updatedAt;
  const start = (person: Person) => person.ok<UploadTicket>('POST', `/versions/${version}/changes`, { size: 3, basedOn });
  const [hers, theirs] = [await start(marie), await start(alice)];
  await putParts(hers, bytesOf('"m"'));
  await putParts(theirs, bytesOf('"a"'));
  await marie.ok('POST', `/versions/${version}/changes/complete`, { basedOn });
  assert.match((await alice.refused('conflict', 'POST', `/versions/${version}/changes/complete`, { basedOn })).error, /depuis que vous avez ouvert/);
  assert.equal(await read(await linkOf(alice, version, '/changes')), '"m"');
  assert.equal((await keys(server)).length, 2);

  // Recommencer un enregistrement abandonné reprend sa place au lieu d'en ajouter une.
  const now = (await marie.ok<ProjectFileDetail>('GET', `/files/${first.id}`)).latest.changes!.updatedAt;
  for (let index = 0; index < 3; index++) await marie.ok('POST', `/versions/${version}/changes`, { size: 5, basedOn: now });
  assert.equal((await keys(server)).length, 3);
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=file.changes`);
  assert.deepEqual(activity.map((entry) => [entry.actor, entry.subject]), [['Marie', 'plan.ifc'], ['Alice', 'plan.ifc'], ['Marie', 'plan.ifc']]);
});

test('la place : entreprise, projet, personne, réservée dès le début de l’envoi', async () => {
  const { server, alice, marie, dupont, tower } = await site();
  const start = (person: Person, size: number, name = 'a.ifc', project = tower) => person.send<UploadTicket & { error: string }>('POST', `/projects/${project}/uploads`, { name, size });
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { storage: 100 } });
  const pending = await start(marie, 60);
  assert.equal(pending.status, 201);
  const full = await start(alice, 41, 'b.ifc');
  assert.equal(full.status, 402);
  assert.match(full.body.error, /« Dupont » : il reste 40 octets, il en faut 41/);
  assert.equal((await start(alice, 40, 'b.ifc')).status, 201);
  // Abandonné, l'envoi rend sa place ; le fichier sans version disparaît avec lui.
  await marie.ok('POST', `/versions/${pending.body.versionId}/abort`, {});
  assert.equal((await start(alice, 60, 'c.ifc')).status, 201);
  assert.equal((await server.sql('select 1 from public.files')).length, 2);
  // Oublié, il la rend à son échéance.
  await server.sql(`update public.stored_objects set expires_at = now() - interval '1 second'`);
  const database = openDatabase(testConfig(server.database), quiet);
  atEnd(() => database.close());
  await sweep(database, quiet);
  assert.equal((await server.sql('select 1 from public.files')).length, 0);

  // Le projet, puis la personne, plus étroits que l'entreprise.
  await alice.ok('PATCH', `/projects/${tower}`, { storageLimit: 50 });
  assert.match((await start(marie, 51)).body.error, /dans ce projet : il reste 50 octets/);
  const other = (await newProject(alice, dupont, 'Tour B')).id;
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { storageLimit: 20 });
  await alice.ok('POST', `/projects/${other}/members`, { email: marie.email, role: 'editor' });
  assert.equal((await start(marie, 15, 'd.ifc', other)).status, 201);
  assert.match((await start(marie, 6)).body.error, /qui vous est attribué : il reste 5 octets/);
  assert.equal((await start(alice, 50)).status, 201);

  // Une ligne d'activité par limite atteinte, pas une par essai.
  for (let index = 0; index < 3; index++) await start(marie, 6);
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=limit.reached`);
  assert.deepEqual(activity.map((entry) => [entry.actor, entry.subject, entry.details.limit]).reverse(), [
    ['Alice', 'Espace de l’entreprise', 100], ['Marie', 'Espace du projet', 50], ['Marie', 'Espace de la personne', 20],
  ]);
  // L'espace personnel a sa propre limite.
  const own = (await newProject(marie, personalOf(marie), 'Essais')).id;
  assert.match((await start(marie, GIB + 1, 'e.ifc', own)).body.error, /votre espace personnel : il reste 1 Gio/);
});

test('deux envois qui tiennent chacun, mais pas ensemble : un seul passe', async () => {
  const { server, alice, marie, dupont, tower } = await site();
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { storage: 100 } });
  // Vingt demandes à la fois, par le serveur entier.
  const answers = await Promise.all(Array.from({ length: 20 }, (_, index) => (index % 2 ? alice : marie).send('POST', `/projects/${tower}/uploads`, { name: `${index}.ifc`, size: 60 })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, ...Array.from({ length: 19 }, () => 402)]);
  // Et deux transactions dont le chevauchement est certain.
  await server.sql('delete from public.stored_objects');
  const config = testConfig(server.database), database = openDatabase(config, quiet);
  atEnd(() => database.close());
  const reserve = (person: Person): [(work: (db: Parameters<typeof checkSpace>[0]) => Promise<unknown>) => Promise<unknown>, (db: Parameters<typeof checkSpace>[0]) => Promise<unknown>] => [
    (work) => database.asUser(person.id, work),
    async (db) => {
      await checkSpace(db, config, tower, 60);
      await db.run(`insert into public.stored_objects (id, project_id, kind, key, size, expires_at) values (gen_random_uuid(), $1, 'version', $2, 60, now() + interval '1 hour')`, [tower, `essai/${person.id}`]);
    },
  ];
  const second = await overlap(server, reserve(alice), reserve(marie));
  assert.equal(second.status, 'rejected');
  assert.match(String((second as PromiseRejectedResult).reason), /Pas assez de place/);
  assert.equal((await server.sql('select 1 from public.stored_objects')).length, 1);
});

test('deux versions du même fichier finies ensemble : deux numéros', async () => {
  const { alice, marie, tower } = await site();
  const people = [alice, marie, alice, marie];
  const tickets = await Promise.all(people.map((person, index) => startUpload(person, tower, 'plan.ifc', bytesOf(`v${index}`))));
  assert.equal(new Set(tickets.map((ticket) => ticket.fileId)).size, 1);
  await Promise.all(tickets.map((ticket, index) => putParts(ticket, bytesOf(`v${index}`))));
  await Promise.all(tickets.map((ticket, index) => people[index]!.ok('POST', `/versions/${ticket.versionId}/complete`, {})));
  const [file] = await list(alice, tower);
  const { versions } = await alice.ok<ProjectFileDetail>('GET', `/files/${file!.id}`);
  assert.deepEqual(versions.map((version) => version.number), [1, 2, 3, 4]);
  // Deux demandes de fin pour le même envoi : une version.
  const ticket = await startUpload(alice, tower, 'plan.ifc', bytesOf('v5'));
  await putParts(ticket, bytesOf('v5'));
  const twice = await Promise.all([1, 2, 3].map(() => alice.ok<ProjectFileDetail>('POST', `/versions/${ticket.versionId}/complete`, {})));
  assert.deepEqual(twice.map((detail) => detail.versions.length), [5, 5, 5]);
});

test('le stockage en panne : un refus clair, rien de perdu, et l’effacement reprend', async () => {
  const gate = await storageGate();
  const { server, alice, marie, tower } = await site(gate.env);
  const file = await upload(marie, tower, 'plan.pdf', 'plan'), [key] = await keys(server);
  const ticket = await startUpload(marie, tower, 'autre.pdf', bytesOf('autre'));
  await putParts(ticket, bytesOf('autre'));

  gate.open = false;
  assert.match((await marie.refused('unavailable', 'POST', `/projects/${tower}/uploads`, { name: 'b.pdf', size: 3 })).error, /ne répond pas/);
  await marie.refused('unavailable', 'POST', `/versions/${ticket.versionId}/complete`, {});
  // La place demandée pour rien est rendue ; l'envoi déjà fait attend.
  assert.equal((await keys(server)).length, 2);
  await marie.ok('GET', `/files/${file.id}`);
  await marie.ok('DELETE', `/files/${file.id}`);
  await alice.ok('DELETE', `/files/${file.id}/forever`);
  const failing = server.lines.filter((line) => line.event === 'storage.failed');
  assert.ok(failing.length >= 2);
  assert.ok(!JSON.stringify(server.lines).includes('X-Amz'));

  const lines: string[] = [];
  const config = testConfig(server.database, gate.env), database = openDatabase(config, quiet);
  atEnd(() => database.close());
  const pass = () => emptyStorage(database, openStorage(config.storage!, quiet), (_level, event) => { lines.push(event); });
  await pass();
  assert.deepEqual([lines, await gate.direct.sizeOf(key!)], [['sweep.failed'], 4]);
  gate.open = true;
  assert.equal((await marie.ok<ProjectFileDetail>('POST', `/versions/${ticket.versionId}/complete`, {})).latest.number, 1);
  // Celle qui vient d'échouer attend son tour, les autres passent devant.
  const asked = async () => (await server.sql('select 1 from serveur.storage_deletions')).length;
  assert.equal(await asked(), 2);
  await pass();
  assert.deepEqual([await gate.direct.sizeOf(key!), await asked()], [null, 1]);
  await server.sql(`update serveur.storage_deletions set tried_at = now() - interval '6 minutes'`);
  await pass();
  assert.equal(await asked(), 0);
});

test('l’envoi a disparu du stockage : la fin est refusée, jamais une version vide', async () => {
  const gate = await storageGate();
  const { server, marie, tower } = await site(gate.env);
  const ticket = await startUpload(marie, tower, 'a.pdf', bytesOf('abc'));
  await putParts(ticket, bytesOf('abc'));
  await gate.direct.remove((await keys(server))[0]!, true);
  await marie.refused('invalid', 'POST', `/versions/${ticket.versionId}/complete`, {});
  assert.deepEqual(await list(marie, tower), []);
});

test('un envoi abandonné ne laisse pas ses parties dans le stockage', async () => {
  const gate = await storageGate();
  const { server, marie, tower } = await site(gate.env);
  const ticket = await startUpload(marie, tower, 'a.pdf', bytesOf('abc'));
  assert.deepEqual(await putParts(ticket, bytesOf('abc')), [200]);
  await marie.ok('POST', `/versions/${ticket.versionId}/abort`, {});
  await clean(server, gate);
  assert.deepEqual(await putParts(ticket, bytesOf('abc')), [404]);
});

test('projet, entreprise, compte supprimés : leurs contenus partent, ceux des autres restent', async () => {
  const gate = await storageGate();
  const { server, alice, marie, karim, dupont, tower } = await site(gate.env);
  const other = (await newProject(alice, dupont, 'Tour B')).id, own = (await newProject(marie, personalOf(marie), 'Essais')).id;
  const martin = (await newProject(karim, companyOf(karim), 'Pont')).id;
  await alice.ok('POST', `/projects/${other}/members`, { email: marie.email, role: 'editor' });
  for (const [person, project] of [[marie, tower], [marie, other], [marie, own], [karim, martin]] as const) await upload(person, project, 'a.pdf', 'abc');
  const all = await keys(server);
  /** Les projets dont le contenu est encore dans le stockage. */
  const left = async () => (await Promise.all(all.map(async (key) => (await gate.direct.sizeOf(key) === null ? [] : [key.split('/')[1]])))).flat();

  await alice.ok('DELETE', `/projects/${tower}`);
  // La place est rendue sans attendre le ménage.
  assert.equal((await alice.ok<UsageReport>('GET', `/companies/${dupont}/usage`)).storage.used, 3);
  await clean(server, gate);
  assert.deepEqual((await left()).sort(), [other, own, martin].sort());

  // Marie supprime son compte : son espace personnel part, ce qu'elle a déposé chez Dupont reste, sans son nom.
  await marie.ok('DELETE', '/me', { password: PASSWORD });
  await clean(server, gate);
  assert.deepEqual((await left()).sort(), [other, martin].sort());
  const [file] = await list(alice, other);
  assert.equal(file!.latest.createdBy, 'Compte supprimé');
  assert.equal(await read(await linkOf(alice, file!.latest.id)), 'abc');

  await alice.ok('DELETE', `/companies/${dupont}`, { password: PASSWORD });
  await clean(server, gate);
  assert.deepEqual(await left(), [martin]);
  // Trente jours après, le projet supprimé n'a plus aucune ligne.
  await karim.ok('DELETE', `/projects/${martin}`);
  await server.sql(`update public.projects set deleted_at = now() - interval '31 days' where id = $1`, [martin]);
  await clean(server, gate);
  assert.equal((await server.sql('select 1 from public.projects where id = $1', [martin])).length, 0);
});

test('rien n’est effacé du stockage pendant une sauvegarde', async () => {
  const gate = await storageGate();
  const { server, alice, marie, tower } = await site(gate.env);
  const file = await upload(marie, tower, 'plan.pdf', 'plan'), [key] = await keys(server);
  await marie.ok('DELETE', `/files/${file.id}`);
  await alice.ok('DELETE', `/files/${file.id}/forever`);
  await withClient(server.database, async (backup) => {
    await backup.query(`select pg_advisory_lock(${STORAGE_LOCK})`);
    await clean(server, gate);
    assert.equal(await gate.direct.sizeOf(key!), 4);
  });
  await clean(server, gate);
  assert.equal(await gate.direct.sizeOf(key!), null);
});

test('la corbeille se vide au bout de trente jours', async () => {
  const gate = await storageGate();
  const { server, alice, marie, dupont, tower } = await site(gate.env);
  const [old, recent] = [await upload(marie, tower, 'vieux.pdf', 'abc'), await upload(marie, tower, 'récent.pdf', 'abc')];
  for (const file of [old, recent]) await marie.ok('DELETE', `/files/${file.id}`);
  await server.sql(`update public.files set deleted_at = now() - interval '31 days' where id = $1`, [old.id]);
  await clean(server, gate);
  assert.deepEqual((await list(marie, tower, true)).map((file) => file.id), [recent.id]);
  const [entry] = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=file.delete`);
  assert.deepEqual([entry!.actor, entry!.actorId, entry!.subject], ['Serveur', null, 'vieux.pdf']);
});

test('sans stockage réglé, chaque demande dit pourquoi', async () => {
  const { marie, tower } = await site({});
  assert.deepEqual(await list(marie, tower), []);
  assert.match((await marie.refused('unavailable', 'POST', `/projects/${tower}/uploads`, { name: 'a.ifc', size: 3 })).error, /n’est pas réglé/);
  assert.equal((await marie.ok<ProjectSummary[]>('GET', '/projects')).find((item) => item.id === tower)!.bytes, 0);
});
