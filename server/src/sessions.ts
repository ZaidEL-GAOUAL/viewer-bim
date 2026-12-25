// Les sessions : un jeton au hasard dans un cookie que les scripts de la page ne lisent pas, son empreinte dans la base. Trente jours,
// prolongés à l'usage. Fermer une session, c'est effacer sa ligne : le cookie ne vaut alors plus rien, où qu'il soit copié.

import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Db } from './db.ts';
import { hashToken, newToken } from './tokens.ts';

const DAYS = 30;

/** En HTTPS, le préfixe `__Host-` interdit à un autre site du même domaine de poser ce cookie à notre place. */
const cookieName = (secure: boolean) => (secure ? '__Host-session' : 'session');

export interface Session { id: string; userId: string; email: string; instanceAdmin: boolean }

export async function openSession(db: Db, userId: string): Promise<string> {
  const token = newToken();
  await db.run(`insert into auth.sessions (user_id, token_hash, expires_at) values ($1, $2, now() + make_interval(days => $3))`, [userId, hashToken(token), DAYS]);
  await db.run(`update auth.users set last_seen_at = now() where id = $1`, [userId]);
  return token;
}

/** La session de ce jeton, si elle vit encore et que son compte n'est ni suspendu ni en attente. `renewed` : prolongée à l'instant. */
export async function findSession(db: Db, token: string): Promise<(Session & { renewed: boolean }) | undefined> {
  const row = await db.first<Session & { stale: boolean }>(
    `select s.id, s.user_id as "userId", u.email, u.instance_admin as "instanceAdmin", s.last_used_at < now() - interval '10 minutes' as stale
     from auth.sessions s join auth.users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.email_confirmed_at is not null and u.suspended_at is null`, [hashToken(token)]);
  if (!row) return undefined;
  const { stale, ...session } = row;
  if (stale) {
    // Au plus toutes les dix minutes : pas une écriture à chaque requête.
    await db.run(`update auth.sessions set last_used_at = now(), expires_at = now() + make_interval(days => $2) where id = $1`, [session.id, DAYS]);
    await db.run(`update auth.users set last_seen_at = now() where id = $1`, [session.userId]);
  }
  return { ...session, renewed: stale };
}

/** Ferme les sessions d'une personne, sauf `except`. */
export const closeSessions = (db: Db, userId: string, except: string | null = null) =>
  db.run(`delete from auth.sessions where user_id = $1 and id is distinct from $2`, [userId, except]);

export const readCookie = (c: Context, secure: boolean): string | undefined => getCookie(c, cookieName(secure));
export const writeCookie = (c: Context, secure: boolean, token: string): void =>
  setCookie(c, cookieName(secure), token, { httpOnly: true, sameSite: 'Lax', path: '/', secure, maxAge: DAYS * 86_400 });
export const clearCookie = (c: Context, secure: boolean): void => { deleteCookie(c, cookieName(secure), { path: '/', secure }); };
