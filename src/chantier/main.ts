import '@fontsource-variable/public-sans/wght.css';
import '../styles.css';
import './chantier.css';
import { applyTheme } from '../ui/header.ts';
import { ChantierPage } from './ChantierPage.ts';
import { connectBackend, hasServer, isDemo, localDatabase } from './backend/connect.ts';
import { fillExample, isExample } from './exampleProject.ts';
import { memoryKv, openKv } from './kv.ts';
import { ChantierStore } from './store.ts';

applyTheme();

void (async () => {
  // La visite guidée, sans projet à montrer : un chantier inventé, en mémoire, relié à rien.
  const example = isExample();
  const backend = example ? null : await connectBackend().catch(() => null);
  const store = await ChantierStore.open(example ? memoryKv() : await openKv(localDatabase()), backend);
  if (example) history.replaceState(null, '', `#/p/${await fillExample(store)}`);
  store.autoSync = true;
  const demo = isDemo() && backend && 'offline' in backend ? backend as { offline: boolean } : null;
  const page = new ChantierPage(document.getElementById('app')!, store, {
    example: example ? { server: hasServer() } : undefined,
    demo: demo ? { get offline() { return demo.offline; }, setOffline: (offline) => { demo.offline = offline; } } : undefined,
  });
  // Une installation avec serveur : le compte est celui de toute l'application.
  if (import.meta.env.VITE_PLATFORM === '1') {
    const { connectAccount } = await import('../platform/header.ts');
    connectAccount(page.header, { onSignOut: () => page.signOut(), onAccount: () => void (example ? Promise.resolve() : store.rejoin()).catch((error: unknown) => { if (!store.held) page.toast(error instanceof Error ? error.message : String(error), true); }) });
  }
  // Demander un stockage durable (sinon le navigateur peut effacer un site peu utilisé, surtout sur iPhone).
  void navigator.storage?.persist?.().catch(() => false);
  // La coquille de la page en cache pour démarrer hors ligne : en production seulement, et seulement pour cette page.
  if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./chantier-sw.js', { scope: './chantier' }).catch(() => undefined);
  // Accès depuis la console du navigateur pendant le développement.
  if (import.meta.env.DEV) Object.assign(window, { chantier: { page, store, backend } });
})();
