// Le ménage, toutes les dix minutes : ce qui est périmé disparaît. Une copie du serveur à la fois, les autres passent leur tour.

import type { Database, Db } from './db.ts';
import { errorDetails, type Log } from './log.ts';

const EVERY_MS = 10 * 60_000;

/** Chaque tâche rend le nombre de lignes retirées. */
const TASKS: Readonly<Record<string, (db: Db) => Promise<number>>> = {
  sessions: (db) => db.run('delete from auth.sessions where expires_at < now()'),
  tokens: (db) => db.run('delete from auth.tokens where expires_at < now()'),
  attempts: (db) => db.run(`delete from auth.attempts where at < now() - interval '1 hour'`),
  invitations: (db) => db.run(`delete from public.invitations where expires_at < now()`),
  activity: (db) => db.run(`delete from public.activity where at < now() - interval '12 months'`),
  // Une adresse jamais confirmée ne reste pas ici pour toujours. Trente jours laissent à l'administrateur le temps de valider.
  accounts: async (db) => (await db.rows(`select private.remove_pending_account(id) from auth.users where email_confirmed_at is null and created_at < now() - interval '30 days'`)).length,
};

export async function sweep(database: Database, log: Log): Promise<void> {
  for (const [name, task] of Object.entries(TASKS)) {
    try {
      // Une transaction par tâche : l'échec de l'une n'annule pas les autres.
      const removed = await database.system(async (db) => {
        const mine = await db.first<{ yes: boolean }>(`select pg_try_advisory_xact_lock(hashtextextended('sweep:' || $1, 0)) as yes`, [name]);
        return mine?.yes ? task(db) : 0;
      });
      if (removed > 0) log('info', 'sweep', { task: name, removed });
    } catch (error) {
      log('error', 'sweep.failed', { task: name, ...errorDetails(error) });
    }
  }
}

/** Rend de quoi l'arrêter ; l'arrêt attend le passage en cours. */
export function startSweeper(database: Database, log: Log): () => Promise<void> {
  let running = sweep(database, log);
  const timer = setInterval(() => { running = running.then(() => sweep(database, log)); }, EVERY_MS);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
