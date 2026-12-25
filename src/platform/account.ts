// « Mon compte » : le nom, les entreprises et le profil qu'elles donnent, le mot de passe, les appareils, la consommation, la suppression.

import { button, h } from '../ui/dom.ts';
import { checkbox, dialog, field, meter } from '../ui/kit.ts';
import { PlatformError, api, seg } from './api.ts';
import type { Me, Meter } from './contract.ts';
import { companyTypeSelect, form, keepOpen, nameField, need, needPassword, newPasswordField, passwordField } from './forms.ts';
import { bytes, nextReset } from './format.ts';
import { heading, ROLE_LABEL, section, type Screen } from './screen.ts';
import { chooseCompany } from './session.ts';

export async function accountScreen(screen: Screen): Promise<HTMLElement[]> {
  const { me } = screen;
  const usage = await api<{ tokens: Meter; storage: number }>('GET', '/me/usage').catch(() => null);
  const name = nameField(me.displayName);
  const current = passwordField('Mot de passe actuel'), next = newPasswordField('Nouveau mot de passe');
  const companies = me.companies.filter((company) => company.kind === 'company');
  return [
    heading('Mon compte', me.email),
    section('Vous', null,
      form({ fields: [name], action: 'Enregistrer', run: async () => {
        await api<Me>('PATCH', '/me', { displayName: need(name, 'Écrivez votre nom.') });
        await screen.refresh(true);
        screen.say('Nom enregistré.');
      } })),
    section('Vos entreprises', companies.length === 0 ? 'Vous travaillez dans votre espace personnel. Une entreprise permet d’inviter des collègues et de partager des projets.' : null,
      companies.length > 0 ? h('ul', { class: 'cp-list' }, ...companies.map((company) => h('li', {}, h('a', { text: company.name, attrs: { href: `#/entreprise/${company.id}` } }), h('span', { class: 'cp-note', text: ROLE_LABEL[company.role] }),
        h('span', { class: 'cp-note', text: company.profile ? `Profil : ${company.profile.name}. Attribué par votre entreprise.` : 'Aucun profil : tous les outils de l’entreprise.' }), button('Quitter…', () => leave(screen, company.id, company.name), { class: 'small' })))) : null,
      mayCreateCompany(screen) ? h('div', { class: 'cp-actions' }, button('Créer une entreprise…', () => createCompany(screen))) : null),
    usage ? section('Votre consommation', 'Ce qui est compté : les jetons de l’assistant et la place de vos fichiers. Les outils que vous utilisez ne sont jamais enregistrés.',
      h('div', { class: 'cp-meters' },
        meter({ label: 'Jetons de l’assistant ce mois-ci', value: usage.tokens.used, max: usage.tokens.limit, hint: `Remis à zéro le ${nextReset()}` }),
        meter({ label: 'Fichiers que vous avez enregistrés', value: usage.storage, max: null, format: bytes }))) : null,
    section('Mot de passe', 'Le changer déconnecte vos autres appareils.', form({ fields: [current, next], action: 'Changer le mot de passe', run: async () => {
      await api('POST', '/me/password', { current: need(current, 'Écrivez votre mot de passe actuel.'), next: needPassword(next) });
      current.control.value = next.control.value = '';
      screen.say('Mot de passe changé. Vos autres appareils sont déconnectés.');
    } })),
    section('Appareils', null, h('div', { class: 'cp-actions' },
      button('Déconnecter mes autres appareils', () => void api('POST', '/me/sessions/close', {}).then(() => screen.say('Vos autres appareils sont déconnectés.'), (error: Error) => screen.say(error.message))),
      button('Se déconnecter', () => screen.onSignOut()))),
    section('Supprimer le compte', 'Vos projets d’entreprise et leurs fichiers restent à l’entreprise. Votre espace personnel disparaît avec le compte.', h('div', { class: 'cp-actions' }, button('Supprimer mon compte…', () => removeAccount(screen), { class: 'danger' }))),
  ].filter((element) => element !== null);
}

/** Une par personne si l'inscription est libre ; ailleurs, l'administrateur du serveur les crée. Le serveur le vérifie. */
export const mayCreateCompany = ({ me, instance }: Screen): boolean =>
  me.instanceAdmin || (instance.registration === 'open' && me.companies.every((company) => company.kind === 'personal'));

export function createCompany(screen: Screen): void {
  const name = field({ label: 'Nom de l’entreprise', attrs: { maxlength: '200', autocomplete: 'organization' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(), hint: 'Il choisit les outils proposés au départ. Tout se change ensuite.' });
  dialog({
    title: 'Créer une entreprise', body: [name, type],
    actions: [{ label: 'Annuler' }, { label: 'Créer l’entreprise', primary: true, run: keepOpen(async () => {
      const { id } = await api<{ id: string }>('POST', '/companies', { name: need(name, 'Écrivez le nom de l’entreprise.'), type: type.control.value });
      chooseCompany(id);
      await screen.refresh(true);
      screen.go(`#/entreprise/${id}`);
    }) }],
  });
}

function leave(screen: Screen, id: string, name: string): void {
  dialog({
    title: `Quitter « ${name} » ?`, text: 'Vous n’aurez plus accès à ses projets. Vos fichiers et observations y restent.',
    actions: [{ label: 'Annuler' }, { label: 'Quitter l’entreprise', danger: true, primary: true, run: keepOpen(async () => {
      await api('DELETE', `/companies/${seg(id)}/members/${seg(screen.me.id)}`);
      await screen.refresh(true);
      screen.say(`Vous avez quitté « ${name} ».`);
    }) }],
  });
}

function removeAccount(screen: Screen): void {
  const password = passwordField();
  const companies = checkbox({ label: 'Supprimer aussi mon entreprise, ses projets et ses fichiers' });
  companies.hidden = true;
  dialog({
    title: 'Supprimer votre compte ?', text: 'C’est définitif. Votre nom disparaît des historiques, où il devient « Compte supprimé ».', body: [password, companies],
    actions: [{ label: 'Annuler' }, { label: 'Supprimer mon compte', danger: true, primary: true, run: keepOpen(async () => {
      try {
        await api('DELETE', '/me', { password: need(password, 'Écrivez votre mot de passe.'), ...(companies.control.checked ? { deleteCompanies: true } : {}) });
      } catch (error) {
        // Seule personne de l'entreprise : elle disparaît avec le compte, si c'est bien voulu.
        if (error instanceof PlatformError && error.code === 'conflict' && !screen.me.companies.every((company) => company.kind === 'personal')) companies.hidden = false;
        throw error;
      }
      location.replace('compte.html#compte-supprime');
      location.reload();
    }) }],
  });
}

