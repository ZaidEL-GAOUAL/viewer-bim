// La liste des projets de la personne, et un projet : ses fichiers, les personnes qui y ont accès, ses réglages.

import { h } from '../ui/dom.ts';
import { button } from '../ui/dom.ts';
import { badge, checkbox, confirm, dialog, emptyState, field, notice, select, table, tabs } from '../ui/kit.ts';
import { api, seg } from './api.ts';
import type { CompanyRef, CreatedInvitation, ProjectMember, ProjectRole, ProjectSummary } from './contract.ts';
import { filesPanel } from './files.ts';
import { emailField, form, inTurn, keepOpen, link, messageOf, need, needEmail } from './forms.ts';
import { bytes, day } from './format.ts';
import { MODULES, resolveModules } from './modules.ts';
import { PROJECT_ROLE_HINT, PROJECT_ROLE_LABEL, canManage, copyBox, heading, section, type Screen } from './screen.ts';
import { limitsOf } from './session.ts';

const canCreateIn = (company: CompanyRef) => !company.suspended && (company.role !== 'member' || company.memberProjects);
export const placeName = (company: { kind?: string; name: string }): string => (company.kind === 'personal' ? 'Espace personnel' : company.name);

export async function projectsScreen(screen: Screen): Promise<HTMLElement[]> {
  const projects = await api<ProjectSummary[]>('GET', '/projects');
  const { companies } = screen.me;
  const creatable = companies.filter(canCreateIn);
  const create = () => button('Nouveau projet…', () => newProject(screen, creatable), { class: 'primary' });
  const personal = new Set(companies.filter((company) => company.kind === 'personal').map((company) => company.id));
  return [
    heading('Projets', null, ...(creatable.length > 0 && projects.length > 0 ? [create()] : [])),
    ...companies.filter((company) => company.suspended).map((company) => notice({ tone: 'warning', text: `« ${company.name} » est suspendue : ses projets ne s’ouvrent plus. Adressez-vous à l’administrateur du serveur.` })),
    table<ProjectSummary>({
      label: 'Vos projets', rows: projects,
      columns: [
        { label: 'Projet', cell: (project) => link(project.name, `#/projet/${project.id}`) },
        { label: 'Entreprise', cell: (project) => (personal.has(project.companyId) ? 'Espace personnel' : project.companyName) },
        { label: 'Votre rôle', cell: (project) => PROJECT_ROLE_LABEL[project.role] },
        { label: 'Fichiers', align: 'end', cell: (project) => project.files.toLocaleString('fr-FR') },
        { label: 'Taille', align: 'end', cell: (project) => bytes(project.bytes) },
        { label: 'Modifié le', cell: (project) => day(project.updatedAt) },
      ],
      empty: emptyState({ icon: 'file', title: 'Aucun projet pour le moment', text: 'Un projet réunit des maquettes, des documents et les observations du chantier, avec les personnes qui y travaillent.', actions: creatable.length > 0 ? [create()] : [] }),
    }),
  ];
}

export function newProject(screen: Pick<Screen, 'go'>, companies: readonly CompanyRef[], onCreated?: (project: ProjectSummary) => void): void {
  const name = field({ label: 'Nom du projet', placeholder: 'Réhabilitation du 12 rue des Lilas', attrs: { maxlength: '200' } });
  const first = companies.find((company) => company.kind === 'company') ?? companies[0];
  const company = field({ label: 'Dans', control: select({ options: companies.map((item) => ({ value: item.id, label: placeName(item) })), value: first?.id }), hint: 'L’espace de stockage et les jetons de l’assistant sont comptés à cette entreprise.' });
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
  const content = current === 'fichiers' ? await filesPanel(screen, project) : current === 'personnes' ? await people(screen, project) : settings(screen, project, company);
  return [
    h('p', { class: 'cp-back' }, link('Projets', '#/')),
    heading(project.name, `${company ? placeName(company) : project.companyName} · ${PROJECT_ROLE_LABEL[project.role]}`, ...(available.has('chantier') ? [link('Suivi de chantier', `chantier.html#/p/${id}`, 'button-link')] : [])),
    tabs({ label: 'Projet', current, tabs: shown.map((item) => ({ id: item, label: labels[item], href: item === 'fichiers' ? base : `${base}/${item}` })) }),
    ...content,
  ];
}

const roleSelect = (value: ProjectRole = 'editor') => field({
  label: 'Rôle', hint: PROJECT_ROLE_HINT,
  control: select({ options: (['guest', 'editor', 'admin'] as const).map((role) => ({ value: role, label: PROJECT_ROLE_LABEL[role] })), value }),
});
const VIA = { direct: '', team: 'Par une équipe', company: 'Par l’entreprise' } as const;

async function people(screen: Screen, project: ProjectSummary): Promise<HTMLElement[]> {
  const members = await api<ProjectMember[]>('GET', `/projects/${seg(project.id)}/members`);
  const manage = canManage(project);
  const companyAdmin = screen.me.companies.some((company) => company.id === project.companyId && company.role !== 'member');
  return [
    h('div', { class: 'cp-actions' }, manage ? button('Ajouter une personne…', () => addPerson(screen, project, companyAdmin), { class: 'primary' }) : null),
    table<ProjectMember>({
      label: 'Personnes du projet', rows: members,
      columns: [
        { label: 'Personne', cell: (person) => person.displayName || person.email },
        { label: 'Adresse', cell: (person) => person.email },
        { label: 'Entreprise', cell: (person) => person.company || '—' },
        { label: 'Rôle', cell: (person) => badge({ label: PROJECT_ROLE_LABEL[person.role], tone: person.role === 'admin' ? 'info' : 'neutral' }) },
        { label: 'Accès', cell: (person) => (person.pending ? badge({ label: 'Pas encore venue', tone: 'warning', title: 'Son nom s’affichera quand elle aura ouvert le projet. Il lui faut un compte à cette adresse.' }) : VIA[person.via] || 'Direct') },
      ],
      actions: (person) => (person.via !== 'direct' ? [] : person.email === screen.me.email ? [
        { label: 'Quitter le projet…', danger: true, run: () => void quit(screen, project, person) },
      ] : !manage ? [] : [
        { label: 'Changer le rôle…', run: () => changePerson(screen, project, person) },
        { label: 'Retirer du projet…', danger: true, run: () => void remove(screen, project, person) },
      ]),
    }),
  ];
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

function settings(screen: Screen, project: ProjectSummary, company: CompanyRef | undefined): HTMLElement[] {
  const name = field({ label: 'Nom du projet', value: project.name, attrs: { maxlength: '200' } });
  const closed: readonly string[] = company?.modulesOff ?? [];
  let off = [...project.modulesOff];
  const turn = inTurn();
  return [
    section('Nom', null, form({ fields: [name], action: 'Enregistrer', run: async () => {
      await api('PATCH', `/projects/${seg(project.id)}`, { name: need(name, 'Écrivez le nom du projet.') });
      await screen.refresh();
      screen.say('Nom enregistré.');
    } })),
    section('Outils de ce projet', 'Un outil désactivé disparaît pour toutes les personnes du projet, quand le projet est ouvert. Un outil désactivé par l’entreprise le reste.',
      h('div', { class: 'cp-modules' }, ...MODULES.filter((module) => !module.required).map((module) => {
        const byCompany = closed.includes(module.id);
        const item = checkbox({
          label: module.label, hint: byCompany ? 'Désactivé par l’entreprise' : module.summary, look: 'switch', checked: !byCompany && !off.includes(module.id), disabled: byCompany,
          onChange: (checked) => turn(async () => {
            const modulesOff = checked ? off.filter((id) => id !== module.id) : [...off, module.id];
            await api('PATCH', `/projects/${seg(project.id)}`, { modulesOff });
            off = modulesOff;
            screen.say(`${module.label} : ${checked ? 'activé' : 'désactivé'}.`);
          }, (error) => {
            item.control.checked = !checked;
            screen.say(messageOf(error));
          }),
        });
        return item;
      }))),
    section('Supprimer le projet', 'Ses fichiers, ses observations et ses photos disparaissent pour tout le monde.', h('div', { class: 'cp-actions' }, button('Supprimer le projet…', () => void (async () => {
      if (!await confirm({ title: `Supprimer « ${project.name} » ?`, text: 'C’est définitif : fichiers, observations, plans et photos compris.', action: 'Supprimer le projet', danger: true, typed: project.name })) return;
      try {
        await api('DELETE', `/projects/${seg(project.id)}`);
        screen.go('#/');
        screen.say(`« ${project.name} » est supprimé.`);
      } catch (error) {
        screen.say(messageOf(error));
      }
    })(), { class: 'danger' }))),
  ];
}
