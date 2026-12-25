// La liste des projets de la personne, et un projet : ses fichiers, les personnes qui y ont accès, ses réglages.

import { button, h } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { badge, confirm, dialog, emptyState, field, notice, select, table, tabs } from '../ui/kit.ts';
import { api, seg } from './api.ts';
import type { CompanyRef, CreatedInvitation, ProjectMember, ProjectRole, ProjectSummary } from './contract.ts';
import { filesPanel } from './files.ts';
import { emailField, form, inTurn, keepOpen, link, messageOf, need, needEmail } from './forms.ts';
import { bytes } from './format.ts';
import { MODULES, resolveModules } from './modules.ts';
import { PROJECT_ROLE_HINT, PROJECT_ROLE_LABEL, canManage, closedLabel, copyBox, createButton, folded, heading, lines, moduleGroups, moduleRow, moduleSwitch, openRows, when, type Panel, type Screen } from './screen.ts';
import { limitsOf } from './session.ts';

const canCreateIn = (company: CompanyRef) => !company.suspended && (company.role !== 'member' || company.memberProjects);
export const placeName = (company: { kind?: string; name: string }): string => (company.kind === 'personal' ? 'Espace personnel' : company.name);

export async function projectsScreen(screen: Screen): Promise<HTMLElement[]> {
  const projects = await api<ProjectSummary[]>('GET', '/projects');
  const { companies } = screen.me;
  const creatable = companies.filter(canCreateIn);
  const create = () => createButton('Nouveau projet…', () => newProject(screen, creatable));
  const personal = new Set(companies.filter((company) => company.kind === 'personal').map((company) => company.id));
  return [
    heading('Projets', null, ...(creatable.length > 0 && projects.length > 0 ? [create()] : [])),
    ...companies.filter((company) => company.suspended).map((company) => notice({ tone: 'warning', text: `« ${company.name} » est suspendue : ses projets ne s’ouvrent plus. Adressez-vous à l’administrateur du serveur.` })),
    openRows(table<ProjectSummary>({
      label: 'Vos projets', rows: projects,
      columns: [
        { label: 'Projet', width: '42%', cell: (project) => lines(link(project.name, `#/projet/${project.id}`), personal.has(project.companyId) ? 'Espace personnel' : project.companyName) },
        { label: 'Votre rôle', cell: (project) => PROJECT_ROLE_LABEL[project.role] },
        { label: 'Fichiers', cell: (project) => (project.files === 0 ? 'Aucun' : `${project.files.toLocaleString('fr-FR')} fichier${project.files > 1 ? 's' : ''} (${bytes(project.bytes).replace(' ', '\u00a0')})`) },
        { label: 'Modifié', cell: (project) => when(project.updatedAt) },
      ],
      empty: emptyState({ icon: 'folder', title: 'Aucun projet pour le moment', text: 'Un projet réunit des maquettes, des documents et les observations du chantier, avec les personnes qui y travaillent.', actions: creatable.length > 0 ? [create()] : [] }),
    })),
  ];
}

export function newProject(screen: Pick<Screen, 'go'>, companies: readonly CompanyRef[], onCreated?: (project: ProjectSummary) => void): void {
  const name = field({ label: 'Nom du projet', placeholder: 'Réhabilitation du 12 rue des Lilas', attrs: { maxlength: '200' } });
  const first = companies.find((company) => company.kind === 'company') ?? companies[0];
  const company = field({ label: 'Entreprise', control: select({ options: companies.map((item) => ({ value: item.id, label: placeName(item) })), value: first?.id }), hint: 'Ses fichiers comptent dans l’espace de cette entreprise.' });
  dialog({
    title: 'Nouveau projet', body: companies.length > 1 ? [name, company] : [name],
    actions: [{ label: 'Annuler' }, { label: 'Créer le projet', primary: true, run: keepOpen(async () => {
      const project = await api<ProjectSummary>('POST', `/companies/${seg(companies.length > 1 ? company.control.value : first!.id)}/projects`, { name: need(name, 'Écrivez le nom du projet.') });
      if (onCreated) onCreated(project);
      else screen.go(`#/projet/${project.id}`);
    }) }],
  });
}

/** Rend `null` si le projet n'existe pas, ou plus, pour cette personne. */
export async function projectScreen(screen: Screen, id: string, tab: string): Promise<HTMLElement[] | null> {
  const project = (await api<ProjectSummary[]>('GET', '/projects')).find((item) => item.id === id);
  if (!project) return null;
  const company = screen.me.companies.find((item) => item.id === project.companyId);
  const base = `#/projet/${id}`;
  const { available } = resolveModules(limitsOf(company, project));
  const shown = [...(available.has('fichiers') ? ['fichiers'] : []), 'personnes', ...(canManage(project) ? ['reglages'] : [])];
  const current = shown.includes(tab) ? tab : shown[0];
  const labels: Record<string, string> = { fichiers: 'Fichiers', personnes: 'Personnes', reglages: 'Réglages' };
  const { actions = [], content } = current === 'fichiers' ? await filesPanel(screen, project) : current === 'personnes' ? await people(screen, project) : settings(screen, project, company);
  return [
    h('div', { class: 'cp-stack cp-close' }, h('a', { class: 'cp-back always', attrs: { href: '#/' } }, icon('back'), 'Tous les projets'),
      heading(project.name, company ? placeName(company) : project.companyName,
        available.has('chantier') ? h('a', { class: 'button-link', attrs: { href: `chantier.html#/p/${id}` } }, icon('site'), 'Suivi de chantier') : null, ...actions)),
    tabs({ label: 'Projet', current, tabs: shown.map((item) => ({ id: item, label: labels[item], href: item === 'fichiers' ? base : `${base}/${item}` })) }),
    ...content.filter((element) => element !== null),
  ];
}

const roleSelect = (value: ProjectRole = 'editor') => field({
  label: 'Rôle', hint: PROJECT_ROLE_HINT,
  control: select({ options: (['guest', 'editor', 'admin'] as const).map((role) => ({ value: role, label: PROJECT_ROLE_LABEL[role] })), value }),
});
const VIA = { direct: 'Ajoutée au projet', team: 'Par une équipe', company: 'Par l’entreprise' } as const;

async function people(screen: Screen, project: ProjectSummary): Promise<Panel> {
  const members = await api<ProjectMember[]>('GET', `/projects/${seg(project.id)}/members`);
  const manage = canManage(project);
  const companyAdmin = screen.me.companies.some((company) => company.id === project.companyId && company.role !== 'member');
  return {
    actions: [manage ? createButton('Ajouter une personne…', () => addPerson(screen, project, companyAdmin)) : null],
    content: [table<ProjectMember>({
      label: 'Personnes du projet', rows: members,
      columns: [
        { label: 'Personne', width: '34%', cell: (person) => (person.displayName && person.displayName !== person.email ? lines(`${person.displayName}${person.email === screen.me.email ? ' (vous)' : ''}`, person.email) : lines(person.email, null)) },
        { label: 'Rôle', cell: (person) => PROJECT_ROLE_LABEL[person.role] },
        { label: 'Entreprise', cell: (person) => person.company || '' },
        { label: 'Accès', cell: (person) => (person.pending ? badge({ label: 'Pas encore venue', tone: 'warning', title: 'Son nom s’affichera quand elle aura ouvert le projet. Il lui faut un compte à cette adresse.' }) : VIA[person.via]) },
      ],
      actions: (person) => (person.via !== 'direct' ? [] : person.email === screen.me.email ? [
        { label: 'Quitter le projet…', danger: true, run: () => void quit(screen, project, person) },
      ] : !manage ? [] : [
        { label: 'Changer le rôle…', run: () => changePerson(screen, project, person) },
        { label: 'Retirer du projet…', danger: true, run: () => void remove(screen, project, person) },
      ]),
    })],
  };
}

function addPerson(screen: Screen, project: ProjectSummary, companyAdmin: boolean): void {
  const email = emailField();
  email.control.autocomplete = 'off';
  const role = roleSelect();
  const company = field({ label: 'Son entreprise', optional: true, hint: 'Pour un invité : il voit les observations attribuées à cette entreprise.', attrs: { maxlength: '120' } });
  dialog({
    title: 'Ajouter une personne', text: companyAdmin ? 'Elle reçoit un lien pour entrer dans le projet, et créer son compte si elle n’en a pas.' : 'Si elle n’a pas encore de compte, l’accès s’ouvrira quand elle en aura un à cette adresse.', body: [email, role, company],
    actions: [{ label: 'Annuler' }, { label: 'Ajouter au projet', primary: true, run: keepOpen(async () => {
      const address = needEmail(email);
      const body = { email: address, role: role.control.value, company: company.control.value.trim() };
      // L'accès d'abord : il porte l'entreprise de la personne. Le lien, pour qui peut inviter, ouvre ou crée le compte.
      const person = await api<ProjectMember>('POST', `/projects/${seg(project.id)}/members`, body);
      await screen.refresh();
      if (!person.pending || !companyAdmin) {
        screen.say(`${address} : accès ajouté.`);
        return;
      }
      try {
        showInvitation(await api<CreatedInvitation>('POST', `/companies/${seg(project.companyId)}/invitations`, { email: address, projectId: project.id, projectRole: role.control.value }), screen);
      } catch (error) {
        // L'accès, lui, est donné : le dire, sinon on croirait devoir tout refaire.
        screen.say(`${address} : accès ajouté, mais pas l’invitation. ${messageOf(error)}`);
      }
    }) }],
  });
}

/**
 * L'e-mail est parti : lui seul porte le lien, car le recevoir prouve l'adresse. Sinon la personne qui invite transmet le lien, montré une
 * seule fois ; un nouveau compte attend alors la validation de l'administrateur du serveur.
 */
export function showInvitation({ link: url, emailed, invitation }: CreatedInvitation, screen: Screen): void {
  const direct = screen.me.instanceAdmin ? '' : ' Si cette personne n’a pas encore de compte, l’administrateur du serveur le validera avant sa première connexion.';
  dialog({
    title: emailed ? 'Invitation envoyée' : 'Invitation à transmettre',
    text: url === null
      ? `Un e-mail est parti à ${invitation.email}. Le lien qu’il contient vaut 7 jours. S’il n’arrive pas, invitez de nouveau la même adresse.`
      : `Transmettez ce lien à ${invitation.email}, et à personne d’autre. Il vaut 7 jours et ne sera plus affiché.${direct}`,
    body: url === null ? [] : [copyBox(url, screen.say)], actions: [{ label: 'Terminé', primary: true }],
  });
}

function changePerson(screen: Screen, project: ProjectSummary, person: ProjectMember): void {
  const role = roleSelect(person.role);
  const company = field({ label: 'Son entreprise', optional: true, value: person.company, hint: 'Un invité voit les observations attribuées à cette entreprise.', attrs: { maxlength: '120' } });
  dialog({ title: person.displayName || person.email, body: [role, company], actions: [{ label: 'Annuler' }, { label: 'Enregistrer', primary: true, run: keepOpen(async () => {
    await api('PATCH', `/projects/${seg(project.id)}/members/${seg(person.id)}`, { role: role.control.value, company: company.control.value.trim() });
    await screen.refresh();
    screen.say('Accès changé.');
  }) }] });
}

async function quit(screen: Screen, project: ProjectSummary, person: ProjectMember): Promise<void> {
  if (!await confirm({ title: `Quitter « ${project.name} » ?`, text: 'Ce que vous y avez fait reste. Pour revenir, il faudra qu’un administrateur du projet vous ajoute de nouveau.', action: 'Quitter le projet', danger: true })) return;
  try {
    await api('DELETE', `/projects/${seg(project.id)}/members/${seg(person.id)}`);
  } catch (error) {
    return screen.say(messageOf(error));
  }
  screen.say('Vous avez quitté le projet.');
  screen.go('#/');
}

async function remove(screen: Screen, project: ProjectSummary, person: ProjectMember): Promise<void> {
  if (!await confirm({ title: `Retirer ${person.displayName || person.email} du projet ?`, text: 'Cette personne n’ouvrira plus le projet. Ce qu’elle y a fait reste.', action: 'Retirer du projet', danger: true })) return;
  try {
    await api('DELETE', `/projects/${seg(project.id)}/members/${seg(person.id)}`);
    await screen.refresh();
    screen.say('Personne retirée du projet.');
  } catch (error) {
    screen.say(messageOf(error));
  }
}

function settings(screen: Screen, project: ProjectSummary, company: CompanyRef | undefined): Panel {
  const name = field({ label: 'Nom du projet', value: project.name, attrs: { maxlength: '200' } });
  const closed: readonly string[] = company?.modulesOff ?? [];
  let off = [...project.modulesOff];
  const turn = inTurn();
  const tools = folded('Outils de ce projet', closedLabel(off), h('p', { class: 'cp-note', text: 'Un outil fermé ici disparaît pour toutes les personnes, quand ce projet est ouvert.' }),
    ...moduleGroups(MODULES.filter((module) => !module.required), (module) => (closed.includes(module.id) ? moduleRow(module, 'Fermé pour toute l’entreprise')
      : moduleRow(module, moduleSwitch(module, !off.includes(module.id), (checked, control) => turn(async () => {
        const modulesOff = checked ? off.filter((id) => id !== module.id) : [...off, module.id];
        await api('PATCH', `/projects/${seg(project.id)}`, { modulesOff });
        off = modulesOff;
        tools.setState(closedLabel(off));
        screen.say(`${module.label} : ${checked ? 'ouvert' : 'fermé'}.`);
      }, (error) => {
        control.checked = !checked;
        screen.say(messageOf(error));
      }))))));
  return { content: [
    h('section', { class: 'cp-card' }, form({ fields: [name], action: 'Enregistrer', saved: true, run: async () => {
      await api('PATCH', `/projects/${seg(project.id)}`, { name: need(name, 'Écrivez le nom du projet.') });
      await screen.refresh();
      screen.say('Nom enregistré.');
    } })),
    tools,
    folded('Supprimer le projet', 'Définitif', h('p', { class: 'cp-note', text: 'Ses fichiers, ses observations et ses photos disparaissent pour tout le monde.' }), h('div', { class: 'cp-actions' }, button('Supprimer le projet…', () => void (async () => {
      if (!await confirm({ title: `Supprimer « ${project.name} » ?`, text: 'C’est définitif : fichiers, observations, plans et photos compris.', action: 'Supprimer le projet', danger: true, typed: project.name })) return;
      try {
        await api('DELETE', `/projects/${seg(project.id)}`);
        screen.go('#/');
        screen.say(`« ${project.name} » est supprimé.`);
      } catch (error) {
        screen.say(messageOf(error));
      }
    })(), { class: 'danger' }))),
  ] };
}
