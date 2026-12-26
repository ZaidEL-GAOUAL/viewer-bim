// L'en-tête des trois pages (et des écrans de compte) : le nom, les pages, le document ouvert et la case du compte. Un seul
// composant, trois largeurs (components.css). Le document porte ses actions : son nom ouvre la liste. Ce qui sert à chaque fois
// reste un bouton ; en dessous de 1180 px, les actions secondaires passent dans la liste ; sur un téléphone, les pages aussi en
// deviennent une.

import type { ModuleId } from '../platform/modules.ts';
import { button, h } from './dom.ts';
import { icon, type IconName } from './icons.ts';
import { menu, type Menu, type MenuEntry, type MenuItem } from './kit.ts';
import { currentModules, onModulesChange } from './modules.ts';

export type PageId = 'maquette' | 'etude' | 'chantier' | 'compte';

export interface HeaderAction {
  label: string;
  title?: string;
  /** L'action, ou `button` : un bouton déjà fait (son état désactivé ou caché est repris dans « Plus »). */
  run?(): void;
  button?: HTMLButtonElement;
  /** L'action principale de la page : elle reste visible sur un téléphone. */
  primary?: boolean;
  /** Où elle se trouve : toujours dans la liste (`menu`), ou en bouton tant qu'aucun document n'est ouvert, puis dans la liste (`start`). */
  place?: 'menu' | 'start';
  /** Elle porte sur le document ouvert : sans lui, elle n'est pas dans la liste. */
  document?: boolean;
  /** Le module de l'outil que l'action ouvre : fermé, elle disparaît. */
  module?: ModuleId;
}

/** Le document ouvert : son nom, et une ligne dessous (d'où il vient, ou ce qui reste à enregistrer : `signal`). */
export interface HeaderDocument { name: string; note?: string; signal?: boolean }

export interface PageHeaderOptions {
  current: PageId;
  /** Où mène l'onglet de la page où l'on est, si elle a plusieurs écrans (Chantier : la liste des projets). */
  home?: string;
  actions?: readonly HeaderAction[];
  /** Des entrées toujours rangées dans la liste (ouvrir autrement, les exemples). */
  more?: readonly MenuEntry[];
  /** Ce que la page montre à côté des onglets (le nom de l'étude et son état). */
  title?: readonly HTMLElement[];
  /** Des boutons d'une icône propres à la page, toujours visibles, tout au bout. */
  tools?: readonly HTMLElement[];
  /** La case du compte : vide tant que le code des comptes n'y met rien. */
  account?: HTMLElement | null;
  /** La visite guidée de la page (guide.ts), relancée depuis la liste ; `null` là où elle n'a rien à montrer. */
  guide?(): (() => void) | null;
  /** Après un changement de thème (la vue 3D relit ses couleurs). */
  onTheme?(): void;
}
export type PageHeader = HTMLElement & {
  setActions(actions: readonly HeaderAction[]): void;
  setAccount(element: HTMLElement | null): void;
  setDocument(document: HeaderDocument | null): void;
};

export interface Page { id: PageId; label: string; icon: IconName; href: string; summary: string; module?: ModuleId }
export const PAGES: readonly Page[] = [
  { id: 'maquette', label: 'Maquette', icon: 'model', href: 'index.html', summary: 'Ouvrir et exploiter une maquette' },
  { id: 'etude', label: 'Étude de site', icon: 'sun', href: 'site.html', summary: 'Avant le projet : lieu, terrain, voisins, volumes, soleil', module: 'etude' },
  { id: 'chantier', label: 'Chantier', icon: 'site', href: 'chantier.html', summary: 'Suivi de chantier : observations, photos, rapports', module: 'chantier' },
];

const guideEntry = (start: (() => void) | null): MenuEntry[] => (start ? [{ heading: 'Aide' }, { label: 'Visite guidée', summary: 'Vos outils et vos écrans, par chapitres', run: start }] : []);

/** L'en-tête d'une page, à placer en premier. `setActions` et `setAccount` le changent ensuite. */
export function pageHeader({ current, home, actions = [], more = [], title = [], tools = [], account = null, guide = () => null, onTheme = () => {} }: PageHeaderOptions): PageHeader {
  const pages = () => PAGES.filter((page) => page.id === current || !page.module || currentModules().available.has(page.module));
  const tabs = h('nav', { class: 'page-tabs', attrs: { 'aria-label': 'Pages' } });
  const pageSwitch = menu({
    label: PAGES.find((page) => page.id === current)?.label ?? 'Compte', title: 'Changer de page', look: 'quiet',
    items: () => pages().map((page) => ({ label: page.label, icon: page.icon, href: page.id === current ? home ?? '#' : page.href, checked: page.id === current })),
  });
  pageSwitch.classList.add('page-switch');

  let list = actions;
  let opened: HeaderDocument | null = null;
  const bar = h('div', { class: 'header-end' });
  const slot = h('div', { class: 'header-account' }, account);
  // Les seuils de components.css.
  const narrow = window.matchMedia('(max-width: 1180px)');

  const usable = (action: HeaderAction) => (!action.module || currentModules().available.has(action.module)) && (!action.document || opened !== null);
  const inBar = (action: HeaderAction) => (action.place === 'start' ? opened === null : action.place !== 'menu');
  const entry = (action: HeaderAction): MenuItem => ({ label: action.label, disabled: action.button?.disabled, run: () => (action.button ? action.button.click() : action.run?.()) });
  const moreMenu: Menu = menu({
    label: 'Menu', title: 'Ouvrir, enregistrer, régler', icon: 'more',
    items: () => [
      ...list.filter((action) => usable(action) && !action.button?.hidden && (!inBar(action) || (!action.primary && narrow.matches))).map(entry),
      ...more,
      { heading: 'Affichage' },
      { label: THEME_LABEL[storedTheme()], summary: 'Système, clair ou sombre, à tour de rôle', stay: true, run: () => { nextTheme(); onTheme(); } },
      ...guideEntry(guide()),
    ],
  });
  moreMenu.classList.add('header-more');

  const fill = () => {
    const buttons = list.filter(inBar).map((action) => {
      const element = action.button ?? button(action.label, () => action.run?.(), { title: action.title });
      element.classList.toggle('primary', action.primary ?? false);
      element.classList.toggle('header-fold', !action.primary);
      if (action.module) element.dataset.module = action.module;
      return element;
    });
    const { trigger } = moreMenu;
    trigger.classList.toggle('quiet', opened !== null);
    trigger.firstElementChild!.replaceWith(icon(opened ? 'file' : 'more'));
    trigger.title = opened ? `${opened.name} : ouvrir, enregistrer, régler` : 'Ouvrir, enregistrer, régler';
    trigger.querySelector('.menu-label')!.replaceChildren(h('span', { text: opened?.name ?? 'Menu' }), ...(opened?.note ? [h('span', { class: `menu-note${opened.signal ? ' signal' : ''}`, text: opened.note })] : []));
    const next = [...(opened ? [moreMenu, ...buttons] : [...buttons, moreMenu]), ...tools, slot];
    // Remettre le menu en place le fermerait sous le doigt.
    if (next.length !== bar.children.length || next.some((element, i) => element !== bar.children[i])) bar.replaceChildren(...next);
  };
  const sync = () => {
    tabs.replaceChildren(...pages().map((page) => (page.id !== current
      ? h('a', { class: 'page-tab', title: page.summary, attrs: { href: page.href } }, icon(page.icon), page.label)
      : h(home ? 'a' : 'span', { class: 'page-tab current', attrs: { 'aria-current': 'page', ...(home ? { href: home } : {}) } }, icon(page.icon), page.label))));
  };
  fill();
  sync();
  onModulesChange(sync);
  // Le système passe du clair au sombre : la couleur de la barre du navigateur suit.
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

  const el = h('header', { class: 'topbar' },
    h(current === 'maquette' ? 'span' : 'a', { class: 'brand', ...(current === 'maquette' ? {} : { attrs: { href: 'index.html', 'aria-label': 'Viewer BIM' } }) }, icon('model'), h('span', { text: 'Viewer BIM' })),
    tabs, pageSwitch, title.length > 0 ? h('div', { class: 'header-title' }, ...title) : null, h('div', { class: 'spacer' }), bar);
  return Object.assign(el, {
    setActions(next: readonly HeaderAction[]) {
      list = next;
      fill();
    },
    setAccount(element: HTMLElement | null) { slot.replaceChildren(...(element ? [element] : [])); },
    setDocument(next: HeaderDocument | null) {
      opened = next;
      fill();
    },
  });
}

// ------------------------------------------------------------------ thème

const THEME_KEY = 'viewer-bim.theme';
const THEMES = ['auto', 'light', 'dark'] as const;
type Theme = (typeof THEMES)[number];
const THEME_LABEL: Record<Theme, string> = { auto: 'Thème : comme le système', light: 'Thème : clair', dark: 'Thème : sombre' };
let sessionTheme: Theme | null = null;

function storedTheme(): Theme {
  if (sessionTheme) return sessionTheme;
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch {
    return 'auto';
  }
}

/** Applique le thème retenu (à appeler avant le premier affichage) ; `auto` suit le système. */
export function applyTheme(theme: Theme = storedTheme()): void {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  // La barre du navigateur d'un téléphone prend la couleur de l'en-tête.
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim() || meta.content;
}

/** Système, clair, sombre, à tour de rôle ; sans stockage, le choix vaut pour la session. */
function nextTheme(): void {
  const theme = THEMES[(THEMES.indexOf(storedTheme()) + 1) % THEMES.length];
  sessionTheme = theme;
  try {
    if (theme === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    // stockage indisponible
  }
  applyTheme(theme);
}
