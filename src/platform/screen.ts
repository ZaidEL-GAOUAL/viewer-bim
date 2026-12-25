// Ce que les écrans connectés partagent : la personne, le serveur, de quoi changer d'écran ou le relire, et leurs blocs communs.

import { h } from '../ui/dom.ts';
import { icon, labelButton, type IconName } from '../ui/icons.ts';
import type { Instance, Me, ProjectSummary } from './contract.ts';
import { moment } from './format.ts';
import { MODULES, type ModuleId } from './modules.ts';

export interface Screen {
  me: Me;
  instance: Instance;
  go(hash: string): void;
  /** Relit l'écran ; `account` relit aussi le compte (nom, entreprises, droits). */
  refresh(account?: boolean): Promise<void>;
  /** Relit le compte et l'en-tête seuls : un réglage changé sur place garde le clavier où il est. */
  follow(): Promise<void>;
  /** Dit si l'écran a du travail non enregistré : le quitter demande alors confirmation. */
  guard(unsaved: () => boolean): void;
  /** Une phrase brève en bas de la page, lue par un lecteur d'écran. */
  say(message: string): void;
  onSignOut(): void;
}
/** Un onglet : ce qu'il montre, et l'action qu'il place à côté du titre. */
export interface Panel { actions?: (HTMLElement | null)[]; content: (HTMLElement | null)[] }

export const ROLE_LABEL = { owner: 'Propriétaire', admin: 'Administrateur', member: 'Membre' } as const;
export const PROJECT_ROLE_LABEL = { admin: 'Administrateur', editor: 'Éditeur', guest: 'Invité' } as const;
export const PROJECT_ROLE_HINT = 'Un éditeur ajoute des fichiers et des observations. Un invité ouvre les fichiers et répond aux observations qui lui sont attribuées. Un administrateur gère aussi les accès.';

const present = <T>(item: T | null): item is T => item !== null;

/** Le titre d'un écran, l'action principale au bout. */
export const heading = (title: string, note: string | null = null, ...actions: (HTMLElement | null)[]): HTMLElement =>
  h('div', { class: 'cp-head' }, h('div', { class: 'cp-title' }, h('h1', { text: title, attrs: { tabindex: '-1' } }), note ? h('p', { class: 'cp-note', text: note }) : null),
    actions.some(present) ? h('div', { class: 'cp-actions' }, ...actions) : null);
/** Un sujet, dans sa carte. */
export const section = (title: string, note: string | null, ...children: (HTMLElement | null)[]): HTMLElement =>
  h('section', { class: 'cp-card' }, h('h2', { text: title }), note ? h('p', { class: 'cp-note', text: note }) : null, ...children);

const unfolded = new Set<string>();
/** Un sujet qu'on ouvre rarement : son titre et son état se lisent sans le déplier. Il reste comme on l'a laissé quand l'écran est relu. */
export function folded(title: string, state: string, ...children: (HTMLElement | null)[]): HTMLElement & { setState(state: string): void } {
  const now = h('span', { class: 'cp-note', text: state });
  const el = h('details', { class: 'cp-card cp-fold' }, h('summary', {}, h('h2', { text: title }), now, icon('chevron')), h('div', { class: 'cp-stack' }, ...children));
  el.open = unfolded.has(title);
  el.addEventListener('toggle', () => { if (el.open) unfolded.add(title); else unfolded.delete(title); });
  return Object.assign(el, { setState(next: string) { now.textContent = next; } });
}

/** Une chose dans une liste : son nom, et ce qu'on en sait dessous. L'espace sépare les deux pour qui les écoute. */
export const lines = (name: Node | string, note: Node | string | null | undefined): HTMLElement =>
  h('span', { class: 'cp-lines' }, h('span', { class: 'cp-name' }, name), ' ', note ? h('small', {}, note) : null);

/** « Aujourd’hui à 14:05 », « Hier à 9:30 », « 18 décembre » ; la date entière est dans la bulle. */
export function when(iso: string): HTMLElement {
  const date = new Date(iso), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
  const time = date.toLocaleTimeString('fr-FR', { hour: 'numeric', minute: '2-digit' });
  const text = days === 0 ? `Aujourd’hui à ${time}` : days === 1 ? `Hier à ${time}`
    : date.toLocaleDateString('fr-FR', date.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short', year: 'numeric' });
  return h('time', { text, title: moment(iso), attrs: { datetime: iso } });
}

export const createButton = (label: string, run: () => void): HTMLButtonElement => labelButton('plus', label, run, { class: 'primary' });

/** Cliquer une ligne, c'est cliquer son nom. */
export function openRows<T extends HTMLElement>(table: T): T {
  table.classList.add('cp-open-rows');
  table.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (!target.closest('a, button, select, input, .menu-wrap')) target.closest('tr')?.querySelector<HTMLElement>('th a, th button')?.click();
  });
  return table;
}

// ------------------------------------------------------------------ les outils

/** L'icône d'un outil, celle de la barre de la maquette. */
const MODULE_ICONS: Readonly<Record<ModuleId, IconName>> = {
  consulter: 'tree', vues: 'camera', couleurs: 'palette', carte: 'map', livraison: 'check', exigences: 'list', maquettes: 'layers', comparaison: 'compare', conflits: 'clash',
  quantites: 'sum', planning: 'calendar', chantier: 'site', etude: 'sun', impression: 'print', export3d: 'export', fichiers: 'folder', assistant: 'chat',
};
/** Ce qui n'est pas un outil de la maquette : une autre page, ou les fichiers du serveur. */
const PAGES: readonly ModuleId[] = ['etude', 'chantier', 'fichiers'];
export type Module = (typeof MODULES)[number];

/** Un outil et son réglage : l'icône, le nom, ce qu'il fait, puis `control` au bout. Toute la ligne actionne un interrupteur. */
export const moduleRow = (module: Module, control: HTMLElement | string, ...more: (HTMLElement | null)[]): HTMLElement =>
  h(control instanceof HTMLInputElement ? 'label' : 'div', { class: 'cp-module' }, icon(MODULE_ICONS[module.id]), lines(module.label, module.summary), typeof control === 'string' ? h('span', { class: 'cp-note', text: control }) : control, ...more);
/** Les outils en deux groupes : ceux de la maquette, puis les pages et les fichiers. */
export const moduleGroups = (modules: readonly Module[], row: (module: Module) => HTMLElement): HTMLElement[] =>
  [{ title: 'Outils de la maquette', list: modules.filter((module) => !PAGES.includes(module.id)) }, { title: 'Pages et fichiers', list: modules.filter((module) => PAGES.includes(module.id)) }]
    .map(({ title, list }) => h('section', { class: 'cp-modules' }, h('h3', { text: title }), ...list.map(row)));
/** Un interrupteur au bout d'une ligne ; le nom de la ligne est le sien. */
export function moduleSwitch(module: Module, checked: boolean, onChange: (on: boolean, control: HTMLInputElement) => void): HTMLInputElement {
  const control = h('input', { class: 'switch', attrs: { type: 'checkbox', role: 'switch', 'aria-label': module.label } });
  control.checked = checked;
  control.addEventListener('change', () => onChange(control.checked, control));
  return control;
}
/** « Tous ouverts », ou ceux qui sont fermés. */
export function closedLabel(ids: readonly string[]): string {
  const names = MODULES.filter((module) => ids.includes(module.id)).map((module) => module.label);
  return names.length === 0 ? 'Tous ouverts' : names.length > 3 ? `${names.length} fermés` : `${names.length > 1 ? 'Fermés' : 'Fermé'} : ${names.join(', ')}`;
}

/** Un lien à copier, montré une seule fois. */
export function copyBox(value: string, say: (message: string) => void): HTMLElement {
  const input = h('input', { attrs: { readonly: '', 'aria-label': 'Lien à transmettre', value } });
  const copy = labelButton('copy', 'Copier le lien', () => {
    input.select();
    void (navigator.clipboard?.writeText(value) ?? Promise.reject(new Error())).then(() => say('Lien copié.'), () => say('Copie impossible : le lien est sélectionné, copiez-le au clavier.'));
  });
  input.addEventListener('focus', () => input.select());
  return h('div', { class: 'cp-copy' }, input, copy);
}

export const canManage = (project: ProjectSummary): boolean => project.role === 'admin';
