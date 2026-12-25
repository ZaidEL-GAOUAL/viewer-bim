// Les invitations : un lien par personne, pour l'entreprise, un projet ou les deux. Ouvrir le lien prouve l'adresse à laquelle il a été
// envoyé ; c'est aussi la façon de créer un compte quand le serveur n'envoie pas d'e-mail. Le lien n'est montré qu'une fois.

import type { CompanyRole, CreatedInvitation, Invitation, InvitationPreview, ProjectRole } from '../../src/platform/contract.ts';
import { companyFor, isCompanyRole, isProjectRole } from './access.ts';
import { createAccount, displayName, findAccount, openAccount, profile } from './accounts.ts';
import { attempt } from './attempts.ts';
import { signIn } from './auth.ts';
import { actAs, type Db } from './db.ts';
import { conflict, forbidden, invalid, notFound, Refusal } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { invitationMail } from './mail.ts';
import { hashPassword, newPassword, typedPassword, verifyPassword } from './passwords.ts';
import { deadLink, hashToken, linkTo, newToken, typedToken } from './tokens.ts';
import { email, given, idOf, oneOf, uuid } from './validate.ts';

const DAYS = 7;

const readInvitations = (db: Db, companyId: string, id: string | null = null): Promise<Invitation[]> => db.rows<Invitation>(
  `select i.id, i.email, i.role, i.project_id as "projectId", p.name as "projectName", i.project_role as "projectRole",
     coalesce(nullif(w.display_name, ''), w.email, '') as "createdBy", i.created_at as "createdAt", i.expires_at as "expiresAt"
   from public.invitations i
   left join public.projects p on p.id = i.project_id
   left join private.company_people(i.organisation_id) w on w.user_id = i.created_by
   where i.organisation_id = $1 and i.expires_at > now() and ($2::uuid is null or i.id = $2) order by i.created_at desc, i.id`, [companyId, id]);

/** Une invitation qui vaut encore. */
interface Pending {
  id: string;
  organisationId: string;
  email: string;
  role: CompanyRole | null;
  profile: string | null;
  teamId: string | null;
  projectId: string | null;
  projectRole: ProjectRole | null;
  companyName: string | null;
  projectName: string | null;
  invitedBy: string;
}
const findPending = (db: Db, token: Buffer): Promise<Pending | undefined> => db.first<Pending>(
  `select i.id, i.organisation_id as "organisationId", i.email, i.role, i.profile, i.team_id as "teamId", i.project_id as "projectId", i.project_role as "projectRole",
     case when o.kind = 'company' then o.name end as "companyName", p.name as "projectName", coalesce(nullif(w.display_name, ''), u.email) as "invitedBy"
   from public.invitations i
   join public.organisations o on o.id = i.organisation_id
   join public.profiles w on w.id = i.created_by
   join auth.users u on u.id = i.created_by
   left join public.projects p on p.id = i.project_id
   where i.token_hash = $1 and i.expires_at > now() and o.suspended_at is null and u.suspended_at is null and p.deleted_at is null
   for update of i`, [token]);

/** Pour qui est invité, sans session. */
export function publicInvitationRoutes(app: App, services: Services): void {
  const { database } = services;

  app.post('/invitations/preview', async (c) => {
    const body = await readBody(c);
    const tried = await attempt(database, 'link', c.get('visit').ip);
    const token = typedToken(body.token);
    const preview = await database.system(async (db): Promise<InvitationPreview> => {
      const pending = await findPending(db, token);
      if (!pending) throw deadLink();
      const { companyName, projectName, invitedBy } = pending;
      return { email: pending.email, companyName, projectName, invitedBy, hasAccount: (await findAccount(db, pending.email))?.confirmed ?? false };
    });
    await tried.succeeded();
    return c.json(preview);
  });

  app.post('/invitations/accept', async (c) => {
    const body = await readBody(c);
    const { ip } = c.get('visit');
    const tried = await attempt(database, 'link', ip);
    const token = typedToken(body.token);
    const { pending, account } = await database.system(async (db) => {
      const found = await findPending(db, token);
      if (!found) throw deadLink();
      return { pending: found, account: await findAccount(db, found.email) };
    });

    // Un compte ouvert donne son mot de passe. Un compte jamais confirmé n'a rien prouvé (quelqu'un a pu le demander avec cette adresse) :
    // le lien, lui, prouve l'adresse, et le mot de passe donné ici remplace l'autre.
    let hash: string | null = null, name = '';
    if (account?.confirmed) {
      const password = typedPassword(body);
      const signingIn = await attempt(database, 'password', ip, pending.email);
      if (!await verifyPassword(password, account.passwordHash)) throw new Refusal('auth', 'Mot de passe incorrect : donnez celui de votre compte.');
      await signingIn.succeeded();
      if (account.suspended) throw forbidden('Ce compte est suspendu. Adressez-vous à l’administrateur du serveur.');
    } else {
      name = displayName(body);
      hash = await hashPassword(newPassword(body, 'password', pending.email));
    }

    const userId = await database.system(async (db) => {
      await db.run(`select pg_advisory_xact_lock(hashtextextended('register:' || $1, 0))`, [pending.email]);
      // Relue ici, verrouillée : retirée ou acceptée entre-temps, elle ne vaut plus rien.
      const current = await findPending(db, token);
      if (!current) throw deadLink();
      const known = await findAccount(db, current.email);
      if ((known?.confirmed ?? false) !== (account?.confirmed ?? false)) throw conflict('Votre compte vient de changer : rouvrez le lien d’invitation.');
      const id = known?.id ?? await createAccount(db, current.email, hash!, { displayName: name });
      if (!known?.confirmed) await openAccount(db, id, hash, { displayName: name });
      await join(db, id, current);
      return id;
    });
    await tried.succeeded();
    return c.json(await signIn(c, services, userId));
  });
}

/** Donne ce que promet l'invitation, puis l'efface. Une personne déjà là garde son rôle s'il est plus fort. */
async function join(db: Db, userId: string, invitation: Pending): Promise<void> {
  await actAs(db, userId);
  const { organisationId, role, teamId, projectId } = invitation;
  if (role) {
    await db.run(
      `insert into public.organisation_members as m (organisation_id, user_id, role, profile) values ($1, $2, $3, $4)
       on conflict (organisation_id, user_id) do update set role = excluded.role, profile = coalesce(m.profile, excluded.profile)
       where array_position(array['owner', 'admin', 'member'], excluded.role) < array_position(array['owner', 'admin', 'member'], m.role)`,
      [organisationId, userId, role, invitation.profile]);
  }
  if (teamId) await db.run('insert into public.team_members (team_id, organisation_id, user_id) values ($1, $2, $3) on conflict do nothing', [teamId, organisationId, userId]);
  if (projectId) {
    await db.run(
      `insert into public.memberships as m (project_id, email, role) values ($1, $2, $3)
       on conflict (project_id, email) do update set role = excluded.role
       where array_position(array['admin', 'editor', 'guest'], excluded.role) < array_position(array['admin', 'editor', 'guest'], m.role)`,
      [projectId, invitation.email, invitation.projectRole]);
  }
  await db.run('delete from public.invitations where id = $1', [invitation.id]);
}

export function invitationRoutes(app: App, services: Services): void {
  const { database, mailer } = services;

  app.get('/companies/:id/invitations', async (c) => c.json(await asMe(c, services, async (db) => readInvitations(db, (await companyFor(db, idOf(c.req.param('id')), 'admin')).id))));

  app.post('/companies/:id/invitations', async (c) => {
    const companyId = idOf(c.req.param('id'));
    const body = await readBody(c);
    const wants = (name: string) => given(body, name) && body[name] !== null;
    const address = email(body);
    const role = wants('role') ? oneOf(body, 'role', 'Rôle', isCompanyRole) : null;
    const projectId = wants('projectId') ? uuid(body, 'projectId', 'Projet') : null;
    const projectRole = projectId ? oneOf(body, 'projectRole', 'Rôle dans le projet', isProjectRole) : null;
    const teamId = wants('teamId') ? uuid(body, 'teamId', 'Équipe') : null;
    if (!role && !projectId) throw invalid('Invitation : choisissez un rôle dans l’entreprise, un projet, ou les deux.');
    if (teamId && !role) throw invalid('Équipe : seule une personne de l’entreprise peut y entrer, donnez-lui aussi un rôle.');
    const metier = wants('profile') ? profile(body) : null;
    const token = newToken();

    // Le droit d'abord ; puis le compte des essais, pour qu'une même adresse ne reçoive pas cent e-mails.
    await asMe(c, services, (db) => companyFor(db, companyId, 'admin'));
    await attempt(database, 'invite', c.get('visit').ip, address);
    const { invitation, company, by } = await asMe(c, services, async (db) => {
      const mine = await companyFor(db, companyId, 'admin');
      if (role && mine.kind === 'personal') throw conflict('Un espace personnel n’a qu’un membre : invitez dans un projet, ou créez une entreprise.');
      if (role === 'owner' && mine.role !== 'owner') throw forbidden('Seul un propriétaire invite un propriétaire.');
      if (role && await db.first('select 1 from private.company_people($1) where email = $2', [companyId, address])) throw conflict('Cette personne est déjà dans l’entreprise.');
      if (projectId && !await db.first('select 1 from public.projects where id = $1 and organisation_id = $2 and deleted_at is null', [projectId, companyId])) throw invalid('Projet : il n’est pas dans cette entreprise.');
      if (teamId && !await db.first('select 1 from public.teams where id = $1 and organisation_id = $2', [teamId, companyId])) throw invalid('Équipe : elle n’est pas dans cette entreprise.');
      // Un nouveau lien pour la même chose remplace l'ancien.
      await db.run('delete from public.invitations where organisation_id = $1 and email = $2 and project_id is not distinct from $3', [companyId, address, projectId]);
      const row = await db.first<{ id: string }>(
        `insert into public.invitations (organisation_id, token_hash, email, role, profile, team_id, project_id, project_role, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9)) returning id`,
        [companyId, hashToken(token), address, role, metier, teamId, projectId, projectRole, DAYS]);
      const created = (await readInvitations(db, companyId, row!.id))[0]!;
      return { invitation: created, company: mine, by: created.createdBy };
    });
    const link = linkTo(c.get('visit').base, 'invitation', token);
    // Attendu : l'écran dit si l'e-mail est parti, sinon l'administrateur transmet le lien lui-même.
    const emailed = await mailer.send(invitationMail(address, link, by, company.kind === 'company' ? company.name : invitation.projectName ?? ''));
    return c.json({ invitation, link, emailed } satisfies CreatedInvitation, 201);
  });

  app.delete('/companies/:id/invitations/:invitationId', async (c) => {
    const id = idOf(c.req.param('id')), invitationId = idOf(c.req.param('invitationId'));
    await asMe(c, services, async (db) => {
      await companyFor(db, id, 'admin');
      if (await db.run('delete from public.invitations where organisation_id = $1 and id = $2', [id, invitationId]) === 0) throw notFound();
    });
    return c.json(ok);
  });
}
