// Les écrans de compte (compte.html), sur une installation avec serveur. L'adresse choisit l'écran : `#connexion`, `#/projet/<id>`…
// Un lien reçu (`#invitation=<jeton>`) est retiré de la barre d'adresse et de l'historique dès qu'il est lu.

import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/500.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '../styles.css';
import './compte.css';
import { button, h } from '../ui/dom.ts';
import { applyTheme, pageHeader } from '../ui/header.ts';
import { notice, tabs } from '../ui/kit.ts';
import { accountScreen } from './account.ts';
import { PlatformError, api } from './api.ts';
import { companyScreen } from './company.ts';
import type { Instance, Me } from './contract.ts';
import { link, messageOf } from './forms.ts';
import { instanceScreen } from './instance.ts';
import { projectScreen, projectsScreen } from './projects.ts';
import { confirmAddress, done, forgot, invitation, register, registered, resetPassword, setup, signIn, type SignedOut } from './register.ts';
import type { Screen } from './screen.ts';
import { accountMenu, applyContext, followTrade, isOwnPage, loadMe, signOut } from './session.ts';

applyTheme();

const header = pageHeader({ current: 'compte' });
const nav = h('div', { class: 'cp-nav' });
const main = h('main', { class: 'cp-main', attrs: { id: 'contenu' } });
const toast = h('div', { class: 'cp-toast', attrs: { role: 'status' } });
document.getElementById('app')!.append(header, nav, main, toast);

let instance: Instance;
let me: Me | null = null;
/** Le lien reçu : `invitation`, `installation`… et son jeton. */
let received: { kind: string; token: string } | null = null;
let asked = 0;

let toastTimer = 0, saidAt = 0;
const say = (message: string) => {
  toast.textContent = message;
  toast.classList.add('shown');
  saidAt = performance.now();
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('shown'), 6000);
};
const go = (hash: string) => {
  if (location.hash === hash) void show();
  else location.hash = hash;
};

function open(next: Me): void {
  me = next;
  history.replaceState(null, '');
  followTrade(next);
  const back = new URLSearchParams(location.search).get('retour');
  if (back && isOwnPage(back)) location.replace(back);
  else go('#/');
}

async function leave(): Promise<void> {
  try {
    await signOut();
  } catch (error) {
    // Hors ligne, la session reste ouverte sur le serveur : ne pas laisser croire le contraire.
    return say(messageOf(error));
  }
  me = null;
  go('#connexion');
}

const signedOut = (): SignedOut => ({ instance, onSession: open, go });
const screen = (): Screen => ({
  me: me!, instance, go, say, onSignOut: () => void leave(),
  refresh: async (account = false) => {
    if (account) me = await loadMe();
    await show(false);
  },
});

/** Les écrans sans session ; `undefined` : ce n'en est pas un. */
function publicScreen(hash: string): HTMLElement[] | Promise<HTMLElement[]> | undefined {
  if (received) {
    const { kind, token } = received;
    if (kind === 'installation') return setup(token, signedOut());
    if (kind === 'invitation') return invitation(token, signedOut());
    if (kind === 'confirmer') return confirmAddress(token, signedOut());
    if (kind === 'mot-de-passe') return resetPassword(token, signedOut());
  }
  switch (hash) {
    case '#connexion': return me ? undefined : signIn(signedOut());
    case '#inscription': return me ? undefined : register(signedOut());
    case '#oubli': return forgot(signedOut());
    case '#a-confirmer': return registered('email');
    case '#a-valider': return registered('approval');
    case '#adresse-confirmee': return [...done('Adresse confirmée. Vous pouvez vous connecter.'), ...signIn(signedOut())];
    case '#mot-de-passe-change': return [...done('Mot de passe enregistré. Connectez-vous avec le nouveau.'), ...signIn(signedOut())];
    case '#compte-supprime': return done('Votre compte est supprimé.');
    default: return undefined;
  }
}

const lost = (): HTMLElement[] => [notice({ tone: 'warning', title: 'Introuvable', text: 'Cette page n’existe pas, ou vous n’y avez pas accès.', actions: [link('Voir mes projets', '#/', 'button-link')] })];

async function privateScreen(hash: string): Promise<{ part: string; content: HTMLElement[] }> {
  const [part = '', first = '', second = ''] = hash.replace(/^#\/?/, '').split('/');
  const at = screen();
  if (part === 'projet') return { part: 'projets', content: await projectScreen(at, first, second) ?? lost() };
  if (part === 'entreprise') return { part, content: await companyScreen(at, first || undefined, second) ?? lost() };
  if (part === 'compte') return { part, content: await accountScreen(at) };
  if (part === 'serveur') return { part, content: await instanceScreen(at, first) ?? lost() };
  return { part: 'projets', content: await projectsScreen(at) };
}

/** Montre l'écran de l'adresse. `moved` : on vient d'y arriver (le titre prend le focus, la page remonte). */
async function show(moved = true): Promise<void> {
  const ticket = ++asked;
  const link = /^#(installation|confirmer|invitation|mot-de-passe)=([\w-]+)$/.exec(location.hash);
  // L'état de l'historique reste dans cet onglet : la page relue (F5) retrouve le lien, que l'adresse ne montre plus.
  if (link) history.replaceState({ kind: link[1], token: link[2] }, '', `${location.pathname}${location.search}#${link[1]}`);
  const state = history.state as { kind?: unknown; token?: unknown } | null;
  received = typeof state?.kind === 'string' && typeof state.token === 'string' && location.hash === `#${state.kind}` ? { kind: state.kind, token: state.token } : null;
  const { hash } = location;
  main.setAttribute('aria-busy', 'true');
  let content: HTMLElement[];
  let part: string | null = null;
  try {
    const open = publicScreen(hash);
    if (open) content = await open;
    else if (!me) {
      // L'adresse reste : l'écran demandé s'ouvre dès la connexion faite.
      content = signIn({ ...signedOut(), onSession: (next) => { me = next; followTrade(next); void show(); } });
    } else ({ part, content } = await privateScreen(hash));
  } catch (error) {
    if (ticket !== asked) return;
    if (error instanceof PlatformError && error.code === 'auth') {
      me = null;
      say('Votre session est terminée. Reconnectez-vous.');
      return show(moved);
    }
    content = [notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void show())] })];
  }
  // Une autre adresse demandée entre-temps : cet écran arrive trop tard.
  if (ticket !== asked) return;
  applyContext(me, null);
  header.setAccount(me ? accountMenu(me, () => void leave()) : null);
  nav.replaceChildren(...(me && part ? [tabs({ label: 'Compte', current: part, tabs: [
    { id: 'projets', label: 'Projets', href: '#/' }, { id: 'entreprise', label: 'Entreprise', href: '#/entreprise' }, { id: 'compte', label: 'Mon compte', href: '#/compte' },
    ...(me.instanceAdmin ? [{ id: 'serveur', label: 'Serveur', href: '#/serveur' }] : []),
  ] })] : []));
  main.removeAttribute('aria-busy');
  main.replaceChildren(...content);
  const title = main.querySelector('h1');
  document.title = `${title?.textContent ?? 'Compte'} · Viewer BIM`;
  if (!moved) return;
  window.scrollTo(0, 0);
  title?.focus({ preventScroll: true });
}

async function start(): Promise<void> {
  try {
    [instance, me] = await Promise.all([api<Instance>('GET', '/instance'), loadMe()]);
  } catch (error) {
    main.replaceChildren(notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void start())] }));
    return;
  }
  if (me) followTrade(me);
  window.addEventListener('hashchange', () => {
    // Un message de l'écran d'avant n'a plus rien à dire ici ; celui de l'action qui vient d'y mener est gardé.
    if (performance.now() - saidAt > 1000) toast.classList.remove('shown');
    void show();
  });
  await show();
}
void start();
