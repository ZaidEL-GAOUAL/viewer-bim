// L'en-tête des trois pages (et des écrans de compte) : le nom, les pages, les actions de la page, le thème et la case du compte. Un
// seul composant, trois largeurs (components.css) : tout est visible sur un ordinateur ; en dessous de 1080 px, les actions
// secondaires et le thème passent dans « Plus » ; sur un téléphone, les pages deviennent une liste.

import type { ModuleId } from '../platform/modules.ts';
import { button, h } from './dom.ts';
import { iconButton } from './icons.ts';
import { menu, type Menu, type MenuEntry } from './kit.ts';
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
  /** Le module de l'outil que l'action ouvre : fermé, elle disparaît. */
  module?: ModuleId;
}

export interface PageHeaderOptions {
  current: PageId;
  /** Où mène l'onglet de la page où l'on est, si elle a plusieurs écrans (Chantier : la liste des projets). */
  home?: string;
  actions?: readonly HeaderAction[];
  /** Des entrées toujours rangées dans « Plus » (ouvrir autrement, les exemples). */
  more?: readonly MenuEntry[];
  /** Ce que la page montre à côté des onglets (le nom de l'étude et son état). */
  title?: readonly HTMLElement[];
  /** Des boutons d'une icône propres à la page, toujours visibles, tout au bout. */
  tools?: readonly HTMLElement[];
  /** La case du compte : vide tant que le code des comptes n'y met rien. */
  account?: HTMLElement | null;
  /** Après un changement de thème (la vue 3D relit ses couleurs). */
  onTheme?(): void;
}
export type PageHeader = HTMLElement & {
  setActions(actions: readonly HeaderAction[]): void;
  setAccount(element: HTMLElement | null): void;
};

const PAGES: readonly { id: PageId; label: string; href: string; summary: string; module?: ModuleId }[] = [
  { id: 'maquette', label: 'Maquette', href: 'index.html', summary: 'Ouvrir et exploiter une maquette' },
  { id: 'etude', label: 'Étude de site', href: 'site.html', summary: 'Avant le projet : lieu, terrain, voisins, volumes, soleil', module: 'etude' },
  { id: 'chantier', label: 'Chantier', href: 'chantier.html', summary: 'Suivi de chantier : observations, photos, rapports', module: 'chantier' },
];

/** L'en-tête d'une page, à placer en premier. `setActions` et `setAccount` le changent ensuite. */
export function pageHeader({ current, home, actions = [], more = [], title = [], tools = [], account = null, onTheme = () => {} }: PageHeaderOptions): PageHeader {
  const pages = () => PAGES.filter((page) => page.id === current || !page.module || currentModules().available.has(page.module));
  const tabs = h('nav', { class: 'page-tabs', attrs: { 'aria-label': 'Pages' } });
  const pageSwitch = menu({
    label: PAGES.find((page) => page.id === current)?.label ?? 'Compte', title: 'Changer de page', look: 'quiet',
    items: () => pages().map((page) => ({ label: page.label, summary: page.summary, href: page.id === current ? home ?? '#' : page.href, checked: page.id === current })),
  });
  pageSwitch.classList.add('page-switch');

  let list = actions;
  const bar = h('div', { class: 'header-end' });
  const theme = themeButton(onTheme);
  theme.classList.add('header-fold');
  const slot = h('div', { class: 'header-account' }, account);

  const usable = (action: HeaderAction) => !action.module || currentModules().available.has(action.module);
  const folded = () => getComputedStyle(theme).display === 'none';
  const moreMenu: Menu = menu({
    label: 'Plus', title: 'Plus d’actions', icon: 'more',
    items: () => (!folded() ? more : [
      ...list.filter((action) => !action.primary && usable(action) && !action.button?.hidden)
        .map((action) => ({ label: action.label, disabled: action.button?.disabled, run: () => (action.button ? action.button.click() : action.run?.()) })),
      ...more,
      { heading: 'Affichage' },
      { label: THEME_LABEL[storedTheme()], summary: 'Système, clair ou sombre, à tour de rôle', stay: true, run: () => { nextTheme(); theme.sync(); onTheme(); } },
    ]),
  });
  moreMenu.classList.add('header-more');
  moreMenu.classList.toggle('always', more.length > 0);

  const fill = () => {
    const buttons = list.map((action) => {
      const element = action.button ?? button(action.label, () => action.run?.(), { title: action.title });
      element.classList.toggle('primary', action.primary ?? false);
      element.classList.toggle('header-fold', !action.primary);
      if (action.module) element.dataset.module = action.module;
      return element;
    });
    bar.replaceChildren(...buttons, moreMenu, theme, ...tools, slot);
  };
  const sync = () => {
    tabs.replaceChildren(...pages().map((page) => (page.id !== current
      ? h('a', { class: 'page-tab', text: page.label, title: page.summary, attrs: { href: page.href } })
      : h(home ? 'a' : 'span', { class: 'page-tab current', text: page.label, attrs: { 'aria-current': 'page', ...(home ? { href: home } : {}) } }))));
  };
  fill();
  sync();
  onModulesChange(sync);
  // Le système passe du clair au sombre : la couleur de la barre du navigateur suit.
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

  const el = h('header', { class: 'topbar' },
    current === 'maquette' ? h('span', { class: 'brand', text: 'Viewer BIM' }) : h('a', { class: 'brand', text: 'Viewer BIM', attrs: { href: 'index.html' } }),
    tabs, pageSwitch, title.length > 0 ? h('div', { class: 'header-title' }, ...title) : null, h('div', { class: 'spacer' }), bar);
  return Object.assign(el, {
    setActions(next: readonly HeaderAction[]) {
      list = next;
      fill();
    },
    setAccount(element: HTMLElement | null) { slot.replaceChildren(...(element ? [element] : [])); },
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

/** Le bouton du thème ; `sync` relit le choix fait ailleurs. */
function themeButton(onChange: () => void): HTMLButtonElement & { sync(): void } {
  const element = iconButton('theme', '', () => { nextTheme(); sync(); onChange(); });
  element.classList.add('quiet');
  const sync = () => {
    element.title = `${THEME_LABEL[storedTheme()]} (cliquer pour changer)`;
    element.setAttribute('aria-label', THEME_LABEL[storedTheme()]);
  };
  sync();
  return Object.assign(element, { sync });
}
