// Ne pas dépasser une limite : la place d'un projet, les jetons du mois. La base compte ce qui est déjà pris, réservations comprises, sous
// un verrou par entreprise gardé jusqu'à la fin de la transaction ; ici, on décide et on écrit la phrase du refus. La réservation doit
// être écrite dans la même transaction, sinon le verrou ne protège rien.

import { bytes, count, nextReset } from '../../src/platform/format.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { notFound, Refusal } from './errors.ts';
import type { Services } from './http.ts';
import { limitsOf, type LimitColumns } from './limits.ts';

/** Un refus pour limite atteinte, avec ce qu'il faut pour l'écrire dans l'activité de l'entreprise. */
export class LimitReached extends Refusal {
  readonly note: { companyId: string; projectId: string | null; subject: string; limit: number };

  constructor(message: string, note: LimitReached['note']) {
    super('limit', message);
    this.note = note;
  }
}

type Used = LimitColumns & {
  company_id: string; company_name: string;
  used: number; project_limit: number | null; project_used: number; member_limit: number | null; member_used: number;
};
type Scope = 'company' | 'project' | 'member';

/** La première limite que cette demande dépasserait, de la plus large à la plus étroite. */
function exceeded(row: Used, companyLimit: number, amount: number): { scope: Scope; limit: number; left: number } | undefined {
  const all: [Scope, number, number | null][] = [['company', row.used, companyLimit], ['project', row.project_used, row.project_limit], ['member', row.member_used, row.member_limit]];
  for (const [scope, used, limit] of all) if (limit !== null && used + amount > limit) return { scope, limit, left: Math.max(0, limit - used) };
  return undefined;
}

const SPACE: Readonly<Record<Scope, string>> = { company: 'Espace de l’entreprise', project: 'Espace du projet', member: 'Espace de la personne' };
const TOKENS: Readonly<Record<Scope, string>> = { company: 'Jetons de l’entreprise', project: 'Jetons du projet', member: 'Jetons de la personne' };

/** Verrouille la place de l'entreprise et refuse si `size` octets de plus n'y tiennent pas. Rend l'entreprise du projet. */
export async function checkSpace(db: Db, config: Config, projectId: string, size: number): Promise<string> {
  if (size > config.maxFile) throw new Refusal('limit', `Ce fichier fait ${bytes(size)} : ce serveur accepte ${bytes(config.maxFile)} au plus par fichier.`);
  const row = await db.first<Used>('select * from private.lock_space($1)', [projectId]);
  if (!row) throw notFound();
  const over = exceeded(row, limitsOf(row, config).storage, size);
  if (!over) return row.company_id;
  const where = { company: row.kind === 'personal' ? 'dans votre espace personnel' : `dans l’espace de « ${row.company_name} »`, project: 'dans ce projet', member: 'dans l’espace qui vous est attribué' }[over.scope];
  throw new LimitReached(
    `Pas assez de place ${where} : il reste ${bytes(over.left)}, il en faut ${bytes(size)}. Un fichier à la corbeille compte jusqu’à sa suppression définitive${row.kind === 'personal' ? '' : ' ; un administrateur de l’entreprise peut changer la limite'}.`,
    { companyId: row.company_id, projectId, subject: SPACE[over.scope], limit: over.limit });
}

/** Verrouille les jetons de l'entreprise et refuse si `amount` de plus dépassent une limite du mois. */
export async function checkTokens(db: Db, config: Config, companyId: string, projectId: string | null, amount: number): Promise<void> {
  const row = await db.first<Used>('select * from private.lock_tokens($1, $2)', [companyId, projectId]);
  if (!row) throw notFound();
  const over = exceeded(row, limitsOf(row, config).tokens, amount);
  if (!over) return;
  const whose = { company: `de « ${row.company_name} »`, project: 'de ce projet', member: 'qui vous sont attribués' }[over.scope];
  throw new LimitReached(
    `Il ne reste pas assez de jetons ce mois-ci parmi ceux ${whose} (${count(over.limit)} par mois). Le compte repart de zéro le ${nextReset()} ; les commandes courantes de l’assistant n’en utilisent pas.`,
    { companyId, projectId, subject: TOKENS[over.scope], limit: over.limit });
}

/**
 * Fait `work` et, si une limite l'arrête, l'écrit dans l'activité de l'entreprise : une ligne par heure au plus pour la même limite et la
 * même personne, un envoi qui insiste n'en ferait pas des centaines.
 */
export async function notingLimit<T>({ database }: Pick<Services, 'database'>, userId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LimitReached) {
      const { companyId, projectId, subject, limit } = error.note;
      await database.system((db) => db.run(
        `select private.log_activity($1, 'limit.reached', $2, jsonb_build_object('limit', $3::bigint), $4)
         where not exists (select 1 from public.activity a where a.organisation_id = $1 and a.action = 'limit.reached' and a.actor = $5 and a.subject = $2 and a.project_id is not distinct from $4 and a.at > now() - interval '1 hour')`,
        [companyId, subject, limit, projectId, userId]), userId);
    }
    throw error;
  }
}
