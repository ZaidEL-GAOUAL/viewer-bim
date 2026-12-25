// Assembler le serveur et le démarrer : la base prête, les migrations passées, puis seulement l'écoute.

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { activityRoutes } from './activity.ts';
import { aiRoutes } from './ai.ts';
import { authRoutes } from './auth.ts';
import { chantierRoutes } from './chantier.ts';
import { companyRoutes } from './companies.ts';
import type { Config } from './config.ts';
import { openDatabase, type Database } from './db.ts';
import { fileRoutes } from './files.ts';
import { installHttp, requireSession, type App, type Env, type Services } from './http.ts';
import { instanceRoutes, publicInstanceRoutes } from './instance.ts';
import { invitationRoutes, publicInvitationRoutes } from './invitations.ts';
import type { Log } from './log.ts';
import { openMailer, type Mailer } from './mail.ts';
import { meRoutes } from './me.ts';
import { migrate, waitForDatabase } from './migrate.ts';
import { photoRoutes } from './photos.ts';
import { profileRoutes } from './profiles.ts';
import { projectRoutes } from './projects.ts';
import { noStorage, openStorage } from './storage.ts';
import { startSweeper } from './sweeper.ts';
import { teamRoutes } from './teams.ts';
import { issueToken, linkTo } from './tokens.ts';
import { uploadRoutes } from './uploads.ts';
import { usageRoutes } from './usage.ts';

export function createApp(services: Services): App {
  const app: App = new Hono<Env>();
  installHttp(app, services);

  // Les seules routes ouvertes sans session. Tout ce qui n'est pas ici en demande une.
  const open: App = new Hono<Env>();
  publicInstanceRoutes(open, services);
  authRoutes(open, services);
  publicInvitationRoutes(open, services);
  app.route('/api', open);

  const signedIn: App = new Hono<Env>();
  signedIn.use(requireSession(services));
  for (const routes of [meRoutes, companyRoutes, invitationRoutes, profileRoutes, teamRoutes, activityRoutes, projectRoutes, fileRoutes, uploadRoutes, usageRoutes, aiRoutes, photoRoutes, chantierRoutes, instanceRoutes]) routes(signedIn, services);
  app.route('/api', signedIn);
  return app;
}

/**
 * Sans administrateur, un lien à usage unique est écrit dans le journal, à chaque démarrage : seul qui peut lire le journal du serveur
 * peut en devenir l'administrateur, pas le premier passant.
 */
async function announceSetup(database: Database, config: Config, log: Log): Promise<void> {
  const token = await database.system(async (db) => {
    if (await db.first('select 1 from auth.users where instance_admin')) return undefined;
    return issueToken(db, 'setup', 24 * 30);
  });
  if (!token) return;
  log('warn', 'setup', {
    message: `Ce serveur n’a pas encore d’administrateur. Ouvrez ce lien pour créer le compte${config.publicUrl ? '' : ' (remplacez localhost par l’adresse de ce serveur)'}. Il sert une fois ; un redémarrage en donne un autre.`,
    link: linkTo(config.publicUrl ?? config.localUrl ?? 'http://localhost', 'setup', token),
  });
}

export interface Running { port: number; close(): Promise<void> }

export async function startServer(config: Config, log: Log, mailer: Mailer = openMailer(config, log)): Promise<Running> {
  await waitForDatabase(config.ownerUrl, log);
  await migrate(config, log);
  const database = openDatabase(config, log);
  const storage = config.storage ? openStorage(config.storage, log) : noStorage();
  const pending = new Set<Promise<unknown>>();
  const app = createApp({
    config, database, log, mailer, storage,
    background: (work) => {
      const tracked = work.catch((error: unknown) => log('error', 'background.failed', { message: String(error) })).finally(() => pending.delete(tracked));
      pending.add(tracked);
    },
  });
  await announceSetup(database, config, log);
  const stopSweeper = startSweeper(database, storage, log);
  const server = await new Promise<Server>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, () => resolve(started as Server)) as Server;
    started.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  log('info', 'listening', { port, registration: config.registration, email: mailer.enabled, storage: config.storage !== null, ai: config.ai !== null });

  return {
    port,
    // Finir les requêtes en cours, dix secondes au plus, puis les e-mails et le ménage, et seulement après fermer la base.
    close: async () => {
      const closed = new Promise<void>((resolve) => { server.close(() => resolve()); });
      server.closeIdleConnections();
      const force = setTimeout(() => server.closeAllConnections(), 10_000);
      await closed;
      clearTimeout(force);
      await Promise.all([...pending]);
      await stopSweeper();
      await database.close();
    },
  };
}
