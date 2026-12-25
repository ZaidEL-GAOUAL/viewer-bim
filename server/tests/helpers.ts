// Ce que partagent les essais : une base neuve par fichier, un vrai serveur HTTP, et un navigateur réduit à ses cookies.
// TEST_DATABASE_URL : une connexion qui peut créer des bases, par exemple
//   docker run -d --name test-pg-serveur -e POSTGRES_PASSWORD=essai -p 55432:5432 postgres:18-alpine
//   TEST_DATABASE_URL=postgres://postgres:essai@localhost:55432/postgres npm test
// Les essais des fichiers demandent aussi le stockage de compose.yaml, avec la clé que deploy/init.sh lui donne :
//   docker run --rm -v "$PWD/secrets:/secrets" -v "$PWD/../deploy/init.sh:/init.sh:ro" -e S3_BUCKET=viewer-bim --entrypoint sh postgres:18-alpine /init.sh
//   docker run -d --name test-s3-serveur -v "$PWD/secrets:/secrets:ro" -p 58333:8333 chrislusf/seaweedfs:4.59 mini -dir=/data -ip=127.0.0.1 -ip.bind=0.0.0.0 \
//     -s3.config=/secrets/stockage.json -bucket=viewer-bim -admin.ui=false -webdav=false -s3.autoCreateBucket=false
//   TEST_S3_ENDPOINT=http://localhost:58333 TEST_S3_SECRETS=$PWD/secrets

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after } from 'node:test';
import pg from 'pg';
import type { ApiError, CompanyDetail, CompanyProfile, CompanyRole, ApprovedUser, CreatedInvitation, InstanceUser, ErrorCode, Me, ProjectFileDetail, ProjectSummary, UploadTicket } from '../../src/platform/contract.ts';
import { MODULE_IDS, type ModuleId } from '../../src/platform/modules.ts';
import { readConfig, type Config } from '../src/config.ts';
import type { Db } from '../src/db.ts';
import type { Log } from '../src/log.ts';
import type { Mailer, Message } from '../src/mail.ts';
import { startServer } from '../src/server.ts';

const ADMIN_URL = process.env.TEST_DATABASE_URL;
if (!ADMIN_URL) throw new Error('TEST_DATABASE_URL manque : l’adresse d’un PostgreSQL d’essai (voir server/tests/helpers.ts).');

/** Commun à toutes les bases d'essai : le rôle `api` appartient au serveur PostgreSQL entier. */
export const API_PASSWORD = 'mot-de-passe-du-role-api';
export const PASSWORD = 'correct cheval pile agrafe';

export async function withClient<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** À la fin de l'essai, le dernier ouvert est fermé en premier : `after` seul supprimerait la base sous un serveur encore en marche. */
const closing: (() => Promise<unknown>)[] = [];
export function atEnd(work: () => Promise<unknown>): void {
  if (closing.length === 0) after(async () => { for (const last of closing.splice(0).reverse()) await last(); });
  closing.push(work);
}

/** Une base vide, supprimée à la fin du fichier. */
export async function freshDatabase(): Promise<string> {
  const name = `essai_${randomBytes(6).toString('hex')}`;
  await withClient(ADMIN_URL!, (client) => client.query(`create database ${name}`));
  atEnd(() => withClient(ADMIN_URL!, (client) => client.query(`drop database if exists ${name} with (force)`)));
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${name}`;
  return url.href;
}

export const testConfig = (url: string, env: Record<string, string> = {}): Config => readConfig({ DATABASE_URL: url, API_DB_PASSWORD: API_PASSWORD, PORT: '0', TRUST_PROXY: '1', ...env });

/** Les réglages du stockage d'essai. Ses liens signés mènent droit à lui : ces essais n'ont pas de proxy devant. */
export function storageEnv(): Record<string, string> {
  const endpoint = process.env.TEST_S3_ENDPOINT, secrets = process.env.TEST_S3_SECRETS;
  if (!endpoint || !secrets) throw new Error('TEST_S3_ENDPOINT et TEST_S3_SECRETS manquent : le stockage d’essai (voir server/tests/helpers.ts).');
  // Vides et en fichier, comme les donne compose.yaml.
  return { S3_ENDPOINT: endpoint, S3_PUBLIC_URL: endpoint, S3_ACCESS_KEY: '', S3_SECRET_KEY: '', S3_ACCESS_KEY_FILE: `${secrets}/stockage_cle`, S3_SECRET_KEY_FILE: `${secrets}/stockage_secret` };
}

export interface Line { level: string; event: string; details: Record<string, unknown> }

export interface Answer<T = unknown> { status: number; body: T; headers: Headers }

/** Un navigateur ouvert sur le serveur : il garde ses cookies et envoie ce qu'envoie un vrai navigateur sur nos pages. */
export class Browser {
  readonly url: string;
  ip: string;
  cookies = new Map<string, string>();

  constructor(url: string, ip = '203.0.113.1') {
    this.url = url;
    this.ip = ip;
  }

  async send<T = unknown>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer<T>> {
    const response = await fetch(`${this.url}/api${path}`, {
      method,
      headers: {
        'x-forwarded-for': this.ip, 'x-forwarded-host': 'bim.exemple.fr', 'x-forwarded-proto': 'https', 'sec-fetch-site': 'same-origin',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('application/json');
    return { status: response.status, body: (json ? JSON.parse(text) : text) as T, headers: response.headers };
  }

  /** La réponse attendue réussie, son corps rendu. */
  async ok<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const answer = await this.send<T>(method, path, body);
    assert.ok(answer.status < 300, `${method} ${path} : ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  }

  /** Le refus attendu ; rend le corps entier, pour comparer deux refus. */
  async refused(code: ErrorCode, method: string, path: string, body?: unknown): Promise<ApiError> {
    const answer = await this.send<ApiError>(method, path, body);
    assert.equal(answer.body?.code, code, `${method} ${path} : ${answer.status} ${JSON.stringify(answer.body)}`);
    const status = { invalid: 400, auth: 401, limit: 402, forbidden: 403, 'module-off': 403, 'not-found': 404, conflict: 409, rate: 429, internal: 500, unavailable: 503 }[code];
    assert.equal(answer.status, status);
    return answer.body;
  }
}

export class Person extends Browser {
  me!: Me;
  get id() { return this.me.id; }
  get email() { return this.me.email; }
}

export interface TestServer {
  url: string;
  database: string;
  mails: Message[];
  lines: Line[];
  browser(): Browser;
  /** Une requête SQL de propriétaire, pour préparer ou vérifier un état que l'API ne montre pas. */
  sql<T extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
  /** L'administrateur du serveur, par le lien du journal. */
  admin(): Promise<Person>;
  /** L'administrateur du serveur valide la demande de compte de cette adresse ; rend le jeton du lien où choisir son mot de passe. */
  approve(email: string): Promise<string>;
  /** Un compte ouvert et connecté, avec son entreprise si `company` est donné. */
  person(name: string, company?: string): Promise<Person>;
  /** Un compte ouvert, membre de l'entreprise de `by`. */
  member(by: Person, companyId: string, name: string, role: CompanyRole): Promise<Person>;
  close(): Promise<void>;
}

const addressOf = (name: string) => `${name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '')}@exemple.fr`;

export async function testServer(options: { env?: Record<string, string>; database?: string; mail?: 'none' | 'works' | 'fails' } = {}): Promise<TestServer> {
  const database = options.database ?? await freshDatabase();
  const mails: Message[] = [], lines: Line[] = [];
  const log: Log = (level, event, details = {}) => {
    lines.push({ level, event, details: JSON.parse(JSON.stringify(details)) as Record<string, unknown> });
    if (process.env.TEST_LOG || event === 'failure') process.stderr.write(`${JSON.stringify({ level, event, ...details })}\n`);
  };
  const mail = options.mail ?? 'none';
  const mailer: Mailer = { enabled: mail !== 'none', send: async (message) => { if (mail === 'works') mails.push(message); return mail === 'works'; } };
  const env: Record<string, string> = mail === 'none' ? {} : { SMTP_URL: 'smtp://essai.invalid', PUBLIC_URL: 'https://bim.exemple.fr' };
  const running = await startServer(testConfig(database, { ...env, ...options.env }), log, mailer);
  const url = `http://127.0.0.1:${running.port}`;
  const pool = new pg.Pool({ connectionString: database, max: 3 });
  pool.on('error', () => {});
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= (async () => { await running.close(); await pool.end(); })());
  atEnd(close);

  let people = 1;
  const newPerson = () => new Person(url, `198.51.100.${people++ % 250}`);
  let admin: Promise<Person> | undefined;
  const server: TestServer = {
    url, database, mails, lines, close,
    browser: () => new Browser(url, `203.0.113.${people++ % 250}`),
    sql: async (text, values) => (await pool.query(text, values)).rows,
    admin: () => (admin ??= (async () => {
      const person = newPerson();
      const link = lines.find((line) => line.event === 'setup')!.details.link as string;
      person.me = await person.ok<Me>('POST', '/auth/setup', { token: link.split('=')[1], displayName: 'Admin', email: 'admin@exemple.fr', password: PASSWORD, companyName: 'Hébergeur', companyType: 'autre' });
      return person;
    })()),
    approve: async (email) => {
      const boss = await server.admin(), user = (await boss.ok<InstanceUser[]>('GET', '/instance/users')).find((item) => item.email === email)!;
      const { link } = await boss.ok<ApprovedUser>('POST', `/instance/users/${user.id}/approve`, { waiting: user.waiting });
      return tokenOf(link ?? mails.at(-1)!.text);
    },
    person: async (name, company) => {
      const person = newPerson(), email = addressOf(name);
      await person.ok('POST', '/auth/register', { displayName: name, email, ...(company ? { companyName: company, companyType: 'ingenierie' } : {}) });
      person.me = await enter(person, email, await server.approve(email));
      return person;
    },
    member: async (by, companyId, name, role) => {
      const person = newPerson(), email = addressOf(name);
      const { link } = await by.ok<CreatedInvitation>('POST', `/companies/${companyId}/invitations`, { email, role });
      const answer = await person.ok<Me | { status: string }>('POST', '/invitations/accept', { token: tokenOf(link ?? mails.at(-1)!.text), displayName: name, password: PASSWORD });
      person.me = 'status' in answer ? await enter(person, email, await server.approve(email)) : answer;
      return person;
    },
  };
  return server;
}

/** Choisir son mot de passe depuis le lien reçu, puis se connecter. */
export async function enter(browser: Browser, email: string, token: string, password = PASSWORD): Promise<Me> {
  await browser.ok('POST', '/auth/reset', { token, password });
  return browser.ok<Me>('POST', '/auth/login', { email, password });
}

/** Le jeton d'un lien, ou du premier lien d'un e-mail. */
export const tokenOf = (text: string | null): string => /#[\w-]+=([\w-]+)/.exec(text!)![1]!;

export const companyOf = (person: Person) => person.me.companies.find((company) => company.kind === 'company')!.id;
export const personalOf = (person: Person) => person.me.companies.find((company) => company.kind === 'personal')!.id;
export const newProject = (person: Person, companyId: string, name: string) => person.ok<ProjectSummary>('POST', `/companies/${companyId}/projects`, { name });
export const detail = (person: Person, companyId: string) => person.ok<CompanyDetail>('GET', `/companies/${companyId}`);
/** Donne à cette personne un nouveau profil de l'entreprise, qui lui ferme ces modules et eux seuls. */
export async function restrict(by: Person, companyId: string, person: Person, ...closed: ModuleId[]): Promise<CompanyProfile> {
  const profile = await by.ok<CompanyProfile>('POST', `/companies/${companyId}/profiles`, { name: `Sans ${closed.join(', ')}`.slice(0, 80), shown: MODULE_IDS.filter((id) => !closed.includes(id)), available: [] });
  await by.ok('PATCH', `/companies/${companyId}/members/${person.id}`, { profileId: profile.id });
  return profile;
}
export const unknownId = () => globalThis.crypto.randomUUID();

/** Dépose chaque partie sur son lien, comme le navigateur ; rend les codes de réponse. */
export const putParts = (ticket: UploadTicket, content: Uint8Array): Promise<number[]> => Promise.all(ticket.parts.map(async ({ url, start, size }) => (await fetch(url, { method: 'PUT', body: content.slice(start, start + size) })).status));

export const startUpload = (person: Person, projectId: string, name: string, content: Uint8Array) => person.ok<UploadTicket>('POST', `/projects/${projectId}/uploads`, { name, size: content.byteLength });
export async function upload(person: Person, projectId: string, name: string, content: Uint8Array | string): Promise<ProjectFileDetail> {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const ticket = await startUpload(person, projectId, name, bytes);
  assert.ok((await putParts(ticket, bytes)).every((status) => status === 200));
  return person.ok<ProjectFileDetail>('POST', `/versions/${ticket.versionId}/complete`, {});
}

/** L'identifiant d'une autre entreprise et un identifiant inventé ont exactement la même réponse. */
export async function sameAsUnknown(person: Browser, method: string, path: (id: string) => string, theirs: string, body?: unknown): Promise<void> {
  const real = await person.refused('not-found', method, path(theirs), body);
  const invented = await person.refused('not-found', method, path(unknownId()), body);
  assert.deepEqual(real, invented);
}

export type Transaction = (work: (db: Db) => Promise<unknown>) => Promise<unknown>;

/**
 * Deux transactions qui se chevauchent à coup sûr, sans compter sur le hasard d'un `Promise.all` : `first` fait son travail et reste
 * ouverte jusqu'à ce que `second` attende derrière elle. Rend ce qu'il advient de `second`.
 */
export async function overlap(server: Pick<TestServer, 'sql'>, first: [Transaction, (db: Db) => Promise<unknown>], second: [Transaction, (db: Db) => Promise<unknown>]): Promise<PromiseSettledResult<unknown>> {
  let done!: () => void, release!: () => void;
  const worked = new Promise<void>((resolve) => { done = resolve; }), gate = new Promise<void>((resolve) => { release = resolve; });
  const one = first[0](async (db) => { await first[1](db); done(); await gate; });
  await Promise.race([worked, one]);
  let settled = false;
  const two = Promise.allSettled([second[0](second[1])]).then(([result]) => { settled = true; return result!; });
  const blocked = async () => (await server.sql(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).length > 0;
  while (!settled && !await blocked());
  release();
  await one;
  return two;
}
