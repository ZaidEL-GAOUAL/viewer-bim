// Sauvegarder, puis restaurer dans une installation vide : une autre base, un stockage vidé. Et tout ce qui doit être refusé.
// Demande pg_dump, pg_restore et psql de la version 18, au moins celle de la base.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { DownloadLink, ProjectFile, ProjectFileDetail, ProjectSummary, UploadTicket } from '../../src/platform/contract.ts';
import { openDatabase } from '../src/db.ts';
import { migrations } from '../src/migrate.ts';
import { emptyStorage } from '../src/sweeper.ts';
import { API_PASSWORD, atEnd, companyOf, freshDatabase, newProject, PASSWORD, putParts, startUpload, testConfig, testServer, upload, withClient, type Person, type TestServer } from './helpers.ts';
import { storageGate, type Gate } from './storage.ts';

const quiet = () => {};
const MAIN = join(import.meta.dirname, '../src/main.ts');

interface Ran { code: number; output: string }
/** La commande telle qu'on la lance, avec ses réglages en variables. */
const run = (database: string, env: Record<string, string>, ...args: string[]) => new Promise<Ran>((resolve) => {
  execFile(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, ...args], { env: { PATH: process.env.PATH, DATABASE_URL: database, API_DB_PASSWORD: API_PASSWORD, ...env } },
    (error, stdout, stderr) => resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr }));
});
function backupFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'sauvegardes-'));
  after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const big = Buffer.alloc(33 * 1024 * 1024 + 5, 'maquette ');

/** Une installation qui a de tout : un gros fichier, deux versions, des modifications, une photo, la corbeille, un envoi en cours. */
async function lived(gate: Gate): Promise<{ server: TestServer; alice: Person; tower: string; plan: ProjectFileDetail }> {
  const server = await testServer({ env: gate.env });
  const alice = await server.person('Alice', 'Dupont'), tower = (await newProject(alice, companyOf(alice), 'Tour A')).id;
  await upload(alice, tower, 'gros.ifc', new Uint8Array(big));
  await upload(alice, tower, 'plan.ifc', 'une');
  const plan = await upload(alice, tower, 'plan.ifc', 'deux');
  const ticket = await alice.ok<UploadTicket>('POST', `/versions/${plan.latest.id}/changes`, { size: 2, basedOn: null });
  await putParts(ticket, new TextEncoder().encode('{}'));
  await alice.ok('POST', `/versions/${plan.latest.id}/changes/complete`, { basedOn: null });
  await alice.ok('DELETE', `/files/${(await upload(alice, tower, 'vieux.pdf', 'vieux')).id}`);
  await startUpload(alice, tower, 'en cours.pdf', new TextEncoder().encode('abc'));
  return { server, alice, tower, plan };
}
const signIn = async (server: TestServer, email = 'alice@exemple.fr'): Promise<Person> => {
  const person = server.browser() as Person;
  person.me = await person.ok('POST', '/auth/login', { email, password: PASSWORD });
  return person;
};
const read = async (person: Person, version: string, what = '') => Buffer.from(await (await fetch((await person.ok<DownloadLink>('POST', `/versions/${version}${what}/link`, {})).url)).arrayBuffer());
const keysOf = async (server: TestServer) => (await server.sql<{ key: string }>('select key from public.stored_objects where expires_at is null order by key')).map((row) => row.key);

/** Tout ce que contient la base, table par table, sauf ce qu'une restauration change exprès. */
async function content(url: string): Promise<Record<string, string>> {
  return withClient(url, async (client) => {
    const tables = (await client.query<{ name: string }>(`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname in ('public', 'auth', 'storage', 'serveur') order by 1`)).rows;
    const all: Record<string, string> = {};
    for (const { name } of tables) {
      if (['auth.sessions', 'auth.tokens', 'serveur.storage_deletions'].includes(name)) continue;
      all[name] = (await client.query<{ all: string }>(`select coalesce(string_agg(t::text, E'\\n' order by t::text), '') as all from ${name} t`)).rows[0]!.all;
    }
    const rules = await client.query<{ all: string }>(`select string_agg(p::text, E'\\n' order by p::text) as all from (select schemaname, tablename, policyname, roles, cmd, qual, with_check from pg_policies) p`);
    const rights = await client.query<{ all: string }>(`select string_agg(g::text, E'\\n' order by g::text) as all from (select table_schema, table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema in ('public', 'auth', 'storage', 'serveur') and grantee <> current_user) g`);
    return { ...all, rules: rules.rows[0]!.all, rights: rights.rows[0]!.all };
  });
}

test('aller et retour : sauvegarder, tout perdre, restaurer dans une installation vide', async () => {
  const gate = await storageGate(), folder = backupFolder(), env = { ...gate.env, BACKUP_FOLDER: folder };
  const { server, alice: owner, tower, plan } = await lived(gate), karim = await server.person('Karim');
  const keys = await keysOf(server);
  await owner.ok('POST', `/companies/${companyOf(owner)}/invitations`, { email: 'futur@exemple.fr', role: 'member' });
  const saved = await run(server.database, env, 'sauvegarde');
  assert.equal(saved.code, 0, saved.output);
  const [name, ...others] = readdirSync(folder);
  assert.deepEqual([others.length, /^\d{4}-\d\d-\d\d-\d{4}$/.test(name!)], [0, true]);
  assert.match(saved.output, new RegExp(`Sauvegarde terminée : .*${name}`));
  // Aucun mot de passe de la machine n'y est ; les comptes, si : le dossier ne se lit que par qui l'a écrit.
  assert.ok(!readFileSync(join(folder, name!, 'sauvegarde.json'), 'utf8').includes(API_PASSWORD));

  const before = await content(server.database);
  await server.sql('delete from public.stored_objects where expires_at is not null');
  // Une invitation retirée depuis reviendrait : aucune ne revient.
  assert.equal((await server.sql('delete from public.invitations returning id')).length, 1);
  const expected = await content(server.database);
  assert.notDeepEqual(before, expected);
  await server.close();
  for (const key of keys) await gate.direct.remove(key, false);

  // Une installation neuve, jamais démarrée ; puis la même, démarrée mais sans compte.
  const empty = await freshDatabase();
  const back = await run(empty, env, 'restaurer', name!);
  assert.equal(back.code, 0, back.output);
  assert.match(back.output, /Sauvegarde du .* 5 fichiers/);
  assert.deepEqual(await content(empty), expected);

  const again = await testServer({ database: empty, env: gate.env });
  const alice = await signIn(again);
  assert.deepEqual((await alice.ok<ProjectSummary[]>('GET', '/projects')).map((project) => project.name), ['Tour A']);
  const files = await alice.ok<ProjectFile[]>('GET', `/projects/${tower}/files`);
  assert.deepEqual(files.map((file) => [file.name, file.versions]), [['gros.ifc', 1], ['plan.ifc', 2]]);
  assert.ok((await read(alice, files[0]!.latest.id)).equals(big));
  assert.deepEqual([(await read(alice, plan.versions[0]!.id)).toString(), (await read(alice, plan.latest.id)).toString(), (await read(alice, plan.latest.id, '/changes')).toString()], ['une', 'deux', '{}']);
  assert.equal((await alice.ok<ProjectFile[]>('GET', `/projects/${tower}/files?trash=1`)).length, 1);
  // Les règles d'accès sont revenues avec le reste, et la vie continue.
  await (await signIn(again, karim.email)).refused('not-found', 'GET', `/projects/${tower}/files`);
  assert.equal((await upload(alice, tower, 'plan.ifc', 'trois')).latest.number, 3);
});

test('une installation qui a des comptes n’est pas remplacée sans le demander', async () => {
  const gate = await storageGate(), folder = backupFolder(), env = { ...gate.env, BACKUP_FOLDER: folder };
  const { server, alice, tower } = await lived(gate);
  assert.equal((await run(server.database, env, 'sauvegarde')).code, 0);
  const [name] = readdirSync(folder), saved = await content(server.database);
  // Après la sauvegarde : un projet et un fichier de plus, un compte de plus.
  const later = await upload(alice, tower, 'après.pdf', 'après'), marie = await server.person('Marie');
  const laterKey = (await server.sql<{ key: string }>('select o.key from public.stored_objects o join public.file_versions v on v.object_id = o.id where v.file_id = $1', [later.id]))[0]!.key;
  const now = await content(server.database);

  const refused = await run(server.database, env, 'restaurer', name!);
  assert.equal(refused.code, 1);
  assert.match(refused.output, /Sur ce serveur : 3 comptes, 2 entreprises, 1 projet, 6 fichiers\.[^]*Rien n’a été changé.*--remplacer/);
  assert.deepEqual(await content(server.database), now);

  // Le serveur tourne pendant la restauration ; le chemin est celui que complète le terminal.
  const done = await run(server.database, env, 'restaurer', `sauvegardes/${name}/`, '--remplacer');
  assert.equal(done.code, 0, done.output);
  assert.match(done.output, /va être remplacé[^]*0 remis, 5 déjà là/);
  const back = await content(server.database);
  // L'envoi en cours à la sauvegarde ne revient pas : le premier essai le vérifie table par table.
  for (const table of ['public.stored_objects', 'public.files', 'public.file_versions']) {
    delete saved[table];
    delete back[table];
  }
  assert.deepEqual(back, saved);
  // Les sessions ne reviennent pas, le compte créé depuis n'existe plus, et le serveur répond toujours.
  await alice.refused('auth', 'GET', '/me');
  await marie.refused('auth', 'POST', '/auth/login', { email: marie.email, password: PASSWORD });
  const person = await signIn(server);
  assert.deepEqual((await person.ok<ProjectFile[]>('GET', `/projects/${tower}/files`)).map((file) => file.name), ['gros.ifc', 'plan.ifc']);
  // Ce que la base ne connaît plus part au ménage, et cela seulement.
  const database = openDatabase(testConfig(server.database), quiet);
  atEnd(() => database.close());
  await emptyStorage(database, gate.direct, quiet);
  assert.equal(await gate.direct.sizeOf(laterKey), null);
  for (const key of await keysOf(server)) assert.notEqual(await gate.direct.sizeOf(key), null);
});

test('une sauvegarde interrompue ou incomplète n’a jamais l’air entière', async () => {
  const gate = await storageGate(), folder = backupFolder(), env = { ...gate.env, BACKUP_FOLDER: folder };
  const { server, plan } = await lived(gate);
  // Le stockage en panne : rien ne reste, et la commande le dit.
  gate.open = false;
  const failed = await run(server.database, env, 'sauvegarde');
  assert.equal(failed.code, 1);
  assert.match(failed.output, /Échec : Le stockage des fichiers ne répond pas/);
  assert.deepEqual(readdirSync(folder), []);
  gate.open = true;

  // Un fichier déjà perdu par le stockage : le reste est gardé, sous un nom qui le dit.
  const key = (await keysOf(server)).find((item) => item.includes(plan.versions[0]!.id))!;
  await gate.direct.remove(key, false);
  const partial = await run(server.database, env, 'sauvegarde');
  assert.equal(partial.code, 1);
  assert.match(partial.output, /absent du stockage : plan\.ifc \(projet « Tour A »\)[^]*n’est pas entière/);
  const [name, ...others] = readdirSync(folder);
  assert.deepEqual([others, name!.endsWith('.incomplet')], [[], true]);
  const empty = await freshDatabase();
  assert.match((await run(empty, env, 'restaurer', name!)).output, /n’est pas entière : 1 fichier manquait.*--incomplete/);
  const accepted = await run(empty, env, 'restaurer', name!, '--incomplete');
  assert.equal(accepted.code, 0, accepted.output);
  assert.match(accepted.output, /ne s’ouvriront pas/);

  // Un dossier sans son résumé : une sauvegarde tuée en route.
  rmSync(join(folder, name!, 'sauvegarde.json'));
  assert.match((await run(empty, env, 'restaurer', name!, '--incomplete', '--remplacer')).output, /interrompue avant la fin/);
  await gate.direct.put(key, new TextEncoder().encode('une'));
  const next = await run(server.database, env, 'sauvegarde');
  assert.equal(next.code, 0);
  assert.match(next.output, /À savoir : .*\.incomplet/);
});

test('une sauvegarde abîmée, plus récente ou inconnue : refusée avant de toucher à quoi que ce soit', async () => {
  const gate = await storageGate(), folder = backupFolder(), env = { ...gate.env, BACKUP_FOLDER: folder };
  const { server } = await lived(gate);
  assert.equal((await run(server.database, env, 'sauvegarde')).code, 0);
  const [name] = readdirSync(folder), now = await content(server.database);
  const damaged = async (pattern: RegExp, damage: (copy: string) => void) => {
    const copy = join(folder, '2020-01-01-0000');
    cpSync(join(folder, name!), copy, { recursive: true });
    damage(copy);
    const answer = await run(server.database, env, 'restaurer', '2020-01-01-0000', '--remplacer');
    assert.equal(answer.code, 1);
    assert.match(answer.output, pattern);
    assert.deepEqual(await content(server.database), now);
    rmSync(copy, { recursive: true });
  };
  const manifest = (copy: string, change: (value: Record<string, unknown>) => void) => {
    const path = join(copy, 'sauvegarde.json'), value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    change(value);
    writeFileSync(path, JSON.stringify(value));
  };
  const stored = (copy: string) => (JSON.parse(readFileSync(join(copy, 'sauvegarde.json'), 'utf8')) as { files: { key: string; size: number }[] }).files.find((file) => file.size === 3)!;
  await damaged(/base\.dump est absent ou abîmé/, (copy) => truncateSync(join(copy, 'base.dump'), 100));
  await damaged(/est absent : la copie/, (copy) => rmSync(join(copy, 'fichiers', stored(copy).key)));
  await damaged(/version plus récente du serveur \(999_demain\.sql\)/, (copy) => manifest(copy, (value) => { value.migrations = [...migrations().map((file) => file.name), '999_demain.sql']; }));
  await damaged(/Nom de fichier inattendu/, (copy) => manifest(copy, (value) => { value.files = [{ key: '../../etc/passwd', size: 1, sha256: '' }]; }));
  // Même taille, autre contenu : vu quand le fichier doit être remis, et ce qui venait de l'être repart.
  const empty = await freshDatabase();
  const file = stored(join(folder, name!));
  writeFileSync(join(folder, name!, 'fichiers', file.key), 'xyz');
  for (const key of await keysOf(server)) await gate.direct.remove(key, false);
  const changed = await run(empty, env, 'restaurer', name!);
  assert.equal(changed.code, 1);
  assert.match(changed.output, /son contenu n’est plus celui de la sauvegarde/);
  for (const key of await keysOf(server)) assert.equal(await gate.direct.sizeOf(key), null);
  assert.equal((await withClient(empty, (client) => client.query(`select to_regclass('auth.users') as t`))).rows[0]!.t, null);

  assert.match((await run(empty, env, 'restaurer')).output, new RegExp(`Dites laquelle.*${name}`));
  assert.match((await run(empty, env, 'restaurer', 'autre')).output, /n’est pas une sauvegarde/);
  assert.match((await run(empty, env, 'restorer')).output, /Commandes : « sauvegarde »/);
  assert.match((await run(empty, env, 'restaurer', name!, '--force')).output, /Option inconnue : --force/);
});

test('un échec pendant le remplacement de la base ne change rien', async () => {
  const gate = await storageGate(), folder = backupFolder(), env = { ...gate.env, BACKUP_FOLDER: folder };
  const { server } = await lived(gate);
  assert.equal((await run(server.database, env, 'sauvegarde')).code, 0);
  const [name] = readdirSync(folder), now = await content(server.database), keys = await keysOf(server);
  // pg_restore meurt après avoir écrit une partie de la base : le script s'arrête sans son « commit ».
  const tools = mkdtempSync(join(tmpdir(), 'outils-'));
  after(() => rmSync(tools, { recursive: true }));
  writeFileSync(join(tools, 'pg_restore'), `#!/bin/sh\necho 'create schema auth; create table public.a_moitie (id int);'\nexit 1\n`);
  chmodSync(join(tools, 'pg_restore'), 0o755);
  const failed = await run(server.database, { ...env, PATH: `${tools}:${process.env.PATH}` }, 'restaurer', name!, '--remplacer');
  assert.equal(failed.code, 1);
  assert.match(failed.output, /la base n’a pas été changée[^]*pg_restore a échoué/);
  assert.deepEqual(await content(server.database), now);
  for (const key of keys) assert.notEqual(await gate.direct.sizeOf(key), null);

  // pg_dump meurt : rien ne reste. Et le mot de passe de la base n'est pas dans ses arguments, que toute la machine peut lire.
  writeFileSync(join(tools, 'pg_dump'), `#!/bin/sh\necho "$@" > '${join(tools, 'arguments')}'\necho 'disque plein' >&2\nexit 1\n`);
  chmodSync(join(tools, 'pg_dump'), 0o755);
  const undone = await run(server.database, { ...env, PATH: `${tools}:${process.env.PATH}` }, 'sauvegarde');
  assert.equal(undone.code, 1);
  assert.match(undone.output, /pg_dump a échoué : disque plein/);
  assert.deepEqual(readdirSync(folder), [name]);
  const seen = readFileSync(join(tools, 'arguments'), 'utf8'), url = new URL(server.database);
  assert.ok(url.password !== '' && seen.includes(url.pathname.slice(1)) && !seen.includes(`:${url.password}@`), seen);

  // Une base qui sert à autre chose.
  const other = await freshDatabase();
  await withClient(other, (client) => client.query('create table public.compta (id int)'));
  const refused = await run(other, env, 'restaurer', name!, '--remplacer');
  assert.equal(refused.code, 1);
  assert.match(refused.output, /sert déjà à autre chose \(public\.compta\)/);
  // Un dossier absent, ou où l'on ne peut pas écrire.
  assert.match((await run(server.database, { ...env, BACKUP_FOLDER: join(folder, 'nulle-part') }, 'sauvegarde')).output, /n’existe pas/);
});
