// Les écrans de compte (compte.html), sur une installation avec serveur. L'adresse choisit l'écran : `#connexion`, `#/projet/<id>`…
// Un lien reçu (`#invitation=<jeton>`) est retiré de la barre d'adresse et de l'historique dès qu'il est lu.

import '@fontsource-variable/public-sans/wght.css';
import '../styles.css';
import './compte.css';
import { button, h } from '../ui/dom.ts';
import { createGuide, guideSeen, setGuideAccount } from '../ui/guide.ts';
import { applyTheme, pageHeader } from '../ui/header.ts';
import { icon, type IconName } from '../ui/icons.ts';
import { confirm, notice, tabs } from '../ui/kit.ts';
import { accountScreen, mayCreateCompany } from './account.ts';
import { PlatformError, api } from './api.ts';
import { companyScreen } from './company.ts';
import { compteChapters, type TourParts } from './compteTour.ts';
import type { CompanyRef, Instance, Me, ProjectSummary } from './contract.ts';
import { link, messageOf } from './forms.ts';
import { accountCase } from './header.ts';
import { instanceScreen } from './instance.ts';
import { projectScreen, projectsScreen } from './projects.ts';
import { confirmAddress, forgot, invitation, register, registered, removed, resetPassword, setup, signIn, type SignedOut } from './register.ts';
import { canManage, type Screen } from './screen.ts';
import { applyContext, chosenCompany, followBar, isOwnPage, loadMe, signOut } from './session.ts';

applyTheme();

/** Les écrans du compte : à la suite des pages dans l'en-tête, en onglets dessous sur un téléphone. « Mon compte » est aussi dans la case du compte. */
const PARTS: readonly { id: string; label: string; icon: IconName; href: string; phone?: true; server?: true }[] = [
  { id: 'projets', label: 'Projets', icon: 'folder', href: '#/' },
  { id: 'entreprise', label: 'Entreprise', icon: 'team', href: '#/entreprise' },
  { id: 'compte', label: 'Mon compte', icon: 'user', href: '#/compte', phone: true },
  { id: 'serveur', label: 'Serveur', icon: 'settings', href: '#/serveur', server: true },
];
const places = h('nav', { class: 'page-tabs', attrs: { 'aria-label': 'Projets et entreprise' } });
const header = pageHeader({ current: 'compte', title: [places], guide: () => (me ? () => void findProject().then(() => guide.open()) : null) });
const nav = h('div', { class: 'cp-nav' });
const main = h('main', { class: 'cp-main', attrs: { id: 'contenu' } });
const toast = h('div', { class: 'cp-toast', attrs: { role: 'status' } });
document.getElementById('app')!.append(header, nav, main, toast);

let instance: Instance;
let me: Me | null = null;
/** Le lien reçu : `invitation`, `installation`… et son jeton. */
let received: { kind: string; token: string } | null = null;
let asked = 0;
/** L'écran montré a-t-il du travail non enregistré ? */
let unsaved: () => boolean = () => false;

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
  followBar(next);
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
  unsaved = () => false;
  go('#connexion');
}

/** L'entreprise dont la visite montre les écrans : celle que cette personne gère, celle qu'elle a choisie d'abord ; sinon la sienne. */
function toured(): CompanyRef | null {
  const mine = (me?.companies ?? []).filter((company) => company.kind === 'company' && !company.suspended), chosen = me && chosenCompany(me)?.id;
  const best = (list: CompanyRef[]) => list.find((company) => company.id === chosen) ?? list[0];
  return best(mine.filter((company) => company.role !== 'member')) ?? best(mine) ?? null;
}
/** Le projet que la visite montre : celui qui est ouvert, sinon le premier qui a des fichiers. */
let project: TourParts['project'] = null;
async function findProject(): Promise<void> {
  const list = await api<ProjectSummary[]>('GET', '/projects').catch((): ProjectSummary[] => []), at = /^#\/projet\/([^/]+)/.exec(location.hash)?.[1];
  const best = list.find((item) => item.id === at) ?? list.find((item) => item.files > 0) ?? list[0];
  project = best ? { id: best.id, editor: best.role !== 'guest', manage: canManage(best) } : null;
}
const guide = createGuide({
  id: 'compte', host: document.body,
  prepare: findProject,
  chapters: () => compteChapters({
    main, project, company: toured(), mayCreate: me !== null && mayCreateCompany(screen()), server: me?.instanceAdmin ?? false,
    go: async (hash) => {
      if ((location.hash || '#/') !== hash) {
        // Demandé ici, avant de changer d'adresse : la visite attend la réponse.
        if (unsaved() && !await askLeave()) return;
        unsaved = () => false;
        location.hash = hash;
        await new Promise((resolve) => window.addEventListener('hashchange', resolve, { once: true }));
      }
      await showing;
    },
  }),
});

const signedOut = (): SignedOut => ({ instance, onSession: open, go });
const screen = (): Screen => ({
  me: me!, instance, go, say, onSignOut: () => void leave(),
  refresh: async (account = false) => {
    if (account) me = await loadMe();
    await show(false);
  },
  follow: async () => {
    me = await loadMe();
    showAccount();
  },
  guard: (check) => { unsaved = check; },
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
    case '#a-confirmer': return registered(instance, 'email');
    case '#a-valider': return registered(instance, 'approval');
    case '#mot-de-passe-change': return signIn(signedOut(), 'Mot de passe enregistré. Connectez-vous avec le nouveau.');
    case '#compte-supprime': return removed();
    default: return undefined;
  }
}

const lost = (): HTMLElement[] => [notice({ tone: 'warning', title: 'Introuvable', text: 'Cette page n’existe pas, ou vous n’y avez pas accès.', actions: [link('Voir mes projets', '#/', 'button-link')] })];

/** La case du compte et ce que l'entreprise permet, d'après le compte relu. */
function showAccount(): void {
  applyContext(me, null);
  header.setAccount(me ? accountCase(me, () => void leave()) : null);
  setGuideAccount(me !== null);
}
function showParts(current: string | null): void {
  const parts = me && current ? PARTS.filter((part) => !part.server || me!.instanceAdmin) : [];
  places.replaceChildren(...parts.filter((part) => !part.phone).map((part) =>
    h('a', { class: `page-tab${part.id === current ? ' current' : ''}`, attrs: { href: part.href, ...(part.id === current ? { 'aria-current': 'page' } : {}) } }, icon(part.icon), part.label)));
  nav.replaceChildren(...(parts.length > 0 ? [tabs({ label: 'Projets et entreprise', current: current!, tabs: parts })] : []));
}

async function privateScreen(hash: string): Promise<{ part: string; content: HTMLElement[] }> {
  const [part = '', first = '', second = '', third = ''] = hash.replace(/^#\/?/, '').split('/');
  const at = screen();
  if (part === 'projet') return { part: 'projets', content: await projectScreen(at, first, second) ?? lost() };
  if (part === 'entreprise') return { part, content: await companyScreen(at, first || undefined, second, third) ?? lost() };
  if (part === 'compte') return { part, content: await accountScreen(at) };
  if (part === 'serveur') return { part, content: await instanceScreen(at, first) ?? lost() };
  return { part: 'projets', content: await projectsScreen(at) };
}

/** L'écran demandé en dernier : tenu quand il est affiché. */
let showing: Promise<void> = Promise.resolve();
/** Montre l'écran de l'adresse. `moved` : on vient d'y arriver (le titre prend le focus, la page remonte). */
const show = (moved = true): Promise<void> => (showing = display(moved));
async function display(moved: boolean): Promise<void> {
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
      content = signIn({ ...signedOut(), onSession: (next) => { me = next; followBar(next); void show(); } });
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
  showAccount();
  showParts(part);
  main.removeAttribute('aria-busy');
  // Le clavier reste sur l'onglet ou la ligne qu'on vient de choisir ; sinon il va au titre du nouvel écran.
  const focused = document.activeElement, inside = main.contains(focused);
  const chosen = inside && focused instanceof HTMLAnchorElement ? focused.getAttribute('href') : null;
  unsaved = () => false;
  main.replaceChildren(...content);
  // Sur les listes seulement : ailleurs, la carte se poserait sur ce qu'on est en train de remplir.
  if (part !== 'projets' || hash.startsWith('#/projet/')) guide.offer(false);
  else if (!guideSeen('compte')) void findProject().then(() => { if (ticket === asked) guide.offer(); });
  // Venue d'un autre écran, la visite continue une fois connecté.
  if (part) guide.resume();
  const title = main.querySelector('h1');
  document.title = `${title?.textContent ?? 'Compte'} · Viewer BIM`;
  // Sur un téléphone, la rangée d'onglets défile : celui où l'on est reste visible.
  for (const tab of document.querySelectorAll('.tab[aria-current]')) tab.scrollIntoView({ inline: 'center', block: 'nearest' });
  if (moved) window.scrollTo(0, 0);
  if (!moved && !inside) return;
  const again = chosen ? main.querySelector<HTMLElement>(`a[href="${chosen}"][aria-current]`) : null;
  again?.focus({ preventScroll: true });
  if (!again || document.activeElement !== again) title?.focus({ preventScroll: true });
}

const askLeave = () => confirm({ title: 'Quitter sans enregistrer ?', text: 'Les changements que vous venez de faire seront perdus.', action: 'Quitter sans enregistrer', cancel: 'Rester', danger: true });

async function start(): Promise<void> {
  try {
    [instance, me] = await Promise.all([api<Instance>('GET', '/instance'), loadMe()]);
  } catch (error) {
    main.replaceChildren(notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void start())] }));
    return;
  }
  if (me) followBar(me);
  window.addEventListener('beforeunload', (event) => { if (unsaved()) event.preventDefault(); });
  window.addEventListener('hashchange', async (event) => {
    if (unsaved() && !await askLeave()) return history.replaceState(null, '', event.oldURL);
    // Un message de l'écran d'avant n'a plus rien à dire ici ; celui de l'action qui vient d'y mener est gardé.
    if (performance.now() - saidAt > 1000) toast.classList.remove('shown');
    void show();
  });
  await show();
}
void start();
