// Lire ce qu'envoie le navigateur : chaque champ est demandé par son nom et vérifié, le reste est ignoré.

import { invalid, notFound } from './errors.ts';

export type Body = Readonly<Record<string, unknown>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** Un identifiant d'adresse : mal formé, il ne désigne rien, comme un identifiant inconnu. */
export function idOf(value: string | undefined): string {
  if (!isUuid(value)) throw notFound();
  return value;
}

export function uuid(body: Body, name: string, label: string): string {
  if (!isUuid(body[name])) throw invalid(`${label} : identifiant attendu.`);
  return body[name];
}

/** Le texte d'un champ, sans espaces autour. Les caractères de commande sont refusés : ils n'ont pas de sens dans un nom. */
export function text(body: Body, name: string, label: string, max: number): string {
  const value = body[name];
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${label} : à remplir.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`${label} : ${max} caractères au plus.`);
  if (/\p{Cc}/u.test(trimmed)) throw invalid(`${label} : caractères non admis.`);
  return trimmed;
}

/** Vrai si le champ est donné (null compte : « effacer »). */
export const given = (body: Body, name: string): boolean => body[name] !== undefined;

export function boolean(body: Body, name: string, label: string): boolean {
  if (typeof body[name] !== 'boolean') throw invalid(`${label} : vrai ou faux attendu.`);
  return body[name];
}

export function oneOf<T extends string>(body: Body, name: string, label: string, accepts: (value: unknown) => value is T): T {
  const value = body[name];
  if (!accepts(value)) throw invalid(`${label} : valeur inconnue.`);
  return value;
}

/** Une limite : un entier positif, ou null pour l'enlever. */
export function limit(body: Body, name: string, label: string): number | null {
  const value = body[name];
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid(`${label} : un nombre entier positif est attendu.`);
  return value;
}

export function list<T>(body: Body, name: string, label: string, max: number, item: (value: unknown) => T): T[] {
  const value = body[name];
  if (!Array.isArray(value)) throw invalid(`${label} : une liste est attendue.`);
  if (value.length > max) throw invalid(`${label} : ${max} au plus.`);
  return value.map(item);
}

export function email(body: Body, name = 'email'): string {
  const value = typeof body[name] === 'string' ? body[name].trim().toLowerCase().normalize('NFC') : '';
  if (value.length > 320 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$|^[^@\s]+@localhost$/.test(value) || /[\p{Cc}<>"(),;:\\]/u.test(value)) throw invalid('Adresse e-mail : une adresse comme nom@exemple.fr est attendue.');
  return value;
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
