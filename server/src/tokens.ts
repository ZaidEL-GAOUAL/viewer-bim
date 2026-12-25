// Les jetons : 32 octets au hasard, donnés une fois à la personne ; la base n'en garde que l'empreinte.

import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db.ts';
import { Refusal } from './errors.ts';

export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

export type LinkKind = 'setup' | 'confirm' | 'reset';
/** Le nom de chaque lien dans l'adresse (voir la fin de src/platform/contract.ts). */
const FRAGMENTS = { setup: 'installation', confirm: 'confirmer', reset: 'mot-de-passe', invitation: 'invitation' } as const;

/** Le jeton est après le `#` : le navigateur ne l'envoie pas, il n'est donc dans aucun journal. */
export const linkTo = (base: string, kind: keyof typeof FRAGMENTS, token: string): string => `${base}/app/compte.html#${FRAGMENTS[kind]}=${token}`;

/** Crée un lien à usage unique et rend son jeton. */
export async function issueToken(db: Db, kind: LinkKind, hours: number, userId: string | null = null, data: Record<string, unknown> = {}): Promise<string> {
  const token = newToken();
  await db.run(
    `insert into auth.tokens (token_hash, kind, user_id, data, expires_at) values ($1, $2, $3, $4, now() + make_interval(hours => $5))`,
    [hashToken(token), kind, userId, JSON.stringify(data), hours]);
  return token;
}

/** Une seule réponse pour un lien inventé, déjà servi ou périmé. */
export const deadLink = () => new Refusal('not-found', 'Ce lien n’est plus valable : il a déjà servi, ou il est trop ancien. Demandez-en un nouveau.');

export function typedToken(value: unknown): Buffer {
  if (typeof value !== 'string' || !/^[\w-]{43}$/.test(value)) throw deadLink();
  return hashToken(value);
}

/** L'adresse du compte d'un lien, sans l'utiliser : un mot de passe refusé ne doit pas faire perdre le lien. */
export async function linkOwner(db: Db, kind: LinkKind, value: unknown): Promise<string> {
  const row = await db.first<{ email: string }>('select u.email from auth.tokens t join auth.users u on u.id = t.user_id where t.token_hash = $1 and t.kind = $2 and t.expires_at > now()', [typedToken(value), kind]);
  if (!row) throw deadLink();
  return row.email;
}

/** Utilise un lien : le lire, c'est l'effacer, deux demandes simultanées ne peuvent pas s'en servir toutes les deux. */
export async function useToken(db: Db, kind: LinkKind, value: unknown): Promise<{ userId: string; data: Record<string, unknown> }> {
  const row = await db.first<{ userId: string; data: Record<string, unknown> }>(
    `delete from auth.tokens where token_hash = $1 and kind = $2 and expires_at > now() returning user_id as "userId", data`, [typedToken(value), kind]);
  if (!row) throw deadLink();
  return row;
}
