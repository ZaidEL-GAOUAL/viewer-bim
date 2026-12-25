// Ce que les écrans connectés partagent : la personne, le serveur, et de quoi changer d'écran ou le relire.

import { h } from '../ui/dom.ts';
import type { Instance, Me, ProjectSummary } from './contract.ts';

export interface Screen {
  me: Me;
  instance: Instance;
  go(hash: string): void;
  /** Relit l'écran ; `account` relit aussi le compte (nom, entreprises, droits). */
  refresh(account?: boolean): Promise<void>;
  /** Une phrase brève en bas de la page, lue par un lecteur d'écran. */
  say(message: string): void;
  onSignOut(): void;
}

export const ROLE_LABEL = { owner: 'Propriétaire', admin: 'Administrateur', member: 'Membre' } as const;
export const PROJECT_ROLE_LABEL = { admin: 'Administrateur', editor: 'Éditeur', guest: 'Invité' } as const;
export const PROJECT_ROLE_HINT = 'Un éditeur ajoute des fichiers et des observations. Un invité ouvre les fichiers et répond aux observations qui lui sont attribuées. Un administrateur gère aussi les accès.';

export const section = (title: string, note: string | null, ...children: (HTMLElement | null)[]): HTMLElement =>
  h('section', { class: 'cp-section' }, h('h2', { text: title }), note ? h('p', { class: 'cp-note', text: note }) : null, ...children);
/** Le titre d'un écran, ses actions au bout. */
export const heading = (title: string, note: string | null = null, ...actions: HTMLElement[]): HTMLElement =>
  h('div', { class: 'cp-head' }, h('div', {}, h('h1', { text: title, attrs: { tabindex: '-1' } }), note ? h('p', { class: 'cp-note', text: note }) : null), actions.length > 0 ? h('div', { class: 'cp-actions' }, ...actions) : null);

/** Un lien à copier, montré une seule fois. */
export function copyBox(value: string, say: (message: string) => void): HTMLElement {
  const input = h('input', { attrs: { readonly: '', 'aria-label': 'Lien à transmettre', value } });
  const copy = h('button', { text: 'Copier le lien', attrs: { type: 'button' } });
  input.addEventListener('focus', () => input.select());
  copy.addEventListener('click', () => {
    input.select();
    void (navigator.clipboard?.writeText(value) ?? Promise.reject(new Error())).then(() => say('Lien copié.'), () => say('Copie impossible : le lien est sélectionné, copiez-le au clavier.'));
  });
  return h('div', { class: 'cp-copy' }, input, copy);
}

export const canManage = (project: ProjectSummary): boolean => project.role === 'admin';
