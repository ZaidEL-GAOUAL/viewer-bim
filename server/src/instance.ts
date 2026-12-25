// L'administration du serveur : les comptes et les entreprises, leurs maximums, les suspensions. Ces routes voient toute la base
// (`system`) : le contrôle est ici, une fois pour toutes, avant la première. Elles ne montrent jamais le contenu d'un projet.

import type { ApprovedUser, Instance, InstanceCompany, InstanceUser } from '../../src/platform/contract.ts';
import { openAccount } from './accounts.ts';
import type { Db } from './db.ts';
import { conflict, forbidden, notFound } from './errors.ts';
import { ok, readBody, type App, type Request, type Services } from './http.ts';
import { joinAccepted } from './joining.ts';
import { limitsOf, type LimitColumns } from './limits.ts';
import { approvedMail } from './mail.ts';
import { closeSessions } from './sessions.ts';
import { issueToken, linkTo } from './tokens.ts';
import { boolean, given, idOf, limit, list } from './validate.ts';
import pkg from '../package.json' with { type: 'json' };

/** Sept jours pour choisir son mot de passe : le temps de lire l'e-mail, ou de recevoir le lien de vive voix. */
const APPROVED_HOURS = 7 * 24;

export function publicInstanceRoutes(app: App, { config, database, mailer }: Services): void {
  app.get('/health', async (c) => {
    // Une base qui ne répond plus est une panne : on ne l'attend pas.
    const healthy = await Promise.race([
      database.system((db) => db.first('select 1')).then(() => true, () => false),
      new Promise<boolean>((resolve) => { setTimeout(resolve, 3000, false).unref(); }),
    ]);
    return healthy ? c.json(ok) : c.json({ error: 'La base de données ne répond pas.', code: 'unavailable' }, 503);
  });

  app.get('/instance', async (c) => {
    const admin = await database.system((db) => db.first('select 1 from auth.users where instance_admin'));
    return c.json({
      name: 'viewer-bim', version: pkg.version, registration: config.registration, needsSetup: !admin, email: mailer.enabled,
      ai: { available: config.ai !== null, provider: config.ai?.name ?? '', model: config.ai?.model ?? '' },
    } satisfies Instance);
  });
}

const readUsers = (db: Db, id: string | null = null): Promise<InstanceUser[]> => db.rows<InstanceUser>(
  `select u.id, u.email, p.display_name as "displayName",
     case when u.email_confirmed_at is null then u.raw_user_meta_data -> 'wanted' ->> 'companyName'
       else (select o.name from public.organisation_members m join public.organisations o on o.id = m.organisation_id and o.kind = 'company' where m.user_id = u.id order by m.created_at limit 1) end as "companyName",
     case when u.suspended_at is not null then 'suspended' when u.email_confirmed_at is null then 'pending' else 'active' end as status,
     case when u.email_confirmed_at is null then array(
       select case when o.kind = 'company' then pr.name || ' (' || o.name || ')' else pr.name end
       from public.memberships m join public.projects pr on pr.id = m.project_id and pr.deleted_at is null join public.organisations o on o.id = pr.organisation_id
       where m.email = u.email
       union
       select concat_ws(' et ', case i.role when 'owner' then o.name || ', comme propriétaire' when 'admin' then o.name || ', comme administrateur' when 'member' then o.name end, pr.name) || ' (invitation de ' || coalesce(nullif(w.display_name, ''), wu.email) || ')'
       from public.invitations i join public.organisations o on o.id = i.organisation_id join public.profiles w on w.id = i.created_by join auth.users wu on wu.id = i.created_by
       left join public.projects pr on pr.id = i.project_id
       where i.accepted_by = u.id and i.expires_at > now() order by 1) else '{}'::text[] end as waiting,
     u.instance_admin as "instanceAdmin", u.created_at as "createdAt", u.last_seen_at as "lastSeenAt"
   from auth.users u join public.profiles p on p.id = u.id
   where $1::uuid is null or u.id = $1 order by (u.email_confirmed_at is null) desc, u.created_at desc, u.id`, [id]);

async function readCompanies(db: Db, config: Services['config'], id: string | null = null): Promise<InstanceCompany[]> {
  const rows = await db.rows<Omit<InstanceCompany, 'storage' | 'tokens' | 'tokensMax' | 'storageMax'> & LimitColumns & { usedStorage: number; usedTokens: number }>(
    `select o.id, o.name, o.type, o.kind, o.tokens_limit, o.storage_limit, o.tokens_max, o.storage_max, o.suspended_at is not null as suspended, o.created_at as "createdAt",
       (select count(*) from public.organisation_members m where m.organisation_id = o.id) as members,
       (select count(*) from public.projects p where p.organisation_id = o.id and p.deleted_at is null) as projects,
       (select coalesce(sum(s.size), 0)::bigint from public.stored_objects s join public.projects p on p.id = s.project_id where p.organisation_id = o.id) as "usedStorage",
       (select coalesce(sum(a.input + a.output), 0)::bigint from public.ai_calls a where a.organisation_id = o.id and a.at >= private.month_start() and not a.own_key) as "usedTokens"
     from public.organisations o where o.kind = 'company' and ($1::uuid is null or o.id = $1) order by lower(o.name), o.id`, [id]);
  return rows.map((row) => {
    const { tokens, storage, tokensMax, storageMax } = limitsOf(row, config);
    const { id: companyId, name, type, members, projects, suspended, createdAt, usedStorage, usedTokens } = row;
    return { id: companyId, name, type, members, projects, storage: { used: usedStorage, limit: storage }, tokens: { used: usedTokens, limit: tokens }, tokensMax, storageMax, suspended, createdAt };
  });
}

export function instanceRoutes(app: App, services: Services): void {
  const { config, database, log, mailer } = services;

  app.use('/instance/*', async (c, next) => {
    if (!c.get('session').instanceAdmin) throw forbidden('Réservé à l’administrateur du serveur.');
    await next();
  });

  /** Ce que fait l'administrateur sur un compte n'appartient à aucune entreprise : c'est écrit dans le journal, sous la forme de l'activité. */
  const note = (c: Request, action: string, user: InstanceUser, details: Record<string, unknown> = {}) =>
    log('info', 'activity', { action, actorId: c.get('session').userId, actor: c.get('session').email, subject: user.email, details });

  const userOf = async (db: Db, id: string): Promise<InstanceUser> => {
    const user = (await readUsers(db, id))[0];
    if (!user) throw notFound();
    return user;
  };

  app.get('/instance/users', async (c) => c.json(await database.system((db) => readUsers(db))));

  // Valider un compte, c'est se porter garant de son adresse : il entre dans ce qui l'attend (`waiting`). Personne n'a encore choisi son mot
  // de passe : un lien pour le faire part à l'adresse, ou est rendu à l'administrateur, qui le transmet.
  app.post('/instance/users/:id/approve', async (c) => {
    const id = idOf(c.req.param('id'));
    const seen = list(await readBody(c), 'waiting', 'Ce qui attend ce compte', 1000, String);
    const { user, token } = await database.system(async (db) => {
      const row = await db.first<{ confirmed: boolean; wanted: Parameters<typeof openAccount>[3] }>(
        `select email_confirmed_at is not null as confirmed, coalesce(raw_user_meta_data -> 'wanted', '{}') as wanted from auth.users where id = $1 for update`, [id]);
      if (!row) throw notFound();
      if (row.confirmed) throw conflict('Ce compte est déjà ouvert.');
      const before = await userOf(db, id);
      // N'importe qui peut inviter cette adresse, et accepter, pendant que l'administrateur lit : il ne valide que ce qu'il a vu.
      if (JSON.stringify(before.waiting) !== JSON.stringify(seen)) throw conflict('Ce qui attend ce compte vient de changer. Relisez la liste, puis validez.');
      await openAccount(db, id, null, row.wanted);
      await joinAccepted(db, id);
      return { user: before, token: await issueToken(db, 'reset', APPROVED_HOURS, id) };
    });
    note(c, 'account.approve', user, { company: user.companyName, waiting: user.waiting.join(', ') });
    const link = linkTo(c.get('visit').base, 'reset', token);
    const emailed = mailer.enabled && await mailer.send(approvedMail(user.email, link));
    return c.json({ link: emailed ? null : link } satisfies ApprovedUser);
  });

  app.post('/instance/users/:id/reject', async (c) => {
    const id = idOf(c.req.param('id'));
    const user = await database.system(async (db) => {
      const found = await userOf(db, id);
      const removed = await db.first<{ yes: boolean }>('select private.remove_pending_account($1) as yes', [id]);
      if (!removed?.yes) throw conflict('Ce compte est déjà ouvert : suspendez-le plutôt.');
      return found;
    });
    note(c, 'account.reject', user);
    return c.json(ok);
  });

  app.post('/instance/users/:id/suspend', async (c) => {
    const id = idOf(c.req.param('id'));
    if (id === c.get('session').userId) throw conflict('Vous ne pouvez pas suspendre votre propre compte.');
    const user = await database.system(async (db) => {
      const found = await userOf(db, id);
      await db.run('update auth.users set suspended_at = coalesce(suspended_at, now()) where id = $1', [id]);
      await closeSessions(db, id);
      return found;
    });
    note(c, 'account.suspend', user);
    return c.json(ok);
  });

  app.post('/instance/users/:id/resume', async (c) => {
    const id = idOf(c.req.param('id'));
    const user = await database.system(async (db) => {
      const found = await userOf(db, id);
      await db.run('update auth.users set suspended_at = null where id = $1', [id]);
      return found;
    });
    note(c, 'account.resume', user);
    return c.json(ok);
  });

  app.post('/instance/users/:id/reset-link', async (c) => {
    const id = idOf(c.req.param('id'));
    const { user, token } = await database.system(async (db) => {
      const found = await userOf(db, id);
      if (found.status !== 'active') throw conflict(found.status === 'pending' ? 'Ce compte attend d’être validé.' : 'Ce compte est suspendu.');
      return { user: found, token: await issueToken(db, 'reset', 24, id) };
    });
    note(c, 'account.reset-link', user);
    return c.json({ link: linkTo(c.get('visit').base, 'reset', token) });
  });

  app.get('/instance/companies', async (c) => c.json(await database.system((db) => readCompanies(db, config))));

  app.patch('/instance/companies/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const tokens = given(body, 'tokensMax') ? limit(body, 'tokensMax', 'Maximum de jetons') : null;
    const storage = given(body, 'storageMax') ? limit(body, 'storageMax', 'Maximum d’espace') : null;
    const suspended = given(body, 'suspended') ? boolean(body, 'suspended', 'Suspension') : null;
    return c.json(await database.system(async (db) => {
      const changed = await db.run(
        `update public.organisations set
           tokens_max = case when $2 then $3 else tokens_max end, storage_max = case when $4 then $5 else storage_max end,
           suspended_at = case when $6::boolean is null then suspended_at when $6 then coalesce(suspended_at, now()) end
         where id = $1 and kind = 'company'`, [id, given(body, 'tokensMax'), tokens, given(body, 'storageMax'), storage, suspended]);
      if (changed === 0) throw notFound();
      return (await readCompanies(db, config, id))[0]!;
    }, c.get('session').userId));
  });
}
