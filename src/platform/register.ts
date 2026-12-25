// Les écrans sans session : se connecter, demander un compte, confirmer son adresse, répondre à une invitation, choisir un nouveau
// mot de passe, première installation. Un lien porte son jeton dans le fragment de l'adresse (jamais envoyé au serveur par le
// navigateur, donc dans aucun journal) ; la page le retire de la barre d'adresse dès qu'elle l'a lu.

import { h } from '../ui/dom.ts';
import { field, notice, select } from '../ui/kit.ts';
import { api } from './api.ts';
import type { Instance, InvitationPreview, Me } from './contract.ts';
import { companyTypeSelect, emailField, form, link, messageOf, nameField, need, needEmail, needPassword, newPasswordField, passwordField, text } from './forms.ts';
import { PROFILES } from './modules.ts';

export interface SignedOut {
  instance: Instance;
  /** La session vient de s'ouvrir. */
  onSession(me: Me): void;
  go(hash: string): void;
}

/** Un écran étroit et centré : un titre, une phrase, un formulaire. */
const card = (title: string, intro: string | null, ...children: (HTMLElement | null)[]): HTMLElement[] => [
  h('section', { class: 'cp-card' }, h('h1', { text: title, attrs: { tabindex: '-1' } }), intro ? text(intro) : null, ...children),
];
const without = h('p', { class: 'cp-note' }, 'Un compte n’est pas nécessaire pour ouvrir une maquette. ', link('Ouvrir la visionneuse', 'index.html'));

export function signIn({ instance, onSession }: SignedOut): HTMLElement[] {
  const email = emailField(), password = passwordField();
  return card('Se connecter', null,
    instance.needsSetup ? notice({ tone: 'warning', title: 'Ce serveur n’est pas encore installé', text: 'Le lien de première installation est écrit dans le journal du serveur : docker compose logs api | grep installation' }) : null,
    form({
      fields: [email, password], action: 'Se connecter',
      run: async () => onSession(await api<Me>('POST', '/auth/login', { email: needEmail(email), password: need(password, 'Écrivez votre mot de passe.') })),
    }),
    h('p', { class: 'cp-links' }, link('Mot de passe oublié ?', '#oubli'), instance.registration === 'invite' ? null : link('Créer un compte', '#inscription')),
    without.cloneNode(true) as HTMLElement);
}

export function register({ instance, go }: SignedOut): HTMLElement[] {
  if (instance.registration === 'invite') {
    return card('Créer un compte', 'Sur ce serveur, les comptes se créent sur invitation. Demandez-en une à l’administrateur de votre entreprise : le lien reçu ouvre votre compte.',
      h('p', { class: 'cp-links' }, link('Se connecter', '#connexion')));
  }
  const name = nameField(), email = emailField(), password = newPasswordField();
  const company = field({ label: 'Entreprise', optional: true, hint: 'Laissez vide si votre entreprise est déjà inscrite : un administrateur vous y invitera.', attrs: { autocomplete: 'organization', maxlength: '200' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(), hint: 'Il choisit les outils proposés au départ. Tout se change ensuite.' });
  const trade = field({ label: 'Votre métier', control: select({ options: PROFILES.map((profile) => ({ value: profile.id, label: profile.label })), value: 'tout' }), hint: 'La barre d’outils montre d’abord ce qui sert à ce métier.' });
  type.hidden = true;
  company.control.addEventListener('input', () => { type.hidden = company.control.value.trim() === ''; });
  return card('Créer un compte', instance.registration === 'open' ? 'Un e-mail vous demandera de confirmer votre adresse.' : 'L’administrateur de ce serveur valide chaque compte avant la première connexion.',
    form({
      fields: [name, email, password, company, type, trade], action: 'Créer le compte',
      run: async () => {
        const companyName = company.control.value.trim();
        const { status } = await api<{ status: 'confirm-email' | 'pending-approval' }>('POST', '/auth/register', {
          displayName: need(name, 'Écrivez votre nom.'), email: needEmail(email), password: needPassword(password), profile: trade.control.value,
          ...(companyName ? { companyName, companyType: type.control.value } : {}),
        });
        go(status === 'confirm-email' ? '#a-confirmer' : '#a-valider');
      },
    }),
    h('p', { class: 'cp-links' }, link('J’ai déjà un compte', '#connexion')), without.cloneNode(true) as HTMLElement);
}

export const registered = (waiting: 'email' | 'approval'): HTMLElement[] => (waiting === 'email'
  ? card('Confirmez votre adresse', 'Un e-mail vient de partir. Ouvrez le lien qu’il contient, puis connectez-vous. Rien reçu au bout de quelques minutes ? Regardez dans les indésirables. Si vous aviez déjà un compte à cette adresse, l’e-mail vous le rappelle.')
  : card('Demande envoyée', 'L’administrateur de ce serveur doit valider votre compte. Vous pourrez ensuite vous connecter avec l’adresse et le mot de passe choisis.')
).map((element) => { element.append(h('p', { class: 'cp-links' }, link('Aller à la connexion', '#connexion'))); return element; });

export function forgot({ instance }: SignedOut): HTMLElement[] {
  const back = h('p', { class: 'cp-links' }, link('Revenir à la connexion', '#connexion'));
  if (!instance.email) return card('Mot de passe oublié', 'Ce serveur n’envoie pas d’e-mails. Demandez à son administrateur un lien pour choisir un nouveau mot de passe.', back);
  const email = emailField();
  const element = form({
    fields: [email], action: 'Envoyer le lien',
    run: async () => {
      await api('POST', '/auth/forgot', { email: needEmail(email) });
      element.replaceWith(notice({ tone: 'success', text: 'Si un compte existe à cette adresse, un lien vient de partir. Il sert une seule fois.' }));
    },
  });
  return card('Mot de passe oublié', 'Vous recevrez un lien pour en choisir un nouveau.', element, back);
}

export function resetPassword(token: string, { go }: SignedOut): HTMLElement[] {
  const password = newPasswordField('Nouveau mot de passe');
  return card('Choisir un nouveau mot de passe', 'Les appareils où vous étiez connecté seront déconnectés.', form({
    fields: [password], action: 'Enregistrer le mot de passe',
    run: async () => {
      await api('POST', '/auth/reset', { token, password: needPassword(password) });
      go('#mot-de-passe-change');
    },
  }));
}

export function confirmAddress(token: string, { go }: SignedOut): HTMLElement[] {
  // Un geste, pas une ouverture de page : certains antivirus de messagerie ouvrent les liens avant la personne.
  return card('Confirmer votre adresse', null, form({ fields: [], action: 'Confirmer mon adresse', run: async () => {
    await api('POST', '/auth/confirm', { token });
    go('#adresse-confirmee');
  } }));
}

export const done = (message: string): HTMLElement[] => [h('div', { class: 'cp-card' }, notice({ tone: 'success', text: message }))];

export async function invitation(token: string, { onSession, go }: SignedOut): Promise<HTMLElement[]> {
  let preview: InvitationPreview;
  try {
    preview = await api<InvitationPreview>('POST', '/invitations/preview', { token });
  } catch (error) {
    return card('Invitation', null, notice({ tone: 'danger', text: messageOf(error) }), h('p', { class: 'cp-links' }, link('Se connecter', '#connexion')));
  }
  const what = [preview.companyName ? `l’entreprise « ${preview.companyName} »` : null, preview.projectName ? `le projet « ${preview.projectName} »` : null].filter(Boolean).join(' et ');
  const name = preview.hasAccount ? null : nameField();
  const password = preview.hasAccount ? passwordField() : newPasswordField();
  return card(`Rejoindre ${what}`, `${preview.invitedBy} vous invite avec l’adresse ${preview.email}. ${preview.hasAccount ? 'Vous avez déjà un compte à cette adresse : entrez son mot de passe pour accepter.' : `Choisissez un mot de passe pour créer votre compte.${preview.approval ? ' L’administrateur de ce serveur le validera avant votre première connexion.' : ''}`}`, form({
    fields: [...(name ? [name] : []), password], action: 'Accepter l’invitation',
    run: async () => {
      const answer = await api<Me | { status: 'pending-approval' }>('POST', '/invitations/accept', {
        token, ...(name ? { displayName: need(name, 'Écrivez votre nom.') } : {}), password: preview.hasAccount ? need(password, 'Écrivez votre mot de passe.') : needPassword(password),
      });
      if ('status' in answer) go('#a-valider');
      else onSession(answer);
    },
  }));
}

export function setup(token: string, { onSession }: SignedOut): HTMLElement[] {
  const name = nameField(), email = emailField(), password = newPasswordField();
  const company = field({ label: 'Nom de l’entreprise', attrs: { autocomplete: 'organization', maxlength: '200' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(), hint: 'Il choisit les outils proposés au départ. Tout se change ensuite.' });
  return card('Première installation', 'Créez le compte qui administre ce serveur, et votre entreprise. Ce lien ne sert qu’une fois.', form({
    fields: [name, email, password, company, type], action: 'Terminer l’installation',
    run: async () => onSession(await api<Me>('POST', '/auth/setup', {
      token, displayName: need(name, 'Écrivez votre nom.'), email: needEmail(email), password: needPassword(password),
      companyName: need(company, 'Écrivez le nom de l’entreprise.'), companyType: type.control.value,
    })),
  }));
}
