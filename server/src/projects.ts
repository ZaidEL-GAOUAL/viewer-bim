// Les projets et les personnes qui y ont accès. Leurs fichiers sont dans files.ts et uploads.ts.

import type { ProjectMember, ProjectSummary } from '../../src/platform/contract.ts';
import { arrive, change, companyFor, isProjectRole, projectFor } from './access.ts';
import { modulesOff } from './companies.ts';
import type { Db } from './db.ts';
import { conflict, forbidden, notFound } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { email, given, idOf, limit, oneOf, text, type Body } from './validate.ts';

const readProjects = (db: Db, id: string | null = null): Promise<ProjectSummary[]> => db.rows<ProjectSummary>(
  `select p.id, p.name, o.id as "companyId", o.name as "companyName", private.project_role(p.id) as role, p.modules_off as "modulesOff", s.files, s.bytes, greatest(p.updated_at, s.changed_at) as "updatedAt"
   from public.projects p join public.organisations o on o.id = p.organisation_id cross join lateral private.project_stats(p.id) s
   where p.deleted_at is null and ($1::uuid is null or p.id = $1) order by lower(p.name), p.id`, [id]);

const readPeople = (db: Db, projectId: string): Promise<ProjectMember[]> => db.rows<ProjectMember>(
  `select id, email, display_name as "displayName", role, company, pending, via from private.project_people($1) order by lower(coalesce(display_name, email)), email`, [projectId]);

/** L'entreprise notée sur l'adhésion d'un invité : il voit les observations qui lui sont attribuées. Peut être vide. */
const companyLabel = (body: Body): string => (body.company === '' || body.company === null ? '' : text(body, 'company', 'Entreprise', 120));

export function projectRoutes(app: App, services: Services): void {
  app.get('/projects', async (c) => c.json(await asMe(c, services, (db) => readProjects(db))));

  app.post('/companies/:id/projects', async (c) => {
    const companyId = idOf(c.req.param('id'));
    const name = text(await readBody(c), 'name', 'Nom du projet', 200);
    return c.json(await asMe(c, services, async (db) => {
      await companyFor(db, companyId, 'member');
      const allowed = await db.first<{ yes: boolean }>('select private.can_create_project($1) as yes', [companyId]);
      if (!allowed?.yes) throw forbidden('Dans cette entreprise, seuls les administrateurs créent des projets.');
      const id = globalThis.crypto.randomUUID();
      await db.run('insert into public.projects (id, organisation_id, name) values ($1, $2, $3)', [id, companyId, name]);
      return (await readProjects(db, id))[0]!;
    }), 201);
  });

  app.patch('/projects/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const name = given(body, 'name') ? text(body, 'name', 'Nom du projet', 200) : null;
    const off = given(body, 'modulesOff') ? modulesOff(body) : null;
    const tokens = given(body, 'tokenLimit') ? limit(body, 'tokenLimit', 'Jetons par mois') : null;
    const storage = given(body, 'storageLimit') ? limit(body, 'storageLimit', 'Espace') : null;
    return c.json(await asMe(c, services, async (db) => {
      await projectFor(db, id, 'admin');
      // Les limites demandent d'être administrateur de l'entreprise : la base le vérifie (`private.project_limits_guard`).
      await change(db,
        `update public.projects set name = coalesce($2, name), modules_off = coalesce($3, modules_off),
           token_limit = case when $4 then $5 else token_limit end, storage_limit = case when $6 then $7 else storage_limit end where id = $1`,
        [id, name, off, given(body, 'tokenLimit'), tokens, given(body, 'storageLimit'), storage]);
      return (await readProjects(db, id))[0]!;
    }));
  });

  // Marqué supprimé : les appareils du suivi de chantier doivent l'apprendre avant que ses lignes disparaissent. Ses fichiers et ses photos,
  // eux, rendent leur place tout de suite (`private.empty_project`).
  app.delete('/projects/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    await asMe(c, services, async (db) => {
      await projectFor(db, id, 'admin');
      await change(db, 'update public.projects set deleted_at = now() where id = $1', [id]);
    });
    return c.json(ok);
  });

  app.get('/projects/:id/members', async (c) => c.json(await asMe(c, services, async (db) => {
    const { id } = await projectFor(db, idOf(c.req.param('id')), 'guest');
    await arrive(db, id);
    return readPeople(db, id);
  })));

  // Une adresse sans compte est acceptée : l'accès s'ouvre quand elle est confirmée.
  app.post('/projects/:id/members', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const address = email(body), role = oneOf(body, 'role', 'Rôle', isProjectRole), company = given(body, 'company') ? companyLabel(body) : '';
    return c.json(await asMe(c, services, async (db) => {
      await projectFor(db, id, 'admin');
      if (await db.first('select 1 from public.memberships where project_id = $1 and email = $2', [id, address])) throw conflict('Cette personne est déjà dans le projet.');
      await db.run('insert into public.memberships (project_id, email, role, company) values ($1, $2, $3, $4)', [id, address, role, company]);
      return (await readPeople(db, id)).find((person) => person.email === address)!;
    }), 201);
  });

  app.patch('/projects/:id/members/:memberId', async (c) => {
    const id = idOf(c.req.param('id')), memberId = idOf(c.req.param('memberId'));
    const body = await readBody(c);
    const role = given(body, 'role') ? oneOf(body, 'role', 'Rôle', isProjectRole) : null, company = given(body, 'company') ? companyLabel(body) : null;
    return c.json(await asMe(c, services, async (db) => {
      const address = await directMember(db, id, memberId, c.get('session').email);
      await change(db, 'update public.memberships set role = coalesce($3, role), company = coalesce($4, company) where project_id = $1 and id = $2', [id, memberId, role, company]);
      return (await readPeople(db, id)).find((person) => person.email === address)!;
    }));
  });

  // Retirer quelqu'un, ou partir soi-même : n'importe qui peut vous ajouter à son projet.
  app.delete('/projects/:id/members/:memberId', async (c) => {
    const id = idOf(c.req.param('id')), memberId = idOf(c.req.param('memberId')), mine = c.get('session').email;
    await asMe(c, services, async (db) => {
      await projectFor(db, id, 'guest');
      const own = await db.first<{ role: string }>('select role from public.memberships where project_id = $1 and id = $2 and email = $3', [id, memberId, mine]);
      if (!own) await directMember(db, id, memberId, mine);
      else if (!(await db.first<{ may: boolean }>('select private.may_leave($1, $2) as may', [id, own.role]))!.may) throw conflict('Vous êtes le seul administrateur de ce projet : nommez-en d’abord un autre.');
      await change(db, 'delete from public.memberships where project_id = $1 and id = $2', [id, memberId]);
    });
    return c.json(ok);
  });
}

/** L'adresse d'une adhésion directe que la personne peut changer : pas la sienne, un projet perdrait son administrateur. */
async function directMember(db: Db, projectId: string, memberId: string, mine: string): Promise<string> {
  await projectFor(db, projectId, 'admin');
  const member = await db.first<{ email: string }>('select email from public.memberships where project_id = $1 and id = $2', [projectId, memberId]);
  if (member?.email === mine) throw forbidden('On ne change pas son propre accès : demandez à un autre administrateur.');
  if (member) return member.email;
  if ((await readPeople(db, projectId)).some((person) => person.id === memberId)) throw conflict('Cet accès vient d’une équipe ou de l’entreprise : c’est là qu’il se change.');
  throw notFound();
}
