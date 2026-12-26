// Les formulaires des écrans de compte : vérifier avant d'envoyer, montrer le refus du serveur à côté du bouton, attendre.

import { h } from '../ui/dom.ts';
import { field, notice, select, setBusy, type Field } from '../ui/kit.ts';
import { PlatformError } from './api.ts';
import { PASSWORD_MIN } from './contract.ts';
import { COMPANY_TYPES } from './modules.ts';

export const link = (label: string, href: string, className = ''): HTMLAnchorElement => h('a', { class: className, text: label, attrs: { href } });
export const text = (value: string, className = 'cp-note'): HTMLElement => h('p', { class: className, text: value });

/** Les interrupteurs d'un écran partent l'un après l'autre : chacun s'écrit d'après ce que le serveur a accepté, et refusé, il revient seul. */
export function inTurn(): (send: () => Promise<unknown>, refused: (error: unknown) => void) => void {
  let line: Promise<unknown> = Promise.resolve();
  return (send, refused) => { line = line.then(send).catch(refused); };
}

export const messageOf = (error: unknown): string => (error instanceof PlatformError ? error.message : error instanceof Error && error.message ? error.message : 'Une erreur est survenue. Réessayez.');

/** Une saisie à corriger : le message est déjà sous le champ. */
export class Refused extends Error {}

/** La valeur d'un champ obligatoire ; vide, elle montre `message` sous le champ et arrête l'envoi. */
export function need(input: Field, message: string, valid: (value: string) => boolean = (value) => value !== ''): string {
  const value = input.control.type === 'password' ? input.control.value : input.control.value.trim();
  if (valid(value)) return value;
  input.setError(message);
  input.control.focus();
  throw new Refused(message);
}
export const needEmail = (input: Field): string => need(input, 'Écrivez une adresse e-mail complète, comme nom@entreprise.fr.', (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
export const needPassword = (input: Field): string => need(input, `Au moins ${PASSWORD_MIN} caractères.`, (value) => value.length >= PASSWORD_MIN);

export const emailField = (value = ''): Field => field({ label: 'Adresse e-mail', type: 'email', value, attrs: { autocomplete: 'username', inputmode: 'email', maxlength: '254' } });
export const passwordField = (label = 'Mot de passe'): Field => field({ label, type: 'password', attrs: { autocomplete: 'current-password', maxlength: '200' } });
export const newPasswordField = (label = 'Mot de passe'): Field => field({ label, type: 'password', hint: `Au moins ${PASSWORD_MIN} caractères. Une phrase de quelques mots convient bien.`, attrs: { autocomplete: 'new-password', maxlength: '200' } });
export const nameField = (value = ''): Field => field({ label: 'Votre nom', value, hint: 'Vu par les personnes de vos projets.', attrs: { autocomplete: 'name', maxlength: '120' } });
export const companyTypeSelect = (value?: string): HTMLSelectElement => select({ options: COMPANY_TYPES.map((type) => ({ value: type.id, label: type.label })), value: value ?? 'autre' });

export interface FormOptions {
  fields: readonly HTMLElement[];
  action: string;
  /** Une exception du serveur s'affiche au-dessus du bouton ; `Refused` est déjà montrée sous son champ. */
  run(): Promise<void>;
  secondary?: readonly HTMLElement[];
  /** Des valeurs déjà enregistrées : le bouton n'arrive qu'une fois l'une d'elles changée. */
  saved?: boolean;
}

export function form({ fields, action, run, secondary = [], saved = false }: FormOptions): HTMLFormElement {
  const problem = h('div', { attrs: { role: 'alert' } });
  const submit = h('button', { class: 'primary', text: action, attrs: { type: 'submit' } });
  const element = h('form', { class: 'cp-form', attrs: { novalidate: '' } }, ...fields, problem, h('div', { class: 'cp-actions' }, submit, ...secondary));
  submit.hidden = saved;
  element.addEventListener('input', () => { submit.hidden = false; });
  element.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submit.disabled || submit.getAttribute('aria-busy') === 'true') return;
    problem.replaceChildren();
    setBusy(submit, true);
    // Un champ refusé peut arrêter `run` avant son premier appel : ce refus passe aussi par ici, sinon le bouton resterait occupé.
    void Promise.resolve().then(run)
      .catch((error: unknown) => { if (!(error instanceof Refused)) problem.replaceChildren(notice({ tone: 'danger', text: messageOf(error) })); })
      .finally(() => setBusy(submit, false));
  });
  return element;
}

/** Dans un dialogue : `false` le garde ouvert quand un champ est à corriger ; les autres erreurs y sont montrées. */
export const keepOpen = (run: () => Promise<unknown>) => async (): Promise<unknown> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof Refused) return false;
    throw new Error(messageOf(error));
  }
};
