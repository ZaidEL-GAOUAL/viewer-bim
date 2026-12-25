// Ce qu'une invitation donne, et quand. Une adresse prouvée (lien reçu par e-mail, administrateur du serveur) : tout de suite. Sinon, à
// l'ouverture du compte, quand l'administrateur du serveur l'a validé.

import type { CompanyRole, ProjectRole } from '../../src/platform/contract.ts';
import { arrive } from './access.ts';
import { actAs, type Db } from './db.ts';

/** Une invitation qui vaut encore. */
export interface Pending {
  id: string;
  organisationId: string;
  email: string;
  role: CompanyRole | null;
  profileId: string | null;
  teamId: string | null;
  projectId: string | null;
  projectRole: ProjectRole | null;
  companyName: string | null;
  projectName: string | null;
  invitedBy: string;
  /** La recevoir prouve l'adresse : personne d'autre n'a pu lire son lien. */
  proven: boolean;
}

const pendingWhere = (condition: string) => `
  select i.id, i.organisation_id as "organisationId", i.email, i.role, i.profile_id as "profileId", i.team_id as "teamId", i.project_id as "projectId", i.project_role as "projectRole", i.proven,
    case when o.kind = 'company' then o.name end as "companyName", p.name as "projectName", coalesce(nullif(w.display_name, ''), u.email) as "invitedBy"
  from public.invitations i
  join public.organisations o on o.id = i.organisation_id
  join public.profiles w on w.id = i.created_by
  join auth.users u on u.id = i.created_by
  left join public.projects p on p.id = i.project_id
  where ${condition} and i.expires_at > now() and o.suspended_at is null and u.suspended_at is null and p.deleted_at is null
  order by i.created_at, i.id for update of i`;

/** L'invitation de ce lien. Déjà acceptée par un compte qui attend, elle s'ouvre encore : la réponse ne dit pas s'il attend. */
export const findPending = (db: Db, token: Buffer): Promise<Pending | undefined> => db.first<Pending>(pendingWhere('i.token_hash = $1'), [token]);

/**
 * L'administrateur du serveur valide ce compte, après avoir vu ses invitations acceptées : elles s'appliquent. Un compte ouvert autrement
 * (lien reçu par e-mail) ne les reçoit pas : n'importe qui a pu les accepter à sa place. Leur lien lui reste ouvert, avec son mot de passe.
 */
export async function joinAccepted(db: Db, userId: string): Promise<void> {
  for (const invitation of await db.rows<Pending>(pendingWhere('i.accepted_by = $1'), [userId])) await join(db, userId, invitation);
}

/** Donne ce que promet l'invitation, puis l'efface. Une personne déjà là garde son profil si elle en a un ; si son rôle est plus fort, rien ne change. */
export async function join(db: Db, userId: string, invitation: Pending): Promise<void> {
  await actAs(db, userId);
  const { organisationId, role, teamId, projectId } = invitation;
  if (role) {
    await db.run(
      `insert into public.organisation_members as m (organisation_id, user_id, role, profile_id) values ($1, $2, $3, $4)
       on conflict (organisation_id, user_id) do update set role = excluded.role, profile_id = coalesce(m.profile_id, excluded.profile_id)
       where array_position(array['owner', 'admin', 'member'], excluded.role) <= array_position(array['owner', 'admin', 'member'], m.role)`,
      [organisationId, userId, role, invitation.profileId]);
  }
  if (teamId) await db.run('insert into public.team_members (team_id, organisation_id, user_id) values ($1, $2, $3) on conflict do nothing', [teamId, organisationId, userId]);
  if (projectId) {
    await db.run(
      `insert into public.memberships as m (project_id, email, role) values ($1, $2, $3)
       on conflict (project_id, email) do update set role = excluded.role
       where array_position(array['admin', 'editor', 'guest'], excluded.role) < array_position(array['admin', 'editor', 'guest'], m.role)`,
      [projectId, invitation.email, invitation.projectRole]);
    await arrive(db, projectId);
  }
  await db.run('delete from public.invitations where id = $1', [invitation.id]);
}
