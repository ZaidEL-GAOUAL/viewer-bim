// Les refus du serveur, et la traduction de ceux de PostgreSQL. Une seule réponse pour « n'existe pas » et « existe, mais pas pour
// vous » : la différence dirait à un étranger ce que contient une autre entreprise.

import type { ErrorCode } from '../../src/platform/contract.ts';

const STATUS = { invalid: 400, auth: 401, limit: 402, forbidden: 403, 'module-off': 403, 'not-found': 404, conflict: 409, rate: 429, internal: 500, unavailable: 503 } as const satisfies Record<ErrorCode, number>;

export class Refusal extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }

  get status() {
    return STATUS[this.code];
  }
}

export const notFound = () => new Refusal('not-found', 'Introuvable, ou vous n’y avez pas accès.');
export const forbidden = (message = 'Vous n’avez pas ce droit.') => new Refusal('forbidden', message);
export const invalid = (message: string) => new Refusal('invalid', message);
export const conflict = (message: string) => new Refusal('conflict', message);

/**
 * Le refus que dit une erreur de PostgreSQL ; undefined si ce n'en est pas un (panne, défaut du serveur). Les phrases levées par nos
 * fonctions (`raise exception`) sont écrites pour être montrées ; celles de PostgreSQL nomment des tables et ne le sont jamais.
 */
export function refusalOf(error: unknown): Refusal | undefined {
  if (error instanceof Refusal) return error;
  const { code, routine, message } = (error ?? {}) as { code?: string; routine?: string; message?: string };
  if (typeof code !== 'string') return undefined;
  const ours = routine === 'exec_stmt_raise' && message ? message : undefined;
  if (code === '42501') return forbidden(ours ?? 'Refusé : vous n’avez pas ce droit.');
  if (code === 'P0001') return conflict(ours ?? 'Refusé.');
  if (code === '23505') return conflict('Existe déjà.');
  if (code === '23503') return invalid('Une des valeurs désigne quelque chose qui n’existe pas.');
  // Classe 22 : valeur illisible (date, nombre, UUID, JSON) ; 23502 et 23514 : valeur manquante ou hors de ce que la table accepte.
  if (code.startsWith('22') || code === '23502' || code === '23514') return invalid('Une des valeurs est refusée : manquante, trop longue ou mal formée.');
  return undefined;
}

/** La base est injoignable, s'arrête ou n'a plus de connexion libre : une panne passagère, pas un défaut du serveur. */
export const databaseGone = (error: unknown): boolean => {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return /^(ECONN|EHOSTUNREACH|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|08|53|57P|3D000)/.test(code ?? '') || /^(Connection terminated|timeout exceeded when trying to connect)/.test(message ?? '');
};
