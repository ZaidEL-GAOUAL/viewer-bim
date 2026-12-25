// Les fichiers d'un projet : les lister, les ouvrir, les renommer, la corbeille. Leur envoi est dans uploads.ts.
// Un fichier n'existe pour les autres qu'à partir de sa première version complète.

import { FILE_EXTENSIONS, type DownloadLink, type FileVersion, type ProjectFile, type ProjectFileDetail, type ProjectRole } from '../../src/platform/contract.ts';
import { arrive, change, moduleOpen, needRole, projectFor } from './access.ts';
import type { Db } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { asMe, ok, readBody, type App, type Request, type Services } from './http.ts';
import { idOf, text, type Body } from './validate.ts';

/** Un lien de téléchargement ne dure pas : le droit est vérifié à chaque nouveau lien. */
const LINK_SECONDS = 10 * 60;

/** Le nom d'un fichier et son extension. En NFC : macOS envoie « é » en deux caractères, et ce serait un autre nom. */
export function fileName(body: Body): { name: string; extension: string } {
  const name = text(body, 'name', 'Nom du fichier', 200).normalize('NFC');
  if (/[/\\]/.test(name)) throw invalid('Nom du fichier : « / » et « \\ » ne sont pas admis.');
  const extension = /[^.]\.([A-Za-z0-9]+)$/.exec(name)?.[1]!.toLowerCase();
  if (!extension || !FILE_EXTENSIONS.includes(extension)) throw invalid('Ce type de fichier n’est pas accepté dans un projet.');
  return { name, extension };
}

export interface MyFile { id: string; projectId: string; name: string; role: ProjectRole; trashed: boolean }

/** Un fichier que la personne voit, dans un projet ouvert dont le module Fichiers l'est aussi. */
export async function fileFor(db: Db, id: string, need: ProjectRole): Promise<MyFile> {
  const file = await db.first<MyFile>(
    `select f.id, f.project_id as "projectId", f.name, private.project_role(f.project_id) as role, f.deleted_at is not null as trashed
     from public.files f join public.projects p on p.id = f.project_id and p.deleted_at is null
     where f.id = $1 and exists (select 1 from public.file_versions v where v.file_id = f.id and v.number is not null)`, [id]);
  if (!file) throw notFound();
  await moduleOpen(db, file.projectId, 'fichiers');
  needRole(file.role, need);
  return file;
}

/** Une version prête, avec son fichier. Un fichier de la corbeille ne s'ouvre plus et ne se modifie plus. */
export async function versionFor(db: Db, id: string, need: ProjectRole): Promise<MyFile & { versionId: string; number: number }> {
  const version = await db.first<{ fileId: string; number: number }>('select file_id as "fileId", number from public.file_versions where id = $1 and number is not null', [id]);
  if (!version) throw notFound();
  const file = await fileFor(db, version.fileId, need);
  if (file.trashed) throw conflict(`« ${file.name} » est à la corbeille : restaurez-le d’abord.`);
  return { ...file, versionId: id, number: version.number };
}

type VersionRow = Omit<FileVersion, 'changes'> & { fileId: string; changesSize: number | null; changesAt: string | null; changesBy: string | null };

async function readFiles(db: Db, projectId: string, where: { trash: boolean } | { fileId: string }): Promise<ProjectFileDetail[]> {
  const fileId = 'fileId' in where ? where.fileId : null, trash = 'trash' in where ? where.trash : null;
  const files = await db.rows<Pick<ProjectFile, 'id' | 'projectId' | 'name' | 'extension' | 'updatedAt' | 'deletedAt'>>(
    `select id, project_id as "projectId", name, extension, updated_at as "updatedAt", deleted_at as "deletedAt" from public.files
     where project_id = $1 and ($2::uuid is null or id = $2) and ($3::boolean is null or (deleted_at is not null) = $3) order by lower(name), id`, [projectId, fileId, trash]);
  const versions = Map.groupBy(await db.rows<VersionRow>(
    `select file_id as "fileId", id, number, size, sha256, created_by as "createdBy", created_at as "createdAt", changes_size as "changesSize", changes_at as "changesAt", changes_by as "changesBy"
     from private.project_versions($1, $2)`, [projectId, fileId]), (row) => row.fileId);
  return files.flatMap((file) => {
    const list: FileVersion[] = (versions.get(file.id) ?? []).map(({ fileId: _file, changesSize, changesAt, changesBy, ...version }) => ({
      ...version, changes: changesAt === null ? null : { size: changesSize!, updatedAt: changesAt, updatedBy: changesBy! },
    }));
    const latest = list.at(-1);
    return latest ? [{ ...file, latest, versions: list, bytes: list.reduce((sum, version) => sum + version.size, 0) }] : [];
  });
}

export async function readFile(db: Db, projectId: string, fileId: string): Promise<ProjectFileDetail> {
  const [file] = await readFiles(db, projectId, { fileId });
  if (!file) throw notFound();
  return file;
}

/** « Existe déjà » avec le nom en cause : l'index unique a le dernier mot, cette lecture donne la phrase. */
async function nameFree(db: Db, projectId: string, name: string, except: string): Promise<void> {
  if (await db.first('select 1 from public.files where project_id = $1 and lower(name) = lower($2) and deleted_at is null and id <> $3', [projectId, name, except])) {
    throw conflict(`Un fichier « ${name} » existe déjà dans ce projet : renommez l’un des deux.`);
  }
}

export function fileRoutes(app: App, services: Services): void {
  const { database, storage } = services;

  app.get('/projects/:id/files', async (c) => {
    const id = idOf(c.req.param('id'));
    const files = await asMe(c, services, async (db) => {
      await projectFor(db, id, 'guest');
      await moduleOpen(db, id, 'fichiers');
      await arrive(db, id);
      return readFiles(db, id, { trash: c.req.query('trash') === '1' });
    });
    return c.json(files.map((file): ProjectFile => ({ ...file, versions: file.versions.length })));
  });

  app.get('/files/:id', async (c) => c.json(await asMe(c, services, async (db) => {
    const file = await fileFor(db, idOf(c.req.param('id')), 'guest');
    return readFile(db, file.projectId, file.id);
  })));

  app.patch('/files/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const { name, extension } = fileName(await readBody(c));
    return c.json(await asMe(c, services, async (db) => {
      const file = await fileFor(db, id, 'editor');
      if (file.trashed) throw conflict(`« ${file.name} » est à la corbeille : restaurez-le d’abord.`);
      // L'extension dit au logiciel comment lire le fichier : la changer le rendrait illisible.
      if (!file.name.toLowerCase().endsWith(`.${extension}`)) throw invalid(`Le nom doit garder son extension « .${file.name.split('.').at(-1)} ».`);
      await nameFree(db, file.projectId, name, id);
      await change(db, 'update public.files set name = $2 where id = $1', [id, name]);
      return readFile(db, file.projectId, id);
    }));
  });

  app.delete('/files/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    await asMe(c, services, async (db) => {
      await fileFor(db, id, 'editor');
      // Déjà à la corbeille : sa date ne recule pas.
      await change(db, 'update public.files set deleted_at = now() where id = $1 and deleted_at is null', [id]);
    });
    return c.json(ok);
  });

  app.post('/files/:id/restore', async (c) => {
    const id = idOf(c.req.param('id'));
    return c.json(await asMe(c, services, async (db) => {
      const file = await fileFor(db, id, 'editor');
      if (file.trashed) {
        await nameFree(db, file.projectId, file.name, id);
        await change(db, 'update public.files set deleted_at = null where id = $1', [id]);
      }
      return readFile(db, file.projectId, id);
    }));
  });

  // La place est rendue tout de suite ; le ménage efface ensuite le contenu du stockage.
  app.delete('/files/:id/forever', async (c) => {
    const id = idOf(c.req.param('id'));
    await asMe(c, services, async (db) => {
      const file = await fileFor(db, id, 'admin');
      if (!file.trashed) throw conflict(`« ${file.name} » n’est pas à la corbeille : mettez-le d’abord à la corbeille.`);
      await change(db, 'delete from public.files where id = $1', [id]);
    });
    return c.json(ok);
  });

  app.post('/versions/:id/link', async (c) => {
    const id = idOf(c.req.param('id'));
    const found = await asMe(c, services, async (db) => {
      const version = await versionFor(db, id, 'guest');
      await arrive(db, version.projectId);
      const object = await db.first<{ key: string; size: number; sha256: string | null; companyId: string }>(
        `select o.key, o.size, v.sha256, p.organisation_id as "companyId" from public.file_versions v
         join public.stored_objects o on o.id = v.object_id join public.projects p on p.id = v.project_id where v.id = $1`, [id]);
      return { ...version, ...object! };
    });
    const link = await linkOf(c, found.key, found.name, found.size, found.sha256);
    // Écrit par le serveur : la base ne voit pas qui ouvre un fichier.
    await database.system((db) => db.run(`select private.log_activity($1, 'file.open', $2, jsonb_build_object('version', $3::integer), $4)`, [found.companyId, found.name, found.number, found.projectId]), c.get('session').userId);
    return c.json(link);
  });

  app.post('/versions/:id/changes/link', async (c) => {
    const id = idOf(c.req.param('id'));
    const found = await asMe(c, services, async (db) => {
      const { name } = await versionFor(db, id, 'guest');
      const object = await db.first<{ key: string; size: number }>(
        'select o.key, o.size from public.file_changes c join public.stored_objects o on o.id = c.object_id where c.version_id = $1 and c.saved_at is not null', [id]);
      if (!object) throw notFound();
      return { name, ...object };
    });
    return c.json(await linkOf(c, found.key, `${found.name.replace(/\.[^.]+$/, '')} - modifications.json`, found.size, null));
  });

  async function linkOf(c: Request, key: string, name: string, size: number, sha256: string | null): Promise<DownloadLink> {
    const expiresAt = new Date(Date.now() + LINK_SECONDS * 1000).toISOString();
    return { url: await storage.downloadLink(key, name, c.get('visit').base, LINK_SECONDS), name, size, sha256, expiresAt };
  }
}
