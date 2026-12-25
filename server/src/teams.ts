// Les équipes d'une entreprise : des personnes, et les projets où l'équipe entière a un rôle.

import type { ProjectRole, Team } from '../../src/platform/contract.ts';
import { change, companyFor, isProjectRole } from './access.ts';
import type { Db } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { given, idOf, isRecord, isUuid, list, text } from './validate.ts';

const MEMBERS_MAX = 1000;

/** Les projets d'une équipe ne sont montrés qu'à qui les voit (politique de `team_projects`). */
const readTeams = (db: Db, companyId: string, teamId: string | null = null): Promise<Team[]> => db.rows<Team>(
  `select t.id, t.name,
     array(select m.user_id from public.team_members m where m.team_id = t.id order by 1) as members,
     coalesce((select json_agg(json_build_object('projectId', p.id, 'name', p.name, 'role', tp.role) order by lower(p.name), p.id)
       from public.team_projects tp join public.projects p on p.id = tp.project_id where tp.team_id = t.id and p.deleted_at is null), '[]') as projects
   from public.teams t where t.organisation_id = $1 and ($2::uuid is null or t.id = $2) order by lower(t.name)`, [companyId, teamId]);

/** L'entreprise d'une équipe que la personne peut changer. */
async function teamFor(db: Db, id: string): Promise<string> {
  const team = await db.first<{ companyId: string }>('select organisation_id as "companyId" from public.teams where id = $1', [id]);
  if (!team) throw notFound();
  await companyFor(db, team.companyId, 'admin');
  return team.companyId;
}

async function freeName(db: Db, companyId: string, name: string, except: string | null = null): Promise<void> {
  if (await db.first('select 1 from public.teams where organisation_id = $1 and lower(name) = lower($2) and id is distinct from $3', [companyId, name, except])) {
    throw conflict('Une équipe porte déjà ce nom.');
  }
}

export function teamRoutes(app: App, services: Services): void {
  app.get('/companies/:id/teams', async (c) => c.json(await asMe(c, services, async (db) => readTeams(db, (await companyFor(db, idOf(c.req.param('id')), 'member')).id))));

  app.post('/companies/:id/teams', async (c) => {
    const id = idOf(c.req.param('id'));
    const name = text(await readBody(c), 'name', 'Nom de l’équipe', 120);
    return c.json(await asMe(c, services, async (db) => {
      const company = await companyFor(db, id, 'admin');
      if (company.kind === 'personal') throw conflict('Un espace personnel n’a pas d’équipe : créez une entreprise pour travailler à plusieurs.');
      await freeName(db, id, name);
      const team = await db.first<{ id: string }>('insert into public.teams (organisation_id, name) values ($1, $2) returning id', [id, name]);
      return (await readTeams(db, id, team!.id))[0]!;
    }), 201);
  });

  // Les listes données remplacent les listes entières. Une personne ou un projet hors de l'entreprise est refusé par les clés composées.
  app.patch('/teams/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const name = given(body, 'name') ? text(body, 'name', 'Nom de l’équipe', 120) : null;
    const members = given(body, 'members') ? [...new Set(list(body, 'members', 'Personnes', MEMBERS_MAX, (value) => {
      if (!isUuid(value)) throw invalid('Personnes : identifiants attendus.');
      return value;
    }))] : null;
    const projects = given(body, 'projects') ? new Map(list(body, 'projects', 'Projets', MEMBERS_MAX, (value): [string, ProjectRole] => {
      if (!isRecord(value) || !isUuid(value.projectId) || !isProjectRole(value.role)) throw invalid('Projets : un projet et un rôle attendus.');
      return [value.projectId, value.role];
    })) : null;
    return c.json(await asMe(c, services, async (db) => {
      const companyId = await teamFor(db, id);
      if (name) await freeName(db, companyId, name, id);
      if (members) {
        const known = await db.rows<{ id: string }>('select user_id as id from public.organisation_members where organisation_id = $1 and user_id = any ($2)', [companyId, members]);
        if (known.length !== members.length) throw invalid('Une des personnes n’est pas dans l’entreprise.');
        await db.run('delete from public.team_members where team_id = $1 and user_id <> all ($2)', [id, members]);
        await db.run('insert into public.team_members (team_id, organisation_id, user_id) select $1, $2, unnest($3::uuid[]) on conflict do nothing', [id, companyId, members]);
      }
      if (projects) {
        const ids = [...projects.keys()];
        const known = await db.rows<{ id: string }>('select id from public.projects where organisation_id = $1 and deleted_at is null and id = any ($2)', [companyId, ids]);
        if (known.length !== ids.length) throw invalid('Un des projets n’est pas dans l’entreprise.');
        await db.run('delete from public.team_projects where team_id = $1', [id]);
        await db.run('insert into public.team_projects (team_id, organisation_id, project_id, role) select $1, $2, * from unnest($3::uuid[], $4::text[])', [id, companyId, ids, [...projects.values()]]);
      }
      // En dernier, même sans nouveau nom : c'est cette ligne qui écrit l'activité, avec l'équipe telle qu'elle est maintenant.
      await change(db, 'update public.teams set name = coalesce($2, name) where id = $1', [id, name]);
      return (await readTeams(db, companyId, id))[0]!;
    }));
  });

  app.delete('/teams/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    await asMe(c, services, async (db) => {
      await teamFor(db, id);
      await change(db, 'delete from public.teams where id = $1', [id]);
    });
    return c.json(ok);
  });
}
