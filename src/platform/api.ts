// Les appels au serveur (/api), pour les écrans de compte, les fichiers de projet et l'assistant. Rien d'autre dans l'application
// n'appelle le serveur : sans `VITE_PLATFORM=1` (le site public), ce module n'est jamais chargé.

import type { ApiError, ErrorCode } from './contract.ts';

/** Vrai sur une installation avec serveur (docker compose) ; faux sur le site public, qui n'en a pas. */
export const hasPlatform = (): boolean => (import.meta.env as Record<string, unknown> | undefined)?.VITE_PLATFORM === '1';

/** L'adresse de l'API : la même origine, quel que soit le dossier de la page. */
export const API = '/api';

export class PlatformError extends Error {
  /** `offline` : pas de réponse du tout (réseau, serveur arrêté). */
  readonly code: ErrorCode | 'offline';
  readonly status: number;

  constructor(code: ErrorCode | 'offline', message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const OFFLINE = 'Serveur injoignable. Vérifiez la connexion, puis réessayez.';

/** La réponse en échec, telle que le serveur la décrit ; sinon une phrase générale. */
async function failure(response: Response): Promise<PlatformError> {
  try {
    const body = (await response.json()) as Partial<ApiError>;
    if (typeof body.error === 'string') return new PlatformError(body.code ?? 'internal', body.error, response.status);
  } catch {
    // Pas de JSON : le proxy a répondu à la place de l'API.
  }
  if (response.status >= 500) return new PlatformError('unavailable', 'Le serveur ne répond pas. Réessayez dans un instant.', response.status);
  return new PlatformError('internal', `Le serveur a refusé la demande (${response.status}).`, response.status);
}

/** `path` commence par « / ». Le corps part en JSON ; la session est un cookie, jamais lisible par la page. */
export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new PlatformError('offline', OFFLINE);
  }
  if (!response.ok) throw await failure(response);
  return (await response.json()) as T;
}

/** Une image de Chantier, déposée ou lue par l'API (petits fichiers seulement ; les maquettes passent par un lien signé). */
export async function apiBlob(method: 'GET' | 'PUT', path: string, blob?: Blob): Promise<Blob | null> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, { method, credentials: 'same-origin', headers: blob ? { 'Content-Type': blob.type || 'application/octet-stream' } : {}, body: blob });
  } catch {
    throw new PlatformError('offline', OFFLINE);
  }
  if (!response.ok) throw await failure(response);
  return method === 'GET' ? response.blob() : null;
}

/** Un segment d'adresse, protégé. */
export const seg = (value: string): string => encodeURIComponent(value);
