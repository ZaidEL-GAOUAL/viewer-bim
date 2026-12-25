// Le compte connecté : le lire, le régler, fermer ses autres sessions, le supprimer.

import type { CompanyRef, Me } from '../../src/platform/contract.ts';
import { isModuleId, MODULE_IDS } from '../../src/platform/modules.ts';
import { displayName, profile } from './accounts.ts';
import { attempt } from './attempts.ts';
import type { Db } from './db.ts';
import { invalid, Refusal } from './errors.ts';
import { asMe, ok, readBody, type App, type Request, type Services } from './http.ts';
import { hashPassword, newPassword, typedPassword, verifyPassword } from './passwords.ts';
import { clearCookie, closeSessions } from './sessions.ts';
import { given, list } from './validate.ts';

/** Les colonnes d'un `CompanyRef` : `o` l'entreprise, `m` l'appartenance de la personne. */
export const COMPANY_REF = `o.id, o.name, o.kind, o.type, m.role, o.modules_off as "modulesOff", o.ai_enabled as "aiEnabled", o.member_projects as "memberProjects", o.suspended_at is not null as suspended`;

export async function readMe(db: Db): Promise<Me> {
  const me = await db.first<Omit<Me, 'companies' | 'email' | 'instanceAdmin'>>(
    `select p.id, p.display_name as "displayName", p.revealed,
       coalesce(p.metier, (select m.profile from public.organisation_members m where m.user_id = p.id and m.profile is not null order by m.created_at desc limit 1)) as profile
     from public.profiles p where p.id = auth.uid()`);
  const companies = await db.rows<CompanyRef>(
    `select ${COMPANY_REF} from public.organisation_members m join public.organisations o on o.id = m.organisation_id
     where m.user_id = auth.uid() order by o.kind, lower(o.name), o.id`);
  if (!me) throw new Refusal('auth', 'Connectez-vous pour continuer.');
  return { ...me, companies } as Me;
}

/** `readMe`, avec ce que seule la session sait : l'adresse et l'administration du serveur ne sont pas lisibles par la personne en base. */
export const meOf = async (c: Request, services: Services): Promise<Me> => {
  const { email, instanceAdmin } = c.get('session');
  return { ...await asMe(c, services, readMe), email, instanceAdmin };
};

/** Redemande le mot de passe avant une action qui ne se défait pas : une session laissée ouverte n'y suffit pas. */
export async function confirmPassword(c: Request, { database }: Services, password: string): Promise<void> {
  const { userId, email } = c.get('session');
  const tried = await attempt(database, 'password', c.get('visit').ip, email);
  const stored = await database.system((db) => db.first<{ hash: string | null }>('select encrypted_password as hash from auth.users where id = $1', [userId]));
  if (!await verifyPassword(password, stored?.hash)) throw new Refusal('auth', 'Mot de passe incorrect.');
  await tried.succeeded();
}

export function meRoutes(app: App, services: Services): void {
  const { database } = services;

  app.get('/me', async (c) => c.json(await meOf(c, services)));

  app.patch('/me', async (c) => {
    const body = await readBody(c);
    const name = given(body, 'displayName') ? displayName(body) : null;
    const metier = given(body, 'profile') && body.profile !== null ? profile(body) : null;
    const revealed = given(body, 'revealed') ? [...new Set(list(body, 'revealed', 'Outils affichés', MODULE_IDS.length, (value) => {
      if (!isModuleId(value)) throw invalid('Outils affichés : module inconnu.');
      return value;
    }))] : null;
    await asMe(c, services, (db) => db.run(
      `update public.profiles set display_name = coalesce($1, display_name), metier = case when $2 then $3 else metier end, revealed = coalesce($4, revealed) where id = auth.uid()`,
      [name, given(body, 'profile'), metier, revealed]));
    return c.json(await meOf(c, services));
  });

  app.post('/me/password', async (c) => {
    const body = await readBody(c);
    const session = c.get('session');
    const next = newPassword(body, 'next', session.email);
    await confirmPassword(c, services, typedPassword(body, 'current'));
    const hash = await hashPassword(next);
    await database.system(async (db) => {
      await db.run('update auth.users set encrypted_password = $2 where id = $1', [session.userId, hash]);
      // Un lien de nouveau mot de passe demandé avant ne doit plus servir.
      await db.run('delete from auth.tokens where user_id = $1', [session.userId]);
      await closeSessions(db, session.userId, session.id);
    });
    return c.json(ok);
  });

  app.post('/me/sessions/close', async (c) => {
    const { userId, id } = c.get('session');
    await database.system((db) => closeSessions(db, userId, id));
    return c.json(ok);
  });

  app.delete('/me', async (c) => {
    const body = await readBody(c);
    await confirmPassword(c, services, typedPassword(body));
    await asMe(c, services, (db) => db.run('select public.delete_my_account($1)', [body.deleteCompanies === true]));
    clearCookie(c, c.get('visit').secure);
    return c.json(ok);
  });
}
