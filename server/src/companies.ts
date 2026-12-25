// Une entreprise : la créer, la régler, la supprimer, et les personnes qui y sont.

import type { CompanyDetail, Member } from '../../src/platform/contract.ts';
import { isModuleId, MODULE_IDS, type ModuleId } from '../../src/platform/modules.ts';
import { change, companyFor, isCompanyRole, myCompany } from './access.ts';
import { companyType, createCompany } from './accounts.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { conflict, forbidden, invalid, notFound } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { limitsOf, type LimitColumns } from './limits.ts';
import { COMPANY_REF, confirmPassword } from './me.ts';
import { typedPassword } from './passwords.ts';
import { profileIdOf, profileIn } from './profiles.ts';
import { boolean, given, idOf, isRecord, limit, list, oneOf, text, type Body } from './validate.ts';

const LIMIT_COLUMNS = 'o.tokens_limit, o.storage_limit, o.tokens_max, o.storage_max';

async function readCompany(db: Db, id: string, config: Config): Promise<CompanyDetail> {
  await myCompany(db, id);
  const row = await db.first<Omit<CompanyDetail, 'limits'> & LimitColumns>(
    `select ${COMPANY_REF}, o.created_at as "createdAt", ${LIMIT_COLUMNS},
       (select count(*) from public.organisation_members x where x.organisation_id = o.id) as members,
       (select count(*) from public.projects p where p.organisation_id = o.id and p.deleted_at is null) as projects
     from public.organisations o join public.organisation_members m on m.organisation_id = o.id and m.user_id = auth.uid() where o.id = $1`, [id]);
  const { tokens_limit: _a, storage_limit: _b, tokens_max: _c, storage_max: _d, ...company } = row!;
  return { ...company, limits: limitsOf(row!, config) };
}

export const modulesOff = (body: Body): ModuleId[] => [...new Set(list(body, 'modulesOff', 'Modules', MODULE_IDS.length, (value) => {
  if (!isModuleId(value)) throw invalid('Modules : module inconnu.');
  return value;
}))];

export function companyRoutes(app: App, services: Services): void {
  const { config } = services;

  app.post('/companies', async (c) => {
    const body = await readBody(c);
    const name = text(body, 'name', 'Nom de l’entreprise', 200), type = companyType(body, 'type');
    // Chaque entreprise a ses propres limites : là où l'administrateur du serveur choisit qui entre, c'est lui aussi qui en ajoute. Sinon,
    // en supprimer une et la recréer remettrait ses compteurs à zéro.
    if (config.registration !== 'open' && !c.get('session').instanceAdmin) throw forbidden('Sur ce serveur, son administrateur crée les entreprises : demandez-lui d’en ouvrir une et de vous y inviter comme propriétaire.');
    // Une par personne : refusé par la base (`private.one_company`), qui voit aussi deux demandes simultanées.
    return c.json(await asMe(c, services, async (db) => readCompany(db, await createCompany(db, name, type), config)), 201);
  });

  app.get('/companies/:id', async (c) => c.json(await asMe(c, services, (db) => readCompany(db, idOf(c.req.param('id')), config))));

  app.patch('/companies/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const limits = given(body, 'limits') ? body.limits : {};
    if (!isRecord(limits)) throw invalid('Limites : tokens et storage attendus.');
    return c.json(await asMe(c, services, async (db) => {
      await companyFor(db, id, 'admin');
      const { limits: { tokensMax, storageMax } } = await readCompany(db, id, config);
      const tokens = given(limits, 'tokens') ? limit(limits, 'tokens', 'Jetons par mois') : null;
      const storage = given(limits, 'storage') ? limit(limits, 'storage', 'Espace') : null;
      if ((tokens ?? 0) > tokensMax || (storage ?? 0) > storageMax) throw invalid('Limites : au-dessus du maximum fixé par l’administrateur du serveur.');
      await change(db,
        `update public.organisations set
           name = coalesce($2, name), type = coalesce($3, type), modules_off = coalesce($4, modules_off),
           ai_enabled = coalesce($5, ai_enabled), member_projects = coalesce($6, member_projects),
           tokens_limit = case when $7 then $8 else tokens_limit end, storage_limit = case when $9 then $10 else storage_limit end
         where id = $1`,
        [id, given(body, 'name') ? text(body, 'name', 'Nom de l’entreprise', 200) : null, given(body, 'type') ? companyType(body, 'type') : null,
          given(body, 'modulesOff') ? modulesOff(body) : null, given(body, 'aiEnabled') ? boolean(body, 'aiEnabled', 'Assistant IA') : null,
          given(body, 'memberProjects') ? boolean(body, 'memberProjects', 'Projets créés par les membres') : null,
          given(limits, 'tokens'), tokens, given(limits, 'storage'), storage]);
      return readCompany(db, id, config);
    }));
  });

  app.delete('/companies/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const password = typedPassword(await readBody(c));
    // Le droit avant le mot de passe : inutile de le demander à qui serait refusé.
    await asMe(c, services, (db) => companyFor(db, id, 'owner'));
    await confirmPassword(c, services, password);
    await asMe(c, services, (db) => db.run('select private.delete_company($1)', [id]));
    return c.json(ok);
  });

  app.get('/companies/:id/members', async (c) => c.json(await asMe(c, services, async (db) => {
    const { id } = await companyFor(db, idOf(c.req.param('id')), 'member');
    return db.rows<Member>(
      `select user_id as "userId", email, display_name as "displayName", role, profile_id as "profileId", profile_name as "profileName", teams, joined_at as "joinedAt", last_seen_at as "lastSeenAt" from private.company_people($1)`, [id]);
  })));

  app.patch('/companies/:id/members/:userId', async (c) => {
    const id = idOf(c.req.param('id')), userId = idOf(c.req.param('userId'));
    const body = await readBody(c);
    const role = given(body, 'role') ? oneOf(body, 'role', 'Rôle', isCompanyRole) : null;
    const profileId = profileIdOf(body);
    await asMe(c, services, async (db) => {
      const mine = await companyFor(db, id, 'admin');
      const target = await db.first<{ role: string }>('select role from public.organisation_members where organisation_id = $1 and user_id = $2', [id, userId]);
      if (!target) throw notFound();
      if (mine.role !== 'owner' && (target.role === 'owner' || role === 'owner')) throw forbidden('Seul un propriétaire change un propriétaire, ou en nomme un.');
      if (profileId) await profileIn(db, id, profileId);
      await change(db,
        `update public.organisation_members set
           role = coalesce($3, role), profile_id = case when $4 then $5 else profile_id end,
           token_limit = case when $6 then $7 else token_limit end, storage_limit = case when $8 then $9 else storage_limit end
         where organisation_id = $1 and user_id = $2`,
        [id, userId, role, given(body, 'profileId'), profileId,
          given(body, 'tokenLimit'), given(body, 'tokenLimit') ? limit(body, 'tokenLimit', 'Jetons par mois') : null,
          given(body, 'storageLimit'), given(body, 'storageLimit') ? limit(body, 'storageLimit', 'Espace') : null]);
    });
    return c.json(ok);
  });

  // Retirer quelqu'un, ou partir soi-même. Les projets et les fichiers restent à l'entreprise.
  app.delete('/companies/:id/members/:userId', async (c) => {
    const id = idOf(c.req.param('id')), userId = idOf(c.req.param('userId'));
    await asMe(c, services, async (db) => {
      const mine = await companyFor(db, id, userId === c.get('session').userId ? 'member' : 'admin');
      if (mine.kind === 'personal') throw conflict('L’espace personnel part avec le compte : on ne le quitte pas.');
      const target = await db.first<{ role: string }>('select role from public.organisation_members where organisation_id = $1 and user_id = $2', [id, userId]);
      if (!target) throw notFound();
      if (mine.role !== 'owner' && target.role === 'owner') throw forbidden('Seul un propriétaire retire un propriétaire.');
      await change(db, 'delete from public.organisation_members where organisation_id = $1 and user_id = $2', [id, userId]);
    });
    return c.json(ok);
  });
}
