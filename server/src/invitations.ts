// Les invitations : un lien par personne, pour l'entreprise, un projet ou les deux.
//
// Le compte de l'adresse invitée reçoit tout ce que d'autres entreprises ont donné à cette adresse. Le lien ne la prouve donc, et n'ouvre
// un nouveau compte, que si la personne qui invite n'a pas pu le lire : il part par e-mail et n'est pas rendu. Sur un serveur qui n'envoie
// pas d'e-mail, elle le transmet elle-même, et un nouveau compte attend la validation de l'administrateur du serveur.

import type { CreatedInvitation, Invitation, InvitationPreview } from '../../src/platform/contract.ts';
import { companyFor, isCompanyRole, isProjectRole } from './access.ts';
import { createAccount, displayName, findAccount, openAccount } from './accounts.ts';
import { attempt } from './attempts.ts';
import { signIn, steady, STEADY_MS } from './auth.ts';
import type { Db } from './db.ts';
import { conflict, forbidden, invalid, notFound, Refusal } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { findPending, join, type Pending } from './joining.ts';
import { invitationMail } from './mail.ts';
import { hashPassword, newPassword, typedPassword, verifyPassword } from './passwords.ts';
import { profileIdOf, profileIn } from './profiles.ts';
import { deadLink, hashToken, linkTo, newToken, typedToken } from './tokens.ts';
import { email, given, idOf, oneOf, uuid } from './validate.ts';

const DAYS = 7;

const readInvitations = (db: Db, companyId: string, id: string | null = null): Promise<Invitation[]> => db.rows<Invitation>(
  `select i.id, i.email, i.role, i.profile_id as "profileId", f.name as "profileName", i.project_id as "projectId", p.name as "projectName", i.project_role as "projectRole",
     coalesce(nullif(w.display_name, ''), w.email, '') as "createdBy", i.created_at as "createdAt", i.expires_at as "expiresAt", i.accepted_by is not null as accepted
   from public.invitations i
   left join public.projects p on p.id = i.project_id
   left join public.company_profiles f on f.id = i.profile_id
   left join private.company_people(i.organisation_id) w on w.user_id = i.created_by
   where i.organisation_id = $1 and i.expires_at > now() and ($2::uuid is null or i.id = $2) order by i.created_at desc, i.id`, [companyId, id]);

/** L'invitation relue, une demande à la fois par adresse : retirée ou acceptée entre-temps, elle ne vaut plus rien. */
async function stillPending(db: Db, token: Buffer, address: string): Promise<Pending> {
  await db.run(`select pg_advisory_xact_lock(hashtextextended('register:' || $1, 0))`, [address]);
  const seen = await findPending(db, token);
  if (!seen) throw deadLink();
  return seen;
}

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
      // Qui invite a pu lire un lien non prouvé : il ne doit pas y apprendre qu'un compte existe à cette adresse.
      const hasAccount = pending.proven ? (await findAccount(db, pending.email))?.confirmed ?? false : null;
      return { email: pending.email, companyName, projectName, invitedBy, hasAccount };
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

    // Un lien qui ne prouve pas l'adresse n'ouvre rien : il demande un compte, sans mot de passe, que l'administrateur du serveur valide. Si
    // l'adresse a déjà un compte, la réponse et les suites visibles sont les mêmes, et rien d'autre n'arrive.
    if (!pending.proven && given(body, 'displayName')) {
      const wanted = { displayName: displayName(body) };
      await steady(STEADY_MS, () => database.system(async (db) => {
        const current = await stillPending(db, token, pending.email);
        const id = (await findAccount(db, current.email))?.id ?? await createAccount(db, current.email, null, wanted);
        // Autant de temps que garde le ménage à une demande de compte.
        await db.run(`update public.invitations set accepted_by = $2, expires_at = now() + interval '30 days' where id = $1 and accepted_by is null`, [current.id, id]);
      }));
      await tried.succeeded();
      return c.json({ status: 'pending-approval' });
    }

    // Un compte ouvert donne son mot de passe. Sinon le lien prouve l'adresse : il ouvre le compte, avec le mot de passe choisi ici.
    let hash: string | null = null, name = '';
    if (account?.confirmed || !pending.proven) {
      const password = typedPassword(body);
      const signingIn = await attempt(database, 'password', ip, pending.email);
      if (!await verifyPassword(password, account?.passwordHash) || !account?.confirmed) {
        throw new Refusal('auth', pending.proven ? 'Mot de passe incorrect : donnez celui de votre compte.' : 'Mot de passe incorrect, ou pas encore de compte à cette adresse.');
      }
      await signingIn.succeeded();
      if (account.suspended) throw forbidden('Ce compte est suspendu. Adressez-vous à l’administrateur du serveur.');
    } else {
      name = displayName(body);
      hash = await hashPassword(newPassword(body, 'password', pending.email));
    }

    const userId = await database.system(async (db) => {
      const current = await stillPending(db, token, pending.email);
      const known = await findAccount(db, current.email);
      if (known?.id !== account?.id || known?.confirmed !== account?.confirmed) throw conflict('Votre compte vient de changer : rouvrez le lien d’invitation.');
      const id = known?.id ?? await createAccount(db, current.email, hash, { displayName: name });
      if (!known?.confirmed) await openAccount(db, id, hash, { displayName: name });
      await join(db, id, current);
      return id;
    });
    await tried.succeeded();
    return c.json(await signIn(c, services, userId));
  });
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
    const profileId = profileIdOf(body);
    if (profileId && !role) throw invalid('Profil : seule une personne de l’entreprise en a un, donnez-lui aussi un rôle.');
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
      if (profileId) await profileIn(db, companyId, profileId);
      // Un nouveau lien pour la même chose remplace l'ancien.
      await db.run('delete from public.invitations where organisation_id = $1 and email = $2 and project_id is not distinct from $3', [companyId, address, projectId]);
      const row = await db.first<{ id: string }>(
        `insert into public.invitations (organisation_id, token_hash, email, role, profile_id, team_id, project_id, project_role, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9)) returning id`,
        [companyId, hashToken(token), address, role, profileId, teamId, projectId, projectRole, DAYS]);
      const created = (await readInvitations(db, companyId, row!.id))[0]!;
      return { invitation: created, company: mine, by: created.createdBy };
    });
    const link = linkTo(c.get('visit').base, 'invitation', token);
    const emailed = mailer.enabled && await mailer.send(invitationMail(address, link, by, company.kind === 'company' ? company.name : invitation.projectName ?? ''));
    if (mailer.enabled && !emailed) {
      await database.system((db) => db.run('delete from public.invitations where id = $1', [invitation.id]));
      throw new Refusal('unavailable', `L’e-mail n’a pas pu partir à ${address} : l’invitation n’est pas créée. Vérifiez l’adresse et réessayez ; si cela revient, prévenez l’administrateur du serveur.`);
    }
    // Parti par e-mail, le lien n'est rendu à personne d'autre. L'administrateur du serveur, lui, valide de toute façon les comptes.
    if (emailed || c.get('session').instanceAdmin) await database.system((db) => db.run('update public.invitations set proven = true where id = $1', [invitation.id]));
    return c.json({ invitation, link: emailed ? null : link, emailed } satisfies CreatedInvitation, 201);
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
