// Mettre la base à jour au démarrage : le socle (ce que Supabase fournirait), les migrations communes avec Supabase
// (supabase/migrations/), puis celles du serveur. Chacune une seule fois, dans sa transaction ; son empreinte est gardée, et un fichier
// changé après coup est refusé : la base et le code ne diraient plus la même chose. Plusieurs copies du serveur peuvent démarrer
// ensemble : un verrou les met en file.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import type { Config } from './config.ts';
import { connection } from './db.ts';
import type { Log } from './log.ts';

const OWN = join(import.meta.dirname, '../migrations');
const SHARED = join(import.meta.dirname, '../../supabase/migrations');
/** Un nombre à nous, au hasard : le même pour toutes les copies du serveur. */
const LOCK = 7_341_902_266;

interface Migration { name: string; sql: string; sha256: string }

/** Les fins de ligne de Windows sont ramenées à celles de Linux : le même fichier, pris sur l'un ou l'autre, a la même empreinte. */
export const readMigrations = (folder: string, keep: (name: string) => boolean): Migration[] => readdirSync(folder).filter((name) => name.endsWith('.sql') && keep(name)).sort().map((name) => {
  const sql = readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n');
  return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') };
});

export const migrations = (): Migration[] => [...readMigrations(OWN, (name) => name.startsWith('0')), ...readMigrations(SHARED, () => true), ...readMigrations(OWN, (name) => !name.startsWith('0'))];

export async function migrate(config: Pick<Config, 'ownerUrl' | 'apiPassword'>, log: Log, files: readonly Migration[] = migrations()): Promise<void> {
  // Une migration peut attendre une autre copie du serveur, ou travailler longtemps : pas de limite de durée ici.
  const client = new pg.Client({ ...connection(config.ownerUrl), options: '-c timezone=UTC -c statement_timeout=0 -c client_min_messages=warning' });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK]);
    await client.query('create schema if not exists serveur');
    await client.query('create table if not exists serveur.migrations (name text primary key, sha256 text not null, applied_at timestamptz not null default now())');
    const done = new Map((await client.query<{ name: string; sha256: string }>('select name, sha256 from serveur.migrations')).rows.map((row) => [row.name, row.sha256]));

    for (const name of done.keys()) {
      if (!files.some((file) => file.name === name)) throw new Error(`La base vient d’une version plus récente du serveur (migration ${name}) : lancez cette version, ou restaurez une sauvegarde.`);
    }
    for (const file of files) {
      const known = done.get(file.name);
      if (known === file.sha256) continue;
      if (known) throw new Error(`La migration ${file.name} a changé depuis qu’elle a été appliquée : remettez le fichier d’origine, et écrivez le changement dans une nouvelle migration.`);
      await client.query('begin');
      try {
        await client.query(file.sql);
        await client.query('insert into serveur.migrations (name, sha256) values ($1, $2)', [file.name, file.sha256]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`La migration ${file.name} a échoué ; rien n’en a été gardé. ${(error as Error).message}`, { cause: error });
      }
      log('info', 'migration', { name: file.name });
    }
    await apiRole(client, config.apiPassword);
  } finally {
    // Fermer la connexion rend aussi le verrou.
    await client.end();
  }
}

/**
 * Le rôle de connexion des personnes : aucun droit propre (`noinherit`), seulement celui de devenir `authenticated`. Son mot de passe
 * suit le réglage à chaque démarrage. Les rôles sont communs à toutes les bases du serveur PostgreSQL : deux bases qui démarrent
 * ensemble peuvent se gêner sur cette ligne, on réessaie alors.
 */
async function apiRole(client: pg.Client, password: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { rows } = await client.query(`select 1 from pg_roles where rolname = 'api'`);
      await client.query(`${rows.length ? 'alter' : 'create'} role api login noinherit password ${client.escapeLiteral(password)}`);
      const member = await client.query(`select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid join pg_roles r on r.oid = m.member where g.rolname = 'authenticated' and r.rolname = 'api'`);
      if (member.rows.length === 0) await client.query('grant authenticated to api');
      return;
    } catch (error) {
      const { code, message } = error as { code?: string; message: string };
      const busy = code === '42710' || code === '23505' || /tuple concurrently updated/.test(message);
      if (!busy || attempt >= 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

/** Attend que la base réponde : au premier démarrage, elle met quelques secondes à se créer. */
export async function waitForDatabase(url: string, log: Log, limitMs = 120_000): Promise<void> {
  const end = Date.now() + limitMs;
  for (let warned = false; ;) {
    const client = new pg.Client({ ...connection(url), connectionTimeoutMillis: 5000 });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query('select 1');
      return;
    } catch (error) {
      if (Date.now() > end) throw new Error(`La base ne répond pas depuis ${Math.round(limitMs / 1000)} secondes : ${(error as Error).message}`, { cause: error });
      if (!warned) log('info', 'database.wait', { reason: (error as { code?: string }).code ?? (error as Error).message });
      warned = true;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } finally {
      await client.end().catch(() => {});
    }
  }
}
