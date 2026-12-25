// « Serveur » : ce que voit la personne qui administre l'installation. Les comptes à valider, les entreprises et leurs maximums.
// Aucun fichier ni contenu de projet n'est accessible d'ici.

import { button, h } from '../ui/dom.ts';
import { badge, confirm, dialog, emptyState, field, table, tabs, type MenuEntry } from '../ui/kit.ts';
import { api, seg } from './api.ts';
import type { ApprovedUser, InstanceCompany, InstanceUser } from './contract.ts';
import { keepOpen, messageOf, Refused } from './forms.ts';
import { bytes, bytesToGib, count, gibToBytes, wholeNumber } from './format.ts';
import { copyBox, folded, heading, lines, when, type Screen } from './screen.ts';

const REGISTRATION = {
  open: 'Chacun peut créer un compte, en confirmant son adresse par e-mail.',
  approval: 'Chacun peut demander un compte ; vous le validez ici.',
  invite: 'Les comptes se créent seulement sur invitation.',
} as const;

export async function instanceScreen(screen: Screen, tab: string): Promise<HTMLElement[] | null> {
  if (!screen.me.instanceAdmin) return null;
  const current = tab === 'entreprises' ? 'entreprises' : 'comptes';
  const { instance } = screen;
  const facts: [string, string][] = [
    ['Inscription', REGISTRATION[instance.registration]], ['E-mails', instance.email ? 'Envoyés par le serveur.' : 'Aucun ne part : les liens se transmettent à la main.'],
    ['Assistant IA', instance.ai.available ? `${instance.ai.provider}, ${instance.ai.model}` : 'Aucun fournisseur configuré.'], ['Version', instance.version],
  ];
  return [
    heading('Serveur'),
    tabs({ label: 'Serveur', current, tabs: [{ id: 'comptes', label: 'Comptes', href: '#/serveur/comptes' }, { id: 'entreprises', label: 'Entreprises', href: '#/serveur/entreprises' }] }),
    ...(current === 'comptes' ? await users(screen) : await companies(screen)),
    folded('Installation', `Version ${instance.version}`, h('dl', { class: 'cp-facts' }, ...facts.flatMap(([label, value]) => [h('dt', { text: label }), h('dd', { text: value })]))),
  ];
}

async function users(screen: Screen): Promise<HTMLElement[]> {
  const all = await api<InstanceUser[]>('GET', '/instance/users');
  const pending = all.filter((user) => user.status === 'pending');
  const act = async (user: InstanceUser, action: string, message: string) => {
    try {
      await api('POST', `/instance/users/${seg(user.id)}/${action}`, {});
      await screen.refresh();
      screen.say(message);
    } catch (error) {
      screen.say(messageOf(error));
    }
  };
  const approve = async (user: InstanceUser) => {
    // Valider, c'est se porter garant de l'adresse : ce qui l'attend déjà est montré avant.
    const yes = await confirm({
      title: `Valider le compte de ${user.displayName} ?`,
      text: `Vérifiez auprès de cette personne que ${user.email} est bien son adresse et qu’elle a demandé ce compte : rien ne l’a confirmé.${user.waiting.length > 0 ? ` En validant, cette personne entre aussitôt dans : ${user.waiting.join(', ')}.` : ''}`,
      action: 'Valider le compte',
    });
    if (!yes) return;
    try {
      const { link } = await api<ApprovedUser>('POST', `/instance/users/${seg(user.id)}/approve`, { waiting: user.waiting });
      await screen.refresh();
      if (link === null) return screen.say(`Compte validé. Un e-mail est parti à ${user.email} pour choisir le mot de passe.`);
      dialog({
        title: 'Compte validé', text: `Transmettez ce lien à ${user.displayName} (${user.email}), et à personne d’autre : il sert à choisir le mot de passe du compte. Il sert une fois, pendant 7 jours, et ne sera plus affiché.`,
        body: [copyBox(link, screen.say)], actions: [{ label: 'Terminé', primary: true }],
      });
    } catch (error) {
      await screen.refresh();
      screen.say(messageOf(error));
    }
  };
  const reject = async (user: InstanceUser) => {
    if (await confirm({ title: `Refuser la demande de ${user.displayName} ?`, text: 'La demande est effacée. La personne n’est pas prévenue.', action: 'Refuser la demande', danger: true })) await act(user, 'reject', 'Demande refusée.');
  };
  const suspend = async (user: InstanceUser) => {
    if (await confirm({ title: `Suspendre le compte de ${user.displayName} ?`, text: 'Cette personne est déconnectée et ne peut plus entrer. Rien n’est supprimé.', action: 'Suspendre le compte', danger: true })) await act(user, 'suspend', 'Compte suspendu.');
  };
  const resetLink = async (user: InstanceUser) => {
    try {
      const { link } = await api<{ link: string }>('POST', `/instance/users/${seg(user.id)}/reset-link`, {});
      dialog({ title: 'Lien pour un nouveau mot de passe', text: `Transmettez-le à ${user.displayName} (${user.email}) par un moyen sûr : il ouvre son compte à qui le possède. Il sert une fois, pendant 24 heures, et ne sera plus affiché.`, body: [copyBox(link, screen.say)], actions: [{ label: 'Terminé', primary: true }] });
    } catch (error) {
      screen.say(messageOf(error));
    }
  };
  return [
    pending.length > 0 ? h('section', { class: 'cp-stack' }, h('h2', { text: `Comptes à valider (${pending.length})` }), table<InstanceUser>({
      label: 'Comptes à valider', rows: pending,
      columns: [
        { label: 'Personne', width: '30%', cell: (user) => lines(user.displayName, user.email) },
        { label: 'Demande', cell: (user) => [user.companyName ? `Créer l’entreprise « ${user.companyName} »` : null, ...user.waiting].filter(Boolean).join(', ') || 'Un compte seul' },
        { label: 'Demandé', cell: (user) => when(user.createdAt) },
        { label: 'Réponse', cell: (user) => button('Valider…', () => void approve(user), { attrs: { 'aria-label': `Valider le compte de ${user.displayName}…` } }) },
      ],
      actions: (user) => [{ label: 'Refuser la demande…', danger: true, run: () => void reject(user) }],
    })) : null,
    h('section', { class: 'cp-stack' }, pending.length > 0 ? h('h2', { text: 'Comptes ouverts' }) : null, table<InstanceUser>({
      label: 'Comptes ouverts', rows: all.filter((user) => user.status !== 'pending'),
      columns: [
        { label: 'Personne', width: '34%', cell: (user) => lines(user.displayName, user.email) },
        { label: 'Entreprise', cell: (user) => user.companyName ?? '' },
        { label: 'État', cell: (user) => (user.status === 'suspended' ? badge({ label: 'Suspendu', tone: 'danger' }) : user.instanceAdmin ? 'Administre le serveur' : 'Actif') },
        { label: 'Dernière visite', cell: (user) => (user.lastSeenAt ? when(user.lastSeenAt) : 'Jamais') },
      ],
      actions: (user): MenuEntry[] => (user.id === screen.me.id ? [] : user.status === 'suspended'
        ? [{ label: 'Rouvrir le compte', run: () => void act(user, 'resume', 'Compte rouvert.') }]
        : [{ label: 'Lien pour un nouveau mot de passe…', run: () => void resetLink(user) }, { label: 'Suspendre le compte…', danger: true, run: () => void suspend(user) }]),
    })),
  ].filter((element) => element !== null);
}

async function companies(screen: Screen): Promise<HTMLElement[]> {
  const list = await api<InstanceCompany[]>('GET', '/instance/companies');
  const patch = async (company: InstanceCompany, body: unknown, message: string) => {
    await api('PATCH', `/instance/companies/${seg(company.id)}`, body);
    await screen.refresh();
    screen.say(message);
  };
  const limits = (company: InstanceCompany) => {
    const tokens = field({ label: 'Jetons par mois, au plus', value: count(company.tokensMax), attrs: { inputmode: 'numeric' } });
    const storage = field({ label: 'Espace en Gio, au plus', value: bytesToGib(company.storageMax), attrs: { inputmode: 'decimal' } });
    dialog({
      title: `Maximums de « ${company.name} »`, text: 'Les administrateurs de l’entreprise peuvent fixer moins, jamais plus.', body: [tokens, storage],
      actions: [{ label: 'Annuler' }, { label: 'Enregistrer', primary: true, run: keepOpen(async () => {
        const amount = wholeNumber(tokens.control.value), space = gibToBytes(storage.control.value);
        if (amount === null) { tokens.setError('Écrivez un nombre entier.'); throw new Refused(); }
        if (space === null) { storage.setError('Écrivez un nombre de Gio, comme 5 ou 2,5.'); throw new Refused(); }
        await patch(company, { tokensMax: amount, storageMax: space }, 'Maximums enregistrés.');
      }) }],
    });
  };
  const suspend = async (company: InstanceCompany) => {
    try {
      if (company.suspended) await patch(company, { suspended: false }, `« ${company.name} » est rouverte.`);
      else if (await confirm({ title: `Suspendre « ${company.name} » ?`, text: 'Ses projets et ses fichiers ne s’ouvrent plus, pour personne. Rien n’est supprimé.', action: 'Suspendre l’entreprise', danger: true })) await patch(company, { suspended: true }, `« ${company.name} » est suspendue.`);
    } catch (error) {
      screen.say(messageOf(error));
    }
  };
  const share = (used: number, limit: number | null, write: (value: number) => string) => (limit === null ? write(used) : `${write(used)} sur ${write(limit)}`);
  return [
    h('p', { class: 'cp-note', text: 'Vous voyez ce que chaque entreprise consomme, pas ce que contiennent ses projets.' }),
    table<InstanceCompany>({
      label: 'Entreprises', rows: list,
      columns: [
        { label: 'Entreprise', width: '34%', cell: (company) => lines(company.name, company.suspended ? badge({ label: 'Suspendue', tone: 'danger' }) : `${count(company.members)} personne${company.members > 1 ? 's' : ''}, ${count(company.projects)} projet${company.projects > 1 ? 's' : ''}`) },
        { label: 'Espace', cell: (company) => share(company.storage.used, company.storage.limit, bytes) },
        { label: 'Jetons du mois', cell: (company) => share(company.tokens.used, company.tokens.limit, count) },
      ],
      actions: (company) => [{ label: 'Changer les maximums…', run: () => limits(company) }, { label: company.suspended ? 'Rouvrir l’entreprise' : 'Suspendre l’entreprise…', danger: !company.suspended, run: () => void suspend(company) }],
      empty: emptyState({ icon: 'team', title: 'Aucune entreprise', text: 'Créez la première dans « Mon compte ».' }),
    }),
  ];
}
