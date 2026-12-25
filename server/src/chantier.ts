// Le suivi de chantier : tirer les lignes d'une table et pousser une modification, comme son adaptateur Supabase
// (src/chantier/backend/). Les droits sont ceux de la base ; ici, on n'accepte que les tables et les colonnes que ses `grant` donnent, et
// chaque nom écrit dans le SQL vient de la liste ci-dessous, jamais de la requête.
// La conversion entre JSON et colonnes est faite par PostgreSQL dans les deux sens, comme le fait Supabase : dates à la microseconde,
// `date` en AAAA-MM-JJ, tableaux, jsonb, nombres et valeurs nulles reviennent tels qu'ils sont partis.

import type { Db } from './db.ts';
import { forbidden, invalid, notFound, Refusal } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { isRecord, isUuid, type Body } from './validate.ts';

const PAGE = 1000;

interface Table {
  /** Les colonnes rendues ; celles que la plateforme a ajoutées n'en sont pas. Aussi celles d'une création, si `insert`. */
  columns: readonly string[];
  insert: boolean;
  update: readonly string[];
  remove?: true;
  /** La colonne qui date une modification. */
  cursor: 'updated_at' | 'at';
  /** Les lignes appartiennent à un projet, et au module Chantier. */
  site?: true;
}

const DATES = ['created_at', 'updated_at'];
const TABLES: Readonly<Record<string, Table>> = {
  profiles: { columns: ['id', 'display_name', 'company', ...DATES], insert: false, update: ['display_name', 'company'], cursor: 'updated_at' },
  organisations: { columns: ['id', 'name', 'created_by', ...DATES], insert: true, update: ['name'], cursor: 'updated_at' },
  projects: { columns: ['id', 'organisation_id', 'name', 'lists', ...DATES, 'deleted_at'], insert: true, update: ['name', 'lists', 'deleted_at'], cursor: 'updated_at' },
  memberships: { columns: ['id', 'project_id', 'email', 'role', 'company', ...DATES], insert: true, update: ['role', 'company'], remove: true, cursor: 'updated_at' },
  topics: {
    columns: ['id', 'project_id', 'number', 'type', 'status', 'title', 'priority', 'labels', 'stage', 'assigned_to', 'due_date', 'description', 'creation_date', 'creation_author', 'modified_author', 'extra', 'created_by', ...DATES, 'deleted_at'],
    insert: true, update: ['type', 'status', 'title', 'priority', 'labels', 'stage', 'assigned_to', 'due_date', 'description', 'modified_author', 'extra', 'deleted_at'], cursor: 'updated_at', site: true,
  },
  comments: { columns: ['id', 'project_id', 'topic_id', 'date', 'author', 'text', 'viewpoint_id', 'created_by', ...DATES], insert: true, update: [], cursor: 'updated_at', site: true },
  viewpoints: { columns: ['id', 'project_id', 'topic_id', 'position', 'data', 'created_by', ...DATES], insert: true, update: [], cursor: 'updated_at', site: true },
  photos: { columns: ['id', 'project_id', 'topic_id', 'viewpoint_id', 'filename', 'path', 'mime', 'size', 'sha256', 'created_by', ...DATES, 'deleted_at'], insert: true, update: ['deleted_at'], cursor: 'updated_at', site: true },
  plans: { columns: ['id', 'project_id', 'name', 'path', 'mime', 'size', 'sha256', 'width', 'height', 'created_by', ...DATES, 'deleted_at'], insert: true, update: ['name', 'deleted_at'], cursor: 'updated_at', site: true },
  events: { columns: ['id', 'project_id', 'topic_id', 'actor', 'actor_name', 'action', 'fields', 'at'], insert: false, update: [], cursor: 'at', site: true },
};

const quoted = (names: readonly string[], prefix = '') => names.map((name) => `${prefix}"${name}"`).join(', ');

/** Le projet est-il visible, et le module Chantier ouvert ? */
async function siteOpen(db: Db, projectId: unknown): Promise<void> {
  const row = isUuid(projectId) ? await db.first<{ off: boolean | null }>(`select private.module_off($1, 'chantier') as off`, [projectId]) : undefined;
  if (row?.off === null || row === undefined) throw notFound();
  if (row.off) throw new Refusal('module-off', 'Le suivi de chantier est désactivé pour ce projet.');
}

function tableOf(name: unknown): [string, Table] {
  if (typeof name !== 'string' || !Object.hasOwn(TABLES, name)) throw notFound();
  return [name, TABLES[name]!];
}

export function chantierRoutes(app: App, services: Services): void {
  app.get('/chantier/:table', async (c) => {
    const [name, table] = tableOf(c.req.param('table'));
    const projectId = c.req.query('projectId') || null, since = c.req.query('since') || null, offset = Number(c.req.query('offset') || 0);
    if (projectId && !isUuid(projectId)) throw notFound();
    if (!Number.isSafeInteger(offset) || offset < 0) throw invalid('offset : un nombre entier positif est attendu.');
    if (since && Number.isNaN(Date.parse(since))) throw invalid('since : une date ISO 8601 est attendue.');

    const where: string[] = [], values: unknown[] = [];
    const add = (sql: (place: string) => string, value: unknown) => { values.push(value); where.push(sql(`$${values.length}`)); };
    const byProject = name === 'projects' ? 'id' : table.columns.includes('project_id') ? 'project_id' : null;
    if (projectId && byProject) add((place) => `"${byProject}" = ${place}`, projectId);
    if (since) add((place) => `"${table.cursor}" >= ${place}::timestamptz`, since);
    // Sans projet précis, les projets où le module est fermé sont laissés de côté. Demandé une fois par projet, pas une fois par ligne.
    if (table.site && !projectId) where.push(`"project_id" = any (array(select p.id from public.projects p where not private.module_off(p.id, 'chantier')))`);
    values.push(offset);
    const rows = await asMe(c, services, async (db) => {
      if (projectId && table.site) await siteOpen(db, projectId);
      return db.first<{ body: string }>(
        `select coalesce(json_agg(r), '[]')::text as body from (
           select ${quoted(table.columns)} from public."${name}" ${where.length ? `where ${where.join(' and ')}` : ''} order by "${table.cursor}", "id" limit ${PAGE} offset $${values.length}) r`, values);
    });
    // Le texte de PostgreSQL part tel quel : le relire en JavaScript couperait les microsecondes, dont dépend le curseur.
    c.header('Content-Type', 'application/json');
    return c.body(rows!.body);
  });

  app.post('/chantier/push', async (c) => {
    const body = await readBody(c);
    const [name, table] = tableOf(body.table);
    if (!isUuid(body.id)) throw invalid('Identifiant attendu.');
    const { id, op } = body as { id: string; op: unknown };
    const fields = body.fields === undefined ? {} : body.fields;
    if (!isRecord(fields)) throw invalid('Champs attendus.');
    await asMe(c, services, async (db) => {
      if (op === 'insert') await insert(db, name, table, id, fields);
      else if (op === 'update') await update(db, name, table, id, fields);
      else if (op === 'delete') await remove(db, name, table, id);
      else throw invalid('Opération inconnue.');
    });
    return c.json(ok);
  });
}

function only(fields: Body, allowed: readonly string[]): string[] {
  const names = Object.keys(fields);
  const unknown = names.find((name) => !allowed.includes(name));
  // Le nom refusé vient de la requête : il n'est pas répété.
  if (unknown !== undefined) throw forbidden('Un des champs ne peut pas être écrit.');
  return names;
}

/** Sans effet si la ligne existe déjà : le même envoi deux fois ne fait qu'une ligne. */
async function insert(db: Db, name: string, table: Table, id: string, fields: Body): Promise<void> {
  if (!table.insert) throw forbidden();
  const columns = ['id', ...only(fields, table.columns).filter((column) => column !== 'id')];
  if (table.site || name === 'memberships') {
    if (table.site) await siteOpen(db, fields.project_id);
    else if (!isUuid(fields.project_id)) throw invalid('Projet attendu.');
  }
  await db.run(
    `insert into public."${name}" (${quoted(columns)}) select ${quoted(columns, 'r.')} from jsonb_populate_record(null::public."${name}", $1::jsonb) r on conflict ("id") do nothing`,
    [JSON.stringify({ ...fields, id })]);
}

const visible = (db: Db, name: string, id: string) => db.first(`select 1 from public."${name}" where "id" = $1`, [id]);

async function update(db: Db, name: string, table: Table, id: string, fields: Body): Promise<void> {
  const columns = only(fields, table.update);
  if (columns.length === 0) throw table.update.length === 0 ? forbidden() : invalid('Aucun champ à modifier.');
  if (table.site) {
    const row = await db.first<{ project_id: string }>(`select project_id from public."${name}" where "id" = $1`, [id]);
    if (!row) throw notFound();
    await siteOpen(db, row.project_id);
  }
  const changed = await db.run(
    `update public."${name}" t set ${columns.map((column) => `"${column}" = r."${column}"`).join(', ')} from jsonb_populate_record(null::public."${name}", $2::jsonb) r where t."id" = $1`,
    [id, JSON.stringify(fields)]);
  if (changed === 0) throw await visible(db, name, id) ? forbidden() : notFound();
}

/** Une ligne déjà retirée compte comme retirée. */
async function remove(db: Db, name: string, table: Table, id: string): Promise<void> {
  if (!table.remove) throw forbidden();
  if (await db.run(`delete from public."${name}" where "id" = $1`, [id]) === 0 && await visible(db, name, id)) throw forbidden();
}
