// Ce que consomme une entreprise ou une personne : les jetons du mois, l'espace d'aujourd'hui. Les sommes sont faites par la base
// (`private.company_tokens`, `private.company_storage`), qui ne donne à un membre simple que les siennes.

import type { Meter, UsageReport } from '../../src/platform/contract.ts';
import { companyFor, type MyCompany } from './access.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { invalid } from './errors.ts';
import { asMe, type App, type Services } from './http.ts';
import { limitsOf, type LimitColumns } from './limits.ts';
import { idOf } from './validate.ts';

type Row = UsageReport['byUser'][number];
interface Tokens { project_id: string | null; user_id: string | null; day: string; input: number; output: number; calls: number; estimated: number }
interface Space { project_id: string; user_id: string | null; bytes: number; trash: number }

const sum = <T>(rows: readonly T[], value: (row: T) => number): number => rows.reduce((total, row) => total + value(row), 0);

async function readUsage(db: Db, config: Config, company: MyCompany, month: string): Promise<UsageReport> {
  const all = company.role !== 'member';
  const tokens = await db.rows<Tokens>(`select * from private.company_tokens($1, ($2 || '-01T00:00:00Z')::timestamptz)`, [company.id, month]);
  const space = await db.rows<Space>('select * from private.company_storage($1)', [company.id]);
  const people = await db.rows<{ id: string; name: string; tokenLimit: number | null; storageLimit: number | null }>(
    `select p.user_id as id, coalesce(nullif(p.display_name, ''), p.email) as name, m.token_limit as "tokenLimit", m.storage_limit as "storageLimit"
     from private.company_people($1) p join public.organisation_members m on m.organisation_id = $1 and m.user_id = p.user_id where $2 or p.user_id = auth.uid()`, [company.id, all]);
  const projects = await db.rows<{ id: string; name: string; tokenLimit: number | null; storageLimit: number | null; deleted: boolean }>(
    'select id, name, token_limit as "tokenLimit", storage_limit as "storageLimit", deleted_at is not null as deleted from public.projects where organisation_id = $1 order by lower(name), id', [company.id]);
  const limits = limitsOf((await db.first<LimitColumns>('select kind, tokens_limit, storage_limit, tokens_max, storage_max from public.organisations where id = $1', [company.id]))!, config);

  /** Une ligne par personne ou projet connu, même à zéro (une limite peut y être fixée), puis le reste réuni par nom, sans identifiant. */
  const lines = (known: readonly Omit<Row, 'userId' | 'tokens' | 'calls' | 'storage'>[], ids: readonly string[], key: 'user_id' | 'project_id', other: (id: string | null) => string): Row[] => {
    const totals = (keep: (id: string | null) => boolean) => {
      const used = tokens.filter((row) => keep(row[key]));
      return { tokens: sum(used, (row) => row.input + row.output), calls: sum(used, (row) => row.calls), storage: sum(space.filter((row) => keep(row[key])), (row) => row.bytes) };
    };
    const rest = new Set([...tokens, ...space].map((row) => row[key]).filter((id) => id === null || !ids.includes(id)).map(other));
    return [
      ...known.map((row, index) => ({ ...row, userId: ids[index]!, ...totals((id) => id === ids[index]) })),
      ...[...rest].sort().map((name) => ({ userId: null, name, tokenLimit: null, storageLimit: null, ...totals((id) => (id === null || !ids.includes(id)) && other(id) === name) })),
    ];
  };
  const limited = ({ name, tokenLimit, storageLimit }: { name: string; tokenLimit: number | null; storageLimit: number | null }) => ({ name, tokenLimit, storageLimit });
  const live = projects.filter((project) => !project.deleted);
  const mine = all ? undefined : people[0];

  return {
    month,
    tokens: {
      used: sum(tokens, (row) => row.input + row.output), limit: mine ? mine.tokenLimit : limits.tokens,
      input: sum(tokens, (row) => row.input), output: sum(tokens, (row) => row.output), calls: sum(tokens, (row) => row.calls), estimated: sum(tokens, (row) => row.estimated),
    },
    storage: { used: sum(space, (row) => row.bytes), limit: mine ? mine.storageLimit : limits.storage, trash: sum(space, (row) => row.trash) },
    // Hors de l'entreprise : un invité d'un projet qui y a déposé des fichiers, une personne partie. Aucune limite ne s'y fixe.
    byUser: lines(people.map(limited), people.map((row) => row.id), 'user_id', (id) => (id === null ? 'Comptes supprimés' : 'Personnes hors de l’entreprise')),
    byProject: lines(live.map(limited), live.map((row) => row.id), 'project_id', (id) => (id === null ? 'Sans projet' : all ? 'Projets supprimés' : 'Autres projets')).map(({ userId, ...row }) => ({ projectId: userId, ...row })),
    byDay: [...Map.groupBy(tokens, (row) => row.day)].map(([day, rows]) => ({ day, tokens: sum(rows, (row) => row.input + row.output), calls: sum(rows, (row) => row.calls) })).sort((a, b) => a.day.localeCompare(b.day)),
  };
}

export function usageRoutes(app: App, services: Services): void {
  app.get('/companies/:id/usage', async (c) => {
    const id = idOf(c.req.param('id'));
    const month = c.req.query('month') || new Date().toISOString().slice(0, 7);
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw invalid('month : un mois comme 2026-12 est attendu.');
    return c.json(await asMe(c, services, async (db) => readUsage(db, services.config, await companyFor(db, id, 'member'), month)));
  });

  // La personne, toutes entreprises confondues. Sa limite n'a de sens que dans une entreprise : null si elle est dans plusieurs.
  app.get('/me/usage', async (c) => c.json(await asMe(c, services, async (db) => (await db.first<{ tokens: Meter; storage: number }>(
    `select json_build_object(
        'used', (select coalesce(sum(a.input + a.output), 0) from public.ai_calls a where a.user_id = auth.uid() and a.at >= private.month_start() and not a.own_key),
        'limit', (select case when count(*) = 1 then min(m.token_limit) end from public.organisation_members m join public.organisations o on o.id = m.organisation_id and o.kind = 'company' where m.user_id = auth.uid())
      ) as tokens,
      private.my_storage() as storage`))!)));
}
