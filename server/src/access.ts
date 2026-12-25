// Ce que la personne peut faire ici, demandé une fois au début d'une route. PostgreSQL refuserait de toute façon : ces fonctions
// donnent la bonne réponse (404 pour qui n'a rien à y voir, 403 pour qui n'a pas ce droit) et une phrase qui l'explique.

import type { CompanyRole, ProjectRole } from '../../src/platform/contract.ts';
import type { ModuleId } from '../../src/platform/modules.ts';
import type { Db } from './db.ts';
import { conflict, forbidden, notFound, Refusal } from './errors.ts';
import { isUuid } from './validate.ts';

export interface MyCompany { id: string; name: string; kind: 'personal' | 'company'; role: CompanyRole; suspended: boolean }

const COMPANY_RANK: Readonly<Record<CompanyRole, number>> = { member: 1, admin: 2, owner: 3 };
const PROJECT_RANK: Readonly<Record<ProjectRole, number>> = { guest: 1, editor: 2, admin: 3 };

export const isCompanyRole = (value: unknown): value is CompanyRole => typeof value === 'string' && Object.hasOwn(COMPANY_RANK, value);
export const isProjectRole = (value: unknown): value is ProjectRole => typeof value === 'string' && Object.hasOwn(PROJECT_RANK, value);

/** Une entreprise dont la personne est membre, suspendue ou non. */
export async function myCompany(db: Db, id: string): Promise<MyCompany> {
  const company = await db.first<MyCompany>(
    `select o.id, o.name, o.kind, m.role, o.suspended_at is not null as suspended
     from public.organisation_members m join public.organisations o on o.id = m.organisation_id where o.id = $1 and m.user_id = auth.uid()`, [id]);
  if (!company) throw notFound();
  return company;
}

export async function companyFor(db: Db, id: string, need: CompanyRole): Promise<MyCompany> {
  const company = await myCompany(db, id);
  if (company.suspended) throw forbidden('Cette entreprise est suspendue. Adressez-vous à l’administrateur du serveur.');
  if (COMPANY_RANK[company.role] < COMPANY_RANK[need]) throw forbidden(need === 'owner' ? 'Réservé à un propriétaire de l’entreprise.' : 'Réservé aux administrateurs de l’entreprise.');
  return company;
}

export interface MyProject { id: string; name: string; companyId: string; role: ProjectRole }

export async function projectFor(db: Db, id: string, need: ProjectRole): Promise<MyProject> {
  const project = await db.first<MyProject>(
    `select id, name, organisation_id as "companyId", private.project_role(id) as role from public.projects where id = $1 and deleted_at is null and private.project_role(id) is not null`, [id]);
  if (!project) throw notFound();
  needRole(project.role, need);
  return project;
}

export function needRole(role: ProjectRole, need: ProjectRole): void {
  if (PROJECT_RANK[role] < PROJECT_RANK[need]) throw forbidden(need === 'admin' ? 'Réservé aux administrateurs du projet.' : 'Un invité ne peut pas faire cela dans ce projet.');
}

/** Les modules que le serveur ferme lui-même, et ce qu'il en dit. */
const MODULE_CLOSED = {
  chantier: 'Le suivi de chantier est désactivé pour ce projet.',
  fichiers: 'Les fichiers de projet sont désactivés pour ce projet.',
  assistant: 'L’assistant IA est désactivé pour ce projet.',
} as const satisfies Partial<Record<ModuleId, string>>;
const PROFILE_CLOSED: Readonly<Record<keyof typeof MODULE_CLOSED, string>> = { chantier: 'le suivi de chantier', fichiers: 'les fichiers de projet', assistant: 'l’assistant IA' };

/** Le refus d'un module que le profil de la personne lui ferme. */
export const profileCloses = (module: keyof typeof MODULE_CLOSED) => new Refusal('module-off', `Votre profil ne comprend pas ${PROFILE_CLOSED[module]}. Demandez-le à un administrateur de votre entreprise.`);

/** Le projet est-il visible, et ce module ouvert par l'entreprise, par le projet et par le profil de la personne dans cette entreprise ? */
export async function moduleOpen(db: Db, projectId: unknown, module: keyof typeof MODULE_CLOSED): Promise<void> {
  const row = isUuid(projectId) ? await db.first<{ off: boolean | null; mine: boolean | null }>(
    'select private.module_off($1, $2) as off, (select private.profile_off(p.organisation_id, $2) from public.projects p where p.id = $1) as mine', [projectId, module]) : undefined;
  if (row?.off === null || row === undefined) throw notFound();
  if (row.off) throw row.mine ? profileCloses(module) : new Refusal('module-off', MODULE_CLOSED[module]);
}

/**
 * La personne est entrée d'elle-même dans le projet : les autres peuvent voir son nom (`private.project_people`). À n'appeler que pour un
 * geste : le suivi de chantier lit tout seul tous les projets, y compris ceux où un inconnu vient d'ajouter la personne.
 */
export const arrive = (db: Db, projectId: string) => db.run('select private.arrive($1)', [projectId]);

/**
 * Un changement qui doit toucher une ligne. Si aucune ne l'est, les droits ou la ligne ont changé depuis la vérification : la base l'a
 * alors ignoré sans erreur, et répondre « fait » serait faux.
 */
export async function change(db: Db, sql: string, values: readonly unknown[]): Promise<void> {
  if (await db.run(sql, values) === 0) throw conflict('Rien n’a été changé : cet élément, ou vos droits, viennent de changer. Rechargez la page.');
}
