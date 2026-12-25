// Le ménage, toutes les dix minutes : ce qui est périmé disparaît. Une copie du serveur à la fois, les autres passent leur tour.

import type { Database, Db } from './db.ts';
import { errorDetails, type Log } from './log.ts';
import type { Storage } from './storage.ts';

const EVERY_MS = 10 * 60_000;

/** Chaque tâche rend le nombre de lignes retirées. */
const TASKS: Readonly<Record<string, (db: Db) => Promise<number>>> = {
  sessions: (db) => db.run('delete from auth.sessions where expires_at < now()'),
  tokens: (db) => db.run('delete from auth.tokens where expires_at < now()'),
  attempts: (db) => db.run(`delete from auth.attempts where at < now() - interval '1 hour'`),
  invitations: (db) => db.run(`delete from public.invitations where expires_at < now()`),
  activity: (db) => db.run(`delete from public.activity where at < now() - interval '12 months'`),
  // Un envoi jamais fini rend sa place, une corbeille se vide, un projet supprimé finit de disparaître. Le contenu suit : `emptyStorage`.
  uploads: (db) => db.run('delete from public.stored_objects where expires_at < now()'),
  trash: (db) => db.run(`delete from public.files where deleted_at < now() - interval '30 days'`),
  projects: (db) => db.run(`delete from public.projects where deleted_at < now() - interval '30 days'`),
  // Les images du suivi de chantier que plus aucune ligne vivante ne montre. Trente jours aussi : un appareil hors ligne peut avoir déposé
  // l'image et pas encore sa ligne.
  photos: (db) => db.run(
    `delete from storage.objects o where o.bucket_id = 'photos' and o.created_at < now() - interval '30 days'
       and not exists (select 1 from public.photos p join public.topics t on t.id = p.topic_id where p.path = o.name and coalesce(least(p.deleted_at, t.deleted_at), 'infinity') > now() - interval '30 days')
       and not exists (select 1 from public.plans p where p.path = o.name and coalesce(p.deleted_at, 'infinity') > now() - interval '30 days')`),
  // Un appel à l'assistant que l'arrêt du serveur a coupé : son estimation reste, elle ne sera plus remplacée.
  aiPending: (db) => db.run(`update public.ai_calls set pending = false where pending and at < now() - interval '10 minutes'`),
  // Les écrans montrent douze mois.
  ai: (db) => db.run(`delete from public.ai_calls where at < date_trunc('month', now(), 'UTC') - interval '12 months'`),
  // Une adresse jamais confirmée ne reste pas ici pour toujours. Trente jours laissent à l'administrateur le temps de valider.
  accounts: async (db) => (await db.rows(`select private.remove_pending_account(id) from auth.users where email_confirmed_at is null and created_at < now() - interval '30 days'`)).length,
};

/**
 * Le verrou du contenu : partagé par chaque effacement, pris en entier par une sauvegarde ou une restauration (backup.ts). Ce qu'elles
 * lisent ou remettent ne peut donc pas disparaître pendant qu'elles travaillent.
 */
export const STORAGE_LOCK = `hashtextextended('storage', 0)`;

/** Efface le contenu suivant ; faux s'il n'y en a plus, ou si une sauvegarde est en cours. */
const removeNext = (database: Database, storage: Storage, failed: (key: string) => void) => database.system(async (db) => {
  // Seule exception à « pas d'appel au stockage pendant une transaction » : elle ne tient que ce verrou et la ligne de la file.
  await db.run('set local idle_in_transaction_session_timeout = 0');
  if (!(await db.first<{ yes: boolean }>(`select pg_try_advisory_xact_lock_shared(${STORAGE_LOCK}) as yes`))?.yes) return false;
  const next = await db.first<{ key: string; unfinished: boolean }>(
    `select key, unfinished from serveur.storage_deletions where tried_at is null or tried_at < now() - interval '5 minutes'
     order by tried_at nulls first, asked_at limit 1 for update skip locked`);
  if (!next) return false;
  try {
    await storage.remove(next.key, next.unfinished);
  } catch (error) {
    failed(next.key);
    throw error;
  }
  await db.run('delete from serveur.storage_deletions where key = $1', [next.key]);
  return true;
});

/**
 * Efface du stockage ce que la base ne connaît plus. La demande n'est retirée qu'après la réponse du stockage : s'il est en panne, elle
 * attend le passage suivant, derrière les autres.
 */
export async function emptyStorage(database: Database, storage: Storage, log: Log): Promise<void> {
  let removed = 0, refused: string | undefined;
  try {
    while (await removeNext(database, storage, (key) => { refused = key; })) removed++;
  } catch (error) {
    log('error', 'sweep.failed', { task: 'storage', ...errorDetails(error) });
    if (refused) await database.system((db) => db.run('update serveur.storage_deletions set tried_at = now() where key = $1', [refused])).catch(() => {});
  }
  if (removed > 0) log('info', 'sweep', { task: 'storage', removed });
}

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
export function startSweeper(database: Database, storage: Storage, log: Log): () => Promise<void> {
  const pass = async () => {
    await sweep(database, log);
    await emptyStorage(database, storage, log);
  };
  let running = pass();
  const timer = setInterval(() => { running = running.then(pass); }, EVERY_MS);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
