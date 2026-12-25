// Sauvegarder et restaurer l'installation entière : la base et tous les fichiers, dans un dossier.
//
//   node src/main.ts sauvegarde
//   node src/main.ts restaurer <dossier> [--remplacer] [--incomplete]
//
// Une sauvegarde s'écrit dans `<date>.incomplet` et ne prend son nom qu'une fois tout vérifié : ce qui porte une date est entier. La base
// et la liste des fichiers viennent du même instant (un même `snapshot`), et rien n'est effacé du stockage pendant ce temps.
//
// Une restauration vérifie la sauvegarde, remet les fichiers dans le stockage, puis remplace la base en une seule transaction. Un échec
// avant la fin de cette transaction laisse l'installation comme elle était.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { bytes, count } from '../../src/platform/format.ts';
import type { Config } from './config.ts';
import { connection } from './db.ts';
import type { Log } from './log.ts';
import { migrate, migrations, waitForDatabase } from './migrate.ts';
import { noStorage, openStorage, PART_BYTES, partsOf, type Storage } from './storage.ts';
import { STORAGE_LOCK } from './sweeper.ts';

/** Écrit une ligne pour la personne qui a lancé la commande. */
export type Say = (line: string) => void;
/** Un arrêt expliqué : la commande l'écrit telle quelle et finit en erreur. */
export class CommandError extends Error {}

const DUMP = 'base.dump', FILES = 'fichiers', MANIFEST = 'sauvegarde.json', PARTIAL = '.incomplet';
const FORMAT = 1;
/** Les schémas qui nous appartiennent en entier. `public` peut contenir une extension installée par l'hébergeur de la base. */
const OWN_SCHEMAS = ['auth', 'storage', 'private', 'serveur'];
const ROLES = ['anon', 'authenticated', 'supabase_auth_admin'];
const PARALLEL = 4;

interface Stored { key: string; size: number; sha256: string }
interface Manifest {
  format: number;
  date: string;
  migrations: string[];
  dump: { size: number; sha256: string };
  files: Stored[];
  /** Connus de la base, mais déjà absents du stockage au moment de la sauvegarde. */
  missing: string[];
}

const files = (n: number) => `${count(n)} fichier${n > 1 ? 's' : ''}`;
const total = (list: readonly { size: number }[]) => list.reduce((sum, { size }) => sum + size, 0);

/** Une clé devient un chemin sur le disque : seulement ce que le serveur écrit lui-même, jamais « .. ». */
function pathOf(folder: string, key: string): string {
  const parts = key.split('/');
  if (parts.some((part) => !/^[\w-][\w.-]*$/.test(part))) throw new CommandError(`Nom de fichier inattendu dans la sauvegarde : « ${key} ».`);
  return join(folder, FILES, ...parts);
}

/** Une connexion pour toute la durée de la commande : elle garde le verrou du contenu, et n'a pas de limite de temps. */
async function connect(config: Config): Promise<pg.Client> {
  const client = new pg.Client({ ...connection(config.ownerUrl), options: '-c timezone=UTC -c client_min_messages=warning', keepAlive: true });
  await client.connect();
  return client;
}

async function lockStorage(client: pg.Client): Promise<void> {
  // Un effacement en cours finit en quelques secondes : on l'attend un peu. Une autre sauvegarde, non.
  for (let tries = 0; tries < 60; tries++) {
    if ((await client.query<{ yes: boolean }>(`select pg_try_advisory_lock(${STORAGE_LOCK}) as yes`)).rows[0]!.yes) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new CommandError('Une autre sauvegarde ou restauration est en cours. Attendez qu’elle finisse.');
}

interface Child { stdin: Writable; stdout: Readable }

/**
 * Lance un outil de PostgreSQL ; `use` lui donne à lire ou lit ce qu'il écrit. Le mot de passe passe par l'environnement : la liste des
 * programmes de la machine ne le montre pas.
 */
async function tool(config: Config, name: string, args: readonly string[], use: (child: Child) => Promise<unknown>): Promise<void> {
  const url = new URL(config.ownerUrl), password = decodeURIComponent(url.password);
  url.password = '';
  url.searchParams.delete('uselibpqcompat');
  const child = spawn(name, [...args, ...(name === 'pg_restore' ? [] : ['--dbname', url.href])], { env: { ...process.env, PGPASSWORD: password, PGOPTIONS: '-c client_min_messages=warning' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let complaint = '';
  child.stderr.on('data', (chunk: Buffer) => { complaint = (complaint + chunk.toString()).slice(-2000); });
  // Un programme mort ferme ses tuyaux : la cause est son message, pas « EPIPE ».
  child.stdin.on('error', () => {});
  const ended = new Promise<{ own: boolean; error?: Error }>((resolve) => {
    child.once('error', (error: NodeJS.ErrnoException) => resolve({ own: true, error: new CommandError(error.code === 'ENOENT' ? `${name} est introuvable : lancez cette commande dans l’image du serveur (docker compose run --rm api …).` : `${name} : ${error.message}`) }));
    child.once('close', (code) => resolve(code === 0 ? { own: true } : { own: code !== null && complaint !== '', error: new CommandError(`${name} a échoué : ${complaint.trim() || `code ${code}`}`) }));
  });
  const used = use({ stdin: child.stdin, stdout: child.stdout }).then(() => undefined, (error: unknown) => {
    child.kill();
    return error;
  });
  const [{ own, error }, ours] = await Promise.all([ended, used]);
  // Arrêté de lui-même, il dit pourquoi ; arrêté par nous, la raison est la nôtre.
  const reason = own ? error ?? ours : ours ?? error;
  if (reason !== undefined) throw reason;
}

async function inParallel<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < items.length && !failed) {
      try { await work(items[next++]!); } catch (error) { failed = true; throw error; }
    }
  }));
}

/** Dit où en est un long travail, toutes les dix secondes au plus. */
function progress(say: Say, label: string, sizes: readonly { size: number }[]): (size: number) => void {
  const all = total(sizes);
  let done = 0, n = 0, last = Date.now();
  return (size) => {
    done += size;
    n++;
    if (Date.now() - last < 10_000) return;
    last = Date.now();
    say(`${label} : ${count(n)} sur ${count(sizes.length)}, ${bytes(done)} sur ${bytes(all)}`);
  };
}

/** Compte et résume ce qui passe. */
function meter(): { through: Transform; result(): { size: number; sha256: string } } {
  const hash = createHash('sha256');
  let size = 0;
  return {
    through: new Transform({ transform: (chunk: Buffer, _encoding, done) => { hash.update(chunk); size += chunk.length; done(null, chunk); } }),
    result: () => ({ size, sha256: hash.digest('hex') }),
  };
}

// ------------------------------------------------------------------ sauvegarde

/** Rend le dossier écrit. */
export async function backUp(config: Config, say: Say, log: Log): Promise<string> {
  const storage = config.storage ? openStorage(config.storage, log) : noStorage();
  const folder = await newFolder(config.backupFolder, say), work = `${folder}${PARTIAL}`;
  let keep = false;
  try {
    await waitForDatabase(config.ownerUrl, log);
    const client = await connect(config);
    try {
      await lockStorage(client);
      say(`Sauvegarde vers ${folder}`);
      await client.query('begin isolation level repeatable read, read only');
      const snapshot = (await client.query<{ id: string }>('select pg_export_snapshot() as id')).rows[0]!.id;
      const applied = (await client.query<{ name: string }>('select name from serveur.migrations order by name')).rows.map((row) => row.name);
      const list = (await client.query<{ key: string; size: number; project: string; name: string | null }>(
        `select o.key, o.size, p.name as project, f.name from public.stored_objects o join public.projects p on p.id = o.project_id
         left join public.file_versions v on v.object_id = o.id left join public.file_changes c on c.object_id = o.id left join public.file_versions cv on cv.id = c.version_id
         left join public.files f on f.id = coalesce(v.file_id, cv.file_id) where o.expires_at is null order by o.key`)).rows;
      const dump = meter();
      await tool(config, 'pg_dump', ['--format=custom', '--no-owner', `--snapshot=${snapshot}`, ...['public', ...OWN_SCHEMAS].map((schema) => `--schema=${schema}`)],
        ({ stdout }) => pipeline(stdout, dump.through, createWriteStream(join(work, DUMP), { mode: 0o600 })));
      await client.query('commit');
      const base = dump.result();
      say(`Base : ${bytes(base.size)}`);

      const saved: Stored[] = [], missing: typeof list = [];
      const step = progress(say, 'Fichiers', list);
      await inParallel(list, async (object) => {
        const found = await fetchObject(storage, object, pathOf(work, object.key));
        if (found) saved.push({ key: object.key, ...found });
        else missing.push(object);
        step(object.size);
      });
      say(`Fichiers : ${count(saved.length)}, ${bytes(total(saved))}`);
      const manifest: Manifest = { format: FORMAT, date: new Date().toISOString(), migrations: applied, dump: base, files: saved, missing: missing.map(({ key }) => key) };
      const file = await open(join(work, MANIFEST), 'w', 0o600);
      await file.writeFile(JSON.stringify(manifest));
      await file.sync();
      await file.close();
      if (missing.length > 0) {
        keep = true;
        for (const { project, name } of missing.slice(0, 20)) say(`  absent du stockage : ${name ?? 'une image du suivi de chantier'} (projet « ${project} »)`);
        throw new CommandError(`${files(missing.length)} de la base ${missing.length > 1 ? 'n’existent' : 'n’existe'} plus dans le stockage : cette sauvegarde n’est pas entière. Le reste est gardé dans ${work} ; « restaurer ${basename(work)} --incomplete » saurait le reprendre.`);
      }
    } finally {
      // Fermer la connexion rend aussi le verrou.
      await client.end();
    }
    await rename(work, folder);
    keep = true;
    say(`Sauvegarde terminée : ${folder}`);
    return folder;
  } catch (error) {
    // Un disque plein ne se vide pas tout seul : ce qui a été écrit pour rien repart.
    if (!keep) await rm(work, { recursive: true, force: true });
    throw error;
  }
}

/** Le dossier du jour et de l'heure (UTC), pas encore pris. Crée son double « incomplet ». */
async function newFolder(root: string, say: Say): Promise<string> {
  const now = new Date().toISOString(), name = `${now.slice(0, 10)}-${now.slice(11, 13)}${now.slice(14, 16)}`;
  try {
    const present = await readdir(root);
    for (const old of present.filter((entry) => entry.endsWith(PARTIAL))) say(`À savoir : ${join(root, old)} est une sauvegarde interrompue ou en cours. Si aucune n’est en cours, ce dossier peut être effacé.`);
    for (let index = 1; ; index++) {
      const candidate = index === 1 ? name : `${name}-${index}`;
      if (present.includes(candidate) || present.includes(candidate + PARTIAL)) continue;
      await mkdir(join(root, candidate + PARTIAL), { mode: 0o700 });
      return join(root, candidate);
    }
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw new CommandError(`Le dossier ${root} n’existe pas. Dans compose.yaml, c’est « sauvegardes » à côté de lui (BACKUP_DIR).`);
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new CommandError(`Le serveur ne peut pas écrire dans ${root} : il y écrit avec l’utilisateur 1000. Sur la machine : sudo chown 1000 sauvegardes`);
    throw new CommandError(`Le dossier ${root} est inutilisable : ${message}`);
  }
}

/** Écrit un objet sur le disque. Null s'il n'existe pas ; une taille différente, ou une panne qui dure, arrête la sauvegarde. */
async function fetchObject(storage: Storage, { key, size }: { key: string; size: number }, path: string): Promise<{ size: number; sha256: string } | null> {
  await mkdir(dirname(path), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      const content = await storage.get(key);
      if (!content) return null;
      const read = meter();
      await pipeline(content, read.through, createWriteStream(path, { mode: 0o600 }));
      const result = read.result();
      if (result.size !== size) throw new CommandError(`${key} : ${count(result.size)} octets reçus du stockage au lieu de ${count(size)}.`);
      return result;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (attempt >= 3 || code === 'ENOSPC' || code === 'EACCES') throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

// ------------------------------------------------------------------ restauration

export interface RestoreOptions { replace: boolean; incomplete: boolean }

export async function restore(config: Config, name: string | undefined, { replace, incomplete }: RestoreOptions, say: Say, log: Log): Promise<void> {
  const { folder, manifest } = await readBackup(config.backupFolder, name, incomplete);
  await waitForDatabase(config.ownerUrl, log);
  const client = await connect(config);
  try {
    await lockStorage(client);
    const there = await describe(client);
    say(`Sauvegarde du ${manifest.date.slice(0, 16).replace('T', ' à ')} (UTC) : base de ${bytes(manifest.dump.size)}, ${files(manifest.files.length)} (${bytes(total(manifest.files))}).`);
    if (there.accounts > 0) {
      say(`Sur ce serveur : ${count(there.accounts)} compte${there.accounts > 1 ? 's' : ''}, ${count(there.companies)} entreprise${there.companies > 1 ? 's' : ''}, ${count(there.projects)} projet${there.projects > 1 ? 's' : ''}, ${files(there.files)}.`);
      if (!replace) throw new CommandError(`Restaurer effacerait tout cela pour le remplacer par la sauvegarde. Rien n’a été changé. Pour le faire vraiment : restaurer ${basename(folder)} --remplacer`);
      say('Tout ce qui est sur ce serveur va être remplacé par la sauvegarde.');
    }

    const added: string[] = [];
    const storage = config.storage ? openStorage(config.storage, log) : noStorage();
    try {
      const step = progress(say, 'Fichiers remis', manifest.files);
      await inParallel(manifest.files, async (file) => {
        // Une clé ne sert qu'une fois : présente avec la même taille, c'est le même contenu.
        if (await storage.sizeOf(file.key) !== file.size) {
          added.push(file.key);
          await sendObject(storage, file, pathOf(folder, file.key));
        }
        step(file.size);
      });
      say(`Fichiers : ${count(added.length)} remis, ${count(manifest.files.length - added.length)} déjà là.`);
      await replaceDatabase(config, client, join(folder, DUMP));
    } catch (error) {
      say('Échec : la base n’a pas été changée. Retrait des fichiers qui venaient d’être remis…');
      for (const key of added) await storage.remove(key, true).catch(() => {});
      throw error;
    }

    // La base est celle de la sauvegarde. Le code d'aujourd'hui peut être plus récent qu'elle.
    try {
      await migrate(config, log);
    } catch (error) {
      say('La base et les fichiers sont restaurés, mais la mise à niveau de la base a échoué : le serveur la reprendra à son prochain démarrage.');
      throw error;
    }
    if (manifest.missing.length > 0) say(`${files(manifest.missing.length)} de la base manquai${manifest.missing.length > 1 ? 'en' : ''}t déjà à la sauvegarde : ils apparaîtront dans leurs projets, mais ne s’ouvriront pas.`);
    say('Restauration terminée. Chacun doit se reconnecter.');
  } finally {
    await client.end();
  }
}

/** La sauvegarde demandée, vérifiée : entière, lisible par ce code, et sans fichier abîmé ou absent. */
async function readBackup(root: string, name: string | undefined, incomplete: boolean): Promise<{ folder: string; manifest: Manifest }> {
  const known = (await readdir(root).catch(() => [] as string[])).filter((entry) => /^\d{4}-\d\d-\d\d-/.test(entry)).sort();
  const choose = known.length ? `Sauvegardes présentes : ${known.join(', ')}` : `Aucune sauvegarde dans ${root}.`;
  if (!name) throw new CommandError(`Dites laquelle : restaurer <dossier>. ${choose}`);
  // « sauvegardes/2026-12-25-0230/ », complété par le terminal, désigne le même dossier.
  const folder = join(root, basename(name));
  const text = await readFile(join(folder, MANIFEST), 'utf8').catch(() => undefined);
  if (text === undefined) throw new CommandError(`« ${basename(name)} » n’est pas une sauvegarde, ou elle a été interrompue avant la fin. ${choose}`);
  let manifest: Manifest;
  try { manifest = JSON.parse(text) as Manifest; } catch { throw new CommandError(`${MANIFEST} est illisible : ce dossier est abîmé.`); }
  if (manifest.format !== FORMAT) throw new CommandError('Cette sauvegarde vient d’une version plus récente du serveur : mettez d’abord celui-ci à jour.');
  const later = manifest.migrations.find((migration) => !migrations().some((file) => file.name === migration));
  if (later) throw new CommandError(`Cette sauvegarde vient d’une version plus récente du serveur (${later}) : mettez d’abord celui-ci à jour.`);
  if (manifest.missing.length > 0 && !incomplete) throw new CommandError(`Cette sauvegarde n’est pas entière : ${files(manifest.missing.length)} manquai${manifest.missing.length > 1 ? 'en' : ''}t au stockage. Pour restaurer le reste : restaurer ${basename(folder)} --incomplete`);

  const dump = await meterFile(join(folder, DUMP)).catch(() => undefined);
  if (dump?.size !== manifest.dump.size || dump.sha256 !== manifest.dump.sha256) throw new CommandError(`${DUMP} est absent ou abîmé : cette sauvegarde ne peut pas être restaurée.`);
  for (const file of manifest.files) {
    const size = (await stat(pathOf(folder, file.key)).catch(() => undefined))?.size;
    if (size !== file.size) throw new CommandError(`${FILES}/${file.key} est ${size === undefined ? 'absent' : 'abîmé'} : la copie de cette sauvegarde n’est pas entière.`);
  }
  return { folder, manifest };
}

async function meterFile(path: string): Promise<{ size: number; sha256: string }> {
  const read = meter();
  read.through.resume();
  await pipeline(createReadStream(path), read.through);
  return read.result();
}

/** Ce qui est déjà sur le serveur. Une base qui sert à autre chose est refusée, quoi qu'on demande. */
async function describe(client: pg.Client): Promise<{ accounts: number; companies: number; projects: number; files: number }> {
  const has = async (table: string) => (await client.query<{ yes: boolean }>('select to_regclass($1) is not null as yes', [table])).rows[0]!.yes;
  if (!await has('serveur.migrations')) {
    const { rows } = await client.query<{ name: string }>(
      `select n.nspname || '.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = any ($1) and c.relkind in ('r', 'p', 'v', 'm') and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e') limit 3`, [['public', ...OWN_SCHEMAS]]);
    if (rows.length > 0) throw new CommandError(`Cette base sert déjà à autre chose (${rows.map((row) => row.name).join(', ')}) : donnez une base vide à Viewer BIM.`);
  }
  if (!await has('public.organisations') || !await has('auth.users')) return { accounts: 0, companies: 0, projects: 0, files: 0 };
  const counts = (await client.query<{ accounts: number; companies: number; projects: number }>(
    `select (select count(*) from auth.users) as accounts, (select count(*) from public.organisations where kind = 'company') as companies, (select count(*) from public.projects where deleted_at is null) as projects`)).rows[0]!;
  // Une installation d'avant les fichiers n'a pas encore ces tables.
  const stored = await has('public.stored_objects') ? (await client.query<{ n: number }>('select count(*) as n from public.stored_objects where expires_at is null')).rows[0]!.n : 0;
  return { ...counts, files: stored };
}

/** Remet un fichier dans le stockage, par parties s'il est gros. L'empreinte est vérifiée avant que l'objet existe. */
async function sendObject(storage: Storage, { key, size, sha256 }: Stored, path: string): Promise<void> {
  const damaged = () => new CommandError(`${FILES}/${key} est abîmé : son contenu n’est plus celui de la sauvegarde.`);
  if (size <= PART_BYTES) {
    const content = new Uint8Array(await readFile(path));
    if (createHash('sha256').update(content).digest('hex') !== sha256) throw damaged();
    return storage.put(key, content);
  }
  const hash = createHash('sha256'), file = await open(path);
  try {
    const upload = await storage.start(key);
    for (const [index, part] of partsOf(size).entries()) {
      const content = new Uint8Array(part.size);
      for (let read = 0; read < part.size;) {
        const { bytesRead } = await file.read(content, read, part.size - read, part.start + read);
        if (bytesRead === 0) throw damaged();
        read += bytesRead;
      }
      hash.update(content);
      await storage.putPart(key, upload, index + 1, content);
    }
    if (hash.digest('hex') !== sha256) throw damaged();
    if (!await storage.finish(key, upload, size)) throw new CommandError(`${key} : le stockage n’a pas gardé le fichier entier.`);
  } finally {
    await file.close();
  }
}

/**
 * Remplace la base en une transaction : ce qui était là disparaît et ce qui est dans la sauvegarde apparaît d'un coup, ou rien ne change.
 * `commit` n'est écrit qu'une fois tout le script passé : si cette commande est tuée en route, psql voit la fin sans lui et annule.
 */
async function replaceDatabase(config: Config, client: pg.Client, dump: string): Promise<void> {
  // Les rôles appartiennent au serveur PostgreSQL entier : ils ne sont pas dans la sauvegarde.
  for (const role of ROLES) {
    if ((await client.query('select 1 from pg_roles where rolname = $1', [role])).rows.length === 0) await client.query(`create role ${role} nologin noinherit`);
  }
  // « public » existe toujours et reste en place : la sauvegarde ne le recrée pas.
  let contents = '';
  await tool(config, 'pg_restore', ['--list', dump], async ({ stdout }) => { for await (const chunk of stdout) contents += String(chunk); });
  contents = contents.split('\n').filter((line) => !/ SCHEMA - public /.test(line)).join('\n');
  const folder = await mkdtemp(join(tmpdir(), 'restauration-')), chosen = join(folder, 'liste');
  try {
    await writeFile(chosen, contents);
    await tool(config, 'psql', ['--no-psqlrc', '--quiet', '--set=ON_ERROR_STOP=1', '--output=/dev/null'], async ({ stdin }) => {
      stdin.write(`begin;\nset local lock_timeout = '60s';\n${EMPTY}\n`);
      await tool(config, 'pg_restore', ['--file=-', '--no-owner', `--use-list=${chosen}`, dump], ({ stdout }) => pipeline(stdout, stdin, { end: false }));
      stdin.end(`\n${SETTLE}\ncommit;\n`);
    });
  } finally {
    await rm(folder, { recursive: true });
  }
}

const EMPTY = `
-- Le contenu d'avant : un envoi fini pendant la remise des fichiers y est aussi. Une base neuve, ou d'avant les fichiers, n'a pas ces tables.
create temp table ancien (key text, unfinished boolean) on commit drop;
do $$
begin
  if to_regclass('public.stored_objects') is not null then
    lock table public.stored_objects in access exclusive mode;
    insert into ancien select key, expires_at is not null from public.stored_objects union select key, unfinished from serveur.storage_deletions;
  end if;
end
$$;
drop schema if exists ${OWN_SCHEMAS.join(', ')} cascade;
do $$
declare r record;
begin
  -- Seulement ce qui est à nous dans « public » : une extension de l'hébergeur y reste, avec les droits du schéma.
  for r in
    select 'drop table if exists ' || c.oid::regclass || ' cascade' as sql from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop execute r.sql; end loop;
  for r in
    select 'drop routine if exists ' || p.oid::regprocedure || ' cascade' as sql from pg_proc p
    where p.pronamespace = 'public'::regnamespace and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop execute r.sql; end loop;
end
$$;`;

/** Dans la même transaction : la base restaurée n'est jamais visible sans cela. */
const SETTLE = `
-- Une session fermée ou une invitation retirée depuis ne doivent pas revenir : chacun se reconnecte, et les invitations sont à refaire.
-- Les mots de passe, les accès et les suspensions, eux, sont ceux du jour de la sauvegarde : le guide le dit.
delete from auth.sessions;
delete from auth.tokens;
delete from public.invitations;
-- Les envois qui n'étaient pas finis n'ont plus leurs parties.
delete from public.stored_objects where expires_at is not null;
-- Le contenu d'avant que cette base ne connaît pas : le ménage l'effacera.
insert into serveur.storage_deletions (key, unfinished) select key, unfinished from pg_temp.ancien a
where not exists (select 1 from public.stored_objects o where o.key = a.key) on conflict (key) do nothing;`;
