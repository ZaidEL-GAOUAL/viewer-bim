// Les profils d'une entreprise : les outils de chaque personne, choisis par un administrateur. Ce qu'un profil ferme est refusé là où
// l'entreprise et le projet ferment déjà (`private.module_off`, server/migrations/200_profils.sql).

import type { CompanyProfile } from '../../src/platform/contract.ts';
import { isModuleId, MODULE_IDS, type ModuleId } from '../../src/platform/modules.ts';
import { change, companyFor } from './access.ts';
import type { Db } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { asMe, ok, readBody, type App, type Services } from './http.ts';
import { given, idOf, list, text, uuid, type Body } from './validate.ts';

const readProfiles = (db: Db, companyId: string, id: string | null = null): Promise<CompanyProfile[]> => db.rows<CompanyProfile>(
  `select f.id, f.name, f.shown, f.available, (select count(*)::int from public.organisation_members m where m.profile_id = f.id) as people
   from public.company_profiles f where f.organisation_id = $1 and ($2::uuid is null or f.id = $2) order by lower(f.name)`, [companyId, id]);

/** Le profil donné à une personne ou à une invitation ; null : aucun. */
export const profileIdOf = (body: Body): string | null => (given(body, 'profileId') && body.profileId !== null ? uuid(body, 'profileId', 'Profil') : null);
/** Celui d'une autre entreprise et un identifiant inventé ont la même réponse. */
export async function profileIn(db: Db, companyId: string, id: string): Promise<void> {
  if (!await db.first('select 1 from public.company_profiles where id = $1 and organisation_id = $2', [id, companyId])) throw invalid('Profil : il n’est pas dans cette entreprise.');
}

const nameOf = (body: Body): string => text(body, 'name', 'Nom du profil', 80);
const modules = (body: Body, name: string, label: string): ModuleId[] => list(body, name, label, MODULE_IDS.length, (value) => {
  if (!isModuleId(value)) throw invalid(`${label} : module inconnu.`);
  return value;
});
const shownOf = (body: Body) => modules(body, 'shown', 'Outils dans la barre');
const availableOf = (body: Body) => modules(body, 'available', 'Outils disponibles');
/** Les deux listes telles qu'elles s'écrivent : dans l'ordre des modules, « Consulter » toujours dans la barre, un outil à un seul endroit. */
function sorted(shown: readonly ModuleId[], available: readonly ModuleId[]): [ModuleId[], ModuleId[]] {
  const inBar = MODULE_IDS.filter((id) => id === 'consulter' || shown.includes(id));
  return [inBar, MODULE_IDS.filter((id) => available.includes(id) && !inBar.includes(id))];
}

/** Un profil que la personne peut changer. Verrouillé : le donner à quelqu'un attend, et la suppression voit qui l'a. */
async function profileFor(db: Db, id: string): Promise<{ companyId: string; shown: ModuleId[]; available: ModuleId[] }> {
  const profile = await db.first<{ companyId: string }>('select organisation_id as "companyId" from public.company_profiles where id = $1', [id]);
  if (!profile) throw notFound();
  await companyFor(db, profile.companyId, 'admin');
  const row = await db.first<{ companyId: string; shown: ModuleId[]; available: ModuleId[] }>('select organisation_id as "companyId", shown, available from public.company_profiles where id = $1 for update', [id]);
  if (!row) throw notFound();
  return row;
}

async function freeName(db: Db, companyId: string, name: string, except: string | null = null): Promise<void> {
  if (await db.first('select 1 from public.company_profiles where organisation_id = $1 and lower(name) = lower($2) and id is distinct from $3', [companyId, name, except])) {
    throw conflict('Un profil porte déjà ce nom.');
  }
}

export function profileRoutes(app: App, services: Services): void {
  app.get('/companies/:id/profiles', async (c) => c.json(await asMe(c, services, async (db) => readProfiles(db, (await companyFor(db, idOf(c.req.param('id')), 'member')).id))));

  app.post('/companies/:id/profiles', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const name = nameOf(body), [shown, available] = sorted(shownOf(body), availableOf(body));
    return c.json(await asMe(c, services, async (db) => {
      const company = await companyFor(db, id, 'admin');
      if (company.kind === 'personal') throw conflict('Un espace personnel n’a pas de profil : créez une entreprise pour travailler à plusieurs.');
      await freeName(db, id, name);
      const profile = await db.first<{ id: string }>('insert into public.company_profiles (organisation_id, name, shown, available) values ($1, $2, $3, $4) returning id', [id, name, shown, available]);
      return (await readProfiles(db, id, profile!.id))[0]!;
    }), 201);
  });

  app.patch('/profiles/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const name = given(body, 'name') ? nameOf(body) : null;
    const wanted = { shown: given(body, 'shown') ? shownOf(body) : null, available: given(body, 'available') ? availableOf(body) : null };
    return c.json(await asMe(c, services, async (db) => {
      const profile = await profileFor(db, id);
      if (name) await freeName(db, profile.companyId, name, id);
      const [shown, available] = sorted(wanted.shown ?? profile.shown, wanted.available ?? profile.available);
      await change(db, 'update public.company_profiles set name = coalesce($2, name), shown = $3, available = $4 where id = $1', [id, name, shown, available]);
      return (await readProfiles(db, profile.companyId, id))[0]!;
    }));
  });

  app.delete('/profiles/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    await asMe(c, services, async (db) => {
      await profileFor(db, id);
      const { people, invited } = (await db.first<{ people: number; invited: number }>(
        `select (select count(*)::int from public.organisation_members where profile_id = $1) as people, (select count(*)::int from public.invitations where profile_id = $1 and expires_at > now()) as invited`, [id]))!;
      const held = [people > 0 ? `${people} personne${people > 1 ? 's' : ''}` : '', invited > 0 ? `${invited} invitation${invited > 1 ? 's' : ''} en attente` : ''].filter(Boolean);
      if (held.length > 0) throw conflict(`Ce profil est encore donné à ${held.join(' et ')}. Donnez-en d’abord un autre, ou aucun${invited > 0 ? ', et annulez ce qui est en attente' : ''}.`);
      await change(db, 'delete from public.company_profiles where id = $1', [id]);
    });
    return c.json(ok);
  });
}
