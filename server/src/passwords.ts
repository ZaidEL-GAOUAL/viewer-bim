// Les mots de passe : scrypt (Node), un sel par mot de passe, les paramètres gardés avec l'empreinte pour pouvoir les augmenter.
// Un calcul prend environ 32 Mo et un cœur pendant un instant : quatre à la fois au plus, sinon cinquante connexions simultanées
// suffiraient à arrêter le serveur.

import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { PASSWORD_MIN } from '../../src/platform/contract.ts';
import { invalid, Refusal } from './errors.ts';
import type { Body } from './validate.ts';

const LOG_N = 15, R = 8, P = 3, SIZE = 32;
const AT_ONCE = 4, WAITING_MAX = 100;
/** Au-delà, un texte n'est plus un mot de passe : c'est du calcul demandé au serveur. */
const PASSWORD_MAX = 200;

let running = 0;
const waiting: (() => void)[] = [];

async function derive(password: string, salt: Buffer, size: number, options: ScryptOptions): Promise<Buffer> {
  if (running >= AT_ONCE) {
    if (waiting.length >= WAITING_MAX) throw new Refusal('unavailable', 'Le serveur est très occupé : réessayez dans un instant.');
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else running++;
  try {
    return await new Promise((resolve, reject) => scrypt(password.normalize('NFKC'), salt, size, options, (error, key) => (error ? reject(error) : resolve(key))));
  } finally {
    // La place passe directement au suivant : `running` ne change pas.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

const cost = (logN: number, r: number, p: number): ScryptOptions => ({ N: 2 ** logN, r, p, maxmem: 256 * 2 ** logN * r });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SIZE, cost(LOG_N, R, P));
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Une empreinte qu'aucun mot de passe n'ouvre, au même coût que les vraies. */
const NOBODY = `scrypt$${LOG_N}$${R}$${P}$${randomBytes(16).toString('base64url')}$${randomBytes(SIZE).toString('base64url')}`;

/** Sans empreinte (adresse inconnue), le calcul se fait quand même : la durée de la réponse ne dit pas si le compte existe. */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [, logN, r, p, salt, key] = (stored ?? NOBODY).split('$');
  const expected = Buffer.from(key ?? '', 'base64url');
  const found = await derive(password.slice(0, PASSWORD_MAX), Buffer.from(salt ?? '', 'base64url'), expected.length || SIZE, cost(Number(logN), Number(r), Number(p)));
  return stored !== null && stored !== undefined && expected.length === found.length && timingSafeEqual(expected, found);
}

/** Un mot de passe choisi : assez long, et pas l'adresse elle-même. */
export function newPassword(body: Body, name: string, email?: string): string {
  const value = body[name];
  if (typeof value !== 'string' || value.length < PASSWORD_MIN) throw invalid(`Mot de passe : ${PASSWORD_MIN} caractères au moins.`);
  if (value.length > PASSWORD_MAX) throw invalid(`Mot de passe : ${PASSWORD_MAX} caractères au plus.`);
  if (new Set(value).size < 4 || (email && value.toLowerCase().includes(email))) throw invalid('Mot de passe trop facile à deviner : choisissez-en un autre.');
  return value;
}

/** Un mot de passe à vérifier : tel quel, sans dire s'il a la bonne forme. */
export function typedPassword(body: Body, name = 'password'): string {
  const value = body[name];
  if (typeof value !== 'string' || value === '') throw invalid('Mot de passe : à remplir.');
  return value;
}
