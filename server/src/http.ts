// Ce que toute requête traverse : un numéro et une ligne de journal, l'origine vérifiée, la session, et des refus toujours écrits de la
// même façon. Les routes elles-mêmes sont dans les autres fichiers, une par sujet.

import type { HttpBindings } from '@hono/node-server';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MAX_BODY_BYTES } from '../../worker/src/providers.ts';
import type { Config } from './config.ts';
import type { Database, Db } from './db.ts';
import { databaseGone, forbidden, invalid, Refusal, refusalOf } from './errors.ts';
import { errorDetails, type Log } from './log.ts';
import type { Mailer } from './mail.ts';
import type { Storage } from './storage.ts';
import { clearCookie, findSession, readCookie, writeCookie, type Session } from './sessions.ts';
import { isRecord, type Body } from './validate.ts';

/** Ce dont les routes ont besoin. */
export interface Services {
  config: Config;
  database: Database;
  log: Log;
  mailer: Mailer;
  storage: Storage;
  /** Un travail qui continue après la réponse (e-mail) ; l'arrêt du serveur l'attend. */
  background(work: Promise<unknown>): void;
}

export interface Visit {
  /** L'adresse du serveur vue par le navigateur, sans `/` final. */
  base: string;
  host: string;
  secure: boolean;
  ip: string;
}
export type Env = { Bindings: HttpBindings; Variables: { requestId: string; visit: Visit; session: Session } };
export type App = Hono<Env>;
export type Request = Context<Env>;

/**
 * Derrière notre proxy, l'adresse IP est la dernière de X-Forwarded-For : c'est lui qui l'a écrite. Celles d'avant viennent du client,
 * qui y met ce qu'il veut. Sans proxy déclaré, aucun de ces en-têtes n'est cru.
 */
function visitOf(c: Request, config: Config): Visit {
  const header = (name: string) => (config.trustProxy ? c.req.header(name)?.split(',').at(-1)?.trim() : undefined);
  const host = header('x-forwarded-host') || c.req.header('host') || 'localhost';
  const protocol = header('x-forwarded-proto') === 'https' ? 'https' : 'http';
  const base = config.publicUrl ?? `${protocol}://${host}`;
  return { base, host, secure: base.startsWith('https:'), ip: header('x-forwarded-for') || c.env.incoming.socket.remoteAddress || 'inconnue' };
}

/**
 * Une requête qui change quelque chose vient de nos pages, ou elle est refusée : le navigateur joint le cookie même quand c'est un autre
 * site qui l'envoie. `Sec-Fetch-Site` le dit ; les navigateurs ne l'envoient qu'en HTTPS ou sur localhost, `Origin` sert ailleurs.
 */
function fromOurPages(c: Request, visit: Visit, config: Config): boolean {
  const site = c.req.header('sec-fetch-site');
  if (site !== undefined) return site === 'same-origin';
  const origin = c.req.header('origin');
  if (!origin || !URL.canParse(origin)) return false;
  return new URL(origin).host === visit.host || origin === config.publicUrl;
}

const KIB = 1024, MIB = 1024 * KIB;
const upTo = (maxSize: number, message = 'Demande trop volumineuse.') => bodyLimit({ maxSize, onError: () => { throw invalid(message); } });
const usual = upTo(256 * KIB);
/** Les demandes plus longues que les autres, par le début de leur adresse. */
const LONGER: readonly [string, MiddlewareHandler][] = [
  // Les données d'un point de vue du suivi de chantier (coupe, sélection, couleurs).
  ['/api/chantier/push', upTo(4 * MIB)],
  // Le même maximum que le compartiment des photos sur Supabase (migrations/chantier/).
  ['/api/chantier/objects/', upTo(10 * MIB, 'Cette image est trop lourde : 10 Mio au plus.')],
  ['/api/ai/chat', upTo(MAX_BODY_BYTES, 'Conversation trop longue : commencez une nouvelle conversation.')],
];

export function installHttp(app: App, { config, log }: Services): void {
  app.use(async (c, next) => {
    const start = performance.now();
    const requestId = globalThis.crypto.randomUUID();
    const visit = visitOf(c, config);
    c.set('requestId', requestId);
    c.set('visit', visit);
    c.header('X-Request-Id', requestId);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', `default-src 'none'; frame-ancestors 'none'`);
    await next();
    // Docker demande si tout va bien toutes les quinze secondes : seule une mauvaise réponse mérite une ligne.
    if (c.req.path === '/api/health' && c.res.ok) return;
    // Le chemin sans ses paramètres : `?…` peut porter ce que quelqu'un a cherché.
    log('info', 'request', { id: requestId, method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(performance.now() - start), ip: visit.ip, user: (c.get('session') as Session | undefined)?.userId });
  });
  app.use(async (c, next) => {
    if (!['GET', 'HEAD'].includes(c.req.method) && !fromOurPages(c, c.get('visit'), config)) throw forbidden('Demande refusée : elle ne vient pas de ce site.');
    await next();
  });
  app.use((c, next) => (LONGER.find(([start]) => c.req.path.startsWith(start))?.[1] ?? usual)(c, next));

  app.notFound((c) => c.json({ error: 'Adresse inconnue.', code: 'not-found' }, 404));
  app.onError((error, c) => {
    const refusal = refusalOf(error);
    if (refusal) return c.json({ error: refusal.message, code: refusal.code }, refusal.status);
    const id = (c.get('requestId') as string | undefined) ?? '';
    log('error', 'failure', { id, ...errorDetails(error) });
    if (databaseGone(error)) return c.json({ error: 'La base de données ne répond pas. Réessayez dans un instant.', code: 'unavailable' }, 503);
    return c.json({ error: `Une erreur est survenue sur le serveur. Réessayez ; si elle revient, donnez cette référence à l’administrateur : ${id}`, code: 'internal' }, 500);
  });
}

/** Tout ce qui suit demande une session ouverte. */
export const requireSession = ({ database }: Services): MiddlewareHandler<Env> => async (c, next) => {
  const { secure } = c.get('visit');
  const token = readCookie(c, secure);
  const session = token ? await database.system((db) => findSession(db, token)) : undefined;
  if (!session) {
    if (token) clearCookie(c, secure);
    throw new Refusal('auth', 'Connectez-vous pour continuer.');
  }
  if (session.renewed) writeCookie(c, secure, token!);
  c.set('session', session);
  await next();
};

/** Une transaction avec les droits de la personne connectée. */
export const asMe = <T>(c: Request, { database }: Services, work: (db: Db) => Promise<T>): Promise<T> => database.asUser(c.get('session').userId, work);

export async function readBody(c: Request): Promise<Body> {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) throw invalid('Le corps de la demande doit être en JSON.');
  const body: unknown = await c.req.json().catch((error: unknown) => { throw error instanceof Refusal ? error : invalid('Le corps de la demande n’est pas du JSON lisible.'); });
  if (!isRecord(body)) throw invalid('Le corps de la demande doit être un objet.');
  return body;
}

export const ok = { ok: true } as const;
