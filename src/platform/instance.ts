// « Serveur » : ce que voit la personne qui administre l'installation. Les comptes à valider, les entreprises et leurs maximums.
// Aucun fichier ni contenu de projet n'est accessible d'ici.

import { h } from '../ui/dom.ts';
import { badge, confirm, dialog, emptyState, field, notice, table, tabs, type MenuEntry } from '../ui/kit.ts';
import { api, seg } from './api.ts';
import type { ApprovedUser, InstanceCompany, InstanceUser } from './contract.ts';
import { keepOpen, messageOf, Refused } from './forms.ts';
import { bytes, bytesToGib, count, day, gibToBytes, wholeNumber } from './format.ts';
import { copyBox, heading, section, type Screen } from './screen.ts';

const REGISTRATION = {
  open: 'Chacun peut créer un compte, en confirmant son adresse par e-mail.',
  approval: 'Chacun peut demander un compte ; vous le validez ici.',
  invite: 'Les comptes se créent seulement sur invitation.',
} as const;

export async function instanceScreen(screen: Screen, tab: string): Promise<HTMLElement[] | null> {
  if (!screen.me.instanceAdmin) return null;
  const current = tab === 'entreprises' ? 'entreprises' : 'comptes';
  const { instance } = screen;
  return [
    heading('Serveur', `Version ${instance.version}. ${REGISTRATION[instance.registration]} ${instance.email ? 'Les e-mails partent.' : 'Aucun e-mail ne part : les liens se transmettent à la main.'} ${instance.ai.available ? `Assistant : ${instance.ai.provider}, ${instance.ai.model}.` : 'Assistant : aucun fournisseur configuré.'}`),
    tabs({ label: 'Serveur', current, tabs: [{ id: 'comptes', label: 'Comptes', href: '#/serveur/comptes' }, { id: 'entreprises', label: 'Entreprises', href: '#/serveur/entreprises' }] }),
    ...(current === 'comptes' ? await users(screen) : await companies(screen)),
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
    pending.length > 0 ? section(`À valider (${pending.length})`, null, table<InstanceUser>({
      label: 'Comptes à valider', rows: pending,
      columns: [
        { label: 'Personne', cell: (user) => user.displayName },
        { label: 'Adresse', cell: (user) => user.email },
        { label: 'Entreprise demandée', cell: (user) => user.companyName ?? '—' },
        { label: 'Ce qui l’attend', cell: (user) => user.waiting.join(', ') || '—' },
        { label: 'Demandé le', cell: (user) => day(user.createdAt) },
      ],
      actions: (user) => [{ label: 'Valider…', run: () => void approve(user) }, { label: 'Refuser…', danger: true, run: () => void reject(user) }],
    })) : null,
    section('Comptes', null, table<InstanceUser>({
      label: 'Comptes', rows: all.filter((user) => user.status !== 'pending'),
      columns: [
        { label: 'Personne', cell: (user) => user.displayName },
        { label: 'Adresse', cell: (user) => user.email },
        { label: 'Entreprise', cell: (user) => user.companyName ?? '—' },
        { label: 'État', cell: (user) => (user.status === 'suspended' ? badge({ label: 'Suspendu', tone: 'danger' }) : user.instanceAdmin ? badge({ label: 'Administre le serveur', tone: 'info' }) : badge({ label: 'Actif', tone: 'success' })) },
        { label: 'Vu le', cell: (user) => (user.lastSeenAt ? day(user.lastSeenAt) : 'Jamais') },
      ],
      actions: (user): MenuEntry[] => (user.id === screen.me.id ? [] : user.status === 'suspended'
        ? [{ label: 'Rouvrir le compte', run: () => void act(user, 'resume', 'Compte rouvert.') }]
        : [{ label: 'Lien pour un nouveau mot de passe…', run: () => void resetLink(user) }, { label: 'Suspendre…', danger: true, run: () => void suspend(user) }]),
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
    notice({ tone: 'neutral', text: 'Vous voyez ce que chaque entreprise consomme, pas ce que contiennent ses projets.' }),
    h('div', {}, table<InstanceCompany>({
      label: 'Entreprises', rows: list,
      columns: [
        { label: 'Entreprise', cell: (company) => h('span', {}, company.name, company.suspended ? badge({ label: 'Suspendue', tone: 'danger' }) : null) },
        { label: 'Personnes', align: 'end', cell: (company) => count(company.members) },
        { label: 'Projets', align: 'end', cell: (company) => count(company.projects) },
        { label: 'Espace', align: 'end', cell: (company) => share(company.storage.used, company.storage.limit, bytes) },
        { label: 'Jetons du mois', align: 'end', cell: (company) => share(company.tokens.used, company.tokens.limit, count) },
      ],
      actions: (company) => [{ label: 'Changer les maximums…', run: () => limits(company) }, { label: company.suspended ? 'Rouvrir' : 'Suspendre…', danger: !company.suspended, run: () => void suspend(company) }],
      empty: emptyState({ icon: 'trade', title: 'Aucune entreprise' }),
    })),
  ];
}
