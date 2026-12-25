// Entrer : première installation, inscription, confirmation, connexion, mot de passe oublié. Ce sont les seules routes, avec les
// invitations, ouvertes sans session. Règle commune : la réponse et sa durée sont les mêmes que l'adresse soit connue ou non.

import { createAccount, findAccount, openAccount, wantedOf, type Wanted } from './accounts.ts';
import { attempt } from './attempts.ts';
import type { Db } from './db.ts';
import { conflict, forbidden, Refusal } from './errors.ts';
import { ok, readBody, type App, type Request, type Services } from './http.ts';
import { confirmMail, existingAccountMail, resetMail } from './mail.ts';
import { readMe } from './me.ts';
import { hashPassword, newPassword, typedPassword, verifyPassword } from './passwords.ts';
import { clearCookie, closeSessions, openSession, readCookie, writeCookie } from './sessions.ts';
import { deadLink, hashToken, issueToken, linkTo, typedToken, useToken } from './tokens.ts';
import type { Me, RegistrationMode } from '../../src/platform/contract.ts';
import { email } from './validate.ts';

/** Fait le travail et ne répond pas avant `ms` : la durée ne dit pas quel chemin a été pris. */
async function steady<T>(ms: number, work: () => Promise<T>): Promise<T> {
  const [result] = await Promise.all([work(), new Promise((resolve) => setTimeout(resolve, ms))]);
  return result;
}
const STEADY_MS = 250;

/** Ouvre la session, pose son cookie et rend le compte. */
export async function signIn(c: Request, { database }: Services, userId: string): Promise<Me> {
  const token = await database.system(async (db) => {
    // Une ligne d'activité par entreprise de la personne ; pas dans l'espace personnel, où elle ne dirait rien à personne d'autre.
    await db.run(
      `insert into public.activity (organisation_id, actor, actor_name, action, subject)
       select o.id, u.id, coalesce(nullif(p.display_name, ''), u.email), 'sign-in', u.email
       from public.organisation_members m join public.organisations o on o.id = m.organisation_id and o.kind = 'company'
       join auth.users u on u.id = m.user_id join public.profiles p on p.id = u.id where m.user_id = $1`, [userId]);
    return openSession(db, userId);
  });
  writeCookie(c, c.get('visit').secure, token);
  const user = await database.system((db) => db.first<{ email: string; instanceAdmin: boolean }>('select email, instance_admin as "instanceAdmin" from auth.users where id = $1', [userId]));
  return { ...await database.asUser(userId, readMe), ...user! };
}

const waitingMessage = (mode: RegistrationMode) => (mode === 'open'
  ? 'Confirmez d’abord votre adresse : ouvrez le lien reçu par e-mail.'
  : 'Votre demande attend la validation de l’administrateur du serveur.');

export function authRoutes(app: App, services: Services): void {
  const { config, database, mailer, background } = services;

  // Celui qui a le lien du journal est celui qui a installé le serveur : il en devient l'administrateur, une seule fois.
  app.post('/auth/setup', async (c) => {
    const body = await readBody(c);
    const tried = await attempt(database, 'link', c.get('visit').ip);
    const token = typedToken(body.token);
    const valid = (db: Db) => db.first(
      `select 1 from auth.tokens where token_hash = $1 and kind = 'setup' and expires_at > now() and not exists (select 1 from auth.users where instance_admin)`, [token]);
    // Avant tout le reste : sans le lien, rien à apprendre sur une adresse, et aucun calcul à faire faire.
    if (!await database.system(valid)) throw deadLink();
    const address = email(body), wanted = wantedOf(body), password = newPassword(body, 'password', address);
    const hash = await hashPassword(password);
    const existing = await database.system((db) => findAccount(db, address));
    if (existing?.confirmed && !await verifyPassword(password, existing.passwordHash)) throw conflict('Un compte existe déjà avec cette adresse : donnez son mot de passe, ou une autre adresse.');
    const userId = await database.system(async (db) => {
      // Deux envois simultanés du même formulaire : le second attend, et trouve le lien déjà servi.
      await db.run(`select pg_advisory_xact_lock(hashtextextended('setup', 0))`);
      if (!await valid(db)) throw deadLink();
      const account = await findAccount(db, address);
      const id = account?.id ?? await createAccount(db, address, hash, wanted);
      await db.run('update auth.users set instance_admin = true where id = $1', [id]);
      if (!account?.confirmed) await openAccount(db, id, hash, wanted);
      // Les liens des autres démarrages aussi : le serveur a son administrateur.
      await db.run(`delete from auth.tokens where kind = 'setup'`);
      return id;
    });
    await tried.succeeded();
    return c.json(await signIn(c, services, userId));
  });

  app.post('/auth/register', async (c) => {
    if (config.registration === 'invite') throw forbidden('Ce serveur n’accepte que les personnes invitées : demandez une invitation à votre entreprise.');
    const body = await readBody(c);
    const address = email(body), wanted = wantedOf(body), password = newPassword(body, 'password', address);
    await attempt(database, 'mail', c.get('visit').ip, address);
    const hash = await hashPassword(password);
    await steady(STEADY_MS, () => register(services, c.get('visit').base, address, hash, wanted));
    return c.json({ status: config.registration === 'open' ? 'confirm-email' : 'pending-approval' });
  });

  app.post('/auth/confirm', async (c) => {
    const body = await readBody(c);
    const tried = await attempt(database, 'link', c.get('visit').ip);
    await database.system(async (db) => {
      const { userId, data } = await useToken(db, 'confirm', body.token);
      const { hash, wanted } = data as { hash: string; wanted: Wanted };
      await openAccount(db, userId, hash, wanted);
    });
    await tried.succeeded();
    return c.json(ok);
  });

  app.post('/auth/login', async (c) => {
    const body = await readBody(c);
    const address = email(body), password = typedPassword(body);
    const tried = await attempt(database, 'password', c.get('visit').ip, address);
    const account = await database.system((db) => findAccount(db, address));
    if (!await verifyPassword(password, account?.passwordHash) || !account) throw new Refusal('auth', 'E-mail ou mot de passe incorrect.');
    await tried.succeeded();
    // Seulement après un mot de passe juste : dire « en attente » ou « suspendu » à un inconnu lui apprendrait que le compte existe.
    if (account.suspended) throw forbidden('Ce compte est suspendu. Adressez-vous à l’administrateur du serveur.');
    if (!account.confirmed) throw forbidden(waitingMessage(config.registration));
    return c.json(await signIn(c, services, account.id));
  });

  // Sans session, se déconnecter réussit aussi : le résultat voulu est atteint.
  app.post('/auth/logout', async (c) => {
    const { secure } = c.get('visit');
    const token = readCookie(c, secure);
    if (token) await database.system((db) => db.run('delete from auth.sessions where token_hash = $1', [hashToken(token)]));
    clearCookie(c, secure);
    return c.json(ok);
  });

  app.post('/auth/forgot', async (c) => {
    const address = email(await readBody(c));
    await attempt(database, 'mail', c.get('visit').ip, address);
    await steady(STEADY_MS, async () => {
      if (!mailer.enabled) return;
      const token = await database.system(async (db) => {
        const account = await findAccount(db, address);
        return account?.confirmed && !account.suspended ? issueToken(db, 'reset', 1, account.id) : undefined;
      });
      if (token) background(mailer.send(resetMail(address, linkTo(c.get('visit').base, 'reset', token))));
    });
    return c.json(ok);
  });

  app.post('/auth/reset', async (c) => {
    const body = await readBody(c);
    const tried = await attempt(database, 'link', c.get('visit').ip);
    typedToken(body.token);
    const hash = await hashPassword(newPassword(body, 'password'));
    await database.system(async (db) => {
      const { userId } = await useToken(db, 'reset', body.token);
      await db.run('update auth.users set encrypted_password = $2 where id = $1', [userId, hash]);
      await db.run('delete from auth.tokens where user_id = $1', [userId]);
      // Qui choisit un nouveau mot de passe veut souvent chasser quelqu'un : toutes les sessions se ferment.
      await closeSessions(db, userId);
    });
    await tried.succeeded();
    return c.json(ok);
  });
}

/**
 * Une demande de compte. Adresse libre : le compte est créé, fermé. Déjà demandée : en mode `open`, un nouveau lien part, qui ouvrira
 * le compte avec le mot de passe de cette demande-ci ; en mode `approval`, la première demande reste, sinon un étranger changerait le
 * mot de passe d'une demande que l'administrateur s'apprête à valider. Compte ouvert : un e-mail le dit à son propriétaire, et à lui seul.
 */
async function register({ config, database, mailer, background }: Services, base: string, address: string, hash: string, wanted: Wanted): Promise<void> {
  const token = await database.system(async (db) => {
    await db.run(`select pg_advisory_xact_lock(hashtextextended('register:' || $1, 0))`, [address]);
    const account = await findAccount(db, address);
    if (account?.confirmed) return null;
    const userId = account?.id ?? await createAccount(db, address, hash, wanted);
    return config.registration === 'open' ? issueToken(db, 'confirm', 24, userId, { hash, wanted }) : undefined;
  });
  if (token) background(mailer.send(confirmMail(address, linkTo(base, 'confirm', token))));
  else if (token === null) background(mailer.send(existingAccountMail(address, base)));
}
