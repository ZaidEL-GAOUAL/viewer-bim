// « Entreprise » : les personnes et leur profil, les profils, les équipes, la consommation, l'activité, les réglages.

import { button, h, stored } from '../ui/dom.ts';
import { badge, checkbox, confirm, dialog, emptyState, field, menu, notice, segmented, select, setBusy, table, tabs } from '../ui/kit.ts';
import { createCompany, mayCreateCompany } from './account.ts';
import { activityPanel } from './activity.ts';
import { api, seg } from './api.ts';
import type { CompanyDetail, CompanyProfile, CompanyRef, CompanyRole, CreatedInvitation, Invitation, Member, ProjectRole, ProjectSummary, Team } from './contract.ts';
import { companyTypeSelect, emailField, form, inTurn, keepOpen, link, messageOf, need, needEmail, passwordField, Refused, text } from './forms.ts';
import { bytes, bytesToGib, count, gibToBytes, wholeNumber } from './format.ts';
import { icon } from '../ui/icons.ts';
import { MODULES, type ModuleId } from './modules.ts';
import { showInvitation } from './projects.ts';
import { closedLabel, createButton, folded, heading, lines, moduleGroups, moduleRow, moduleSwitch, PROJECT_ROLE_LABEL, ROLE_LABEL, section, when, type Module, type Panel, type Screen } from './screen.ts';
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

/** `detail` : ce que l'onglet montre ouvert (un profil). */
export async function companyScreen(screen: Screen, id: string | undefined, tab: string, detail: string): Promise<HTMLElement[] | null> {
  const companies = screen.me.companies.filter((company) => company.kind === 'company');
  if (companies.length === 0) {
    return [heading('Entreprise'), h('div', { class: 'cp-card' }, emptyState({
      icon: 'team', title: 'Vous n’avez pas encore d’entreprise', text: 'Une entreprise réunit des collègues et leurs projets. Si la vôtre est déjà inscrite, demandez une invitation à son administrateur.',
      actions: mayCreateCompany(screen) ? [button('Créer une entreprise…', () => createCompany(screen), { class: 'primary' })] : [],
    }))];
  }
  const chosen = chosenCompany(screen.me);
  const company = id ? companies.find((item) => item.id === id) : companies.find((item) => item.id === chosen?.id) ?? companies[0];
  if (!company) return null;
  chooseCompany(company.id);
  const base = `#/entreprise/${company.id}`;
  const picker = companies.length > 1 ? select({ label: 'Entreprise', options: companies.map((item) => ({ value: item.id, label: item.name })), value: company.id, onChange: (value) => screen.go(`#/entreprise/${value}`) }) : null;
  if (company.suspended) return [heading(company.name, null, picker), notice({ tone: 'warning', text: 'Cette entreprise est suspendue. Adressez-vous à l’administrateur du serveur.' })];
  const admin = company.role !== 'member';
  const shown = TABS.filter((item) => admin || !item.admin);
  const current = shown.find((item) => item.id === tab)?.id ?? 'personnes';
  const { actions = [], content } = current === 'personnes' ? await people(screen, company, admin)
    : current === 'profils' ? await profiles(screen, company, detail)
    : current === 'equipes' ? await teams(screen, company, admin)
    : current === 'consommation' ? await usagePanel(screen, company)
    : current === 'activite' ? await activityPanel(screen, company)
    : await settings(screen, company);
  return [heading(company.name, null, picker, ...actions), tabs({ label: company.name, current, tabs: shown.map((item) => ({ id: item.id, label: item.label, href: `${base}/${item.id}` })) }), ...content].filter((element) => element !== null);
}

const nameOf = (member: Member): string => member.displayName || member.email;
const plural = (total: number, one: string, many = `${one}s`): string => `${count(total)} ${total > 1 ? many : one}`;

const roleField = (mine: CompanyRole, value: CompanyRole = 'member') => field({
  label: 'Rôle dans l’entreprise', hint: 'Un administrateur gère les personnes, les profils, les limites et tous les projets. Un membre voit les projets où il a été ajouté.',
  control: select({ options: (mine === 'owner' ? ['member', 'admin', 'owner'] as const : ['member', 'admin'] as const).map((role) => ({ value: role, label: ROLE_LABEL[role] })), value }),
});
const readProfiles = async (company: CompanyRef) =>
  (await api<CompanyProfile[]>('GET', `/companies/${seg(company.id)}/profiles`)).sort((a, b) => a.name.localeCompare(b.name, 'fr'));

// ------------------------------------------------------------------ personnes

async function people(screen: Screen, company: CompanyRef, admin: boolean): Promise<Panel> {
  const base = `/companies/${seg(company.id)}`;
  const [members, teamList, list, invitations] = await Promise.all([
    api<Member[]>('GET', `${base}/members`), api<Team[]>('GET', `${base}/teams`),
    admin ? readProfiles(company) : Promise.resolve([]), admin ? api<Invitation[]>('GET', `${base}/invitations`) : Promise.resolve([]),
  ]);
  const teamNames = new Map(teamList.map((team) => [team.id, team.name]));
  /** Un administrateur ne change pas un propriétaire : le serveur le refuse. */
  const mayChange = (member: Member) => admin && (member.role !== 'owner' || company.role === 'owner');
  const turn = inTurn();
  /** Le profil se donne dans la ligne et vaut aussitôt ; refusé, l'ancien revient. */
  const profileOf = (member: Member): HTMLElement | string => {
    if (!mayChange(member)) return member.profileName ?? 'Aucun';
    let now = member.profileId ?? '';
    const control = select({
      label: `Profil de ${nameOf(member)}`, empty: 'Aucun : tous les outils', options: list.map((profile) => ({ value: profile.id, label: profile.name })), value: now,
      onChange: (next) => turn(async () => {
        await api('PATCH', `${base}/members/${seg(member.userId)}`, { profileId: next || null });
        now = next;
        screen.say(next ? `${nameOf(member)} a maintenant le profil « ${list.find((profile) => profile.id === next)!.name} ».` : `${nameOf(member)} n’a plus de profil : tous les outils lui sont ouverts.`);
        // Le sien : ses propres outils viennent de changer.
        if (member.userId === screen.me.id) await screen.follow();
      }, (error) => {
        control.value = now;
        screen.say(messageOf(error));
      }),
    });
    return control;
  };
  return {
    actions: [admin ? createButton('Inviter une personne…', () => void invite(screen, company)) : null],
    content: [
      text(admin ? 'Le profil décide des outils que chacun voit.' : 'Le profil décide des outils que chacun voit. Un administrateur de l’entreprise le choisit.'),
      h('div', { class: admin ? 'cp-people' : '' }, table<Member>({
        label: 'Personnes de l’entreprise', rows: members,
        columns: [
          { label: 'Personne', width: '30%', cell: (member) => lines(`${nameOf(member)}${member.userId === screen.me.id ? ' (vous)' : ''}`, member.email) },
          { label: 'Profil', width: '25%', cell: profileOf },
          { label: 'Rôle', cell: (member) => ROLE_LABEL[member.role] },
          { label: 'Équipes', cell: (member) => member.teams.map((id) => teamNames.get(id)).filter(Boolean).join(', ') || 'Aucune' },
          // Le serveur ne le dit qu'aux administrateurs.
          ...(admin ? [{ label: 'Dernière visite', cell: (member: Member) => (member.lastSeenAt ? when(member.lastSeenAt) : 'Jamais') }] : []),
        ],
        actions: (member) => (!mayChange(member) || member.userId === screen.me.id ? [] : [
          { label: 'Changer le rôle…', run: () => changeRole(screen, company, member) },
          { label: 'Retirer de l’entreprise…', danger: true, run: () => void act(screen, () => confirm({ title: `Retirer ${nameOf(member)} de l’entreprise ?`, text: 'Cette personne perd l’accès aux projets reçu par l’entreprise ou par une équipe. Ses fichiers et observations restent à l’entreprise.', action: 'Retirer de l’entreprise', danger: true }), () => api('DELETE', `${base}/members/${seg(member.userId)}`), 'Personne retirée de l’entreprise.') },
        ]),
      })),
      invitations.length === 0 ? null : h('section', { class: 'cp-stack' }, h('h2', { text: `Invitations en attente (${invitations.length})` }), text('Un lien vaut 7 jours. Pour en refaire un, invitez de nouveau la même adresse.'), table<Invitation>({
        label: 'Invitations en attente', rows: invitations,
        columns: [
          { label: 'Adresse', width: '30%', cell: (item) => lines(item.email, `Invitée par ${item.createdBy}`) },
          { label: 'Profil', width: '25%', cell: (item) => (item.role ? item.profileName ?? 'Aucun : tous les outils' : 'Personne extérieure') },
          { label: 'Accès', cell: (item) => [item.role ? ROLE_LABEL[item.role] : null, item.projectName ? `${item.projectName} (${PROJECT_ROLE_LABEL[item.projectRole ?? 'guest'].toLowerCase()})` : null].filter(Boolean).join(', ') },
          { label: 'Expire', cell: (item) => (item.accepted ? badge({ label: 'Compte à valider', tone: 'warning', title: 'Acceptée. L’administrateur du serveur doit valider ce compte ; l’accès s’ouvrira aussitôt.' }) : when(item.expiresAt)) },
        ],
        actions: (item) => [{ label: 'Annuler l’invitation', danger: true, run: () => void act(screen, null, () => api('DELETE', `${base}/invitations/${seg(item.id)}`), 'Invitation annulée : son lien ne marche plus.') }],
      })),
    ],
  };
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
  const who = segmented({ label: 'Cette personne est', options: [{ value: 'inside', label: 'De l’entreprise' }, { value: 'outside', label: 'Extérieure' }], value: 'inside', onChange: () => sync() });
  const outside = text('Elle n’entre que dans un projet, sans voir le reste de l’entreprise.');
  const profile = field({ label: 'Profil', hint: 'Il décide des outils que cette personne voit.', control: select({ empty: 'Aucun : tous les outils', options: profileList.map((item) => ({ value: item.id, label: item.name })) }) });
  const role = roleField(company.role);
  const team = field({ label: 'Équipe', control: select({ empty: 'Aucune', options: teamList.map((item) => ({ value: item.id, label: item.name })) }) });
  const project = field({ label: 'Projet', control: select({ empty: 'Aucun', options: own.map((item) => ({ value: item.id, label: item.name })) }) });
  const projectRole = field({ label: 'Rôle dans le projet', control: select({ options: (['guest', 'editor', 'admin'] as const).map((value) => ({ value, label: PROJECT_ROLE_LABEL[value] })), value: 'editor' }) });
  const inProject = h('div', { class: 'cp-stack' }, project, projectRole);
  // Le rôle, l'équipe et un premier projet : rarement utiles à l'invitation, et tout se change ensuite.
  const more = h('details', { class: 'cp-more' }, h('summary', { text: own.length > 0 ? 'Rôle, équipe et projet' : 'Rôle et équipe' }), h('div', { class: 'cp-stack' }, role, team));
  team.hidden = teamList.length === 0;
  const sync = () => {
    const colleague = who.value === 'inside';
    project.setError(null);
    outside.hidden = colleague;
    profile.hidden = more.hidden = !colleague;
    if (own.length > 0) (colleague ? more.lastElementChild! : more.parentElement ?? more).append(inProject);
    projectRole.hidden = project.control.value === '';
  };
  project.control.addEventListener('change', sync);
  const byMail = screen.instance.email;
  dialog({
    title: 'Inviter une personne', body: [email, own.length > 0 ? h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Cette personne est' }), who) : null, outside, h('div', { class: 'cp-stack' }, profile, more)],
    actions: [{ label: 'Annuler' }, { label: byMail ? 'Envoyer l’invitation' : 'Créer le lien d’invitation', primary: true, run: keepOpen(async () => {
      const address = needEmail(email);
      const colleague = who.value === 'inside';
      if (!colleague && project.control.value === '') {
        project.setError('Choisissez le projet où cette personne entre.');
        project.control.focus();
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
  sync();
}

function changeRole(screen: Screen, company: CompanyRef, member: Member): void {
  const role = roleField(company.role, member.role);
  dialog({ title: `Rôle de ${nameOf(member)}`, body: [role], actions: [{ label: 'Annuler' }, { label: 'Changer le rôle', primary: true, run: keepOpen(async () => {
    await api('PATCH', `/companies/${seg(company.id)}/members/${seg(member.userId)}`, { role: role.control.value });
    await screen.refresh();
    screen.say(`${nameOf(member)} : ${ROLE_LABEL[role.control.value as CompanyRole].toLowerCase()}.`);
  }) }] });
}

// ------------------------------------------------------------------ profils

/** Les profils à gauche, celui qu'on règle à droite ; sur un petit écran, la liste puis le profil. L'adresse dit lequel. */
async function profiles(screen: Screen, company: CompanyRef, wanted: string): Promise<Panel> {
  const [list, members] = await Promise.all([readProfiles(company), api<Member[]>('GET', `/companies/${seg(company.id)}/members`)]);
  const base = `#/entreprise/${company.id}/profils`;
  const create = () => createButton('Nouveau profil…', () => newProfile(screen, company, list, base));
  if (list.length === 0) return { content: [h('div', { class: 'cp-card' }, emptyState({ icon: 'team', title: 'Aucun profil', text: 'Un profil dit quels outils voit une sorte de personne : architecte, conducteur de travaux. Sans profil, chacun a tous les outils.', actions: [create()] }))] };
  const current = list.find((profile) => profile.id === wanted);
  const shown = current ?? list[0];
  return {
    actions: [create()],
    content: [
      h('p', { class: 'cp-note' }, 'Un profil dit quels outils voit une sorte de personne. Il se donne dans ', link('Personnes', `#/entreprise/${company.id}/personnes`), '.'),
      h('div', { class: `cp-split${current ? ' opened' : ''}` },
        h('nav', { class: 'cp-card cp-picks', attrs: { 'aria-label': 'Profils' } }, ...list.map((profile) =>
          h('a', { class: 'cp-pick', attrs: { href: `${base}/${profile.id}`, ...(profile === shown ? { 'aria-current': 'true' } : {}) } }, h('span', { class: 'cp-name', text: profile.name }), h('small', { text: plural(profile.people, 'personne') })))),
        h('div', { class: 'cp-stack' }, h('a', { class: 'cp-back', attrs: { href: base } }, icon('back'), 'Tous les profils'), profileEditor(screen, company, shown, list, members, base))),
    ],
  };
}

/** Un nouveau profil part d'un autre, ou de tous les outils à portée ; on le règle ensuite. */
function newProfile(screen: Screen, company: CompanyRef, list: readonly CompanyProfile[], base: string): void {
  const name = field({ label: 'Nom du profil', placeholder: 'Chef de chantier', attrs: { maxlength: '80' } });
  const from = field({ label: 'Partir de', control: select({ empty: 'Tous les outils, dans « Plus d’outils »', options: list.map((profile) => ({ value: profile.id, label: `La copie de « ${profile.name} »` })) }) });
  dialog({
    title: 'Nouveau profil', text: 'Vous réglerez ses outils juste après.', body: [name, list.length > 0 ? from : null],
    actions: [{ label: 'Annuler' }, { label: 'Créer le profil', primary: true, run: keepOpen(async () => {
      const source = list.find((profile) => profile.id === from.control.value);
      const { id } = await api<CompanyProfile>('POST', `/companies/${seg(company.id)}/profiles`, {
        name: need(name, 'Écrivez le nom du profil.'), shown: source?.shown ?? ['consulter'], available: source?.available ?? MODULES.filter((module) => !module.required).map((module) => module.id),
      });
      screen.go(`${base}/${id}`);
      screen.say('Profil créé. Personne ne l’a encore.');
    }) }],
  });
}

type Place = 'shown' | 'available' | 'closed';
const PLACES: readonly { value: Place; label: string }[] = [{ value: 'shown', label: 'Dans la barre' }, { value: 'available', label: 'Disponible' }, { value: 'closed', label: 'Fermé' }];
const placeIn = (profile: CompanyProfile, id: ModuleId): Place => (profile.shown.includes(id) ? 'shown' : profile.available.includes(id) ? 'available' : 'closed');

function profileEditor(screen: Screen, company: CompanyRef, profile: CompanyProfile, list: readonly CompanyProfile[], members: readonly Member[], base: string): HTMLElement {
  const closed = closedByCompany(company), path = `/profiles/${seg(profile.id)}`;
  const holders = members.filter((member) => member.profileId === profile.id).map(nameOf);
  const name = field({ label: 'Nom du profil', value: profile.name, attrs: { maxlength: '80', autocomplete: 'off' } });
  const places = new Map<ModuleId, Place>(MODULES.filter((module) => !module.required).map((module) => [module.id, placeIn(profile, module.id)]));
  const changed = () => name.control.value.trim() !== profile.name || [...places].some(([id, place]) => place !== placeIn(profile, id));
  const problem = h('div', { attrs: { role: 'alert' } });
  const save = h('button', { class: 'primary', text: 'Enregistrer', attrs: { type: 'submit' } });
  // Le bandeau n'arrive qu'avec un changement : rien à enregistrer, rien à montrer.
  const bar = h('div', { class: 'cp-save', attrs: { hidden: '' } },
    h('p', { text: holders.length > 0 ? `Vaut aussitôt pour ${plural(holders.length, 'personne')}.` : 'Changements à enregistrer.' }), button('Annuler', () => void screen.refresh()), save);
  const sync = () => {
    bar.hidden = !changed();
    screen.guard(changed);
  };
  const put = (id: ModuleId, place: Place) => { places.set(id, place); sync(); };
  name.control.addEventListener('input', sync);

  const row = (module: Module): HTMLElement => {
    if (module.required) return moduleRow(module, 'Toujours là');
    // Ce que l'entreprise ferme garde sa place dans le profil, pour le jour où elle le rouvre.
    if (closed.includes(module.id)) return moduleRow(module, 'Fermé pour toute l’entreprise');
    const place = places.get(module.id)!;
    if (module.id !== 'chantier' && module.id !== 'etude' && module.id !== 'fichiers') return moduleRow(module, segmented<Place>({ label: module.label, value: place, options: PLACES, onChange: (next) => put(module.id, next) }));
    // Une page ou les fichiers : ouverts ou fermés. Le chantier a aussi son outil dans la maquette, qui peut être dans la barre.
    let open: Place = place === 'closed' ? 'shown' : place;
    const inBar = module.id === 'chantier' ? checkbox({ label: 'Son outil « Observations » est dans la barre de la maquette', checked: open === 'shown', onChange: (on) => put(module.id, open = on ? 'shown' : 'available') }) : null;
    if (inBar) inBar.hidden = place === 'closed';
    return moduleRow(module, segmented({ label: module.label, value: place === 'closed' ? 'closed' : 'open', options: [{ value: 'open', label: 'Ouvert' }, { value: 'closed', label: 'Fermé' }], onChange: (next) => {
      if (inBar) inBar.hidden = next === 'closed';
      put(module.id, next === 'closed' ? 'closed' : open);
    } }), inBar);
  };

  const at = (place: Place) => [...places].filter(([, now]) => now === place).map(([id]) => id);
  const copyName = () => {
    const stem = `${profile.name.slice(0, 66)} (copie`, taken = new Set(list.map((item) => item.name.toLowerCase()));
    for (let i = 1; ; i++) {
      const next = `${stem}${i > 1 ? ` ${i}` : ''})`;
      if (!taken.has(next.toLowerCase())) return next;
    }
  };
  const element = h('form', { class: 'cp-card cp-editor', attrs: { novalidate: '', 'aria-label': `Profil « ${profile.name} »` } },
    h('div', { class: 'cp-editor-head' }, name, menu({ label: `Actions : ${profile.name}`, title: 'Dupliquer, supprimer', look: 'icon', items: [
      { label: 'Dupliquer', run: () => void (async () => {
        try {
          const { id } = await api<CompanyProfile>('POST', `/companies/${seg(company.id)}/profiles`, { name: copyName(), shown: profile.shown, available: profile.available });
          screen.go(`${base}/${id}`);
          screen.say('Profil copié. Donnez-lui son nom.');
        } catch (error) {
          screen.say(messageOf(error));
        }
      })() },
      { label: 'Supprimer le profil…', danger: true, disabled: holders.length > 0, summary: holders.length > 0 ? `Donné à ${plural(holders.length, 'personne')} : changez-le d’abord` : undefined, run: () => void (async () => {
        if (!await confirm({ title: `Supprimer le profil « ${profile.name} » ?`, text: 'Personne ne l’a. Les autres profils ne changent pas.', action: 'Supprimer le profil', danger: true })) return;
        try {
          await api('DELETE', path);
          screen.go(base);
          screen.say('Profil supprimé.');
        } catch (error) {
          screen.say(messageOf(error));
        }
      })() },
    ] })),
    text(holders.length > 0 ? `Donné à ${holders.join(', ')}.` : 'Personne ne l’a encore.'),
    text('« Dans la barre » : l’outil est là au départ, puis chacun ajoute ou retire les siens. « Disponible » : il attend dans « Plus d’outils ». « Fermé » : il n’existe pas pour ces personnes.'),
    ...moduleGroups(MODULES, row), problem, bar);
  element.addEventListener('submit', (event) => {
    event.preventDefault();
    if (save.disabled || !changed()) return;
    problem.replaceChildren();
    setBusy(save, true);
    void (async () => {
      try {
        await api('PATCH', path, { name: need(name, 'Écrivez le nom du profil.'), shown: ['consulter', ...at('shown')], available: at('available') });
        // Ce peut être le sien.
        await screen.refresh(true);
        screen.say('Profil enregistré.');
      } catch (error) {
        setBusy(save, false);
        if (!(error instanceof Refused)) problem.replaceChildren(notice({ tone: 'danger', text: messageOf(error) }));
      }
    })();
  });
  return element;
}

// ------------------------------------------------------------------ équipes

async function teams(screen: Screen, company: CompanyRef, admin: boolean): Promise<Panel> {
  const base = `/companies/${seg(company.id)}`;
  const [list, members, projects] = await Promise.all([api<Team[]>('GET', `${base}/teams`), api<Member[]>('GET', `${base}/members`), api<ProjectSummary[]>('GET', '/projects')]);
  const names = new Map(members.map((member) => [member.userId, nameOf(member)]));
  const own = projects.filter((project) => project.companyId === company.id);
  const create = () => createButton('Nouvelle équipe…', () => editTeam(screen, company, null, members, own));
  return {
    actions: [admin && list.length > 0 ? create() : null],
    content: [
      list.length > 0 ? text('Une équipe donne accès à des projets à plusieurs personnes à la fois.') : null,
      table<Team>({
        label: 'Équipes', rows: list,
        columns: [
          { label: 'Équipe', width: '24%', cell: (team) => lines(team.name, plural(team.members.length, 'personne')) },
          { label: 'Personnes', cell: (team) => team.members.map((id) => names.get(id)).filter(Boolean).join(', ') || 'Aucune' },
          { label: 'Projets', cell: (team) => team.projects.map((project) => `${project.name} (${PROJECT_ROLE_LABEL[project.role].toLowerCase()})`).join(', ') || 'Aucun' },
        ],
        actions: (team) => (!admin ? [] : [
          { label: 'Modifier…', run: () => editTeam(screen, company, team, members, own) },
          { label: 'Supprimer l’équipe…', danger: true, run: () => void act(screen, () => confirm({ title: `Supprimer l’équipe « ${team.name} » ?`, text: 'Ses personnes perdent l’accès aux projets reçu par cette équipe. Elles restent dans l’entreprise.', action: 'Supprimer l’équipe', danger: true }), () => api('DELETE', `/teams/${seg(team.id)}`), 'Équipe supprimée.') },
        ]),
        empty: emptyState({ icon: 'team', title: 'Aucune équipe', text: 'Une équipe donne accès à des projets à plusieurs personnes à la fois.', actions: admin ? [create()] : [] }),
      }),
    ],
  };
}

function editTeam(screen: Screen, company: CompanyRef, team: Team | null, members: readonly Member[], projects: readonly ProjectSummary[]): void {
  const name = field({ label: 'Nom de l’équipe', value: team?.name ?? '', placeholder: 'Structure', attrs: { maxlength: '120' } });
  const people = members.map((member) => ({ id: member.userId, box: checkbox({ label: nameOf(member), checked: team?.members.includes(member.userId) }) }));
  const access = projects.map((project) => ({ id: project.id, control: select({ label: `Rôle de l’équipe dans ${project.name}`, empty: 'Pas d’accès', options: (['guest', 'editor', 'admin'] as const).map((role) => ({ value: role, label: PROJECT_ROLE_LABEL[role] })), value: team?.projects.find((item) => item.projectId === project.id)?.role ?? '' }), name: project.name }));
  dialog({
    title: team ? `Équipe « ${team.name} »` : 'Nouvelle équipe',
    body: [name,
      h('fieldset', { class: 'cp-choices' }, h('legend', { class: 'field-label', text: 'Personnes' }), h('div', { class: 'cp-columns' }, ...people.map((item) => item.box))),
      projects.length > 0 ? h('fieldset', { class: 'cp-choices' }, h('legend', { class: 'field-label', text: 'Accès aux projets' }), ...access.map((item) => h('div', { class: 'cp-choice' }, h('span', { text: item.name }), item.control))) : null],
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

// ------------------------------------------------------------------ réglages

async function settings(screen: Screen, ref: CompanyRef): Promise<Panel> {
  const path = `/companies/${seg(ref.id)}`;
  const company = await api<CompanyDetail>('GET', path);
  const name = field({ label: 'Nom', value: company.name, attrs: { maxlength: '200' } });
  const type = field({ label: 'Type d’entreprise', control: companyTypeSelect(company.type ?? 'autre') });
  const tokens = field({ label: 'Jetons de l’assistant par mois', value: count(company.limits.tokens), hint: `Au plus ${count(company.limits.tokensMax)}, fixé par l’administrateur du serveur.`, attrs: { inputmode: 'numeric' } });
  const storage = field({ label: 'Espace de stockage, en Gio', value: bytesToGib(company.limits.storage), hint: `Au plus ${bytes(company.limits.storageMax)}, fixé par l’administrateur du serveur.`, attrs: { inputmode: 'decimal' } });
  let off = [...company.modulesOff];
  const turn = inTurn();
  /** Un interrupteur prend effet tout de suite ; refusé, il revient. `done` : un outil, qui s'ouvre ou se ferme. */
  const apply = (label: string, body: (on: boolean) => { modulesOff?: typeof off } & Record<string, unknown>, done: (() => void) | null = null) => (on: boolean, control: HTMLInputElement) => turn(async () => {
    const change = body(on);
    await api('PATCH', path, change);
    off = change.modulesOff ?? off;
    done?.();
    screen.say(`${label} : ${done ? on ? 'ouvert' : 'fermé' : on ? 'activé' : 'désactivé'}.`);
    // L'en-tête et les pages de cette personne suivent.
    await screen.follow().catch(() => undefined);
  }, (error) => {
    control.checked = !on;
    screen.say(messageOf(error));
  });
  const row = (module: Module): HTMLElement => moduleRow(module, moduleSwitch(module, !off.includes(module.id),
    apply(module.label, (on) => ({ modulesOff: on ? off.filter((id) => id !== module.id) : [...new Set([...off, module.id])] }), () => tools.setState(closedLabel(off)))));
  const tools = folded('Outils de l’entreprise', closedLabel(off), text('Un outil fermé ici disparaît pour tout le monde, quel que soit le profil. Le rouvrir rend tout ce qu’il contenait.'),
    ...moduleGroups(MODULES.filter((module) => !module.required && module.id !== 'assistant'), row));
  const members = checkbox({ label: 'Les membres créent des projets', hint: 'Sinon, seuls les administrateurs en créent.', look: 'switch', checked: company.memberProjects, onChange: (on) => apply('Les membres créent des projets', (value) => ({ memberProjects: value }))(on, members.control) });
  const ai = checkbox({
    label: 'Assistant IA', look: 'switch', checked: company.aiEnabled && !off.includes('assistant'),
    hint: `Désactivé, personne ne l’utilise pour l’entreprise, même avec sa propre clé.${screen.instance.ai.available ? '' : ' Ce serveur n’a pas d’assistant : activé, chacun utilise sa propre clé.'}`,
    onChange: (on) => apply('Assistant IA', (value) => ({ aiEnabled: value, modulesOff: off.filter((id) => id !== 'assistant') }))(on, ai.control),
  });
  return {
    content: [
      section('Entreprise', null, form({ fields: [name, type], action: 'Enregistrer', saved: true, run: async () => {
        await api('PATCH', path, { name: need(name, 'Écrivez le nom de l’entreprise.'), type: type.control.value });
        await screen.refresh(true);
        screen.say('Entreprise enregistrée.');
      } })),
      section('Règles', null, members, ai),
      tools,
      folded('Limites', `${count(company.limits.tokens)} jetons par mois, ${bytes(company.limits.storage)}`, text('Les administrateurs sont prévenus à 80 %. À 100 %, l’assistant ou l’enregistrement s’arrête ; rien n’est supprimé.'), form({ fields: [tokens, storage], action: 'Enregistrer les limites', saved: true, run: async () => {
        const amount = wholeNumber(tokens.control.value), space = gibToBytes(storage.control.value);
        if (amount === null) { tokens.setError('Écrivez un nombre entier.'); throw new Refused(); }
        if (space === null) { storage.setError('Écrivez un nombre de Gio, comme 5 ou 2,5.'); throw new Refused(); }
        await api('PATCH', path, { limits: { tokens: amount, storage: space } });
        await screen.refresh();
        screen.say('Limites enregistrées.');
      } })),
      company.role === 'owner' ? folded('Supprimer l’entreprise', 'Définitif', text('Ses projets, ses fichiers et ses équipes disparaissent pour tout le monde. Les comptes des personnes restent.'), h('div', { class: 'cp-actions' }, button('Supprimer l’entreprise…', () => removeCompany(screen, company), { class: 'danger' }))) : null,
    ],
  };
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
