// Le serveur du suivi de chantier pour cette page : celui de l'installation (VITE_PLATFORM=1, server/) ; sinon Supabase si l'adresse et la clé publique sont configurées
// (VITE_SUPABASE_URL, VITE_SUPABASE_KEY, dans .env.production et .env.development), sinon aucun (l'appareil seul). En
// développement, `?demo=1` prend le serveur en mémoire (gardé dans ce navigateur) et une base locale à part.

import { hasPlatform } from '../../platform/api.ts';
import { openKv } from '../kv.ts';
import type { BackendPort } from './port.ts';

/** Vrai en développement avec `?demo=1` dans l'adresse. */
export const isDemo = (): boolean => import.meta.env.DEV && new URLSearchParams(location.search).has('demo');

/** Le nom de la base de l'appareil (la démonstration a la sienne). */
export const localDatabase = (): string => (isDemo() ? 'suivi-de-chantier-demo' : 'suivi-de-chantier');

const address = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim(), publicKey = (import.meta.env.VITE_SUPABASE_KEY as string | undefined)?.trim();
/** Les projets de ce site sont reliés à un serveur, sans s'y connecter. */
export const hasServer = (): boolean => isDemo() || hasPlatform() || Boolean(address && publicKey);

export async function connectBackend(): Promise<BackendPort | null> {
  // `import.meta.env.DEV` écrit ici : le serveur de démonstration n'entre pas dans le build de production.
  if (import.meta.env.DEV && isDemo()) {
    const { MemoryBackend, emptyMemoryState } = await import('./memory.ts');
    const kv = await openKv('suivi-de-chantier-demo-serveur');
    const saved = await kv.get('meta', 'server');
    return new MemoryBackend((saved as ReturnType<typeof emptyMemoryState> | undefined) ?? emptyMemoryState(), { persist: (state) => kv.write([{ store: 'meta', key: 'server', value: state }]), resume: true });
  }
  // Une installation avec serveur : le compte de l'application, pas celui du site public.
  if (hasPlatform()) return (await import('./platform.ts')).platformBackend();
  if (!address || !publicKey) return null;
  const { supabaseBackend } = await import('./supabase.ts');
  return supabaseBackend(address, publicKey);
}
