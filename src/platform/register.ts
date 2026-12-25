// Les écrans sans session : se connecter, demander un compte, confirmer son adresse, répondre à une invitation, choisir un nouveau
// mot de passe, première installation. Un lien porte son jeton dans le fragment de l'adresse (jamais envoyé au serveur par le
// navigateur, donc dans aucun journal) ; la page le retire de la barre d'adresse dès qu'elle l'a lu.

import { button, h } from '../ui/dom.ts';
import { field, notice } from '../ui/kit.ts';
import { api } from './api.ts';
import type { Instance, InvitationPreview, Me } from './contract.ts';
import { companyTypeSelect, emailField, form, link, messageOf, nameField, need, needEmail, needPassword, newPasswordField, passwordField, text } from './forms.ts';

export interface SignedOut {
  instance: Instance;
  /** La session vient de s'ouvrir. */
  onSession(me: Me): void;
  go(hash: string): void;
}

/** Un écran étroit et centré : un titre, une phrase, un formulaire. */
const card = (title: string, intro: string | null, ...children: (HTMLElement | null)[]): HTMLElement[] => [
  h('section', { class: 'cp-gate' }, h('h1', { text: title, attrs: { tabindex: '-1' } }), intro ? text(intro) : null, ...children),
];
/** Sous la carte : le compte ne sert qu'aux projets. */
const without = (): HTMLElement => h('p', { class: 'cp-note cp-aside' }, 'Pas besoin de compte pour ouvrir une maquette. ', link('Continuer sans compte', 'index.html'));
/** L'autre chemin : ce que la personne cherchait peut-être. */
const instead = (question: string, label: string, href: string): HTMLElement => h('p', { class: 'cp-instead' }, `${question} `, link(label, href));

export function signIn({ instance, onSession }: SignedOut, said: string | null = null): HTMLElement[] {
  const email = emailField(), password = passwordField();
  return [...card('Se connecter', null,
    said ? notice({ tone: 'success', text: said }) : null,
    instance.needsSetup ? notice({ tone: 'warning', title: 'Ce serveur n’est pas encore installé', text: 'Le lien de première installation est écrit dans le journal du serveur : docker compose logs api | grep installation' }) : null,
    form({
      fields: [email, password], action: 'Se connecter',
      run: async () => onSession(await api<Me>('POST', '/auth/login', { email: needEmail(email), password: need(password, 'Écrivez votre mot de passe.') })),
    }),
    h('p', { class: 'cp-instead' }, link('Mot de passe oublié ?', '#oubli')),
    instance.registration === 'invite' ? null : instead('Pas encore de compte ?', 'Créer un compte', '#inscription')), without()];
}

export function register({ instance, go }: SignedOut): HTMLElement[] {
  if (instance.registration === 'invite') {
    return card('Créer un compte', 'Sur ce serveur, les comptes se créent sur invitation. Demandez-en une à l’administrateur de votre entreprise : le lien reçu ouvre votre compte.',
      h('p', { class: 'cp-actions' }, link('Se connecter', '#connexion', 'button-link')));
  }
  const name = nameField(), email = emailField();
  const company = field({ label: 'Entreprise', optional: true, hint: 'Laissez vide si votre entreprise est déjà inscrite : un administrateur vous y invitera.', attrs: { autocomplete: 'organization', maxlength: '200' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(), hint: 'Il choisit les outils proposés au départ. Tout se change ensuite.' });
  type.hidden = true;
  company.control.addEventListener('input', () => { type.hidden = company.control.value.trim() === ''; });
  return [...card('Créer un compte', instance.registration === 'open' ? 'Un e-mail vous donnera un lien pour choisir votre mot de passe.' : 'L’administrateur de ce serveur valide chaque compte. Vous choisirez ensuite votre mot de passe.',
    form({
      fields: [name, email, company, type], action: instance.registration === 'open' ? 'Créer le compte' : 'Demander un compte',
      run: async () => {
        const companyName = company.control.value.trim();
        const { status } = await api<{ status: 'confirm-email' | 'pending-approval' }>('POST', '/auth/register', {
          displayName: need(name, 'Écrivez votre nom.'), email: needEmail(email),
          ...(companyName ? { companyName, companyType: type.control.value } : {}),
        });
        go(status === 'confirm-email' ? '#a-confirmer' : '#a-valider');
      },
    }),
    instead('Déjà un compte ?', 'Se connecter', '#connexion')), without()];
}

export const registered = ({ email }: Instance, waiting: 'email' | 'approval'): HTMLElement[] => card(
  waiting === 'email' ? 'Ouvrez l’e-mail reçu' : 'Demande envoyée',
  waiting === 'email'
    ? 'Un e-mail vient de partir. Son lien sert à choisir votre mot de passe et ouvre votre compte. Rien au bout de quelques minutes ? Regardez dans les indésirables.'
    : `L’administrateur de ce serveur doit valider votre compte. ${email ? 'Vous recevrez alors par e-mail' : 'Il vous donnera alors'} un lien pour choisir votre mot de passe.`,
  h('details', { class: 'cp-more' }, h('summary', { text: 'J’avais déjà un compte' }), text(waiting === 'email'
    ? 'Si vous aviez déjà un compte à cette adresse, l’e-mail vous le dit : rien n’a changé.'
    : 'Rien n’a changé : connectez-vous. Si vous veniez d’une invitation, rouvrez son lien et choisissez « J’ai déjà un compte ».')),
  h('p', { class: 'cp-actions' }, link('Aller à la connexion', '#connexion', 'button-link')));

export function forgot({ instance }: SignedOut): HTMLElement[] {
  const back = h('p', { class: 'cp-instead' }, link('Revenir à la connexion', '#connexion'));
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
  return card('Choisir votre mot de passe', 'Si vous étiez déjà connecté sur un appareil, il faudra vous y reconnecter.', form({
    fields: [password], action: 'Enregistrer le mot de passe',
    run: async () => {
      await api('POST', '/auth/reset', { token, password: needPassword(password) });
      go('#mot-de-passe-change');
    },
  }));
}

export function confirmAddress(token: string, { onSession }: SignedOut): HTMLElement[] {
  const password = newPasswordField();
  return card('Choisir votre mot de passe', 'Votre adresse est confirmée dès que vous l’enregistrez, et votre compte s’ouvre.', form({
    fields: [password], action: 'Ouvrir mon compte',
    run: async () => onSession(await api<Me>('POST', '/auth/confirm', { token, password: needPassword(password) })),
  }));
}

export const removed = (): HTMLElement[] => card('Compte supprimé', 'Votre compte et votre espace personnel n’existent plus.', h('p', { class: 'cp-actions' }, link('Ouvrir une maquette', 'index.html', 'button-link')));

export async function invitation(token: string, { onSession, go }: SignedOut): Promise<HTMLElement[]> {
  let preview: InvitationPreview;
  try {
    preview = await api<InvitationPreview>('POST', '/invitations/preview', { token });
  } catch (error) {
    return card('Invitation', null, notice({ tone: 'danger', text: messageOf(error) }), h('p', { class: 'cp-actions' }, link('Se connecter', '#connexion', 'button-link')));
  }
  const { companyName, projectName } = preview;
  const intro = `${preview.invitedBy} vous invite${companyName && projectName ? `, avec un accès au projet « ${projectName} »` : ''}. Votre adresse : ${preview.email}.`;
  const accept = async (body: object) => {
    const answer = await api<Me | { status: 'pending-approval' }>('POST', '/invitations/accept', { token, ...body });
    if ('status' in answer) go('#a-valider');
    else onSession(answer);
  };
  const existing = (said: string, ...secondary: HTMLElement[]): HTMLElement[] => {
    const password = passwordField('Mot de passe de votre compte');
    return [text(said), form({ fields: [password], action: 'Accepter l’invitation', secondary, run: () => accept({ password: need(password, 'Écrivez votre mot de passe.') }) })];
  };
  const place = h('div', { class: 'cp-form' });
  const name = nameField();
  if (preview.hasAccount) place.append(...existing('Vous avez déjà un compte à cette adresse.'));
  else if (preview.hasAccount === false) {
    const password = newPasswordField();
    place.append(text('Votre compte sera créé.'), form({
      fields: [name, password], action: 'Accepter l’invitation', run: () => accept({ displayName: need(name, 'Écrivez votre nom.'), password: needPassword(password) }),
    }));
  } else {
    // Le lien a été transmis à la main : le serveur ne dit pas si l'adresse a un compte, la personne le sait.
    const show = (...children: HTMLElement[]) => {
      place.replaceChildren(...children);
      place.querySelector('input')?.focus();
    };
    const fresh: HTMLElement[] = [
      text('L’administrateur de ce serveur validera votre compte. Vous choisirez ensuite votre mot de passe.'),
      form({
        fields: [name], action: 'Demander mon compte', run: () => accept({ displayName: need(name, 'Écrivez votre nom.') }),
        secondary: [button('J’ai déjà un compte', () => show(...existing('Entrez le mot de passe de votre compte à cette adresse.', button('Je n’ai pas de compte', () => show(...fresh), { class: 'quiet' }))), { class: 'quiet' })],
      }),
    ];
    place.append(...fresh);
  }
  return card(`Rejoindre « ${companyName ?? projectName} »`, intro, place);
}

export function setup(token: string, { onSession }: SignedOut): HTMLElement[] {
  const name = nameField(), email = emailField(), password = newPasswordField();
  const company = field({ label: 'Nom de l’entreprise', attrs: { autocomplete: 'organization', maxlength: '200' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(), hint: 'Il choisit les outils proposés au départ. Tout se change ensuite.' });
  return card('Première installation', 'Créez votre compte, qui administrera ce serveur, et votre entreprise. Ce lien ne sert qu’une fois.', form({
    fields: [name, email, password, company, type], action: 'Terminer l’installation',
    run: async () => onSession(await api<Me>('POST', '/auth/setup', {
      token, displayName: need(name, 'Écrivez votre nom.'), email: needEmail(email), password: needPassword(password),
      companyName: need(company, 'Écrivez le nom de l’entreprise.'), companyType: type.control.value,
    })),
  }));
}
