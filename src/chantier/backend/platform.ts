// L'adaptateur du serveur installé avec l'application (server/) pour l'interface `BackendPort` : mêmes tables et mêmes droits que
// l'adaptateur Supabase, par l'API de la même origine. La session est celle du compte (cookie) : pas de second mot de passe.

import { PlatformError, api, apiBlob, seg } from '../../platform/api.ts';
import type { Me } from '../../platform/contract.ts';
import { chosenCompany, signOut } from '../../platform/session.ts';
import { BackendError, type Account, type BackendPort, type Row } from './port.ts';

const PAGE = 1000;

/** Hors ligne : on réessaie plus tard. Session absente : se reconnecter. Le reste est un refus, avec la phrase du serveur. */
function failure(error: unknown): BackendError {
  if (!(error instanceof PlatformError)) return new BackendError('refused', error instanceof Error ? error.message : String(error));
  if (error.code === 'offline' || error.code === 'unavailable' || error.code === 'internal' || error.code === 'rate') {
    return new BackendError('offline', 'Serveur injoignable pour le moment : vos données sont gardées sur cet appareil.');
  }
  return new BackendError(error.code === 'auth' ? 'auth' : 'refused', error.message);
}

const guard = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw failure(error);
  }
};

const objectPath = (path: string) => `/chantier/objects/${path.split('/').map(seg).join('/')}`;
const accountOf = (me: Me): Account => ({ userId: me.id, email: me.email.toLowerCase() });

/** Le dernier compte connu : sans réseau, la page garde ses données et ses droits d'affichage. */
const LAST_ACCOUNT = 'viewer-bim.compte';

export function platformBackend(): BackendPort {
  const remember = (account: Account | null) => {
    try {
      if (account) localStorage.setItem(LAST_ACCOUNT, JSON.stringify(account));
      else localStorage.removeItem(LAST_ACCOUNT);
    } catch {
      // Stockage fermé par le navigateur : le compte sera redemandé au serveur.
    }
    return account;
  };
  return {
    async account() {
      try {
        return remember(accountOf(await api<Me>('GET', '/me')));
      } catch (error) {
        const problem = failure(error);
        if (problem.kind === 'auth') return remember(null);
        if (problem.kind !== 'offline') throw problem;
        try {
          return JSON.parse(localStorage.getItem(LAST_ACCOUNT) ?? 'null') as Account | null;
        } catch {
          return null;
        }
      }
    },
    signUp: (email, password, displayName) => guard(async () => {
      await api('POST', '/auth/register', { email, password, displayName });
      return { confirmEmail: true };
    }),
    signIn: (email, password) => guard(async () => {
      const account = accountOf(await api<Me>('POST', '/auth/login', { email, password }));
      remember(account);
      return account;
    }),
    // Sans réseau, la session reste ouverte sur le serveur : l'erreur est dite, pas « déconnecté ».
    signOut: () => guard(async () => {
      await signOut().catch((error: unknown) => {
        if (!(error instanceof PlatformError) || error.code !== 'auth') throw error;
      });
      remember(null);
    }),
    pull: (table, filter) => guard(async () => {
      const rows: Row[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const query = new URLSearchParams({ offset: String(offset), ...(filter.projectId ? { projectId: filter.projectId } : {}), ...(filter.since ? { since: filter.since } : {}) });
        const page = await api<Row[]>('GET', `/chantier/${table}?${query}`);
        rows.push(...page);
        if (page.length < PAGE) return rows;
      }
    }),
    push: (change) => guard(async () => { await api('POST', '/chantier/push', change); }),
    upload: (path, blob) => guard(async () => { await apiBlob('PUT', objectPath(path), blob); }),
    download: (path) => guard(async () => (await apiBlob('GET', objectPath(path)))!),
    remove: (paths) => guard(async () => { if (paths.length > 0) await api('POST', '/chantier/objects/remove', { paths }); }),
    // L'entreprise où l'on travaille, comme pour les projets créés dans « Projets ».
    homeOrganisation: () => guard(async () => chosenCompany(await api<Me>('GET', '/me'))?.id ?? null),
    // La suppression demande le mot de passe : elle se fait dans « Mon compte ».
    async deleteAccount() {
      throw new BackendError('refused', 'Supprimez votre compte depuis « Mon compte », en haut de la page.');
    },
  };
}
