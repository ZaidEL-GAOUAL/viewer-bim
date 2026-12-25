// Ce que la personne peut faire ici, demandé une fois au début d'une route. PostgreSQL refuserait de toute façon : ces fonctions
// donnent la bonne réponse (404 pour qui n'a rien à y voir, 403 pour qui n'a pas ce droit) et une phrase qui l'explique.

import type { CompanyRole, ProjectRole } from '../../src/platform/contract.ts';
import type { Db } from './db.ts';
import { forbidden, notFound } from './errors.ts';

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
  if (PROJECT_RANK[project.role] < PROJECT_RANK[need]) throw forbidden(need === 'admin' ? 'Réservé aux administrateurs du projet.' : 'Un invité ne peut pas faire cela dans ce projet.');
  return project;
}
