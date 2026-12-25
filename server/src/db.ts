// L'accès à la base, par deux connexions :
// - `asUser` : le rôle `api`, qui n'a aucun droit propre, prend le rôle `authenticated` et l'identité de la personne pour une
//   transaction. PostgreSQL décide alors de tout ce qu'elle voit et change (row-level security) : une vérification oubliée dans le
//   code n'ouvre rien ;
// - `system` : la connexion propriétaire, qui voit tout. Réservée à ce qui n'a pas encore de personne (connexion, invitation,
//   ménage) ou qui ne la concerne pas seule (administration du serveur). Toute route qui s'en sert vérifie elle-même le droit.

import pg from 'pg';
import type { Config } from './config.ts';
import type { Log } from './log.ts';
import { errorDetails } from './log.ts';

/** Une transaction ouverte. */
export interface Db {
  rows<T>(sql: string, values?: readonly unknown[]): Promise<T[]>;
  /** La première ligne ; undefined s'il n'y en a pas. */
  first<T>(sql: string, values?: readonly unknown[]): Promise<T | undefined>;
  /** Le nombre de lignes touchées. */
  run(sql: string, values?: readonly unknown[]): Promise<number>;
}

export interface Database {
  asUser<T>(userId: string, work: (db: Db) => Promise<T>): Promise<T>;
  /** `actor` : la personne au nom de qui le serveur agit (auteur des lignes, activité). Elle ne change pas les droits, qui sont tous. */
  system<T>(work: (db: Db) => Promise<T>, actor?: string): Promise<T>;
  close(): Promise<void>;
}

// Les dates sortent en ISO 8601 et les grands entiers en nombres (tailles, compteurs : loin sous 2^53), comme le veut le contrat.
const isoDate = (value: string) => new Date(pg.types.getTypeParser(pg.types.builtins.TIMESTAMPTZ)(value) as unknown as Date).toISOString();
const types = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (oid === pg.types.builtins.TIMESTAMPTZ) return isoDate;
    if (oid === pg.types.builtins.INT8) return Number;
    if (oid === pg.types.builtins.DATE) return String;
    return pg.types.getTypeParser(oid, format as 'text');
  }) as typeof pg.types.getTypeParser,
};

/**
 * L'adresse telle que la bibliothèque `pg` doit la recevoir. Pour elle, `sslmode=require` exige un certificat signé par une autorité
 * publique ; pour tous les outils de PostgreSQL, il demande seulement de chiffrer, et c'est ce qu'écrivent les hébergeurs. Le réglage qui
 * lui rend ce sens n'est connu que d'elle : pg_dump et psql le refusent, ils reçoivent l'adresse d'origine.
 */
function driverUrl(url: string): string {
  const target = new URL(url);
  if (target.searchParams.has('sslmode') && !target.searchParams.has('uselibpqcompat')) target.searchParams.set('uselibpqcompat', 'true');
  return target.href;
}

/** Les réglages communs des connexions : heures en UTC, et aucune requête ni transaction oubliée qui bloque les autres. */
export const connection = (url: string): pg.ClientConfig => ({
  connectionString: driverUrl(url),
  application_name: 'viewer-bim',
  connectionTimeoutMillis: 10_000,
  options: '-c timezone=UTC -c statement_timeout=20000 -c lock_timeout=10000 -c idle_in_transaction_session_timeout=30000',
  types,
});

const wrap = (client: pg.PoolClient): Db => ({
  rows: async <T>(sql: string, values: readonly unknown[] = []) => (await client.query(sql, [...values])).rows as T[],
  first: async <T>(sql: string, values: readonly unknown[] = []) => (await client.query(sql, [...values])).rows[0] as T | undefined,
  run: async (sql, values = []) => (await client.query(sql, [...values])).rowCount ?? 0,
});

async function transaction<T>(pool: pg.Pool, prepare: (client: pg.PoolClient) => Promise<unknown>, work: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  // La base peut couper la connexion entre deux requêtes : sans personne pour l'entendre, l'évènement arrêterait le serveur entier.
  const cut = (error: Error) => { broken = error; };
  client.on('error', cut);
  try {
    await client.query('begin');
    await prepare(client);
    const result = await work(wrap(client));
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch((failure: Error) => { broken = failure; });
    throw error;
  } finally {
    client.off('error', cut);
    // Une connexion dont l'annulation a échoué ne retourne pas dans la réserve : elle porterait encore l'identité de la personne.
    client.release(broken);
  }
}

export function openDatabase(config: Pick<Config, 'ownerUrl' | 'apiUrl'>, log: Log): Database {
  const owner = new pg.Pool({ ...connection(config.ownerUrl), max: 10 });
  const api = new pg.Pool({ ...connection(config.apiUrl), max: 20 });
  // Une connexion au repos coupée par la base n'arrête pas le serveur : la suivante en ouvre une autre.
  for (const pool of [owner, api]) pool.on('error', (error) => log('warn', 'database.connection', errorDetails(error)));

  return {
    asUser: (userId, work) => transaction(api, (client) => client.query(
      `select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)`,
      [JSON.stringify({ sub: userId, role: 'authenticated' })]), work),
    system: (work, actor) => transaction(owner, (client) => (actor ? actAs(wrap(client), actor) : Promise.resolve()), work),
    close: async () => { await Promise.all([owner.end(), api.end()]); },
  };
}

/** Dans une transaction `system` : la suite se fait au nom de cette personne. */
export const actAs = (db: Db, userId: string) => db.run(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId })]);
