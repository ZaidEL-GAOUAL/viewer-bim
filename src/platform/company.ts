// « Entreprise » : les personnes, leurs profils, les équipes, la consommation, l'activité, les réglages.

import { button, h, stored } from '../ui/dom.ts';
import { badge, checkbox, confirm, dialog, emptyState, field, notice, segmented, select, table, tabs } from '../ui/kit.ts';
import { createCompany, mayCreateCompany } from './account.ts';
import { activityPanel } from './activity.ts';
import { api, seg } from './api.ts';
import type { CompanyDetail, CompanyProfile, CompanyRef, CompanyRole, CreatedInvitation, Invitation, Member, ProjectRole, ProjectSummary, Team } from './contract.ts';
import { companyTypeSelect, emailField, form, inTurn, keepOpen, messageOf, need, needEmail, passwordField, Refused } from './forms.ts';
import { bytes, bytesToGib, count, day, gibToBytes, moment, wholeNumber } from './format.ts';
import { MODULE_IDS, MODULES, type ModuleId } from './modules.ts';
import { showInvitation } from './projects.ts';
import { heading, PROJECT_ROLE_LABEL, ROLE_LABEL, section, type Screen } from './screen.ts';
import { chooseCompany, chosenCompany, closedByCompany } from './session.ts';
import { usagePanel } from './usage.ts';

const TABS = [
  { id: 'personnes', label: 'Personnes', admin: false },
  { id: 'profils', label: 'Profils', admin: true },
  { id: 'equipes', label: 'Équipes', admin: false },
  { id: 'consommation', label: 'Consommation', admin: true },
  { id: 'activite', label: 'Activité', admin: true },
  { id: 'reglages', label: 'Réglages', admin: true },
] as const;

export async function companyScreen(screen: Screen, id: string | undefined, tab: string): Promise<HTMLElement[] | null> {
  const companies = screen.me.companies.filter((company) => company.kind === 'company');
  if (companies.length === 0) {
    return [heading('Entreprise'), emptyState({
      icon: 'user', title: 'Vous n’avez pas encore d’entreprise', text: 'Une entreprise réunit des collègues, des équipes et des projets, avec un espace de stockage et des jetons d’assistant communs. Si la vôtre est déjà inscrite, demandez une invitation à son administrateur.',
      actions: mayCreateCompany(screen) ? [button('Créer une entreprise…', () => createCompany(screen), { class: 'primary' })] : [],
    })];
  }
  const chosen = chosenCompany(screen.me);
  const company = id ? companies.find((item) => item.id === id) : companies.find((item) => item.id === chosen?.id) ?? companies[0];
  if (!company) return null;
  chooseCompany(company.id);
  const base = `#/entreprise/${company.id}`;
  const picker = companies.length > 1 ? [select({ label: 'Entreprise', options: companies.map((item) => ({ value: item.id, label: item.name })), value: company.id, onChange: (value) => screen.go(`#/entreprise/${value}`) })] : [];
  const head = heading(company.name, `Votre rôle : ${ROLE_LABEL[company.role].toLowerCase()}`, ...picker);
  if (company.suspended) return [head, notice({ tone: 'warning', text: 'Cette entreprise est suspendue. Adressez-vous à l’administrateur du serveur.' })];
  const admin = company.role !== 'member';
  const shown = TABS.filter((item) => admin || !item.admin);
  const current = shown.find((item) => item.id === tab)?.id ?? 'personnes';
  const content = current === 'personnes' ? await people(screen, company, admin)
    : current === 'profils' ? await profiles(screen, company)
    : current === 'equipes' ? await teams(screen, company, admin)
    : current === 'consommation' ? await usagePanel(screen, company)
    : current === 'activite' ? await activityPanel(screen, company)
    : await settings(screen, company);
  return [head, tabs({ label: company.name, current, tabs: shown.map((item) => ({ id: item.id, label: item.label, href: `${base}/${item.id}` })) }), ...content];
}

const roleField = (mine: CompanyRole, value: CompanyRole = 'member') => field({
  label: 'Rôle dans l’entreprise', hint: 'Un administrateur gère les personnes, les équipes, les limites et tous les projets. Un membre voit les projets où il a été ajouté.',
  control: select({ options: (mine === 'owner' ? ['member', 'admin', 'owner'] as const : ['member', 'admin'] as const).map((role) => ({ value: role, label: ROLE_LABEL[role] })), value }),
});
const readProfiles = async (company: CompanyRef) =>
  (await api<CompanyProfile[]>('GET', `/companies/${seg(company.id)}/profiles`)).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
const profileField = (list: readonly CompanyProfile[], value: string | null = null, hint = 'Les outils que cette personne a. Elle ne peut pas le changer elle-même.') => field({
  label: 'Profil', hint,
  control: select({ empty: 'Aucun profil : tous les outils de l’entreprise', options: list.map((profile) => ({ value: profile.id, label: profile.name })), value: value ?? '' }),
});

async function people(screen: Screen, company: CompanyRef, admin: boolean): Promise<HTMLElement[]> {
  const base = `/companies/${seg(company.id)}`;
  const [members, invitations] = await Promise.all([api<Member[]>('GET', `${base}/members`), admin ? api<Invitation[]>('GET', `${base}/invitations`) : Promise.resolve([])]);
  return [
    admin ? h('div', { class: 'cp-actions' }, button('Inviter une personne…', () => void invite(screen, company), { class: 'primary' })) : null,
    table<Member>({
      label: 'Personnes de l’entreprise', rows: members,
      columns: [
        { label: 'Personne', cell: (member) => `${member.displayName || member.email}${member.userId === screen.me.id ? ' (vous)' : ''}` },
        { label: 'Adresse', cell: (member) => member.email },
        { label: 'Rôle', cell: (member) => badge({ label: ROLE_LABEL[member.role], tone: member.role === 'member' ? 'neutral' : 'info' }) },
        { label: 'Profil', cell: (member) => member.profileName ?? 'Aucun' },
        { label: 'Équipes', cell: (member) => member.teams.join(', ') || '—' },
        // Le serveur ne le dit qu'aux administrateurs.
        ...(admin ? [{ label: 'Vue le', cell: (member: Member) => (member.lastSeenAt ? day(member.lastSeenAt) : 'Jamais') }] : []),
      ],
      actions: (member) => (!admin || (member.role === 'owner' && company.role !== 'owner') ? [] : member.userId === screen.me.id ? [
        { label: 'Changer mon profil…', run: () => void changeMember(screen, company, member) },
      ] : [
        { label: 'Changer le rôle ou le profil…', run: () => void changeMember(screen, company, member) },
        { label: 'Retirer de l’entreprise…', danger: true, run: () => void act(screen, () => confirm({ title: `Retirer ${member.displayName || member.email} de l’entreprise ?`, text: 'Cette personne perd l’accès aux projets reçu par l’entreprise ou par une équipe. Ses fichiers et observations restent à l’entreprise.', action: 'Retirer de l’entreprise', danger: true }), () => api('DELETE', `${base}/members/${seg(member.userId)}`), 'Personne retirée de l’entreprise.') },
      ]),
    }),
    invitations.length === 0 ? null : section('Invitations en attente', 'Une invitation vaut 7 jours. Pour renvoyer un lien, invitez de nouveau la même adresse : l’ancien lien ne marche plus.', table<Invitation>({
      label: 'Invitations en attente', rows: invitations,
      columns: [
        { label: 'Adresse', cell: (item) => item.email },
        { label: 'Pour', cell: (item) => [item.role ? ROLE_LABEL[item.role] : null, item.profileName, item.projectName ? `${item.projectName} (${PROJECT_ROLE_LABEL[item.projectRole ?? 'guest'].toLowerCase()})` : null].filter(Boolean).join(' · ') },
        { label: 'Invitée par', cell: (item) => item.createdBy },
        { label: 'Expire le', cell: (item) => (item.accepted ? badge({ label: 'Acceptée, compte à valider', tone: 'warning', title: 'L’administrateur du serveur doit valider ce compte. L’accès s’ouvrira aussitôt.' }) : moment(item.expiresAt)) },
      ],
      actions: (item) => [{ label: 'Annuler l’invitation', danger: true, run: () => void act(screen, null, () => api('DELETE', `${base}/invitations/${seg(item.id)}`), 'Invitation annulée : son lien ne marche plus.') }],
    })),
  ].filter((element) => element !== null);
}

/** Demander confirmation s'il le faut, agir, relire l'écran, le dire. */
async function act(screen: Screen, ask: (() => Promise<boolean>) | null, run: () => Promise<unknown>, message: string): Promise<void> {
  try {
    if (ask && !await ask()) return;
    await run();
    await screen.refresh();
    screen.say(message);
  } catch (error) {
    screen.say(messageOf(error));
  }
}

async function invite(screen: Screen, company: CompanyRef): Promise<void> {
  let teamList: Team[] = [], projects: ProjectSummary[] = [], profileList: CompanyProfile[] = [];
  try {
    [teamList, projects, profileList] = await Promise.all([api<Team[]>('GET', `/companies/${seg(company.id)}/teams`), api<ProjectSummary[]>('GET', '/projects'), readProfiles(company)]);
  } catch (error) {
    return screen.say(messageOf(error));
  }
  const own = projects.filter((project) => project.companyId === company.id);
  const email = emailField();
  email.control.autocomplete = 'off';
  const inside = checkbox({ label: 'Collègue de l’entreprise', hint: 'Décochez pour une personne extérieure : elle n’entre que dans un projet.', checked: true });
  const role = roleField(company.role), profile = profileField(profileList);
  const team = field({ label: 'Équipe', control: select({ empty: 'Aucune', options: teamList.map((item) => ({ value: item.id, label: item.name })) }) });
  const project = field({ label: 'Projet', control: select({ empty: 'Aucun', options: own.map((item) => ({ value: item.id, label: item.name })) }) });
  const projectRole = field({ label: 'Rôle dans le projet', control: select({ options: (['guest', 'editor', 'admin'] as const).map((value) => ({ value, label: PROJECT_ROLE_LABEL[value] })), value: 'editor' }) });
  const sync = () => {
    role.hidden = !inside.control.checked;
    profile.hidden = !inside.control.checked;
    team.hidden = !inside.control.checked || teamList.length === 0;
    projectRole.hidden = project.control.value === '';
  };
  inside.control.addEventListener('change', sync);
  project.control.addEventListener('change', sync);
  project.hidden = own.length === 0;
  sync();
  dialog({
    title: 'Inviter une personne', body: [email, own.length > 0 ? inside : null, role, profile, team, project, projectRole],
    actions: [{ label: 'Annuler' }, { label: 'Créer l’invitation', primary: true, run: keepOpen(async () => {
      const address = needEmail(email);
      const colleague = inside.control.checked;
      if (!colleague && project.control.value === '') {
        project.setError('Choisissez le projet où cette personne entre.');
        throw new Refused();
      }
      const created = await api<CreatedInvitation>('POST', `/companies/${seg(company.id)}/invitations`, {
        email: address,
        ...(colleague ? { role: role.control.value, ...(team.control.value ? { teamId: team.control.value } : {}), ...(profile.control.value ? { profileId: profile.control.value } : {}) } : {}),
        ...(project.control.value ? { projectId: project.control.value, projectRole: projectRole.control.value } : {}),
      });
      await screen.refresh();
      showInvitation(created, screen);
    }) }],
  });
}

async function changeMember(screen: Screen, company: CompanyRef, member: Member): Promise<void> {
  let list: CompanyProfile[];
  try {
    list = await readProfiles(company);
  } catch (error) {
    return screen.say(messageOf(error));
  }
  const self = member.userId === screen.me.id;
  const role = roleField(company.role, member.role), profile = profileField(list, member.profileId, self ? 'Vos outils à vous. Vos droits d’administrateur sur l’entreprise ne changent pas.' : undefined);
  dialog({ title: member.displayName || member.email, body: self ? [profile] : [role, profile], actions: [{ label: 'Annuler' }, { label: 'Enregistrer', primary: true, run: keepOpen(async () => {
    await api('PATCH', `/companies/${seg(company.id)}/members/${seg(member.userId)}`, { ...(self ? {} : { role: role.control.value }), profileId: profile.control.value || null });
    await screen.refresh(self);
    screen.say(self ? 'Profil enregistré.' : 'Personne mise à jour.');
  }) }] });
}

// ------------------------------------------------------------------ profils

const labelOf = (id: ModuleId) => MODULES.find((module) => module.id === id)!.label;
/** Les premiers outils d'une liste, et combien il en reste. */
const brief = (ids: readonly ModuleId[]) => (ids.length > 5 ? `${ids.slice(0, 4).map(labelOf).join(', ')} et ${ids.length - 4} autres` : ids.map(labelOf).join(', '));
const counted = (count: number) => `${count} personne${count > 1 ? 's' : ''}`;

async function profiles(screen: Screen, company: CompanyRef): Promise<HTMLElement[]> {
  const list = await readProfiles(company);
  const create = () => button('Nouveau profil…', () => editProfile(screen, company, null), { class: 'primary' });
  return [
    h('p', { class: 'cp-note', text: 'Un profil dit quels outils une personne a. Donnez-le dans « Personnes », ou en invitant quelqu’un : la personne ne peut pas le changer. Sans profil, elle a tous les outils de l’entreprise.' }),
    list.length > 0 ? h('div', { class: 'cp-actions' }, create()) : null,
    table<CompanyProfile>({
      label: 'Profils', rows: list,
      columns: [
        { label: 'Profil', cell: (profile) => profile.name },
        { label: 'Personnes', align: 'end', cell: (profile) => profile.people },
        { label: 'Dans la barre', cell: (profile) => brief(profile.shown.filter((id) => id !== 'consulter')) || 'Consulter seulement' },
        { label: 'Fermés', cell: (profile) => brief(MODULE_IDS.filter((id) => !profile.shown.includes(id) && !profile.available.includes(id))) || 'Aucun' },
      ],
      actions: (profile) => [
        { label: 'Modifier…', run: () => editProfile(screen, company, profile) },
        { label: 'Dupliquer…', run: () => editProfile(screen, company, { ...profile, id: null, name: `${profile.name.slice(0, 72)} (copie)`, people: 0 }) },
        { label: 'Supprimer le profil…', danger: true, disabled: profile.people > 0, summary: profile.people > 0 ? `Donné à ${counted(profile.people)} : changez-le d’abord` : undefined, run: () => void act(screen, () => confirm({ title: `Supprimer le profil « ${profile.name} » ?`, text: 'Personne ne l’a. Les autres profils ne changent pas.', action: 'Supprimer le profil', danger: true }), () => api('DELETE', `/profiles/${seg(profile.id)}`), 'Profil supprimé.') },
      ],
      empty: emptyState({ icon: 'user', title: 'Aucun profil', text: 'Tout le monde a tous les outils de l’entreprise.', actions: [create()] }),
    }),
  ].filter((element) => element !== null);
}

/** `from` : le profil à changer, ou, sans identifiant, celui dont part le nouveau. */
function editProfile(screen: Screen, company: CompanyRef, from: Omit<CompanyProfile, 'id'> & { id: string | null } | null): void {
  type Place = 'shown' | 'available' | 'closed';
  const closed = closedByCompany(company), id = from?.id ?? null;
  const name = field({ label: 'Nom du profil', value: from?.name ?? '', placeholder: 'Chef de chantier', attrs: { maxlength: '80' } });
  const rows = MODULES.filter((module) => !module.required).map((module) => {
    // Un nouveau profil laisse tout disponible. Ce que l'entreprise ferme se voit fermé, et garde sa place pour le jour où elle le rouvre.
    const before: Place = !from || from.available.includes(module.id) ? 'available' : from.shown.includes(module.id) ? 'shown' : 'closed';
    const byCompany = closed.includes(module.id);
    const place = segmented<Place>({
      label: module.label, value: byCompany ? 'closed' : before,
      options: [{ value: 'shown', label: 'Dans la barre' }, { value: 'available', label: 'Disponible' }, { value: 'closed', label: 'Fermé' }].map((option) => ({ ...option, value: option.value as Place, disabled: byCompany })),
    });
    return { id: module.id, place: () => (byCompany ? before : place.value), row: h('div', { class: 'cp-choice' }, h('span', {}, module.label, h('span', { class: 'cp-note', text: byCompany ? 'Fermé par l’entreprise' : module.summary })), place) };
  });
  const at = (place: Place) => rows.filter((row) => row.place() === place).map((row) => row.id);
  dialog({
    title: id ? `Profil « ${from!.name} »` : 'Nouveau profil', size: 'l',
    text: from && from.people > 0 ? `Le changement vaut aussitôt pour ${from.people > 1 ? `les ${counted(from.people)} qui ont` : 'la personne qui a'} ce profil.` : undefined,
    body: [name,
      h('p', { class: 'cp-note', text: '« Dans la barre » : montré tout de suite. « Disponible » : dans « Plus d’outils », la personne peut l’épingler. « Fermé » : n’existe pas pour elle. Consulter la maquette est toujours possible. Un outil ajouté par une mise à jour reste fermé jusqu’à ce que vous l’ouvriez.' }),
      h('fieldset', { class: 'cp-choices cp-tools' }, h('legend', { class: 'field-label', text: 'Outils' }), ...rows.map((item) => item.row))],
    actions: [{ label: 'Annuler' }, { label: id ? 'Enregistrer' : 'Créer le profil', primary: true, run: keepOpen(async () => {
      const body = { name: need(name, 'Écrivez le nom du profil.'), shown: ['consulter', ...at('shown')], available: at('available') };
      if (id) await api('PATCH', `/profiles/${seg(id)}`, body);
      else await api('POST', `/companies/${seg(company.id)}/profiles`, body);
      // Ce peut être le sien.
      await screen.refresh(true);
      screen.say(id ? 'Profil enregistré.' : 'Profil créé.');
    }) }],
  });
}

async function teams(screen: Screen, company: CompanyRef, admin: boolean): Promise<HTMLElement[]> {
  const base = `/companies/${seg(company.id)}`;
  const [list, members, projects] = await Promise.all([api<Team[]>('GET', `${base}/teams`), api<Member[]>('GET', `${base}/members`), api<ProjectSummary[]>('GET', '/projects')]);
  const names = new Map(members.map((member) => [member.userId, member.displayName || member.email]));
  const own = projects.filter((project) => project.companyId === company.id);
  const create = () => button('Nouvelle équipe…', () => editTeam(screen, company, null, members, own), { class: 'primary' });
  return [
    admin && list.length > 0 ? h('div', { class: 'cp-actions' }, create()) : null,
    table<Team>({
      label: 'Équipes', rows: list,
      columns: [
        { label: 'Équipe', cell: (team) => team.name },
        { label: 'Personnes', cell: (team) => team.members.map((id) => names.get(id)).filter(Boolean).join(', ') || '—' },
        { label: 'Projets', cell: (team) => team.projects.map((project) => `${project.name} (${PROJECT_ROLE_LABEL[project.role].toLowerCase()})`).join(', ') || '—' },
      ],
      actions: (team) => (!admin ? [] : [
        { label: 'Modifier…', run: () => editTeam(screen, company, team, members, own) },
        { label: 'Supprimer l’équipe…', danger: true, run: () => void act(screen, () => confirm({ title: `Supprimer l’équipe « ${team.name} » ?`, text: 'Ses personnes perdent l’accès aux projets reçu par cette équipe. Elles restent dans l’entreprise.', action: 'Supprimer l’équipe', danger: true }), () => api('DELETE', `/teams/${seg(team.id)}`), 'Équipe supprimée.') },
      ]),
      empty: emptyState({ icon: 'user', title: 'Aucune équipe', text: 'Une équipe donne accès à des projets à plusieurs personnes à la fois.', actions: admin ? [create()] : [] }),
    }),
  ].filter((element) => element !== null);
}

function editTeam(screen: Screen, company: CompanyRef, team: Team | null, members: readonly Member[], projects: readonly ProjectSummary[]): void {
  const name = field({ label: 'Nom de l’équipe', value: team?.name ?? '', placeholder: 'Structure', attrs: { maxlength: '120' } });
  const people = members.map((member) => ({ id: member.userId, box: checkbox({ label: member.displayName || member.email, checked: team?.members.includes(member.userId) }) }));
  const access = projects.map((project) => ({ id: project.id, control: select({ label: `Rôle de l’équipe dans ${project.name}`, empty: 'Pas d’accès', options: (['guest', 'editor', 'admin'] as const).map((role) => ({ value: role, label: PROJECT_ROLE_LABEL[role] })), value: team?.projects.find((item) => item.projectId === project.id)?.role ?? '' }), name: project.name }));
  dialog({
    title: team ? `Équipe « ${team.name} »` : 'Nouvelle équipe',
    body: [name,
      h('fieldset', { class: 'cp-choices' }, h('legend', { class: 'field-label', text: 'Personnes' }), ...people.map((item) => item.box)),
      projects.length > 0 ? h('fieldset', { class: 'cp-choices' }, h('legend', { class: 'field-label', text: 'Projets' }), ...access.map((item) => h('div', { class: 'cp-choice' }, h('span', { text: item.name }), item.control))) : null],
    actions: [{ label: 'Annuler' }, { label: team ? 'Enregistrer' : 'Créer l’équipe', primary: true, run: keepOpen(async () => {
      const title = need(name, 'Écrivez le nom de l’équipe.');
      const id = team?.id ?? (await api<Team>('POST', `/companies/${seg(company.id)}/teams`, { name: title })).id;
      await api('PATCH', `/teams/${seg(id)}`, {
        name: title, members: people.filter((item) => item.box.control.checked).map((item) => item.id),
        projects: access.filter((item) => item.control.value !== '').map((item) => ({ projectId: item.id, role: item.control.value as ProjectRole })),
      });
      await screen.refresh();
      screen.say(team ? 'Équipe enregistrée.' : 'Équipe créée.');
    }) }],
  });
}

async function settings(screen: Screen, ref: CompanyRef): Promise<HTMLElement[]> {
  const path = `/companies/${seg(ref.id)}`;
  const company = await api<CompanyDetail>('GET', path);
  const name = field({ label: 'Nom', value: company.name, attrs: { maxlength: '200' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(company.type ?? 'autre') });
  const tokens = field({ label: 'Jetons de l’assistant par mois', value: count(company.limits.tokens), hint: `Au plus ${count(company.limits.tokensMax)}, fixé par l’administrateur du serveur.`, attrs: { inputmode: 'numeric' } });
  const storage = field({ label: 'Espace de stockage, en Gio', value: bytesToGib(company.limits.storage), hint: `Au plus ${bytes(company.limits.storageMax)}, fixé par l’administrateur du serveur.`, attrs: { inputmode: 'decimal' } });
  let off = [...company.modulesOff];
  const turn = inTurn();
  /** Un interrupteur prend effet tout de suite ; refusé, il revient. */
  const toggle = (label: string, hint: string, checked: boolean, body: (on: boolean) => { modulesOff?: typeof off } & Record<string, unknown>) => {
    const item = checkbox({ label, hint, checked, look: 'switch', onChange: (on) => turn(async () => {
      const change = body(on);
      await api('PATCH', path, change);
      off = change.modulesOff ?? off;
      await screen.refresh(true).then(() => screen.say(`${label} : ${on ? 'activé' : 'désactivé'}.`), (error: unknown) => screen.say(messageOf(error)));
    }, (error) => {
      item.control.checked = !on;
      screen.say(messageOf(error));
    }) });
    return item;
  };
  return [
    section('Entreprise', null, form({ fields: [name, type], action: 'Enregistrer', run: async () => {
      await api('PATCH', path, { name: need(name, 'Écrivez le nom de l’entreprise.'), type: type.control.value });
      await screen.refresh(true);
      screen.say('Entreprise enregistrée.');
    } })),
    section('Outils', 'Un outil désactivé disparaît pour toutes les personnes de l’entreprise. Rien n’est supprimé : le réactiver rend tout ce qu’il contenait.',
      h('div', { class: 'cp-modules' }, ...MODULES.filter((module) => !module.required && module.id !== 'assistant').map((module) => toggle(module.label, module.summary, !off.includes(module.id), (on) => ({ modulesOff: on ? off.filter((id) => id !== module.id) : [...new Set([...off, module.id])] }))))),
    section('Règles', null, h('div', { class: 'cp-modules' },
      toggle('Assistant IA', `Désactivé, personne ne peut l’utiliser en travaillant pour l’entreprise, même avec une clé personnelle.${screen.instance.ai.available ? '' : ' Ce serveur n’a pas d’assistant : activé, chacun utilise sa propre clé.'}`, company.aiEnabled && !off.includes('assistant'), (on) => ({ aiEnabled: on, modulesOff: off.filter((id) => id !== 'assistant') })),
      toggle('Les membres créent des projets', 'Sinon, seuls les administrateurs en créent.', company.memberProjects, (on) => ({ memberProjects: on })))),
    section('Limites', 'À 80 %, les administrateurs sont prévenus. À 100 %, l’assistant ou l’enregistrement s’arrête ; rien n’est supprimé.', form({ fields: [tokens, storage], action: 'Enregistrer les limites', run: async () => {
      const amount = wholeNumber(tokens.control.value), space = gibToBytes(storage.control.value);
      if (amount === null) { tokens.setError('Écrivez un nombre entier.'); throw new Refused(); }
      if (space === null) { storage.setError('Écrivez un nombre de Gio, comme 5 ou 2,5.'); throw new Refused(); }
      await api('PATCH', path, { limits: { tokens: amount, storage: space } });
      await screen.refresh();
      screen.say('Limites enregistrées.');
    } })),
    company.role === 'owner' ? section('Supprimer l’entreprise', 'Ses projets, ses fichiers et ses équipes disparaissent pour tout le monde. Les comptes des personnes restent.', h('div', { class: 'cp-actions' }, button('Supprimer l’entreprise…', () => removeCompany(screen, company), { class: 'danger' }))) : null,
  ].filter((element) => element !== null);
}

function removeCompany(screen: Screen, company: CompanyDetail): void {
  const typed = field({ label: `Recopiez « ${company.name} »`, attrs: { autocomplete: 'off' } }), password = passwordField('Votre mot de passe');
  dialog({
    title: `Supprimer « ${company.name} » ?`, text: `C’est définitif. ${company.projects} projet${company.projects > 1 ? 's' : ''} et leurs fichiers disparaissent.`, body: [typed, password],
    actions: [{ label: 'Annuler' }, { label: 'Supprimer l’entreprise', danger: true, primary: true, run: keepOpen(async () => {
      need(typed, 'Le nom ne correspond pas.', (value) => value === company.name);
      await api('DELETE', `/companies/${seg(company.id)}`, { password: need(password, 'Écrivez votre mot de passe.') });
      stored.set('viewer-bim.entreprise', null);
      screen.go('#/');
      await screen.refresh(true);
      screen.say(`« ${company.name} » est supprimée.`);
    }) }],
  });
}
