import { h } from './dom.ts';
import { icon } from './icons.ts';

export type FileCard = HTMLElement & {
  /** Le fichier choisi, ou `null` : la phrase qui dit qu'il n'y en a pas. */
  set(name: string | null): void;
};

/** Un fichier qu'un outil attend : ce que c'est, lequel est choisi (coché), et de quoi en changer. */
export function fileCard({ label, empty = 'Aucun fichier choisi' }: { label: string; empty?: string }, ...actions: (Node | null)[]): FileCard {
  const chosen = h('span', { class: 'file-card-name' });
  const el = h('div', { class: 'file-card', attrs: { role: 'group', 'aria-label': label } }, icon('done'), icon('file'), h('div', { class: 'file-card-text' }, h('b', { text: label }), chosen), ...actions);
  const set = (name: string | null) => {
    chosen.textContent = name ?? empty;
    el.classList.toggle('ready', name !== null);
  };
  set(null);
  return Object.assign(el, { set });
}
