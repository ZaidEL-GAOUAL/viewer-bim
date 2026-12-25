// Les images du suivi de chantier : les droits de l'observation ou du plan auxquels elles appartiennent, et rien d'autre que des images.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { ApiError, UsageReport } from '../../src/platform/contract.ts';
import { openDatabase } from '../src/db.ts';
import { emptyStorage, sweep } from '../src/sweeper.ts';
import { companyOf, newProject, restrict, testConfig, testServer, unknownId, type Person, type TestServer } from './helpers.ts';
import { storageGate } from './storage.ts';

const quiet = () => {};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('une photo')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('un plan')]);
const WEBP = Buffer.concat([Buffer.from('RIFF1234WEBP'), Buffer.from('VP8 ')]);

const pathOf = (project: string, folder: string, image: Buffer, extension = 'jpg') => `${project}/${folder}/${createHash('sha256').update(image).digest('hex')}.${extension}`;

async function put(person: Person, path: string, image: Buffer, type = 'image/jpeg') {
  const response = await fetch(`${person.url}/api/chantier/objects/${path}`, {
    method: 'PUT', body: new Uint8Array(image),
    headers: { 'content-type': type, 'x-forwarded-for': person.ip, 'x-forwarded-host': 'bim.exemple.fr', 'x-forwarded-proto': 'https', 'sec-fetch-site': 'same-origin', cookie: [...person.cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
  });
  return { status: response.status, body: await response.json() as ApiError };
}
async function get(person: Person, path: string) {
  const response = await fetch(`${person.url}/api/chantier/objects/${path}`, { headers: { 'x-forwarded-for': person.ip, 'x-forwarded-host': 'bim.exemple.fr', 'x-forwarded-proto': 'https', cookie: [...person.cookies].map(([name, value]) => `${name}=${value}`).join('; ') } });
  return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
}
const remove = (person: Person, paths: unknown[]) => person.send<ApiError>('POST', '/chantier/objects/remove', { paths });
const push = (person: Person, table: string, op: string, id: string, fields: object = {}) => person.ok('POST', '/chantier/push', { table, op, id, fields });

/** Alice dirige Dupont, Marie édite la Tour A, Ingrid y est invitée et chargée d'une seule des deux observations. */
async function site() {
  const gate = await storageGate(), server = await testServer({ env: gate.env });
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice);
  const marie = await server.member(alice, dupont, 'Marie', 'member'), ingrid = await server.person('Ingrid'), karim = await server.person('Karim', 'Martin');
  const tower = (await newProject(alice, dupont, 'Tour A')).id;
  await alice.ok('POST', `/projects/${tower}/members`, { email: marie.email, role: 'editor' });
  await alice.ok('POST', `/projects/${tower}/members`, { email: ingrid.email, role: 'guest' });
  const [shared, hidden] = [unknownId(), unknownId()];
  await push(alice, 'topics', 'insert', shared, { project_id: tower, title: 'Joint', assigned_to: ingrid.email });
  await push(alice, 'topics', 'insert', hidden, { project_id: tower, title: 'Réservé' });
  return { gate, server, alice, marie, ingrid, karim, dupont, tower, shared, hidden };
}
async function clean(server: TestServer, gate: Awaited<ReturnType<typeof storageGate>>): Promise<void> {
  const database = openDatabase(testConfig(server.database), quiet);
  try {
    await sweep(database, quiet);
    await emptyStorage(database, gate.direct, quiet);
  } finally {
    await database.close();
  }
}

test('une photo suit les droits de son observation, un plan ceux du projet', async () => {
  const { alice, marie, ingrid, karim, dupont, tower, shared, hidden } = await site();
  const photo = pathOf(tower, shared, JPEG), secret = pathOf(tower, hidden, JPEG), plan = pathOf(tower, 'plans', PNG, 'png');
  assert.equal((await put(marie, photo, JPEG)).status, 200);
  assert.equal((await put(marie, secret, JPEG)).status, 200);
  assert.equal((await put(marie, plan, PNG, 'image/png')).status, 200);
  for (const [path, content, type] of [[photo, JPEG, 'image/jpeg'], [plan, PNG, 'image/png']] as const) {
    const seen = await get(ingrid, path);
    assert.deepEqual([seen.status, seen.body.equals(content), seen.headers.get('content-type')], [200, true, type]);
    assert.equal(seen.headers.get('x-content-type-options'), 'nosniff');
    assert.match(seen.headers.get('content-disposition')!, /^attachment/);
    assert.match(seen.headers.get('content-security-policy')!, /default-src 'none'/);
  }
  // L'observation que l'invitée ne voit pas : sa photo n'existe pas pour elle, comme celle d'une autre entreprise.
  const unknown = await get(ingrid, pathOf(tower, unknownId(), JPEG));
  assert.equal(unknown.status, 404);
  assert.deepEqual((await get(ingrid, secret)).body, unknown.body);
  assert.deepEqual((await get(karim, photo)).body, (await get(karim, pathOf(unknownId(), shared, JPEG))).body);
  assert.equal((await put(karim, photo, JPEG)).status, 404);
  // Elle ajoute une photo à la sienne, pas à l'autre, et pas un plan.
  const other = Buffer.concat([JPEG, Buffer.from('bis')]);
  assert.equal((await put(ingrid, pathOf(tower, shared, other), other)).status, 200);
  assert.equal((await put(ingrid, pathOf(tower, hidden, other), other)).status, 403);
  assert.equal((await put(ingrid, pathOf(tower, 'plans', PNG, 'png'), PNG)).status, 403);
  // Envoyée deux fois : une seule place prise.
  assert.equal((await put(marie, photo, JPEG)).status, 200);
  const usage = async () => (await alice.ok<UsageReport>('GET', `/companies/${dupont}/usage`)).storage.used;
  assert.equal(await usage(), 2 * JPEG.length + PNG.length + other.length);

  // Une invitée ne retire rien ; un éditeur, si. Une image inconnue ou d'ailleurs ne dit rien.
  await remove(ingrid, [photo]);
  assert.equal((await get(marie, photo)).status, 200);
  assert.equal((await remove(marie, [photo, secret, pathOf(tower, 'plans', JPEG)])).status, 200);
  assert.equal((await get(alice, photo)).status, 404);
  assert.equal(await usage(), PNG.length + other.length);
  assert.equal((await remove(karim, [plan])).status, 404);
  assert.equal((await get(alice, plan)).status, 200);
  // Remise après avoir été retirée : le ménage du premier objet n'emporte pas le second.
  assert.equal((await put(marie, photo, JPEG)).status, 200);
});

test('rien d’autre que des images : contenu, nom, taille', async () => {
  const { gate, server, marie, tower, shared } = await site();
  const html = Buffer.from('<!doctype html><script>alert(1)</script>'), svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  for (const [image, extension] of [[html, 'jpg'], [svg, 'png'], [JPEG, 'png'], [PNG, 'webp'], [Buffer.from('RIFF1234WAVE'), 'webp'], [Buffer.alloc(0), 'jpg']] as const) {
    const answer = await put(marie, pathOf(tower, shared, image, extension), image);
    assert.deepEqual([answer.status, answer.body.code], [400, 'invalid'], `${extension} ${image}`);
  }
  assert.equal((await put(marie, pathOf(tower, shared, WEBP, 'webp'), WEBP)).status, 200);
  assert.match((await put(marie, pathOf(tower, shared, PNG), JPEG)).body.error, /ne correspond pas à son nom/);
  for (const path of [pathOf(tower, shared, svg, 'svg'), pathOf(tower, shared, html, 'html'), `${tower}/${shared}/photo.jpg`, pathOf(tower, 'autre', JPEG)]) assert.equal((await put(marie, path, JPEG)).status, 404, path);
  const large = Buffer.concat([JPEG, Buffer.alloc(10 * 1024 * 1024)]);
  const refused = await put(marie, pathOf(tower, shared, large), large);
  assert.deepEqual([refused.status, /10 Mio/.test(refused.body.error)], [400, true]);
  assert.equal((await server.sql('select 1 from storage.objects')).length, 1);
  assert.equal(gate.seen.filter((line) => line.startsWith('PUT')).length, 1);
});

test('module désactivé ou fermé par le profil, place pleine, stockage en panne : refusé sans rien laisser', async () => {
  const { gate, server, alice, marie, dupont, tower, shared } = await site();
  const photo = pathOf(tower, shared, JPEG);
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: ['chantier'] });
  assert.equal((await put(marie, photo, JPEG)).body.code, 'module-off');
  assert.equal((await get(marie, photo)).status, 403);
  assert.equal((await remove(marie, [photo])).body.code, 'module-off');
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: [] });
  // Par son profil : la même chose, pour cette personne seulement.
  await restrict(alice, dupont, marie, 'chantier');
  assert.equal((await put(marie, photo, JPEG)).body.code, 'module-off');
  assert.equal((await get(marie, photo)).status, 403);
  assert.equal((await remove(marie, [photo])).body.code, 'module-off');
  assert.equal((await get(alice, photo)).status, 404);
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { profileId: null });
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: ['fichiers'] });
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { storage: JPEG.length - 1 } });
  assert.equal((await put(marie, photo, JPEG)).body.code, 'limit');
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { storage: JPEG.length } });
  gate.open = false;
  assert.deepEqual((await put(marie, photo, JPEG)).body.code, 'unavailable');
  assert.equal((await server.sql('select 1 from public.stored_objects')).length, 0);
  gate.open = true;
  assert.equal((await put(marie, photo, JPEG)).status, 200);
  gate.open = false;
  assert.equal((await get(marie, photo)).status, 503);
});

test('la même photo envoyée plusieurs fois ensemble : un objet, une place', async () => {
  const { gate, server, marie, tower, shared } = await site();
  const photo = pathOf(tower, shared, JPEG);
  assert.deepEqual((await Promise.all(Array.from({ length: 6 }, () => put(marie, photo, JPEG)))).map((answer) => answer.status), Array(6).fill(200));
  assert.equal((await server.sql('select 1 from public.stored_objects')).length, 1);
  await clean(server, gate);
  assert.ok((await get(marie, photo)).body.equals(JPEG));
});

test('le ménage retire les images que plus rien ne montre, au bout de trente jours', async () => {
  const { gate, server, alice, marie, tower, shared } = await site();
  const images = ['montrée', 'retirée', 'récente', 'jamais montrée'].map((text) => Buffer.concat([JPEG, Buffer.from(text)]));
  const paths = images.map((image) => pathOf(tower, shared, image));
  const plan = pathOf(tower, 'plans', PNG, 'png');
  for (const [index, path] of paths.entries()) assert.equal((await put(marie, path, images[index]!)).status, 200);
  await put(marie, plan, PNG);
  /** Ce que dit le chemin : la ligne le recalcule et vérifie qu'il correspond. */
  const about = (path: string, image: Buffer) => ({ path, sha256: /([0-9a-f]{64})/.exec(path)![1], size: image.length });
  const rows = paths.slice(0, 3).map((path, index) => ({ id: unknownId(), ...about(path, images[index]!) }));
  for (const { id, ...fields } of rows) await push(marie, 'photos', 'insert', id, { project_id: tower, topic_id: shared, filename: 'photo.jpg', mime: 'image/jpeg', ...fields });
  await push(marie, 'plans', 'insert', unknownId(), { project_id: tower, name: 'RDC', mime: 'image/png', width: 4, height: 3, ...about(plan, PNG) });
  await server.sql(`update storage.objects set created_at = now() - interval '31 days'`);
  await server.sql(`alter table public.photos disable trigger user`);
  await server.sql(`update public.photos set deleted_at = now() - interval '31 days' where id = $1`, [rows[1]!.id]);
  await server.sql(`update public.photos set deleted_at = now() - interval '2 days' where id = $1`, [rows[2]!.id]);
  const keys = await server.sql<{ key: string }>('select key from public.stored_objects');
  await clean(server, gate);
  assert.deepEqual(await Promise.all([...paths, plan].map(async (path) => (await get(alice, path)).status)), [200, 404, 200, 404, 200]);
  assert.equal((await Promise.all(keys.map(({ key }) => gate.direct.sizeOf(key)))).filter((size) => size === null).length, 2);
  // Le projet supprimé emporte ses images.
  await alice.ok('DELETE', `/projects/${tower}`);
  await clean(server, gate);
  assert.ok((await Promise.all(keys.map(({ key }) => gate.direct.sizeOf(key)))).every((size) => size === null));
  assert.equal((await server.sql('select 1 from storage.objects')).length, 0);
});
