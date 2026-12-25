// L'activité d'une entreprise, lue par ses administrateurs. Presque tout est écrit par la base elle-même (server/migrations/
// 120_activite.sql). L'usage des outils n'est enregistré nulle part.

import { ACTIVITY_LABELS, type ActivityAction, type ActivityEntry } from '../../src/platform/contract.ts';
import { companyFor } from './access.ts';
import type { Db } from './db.ts';
import { invalid } from './errors.ts';
import { asMe, type App, type Request, type Services } from './http.ts';
import { idOf, isUuid } from './validate.ts';

const PAGE = 100, PAGE_MAX = 500, CSV_MAX = 50_000;

const isAction = (value: string): value is ActivityAction => Object.hasOwn(ACTIVITY_LABELS, value);

interface Filter { before: string | null; projectId: string | null; userId: string | null; action: string | null }

function filterOf(c: Request): Filter {
  const id = (name: string, label: string) => {
    const value = c.req.query(name) || null;
    if (value && !isUuid(value)) throw invalid(`${label} : identifiant attendu.`);
    return value;
  };
  const action = c.req.query('action') || null, before = c.req.query('before') || null;
  if (action && !isAction(action)) throw invalid('Action inconnue.');
  if (before && !isUuid(before) && Number.isNaN(Date.parse(before))) throw invalid('before : l’identifiant de la dernière ligne reçue, ou une date, est attendu.');
  return { before, projectId: id('projectId', 'Projet'), userId: id('userId', 'Personne'), action };
}

/** Du plus récent au plus ancien. `before` : la dernière ligne déjà reçue (plusieurs lignes ont parfois la même heure), ou une date. */
const readActivity = (db: Db, companyId: string, { before, projectId, userId, action }: Filter, limit: number): Promise<ActivityEntry[]> => db.rows<ActivityEntry>(
  `select a.id, a.at, a.actor_name as actor, a.actor as "actorId", a.action, a.project_id as "projectId", a.project_name as "projectName", a.subject, a.details
   from public.activity a
   where a.organisation_id = $1
     and ($2::uuid is null or (a.at, a.id) < (select b.at, b.id from public.activity b where b.id = $2))
     and ($3::timestamptz is null or a.at < $3)
     and ($4::uuid is null or a.project_id = $4) and ($5::uuid is null or a.actor = $5) and ($6::text is null or a.action = $6)
   order by a.at desc, a.id desc limit $7`,
  [companyId, isUuid(before) ? before : null, before && !isUuid(before) ? new Date(before).toISOString() : null, projectId, userId, action, limit]);

/** Une case de CSV. Un texte qui commence comme une formule serait calculé par le tableur : une apostrophe l'en empêche. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function activityRoutes(app: App, services: Services): void {
  app.get('/companies/:id/activity', async (c) => {
    const id = idOf(c.req.param('id'));
    const filter = filterOf(c);
    const limit = Math.trunc(Number(c.req.query('limit') || PAGE));
    if (!(limit >= 1 && limit <= PAGE_MAX)) throw invalid(`limit : de 1 à ${PAGE_MAX}.`);
    return c.json(await asMe(c, services, async (db) => {
      await companyFor(db, id, 'admin');
      return readActivity(db, id, filter, limit);
    }));
  });

  // Point-virgule et marque d'ordre des octets : ce qu'attend Excel en français pour s'ouvrir sans réglage.
  app.get('/companies/:id/activity.csv', async (c) => {
    const id = idOf(c.req.param('id'));
    const filter = filterOf(c);
    const entries = await asMe(c, services, async (db) => {
      await companyFor(db, id, 'admin');
      return readActivity(db, id, filter, CSV_MAX);
    });
    const lines = [
      ['Date (UTC)', 'Personne', 'Action', 'Projet', 'Concerne', 'Détails'],
      ...entries.map((entry) => [entry.at, entry.actor, ACTIVITY_LABELS[entry.action] ?? entry.action, entry.projectName ?? '', entry.subject, Object.entries(entry.details).map(([name, value]) => `${name} : ${value}`).join(', ')]),
    ];
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="activite-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(`\uFEFF${lines.map((line) => line.map(csvCell).join(';')).join('\r\n')}\r\n`);
  });
}
