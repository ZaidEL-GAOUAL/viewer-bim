// La base : migrations, démarrage à plusieurs, règles d'accès du suivi de chantier au complet, droits du rôle `api`.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import pg from 'pg';
import { connection, openDatabase } from '../src/db.ts';
import { migrate, migrations, readMigrations } from '../src/migrate.ts';
import { atEnd, freshDatabase, testConfig, testServer, withClient } from './helpers.ts';

const quiet = () => {};

test('policies.sql passe au complet, toutes les migrations appliquées', async () => {
  const url = await freshDatabase();
  await migrate(testConfig(url), quiet);
  const sql = readFileSync(join(import.meta.dirname, 'policies.sql'), 'utf8');
  const notices: string[] = [];
  await withClient(url, async (client) => {
    client.on('notice', (notice) => notices.push(notice.message ?? ''));
    await client.query(sql);
  });
  assert.ok(notices.includes('policies.sql : tout est vérifié'), notices.join('\n'));
});

test('deux copies du serveur démarrent ensemble sur une base vide', async () => {
  const database = await freshDatabase();
  const [first, second] = await Promise.all([testServer({ database }), testServer({ database })]);
  assert.equal((await first.browser().send('GET', '/health')).status, 200);
  assert.equal((await second.browser().send('GET', '/health')).status, 200);
  const [row] = await first.sql<{ count: string }>('select count(*) from serveur.migrations');
  assert.equal(Number(row!.count), migrations().length);
  // Chaque migration n'a été appliquée que par une des deux.
  const applied = [...first.lines, ...second.lines].filter((line) => line.event === 'migration').map((line) => line.details.name);
  assert.equal(new Set(applied).size, applied.length);
  // Les deux liens de première installation valent, jusqu'à ce que l'un serve.
  const [a, b] = [first, second].map((server) => server.lines.find((line) => line.event === 'setup')!.details.link as string);
  assert.notEqual(a, b);
  await first.admin();
  const late = await second.browser().refused('not-found', 'POST', '/auth/setup', { token: b!.split('=')[1], displayName: 'X', email: 'x@exemple.fr', password: 'un mot de passe assez long' });
  assert.match(late.error, /plus valable/);
});

test('une migration changée après coup, ou inconnue, est refusée', async () => {
  const config = testConfig(await freshDatabase());
  await migrate(config, quiet);
  const files = migrations();
  const changed = files.map((file, index) => (index === 1 ? { ...file, sha256: 'autre' } : file));
  await assert.rejects(migrate(config, quiet, changed), /a changé depuis/);
  await assert.rejects(migrate(config, quiet, files.slice(0, -1)), /version plus récente/);
  await migrate(config, quiet);
});

test('les migrations du suivi de chantier gardent leur nom, leur empreinte et leur place : une base déjà installée les reconnaît', () => {
  const files = migrations().map((file) => [file.name, file.sha256]);
  assert.equal(files[0]![0], '000_socle.sql');
  assert.deepEqual(files.slice(1, 3), [
    ['20261115120000_suivi_de_chantier.sql', 'e035818de83afc0b7df098cabd6ca678a45fc12520f4761612a30ab590698c1e'],
    ['20261226100000_compte_supprime.sql', 'c6bcfe62619ab548da3de8f57bdb0427b968db2946579adca42c40bed3aaf081'],
  ]);
  assert.equal(files[3]![0], '100_comptes.sql');
});

test('une migration a la même empreinte avec les fins de ligne de Windows', () => {
  const folder = mkdtempSync(join(tmpdir(), 'migrations-'));
  after(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, '1.sql'), 'select 1;\nselect 2;\n');
  writeFileSync(join(folder, '2.sql'), 'select 1;\r\nselect 2;\r\n');
  const [linux, windows] = readMigrations(folder, () => true);
  assert.deepEqual([windows!.sha256, windows!.sql], [linux!.sha256, linux!.sql]);
});

test('sslmode a pour la base le sens que lui donnent les hébergeurs', () => {
  const ssl = (query: string) => (new pg.Client(connection(`postgres://u:p@h/b${query}`)) as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl;
  // Chiffrer, sans exiger un certificat d'autorité publique.
  assert.deepEqual(ssl('?sslmode=require'), { rejectUnauthorized: false });
  // Vérifier vraiment, quand c'est demandé.
  assert.deepEqual(ssl('?sslmode=verify-full'), {});
  assert.deepEqual(ssl('?sslmode=require&uselibpqcompat=false'), {});
  assert.equal(ssl('?sslmode=disable'), false);
  assert.ok(!ssl(''));
});

test('une migration qui échoue ne laisse rien', async () => {
  const url = await freshDatabase();
  const bad = { name: '999_essai.sql', sql: 'create table public.moitie (id int); select 1/0;', sha256: 'x' };
  await assert.rejects(migrate(testConfig(url), quiet, [...migrations(), bad]), /999_essai.sql a échoué/);
  const [row] = await withClient(url, async (client) => (await client.query(`select to_regclass('public.moitie') as t, (select count(*)::int from serveur.migrations) as n`)).rows);
  assert.equal(row.t, null);
  assert.equal(row.n, migrations().length);
});

test('le rôle api n’a aucun droit propre, et une personne connectée aucun droit sur auth ni l’activité', async () => {
  const url = await freshDatabase();
  const config = testConfig(url);
  await migrate(config, quiet);
  await withClient(config.apiUrl, async (client) => {
    const denied = (sql: string) => assert.rejects(client.query(sql), (error: { code?: string }) => error.code === '42501', sql);
    await denied('select * from public.projects');
    await denied('select * from auth.users');
    await denied('create table public.x (id int)');
    await client.query(`set role authenticated`);
    for (const table of ['users', 'sessions', 'tokens', 'attempts']) await denied(`select * from auth.${table}`);
    await denied(`insert into public.activity (organisation_id, action) values (gen_random_uuid(), 'sign-in')`);
    await denied(`update public.activity set subject = ''`);
    await denied('delete from public.activity');
    await denied(`select private.log_activity(gen_random_uuid(), 'sign-in', '')`);
    await denied(`select private.remove_company(gen_random_uuid())`);
    await denied(`select private.remove_pending_account(gen_random_uuid())`);
    await denied('select token_hash from public.invitations');
    await denied(`insert into public.organisations (id, name, tokens_max) values (gen_random_uuid(), 'x', 1)`);
    await denied(`insert into public.organisations (id, name, kind) values (gen_random_uuid(), 'x', 'personal')`);
    await denied(`update public.organisations set tokens_max = 1`);
    await denied(`update public.organisations set suspended_at = null`);
    await denied(`insert into public.projects (id, organisation_id, name, token_limit) values (gen_random_uuid(), gen_random_uuid(), 'x', 1)`);
    await denied(`insert into public.organisation_members (organisation_id, user_id, role) values (gen_random_uuid(), gen_random_uuid(), 'owner')`);
    await denied(`update public.company_profiles set organisation_id = gen_random_uuid()`);
    await denied('select * from serveur.migrations');
  });
});

test('chaque table de public a ses règles d’accès, et aucune fonction de private n’est ouverte à tous', async () => {
  const url = await freshDatabase();
  await migrate(testConfig(url), quiet);
  await withClient(url, async (client) => {
    const open = await client.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`);
    assert.deepEqual(open.rows, []);
    const callable = await client.query(`select proname from pg_proc where pronamespace = 'private'::regnamespace and has_function_privilege('anon', oid, 'execute')`);
    assert.deepEqual(callable.rows, []);
  });
});

test('la base perdue en route : 503 partout, et le serveur reste debout', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const name = new URL(server.database).pathname.slice(1);
  await withClient(process.env.TEST_DATABASE_URL!, (client) => client.query(`drop database ${name} with (force)`));
  for (const path of ['/health', '/instance', '/projects']) await alice.refused('unavailable', 'GET', path);
  assert.ok(server.lines.some((line) => line.event === 'failure'));
});

test('une connexion coupée au milieu d’une transaction : un refus, pas l’arrêt du serveur', async () => {
  const url = await freshDatabase();
  await migrate(testConfig(url), quiet);
  const database = openDatabase(testConfig(url), quiet);
  atEnd(() => database.close());
  await assert.rejects(database.system(async (db) => {
    const { pid } = (await db.first<{ pid: number }>('select pg_backend_pid() as pid'))!;
    // Coupée pendant que rien n'est demandé : c'est là que personne n'écoute.
    await withClient(url, (client) => client.query('select pg_terminate_backend($1)', [pid]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await db.first('select 1');
  }));
  assert.deepEqual(await database.system((db) => db.first('select 1 as vivant')), { vivant: 1 });
});
