// Enregistrer un fichier, ou les modifications d'une version. Le navigateur dépose le contenu dans le stockage ; ici on vérifie le droit,
// on réserve la place, on signe les liens, puis on vérifie ce qui est arrivé avant de le montrer aux autres.
//
//   début  : la place est réservée et la ligne écrite (transaction), puis l'envoi est ouvert dans le stockage ;
//   fin    : le stockage assemble et donne la taille, puis la version reçoit son numéro (transaction).
//
// Jamais d'appel au stockage pendant une transaction : un stockage lent bloquerait les autres envois de l'entreprise. Ce qu'une panne
// laisse en route a une échéance, et le ménage (sweeper.ts) le reprend.

import type { UploadTicket } from '../../src/platform/contract.ts';
import { moduleOpen, projectFor } from './access.ts';
import type { Db } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { fileFor, fileName, readFile, versionFor } from './files.ts';
import { asMe, ok, readBody, type App, type Request, type Services } from './http.ts';
import { checkSpace, notingLimit } from './space.ts';
import { given, idOf, type Body } from './validate.ts';

/** Le temps laissé à un envoi. Les liens durent autant : 2 Gio demandent des heures sur une liaison lente. */
const UPLOAD_HOURS = 24;

function sizeOf(body: Body): number {
  const { size } = body;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw invalid('Taille : un nombre d’octets est attendu.');
  if (size === 0) throw invalid('Ce fichier est vide.');
  return size;
}

function sha256Of(body: Body): string | null {
  if (body.sha256 === undefined || body.sha256 === null) return null;
  if (typeof body.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(body.sha256)) throw invalid('Empreinte SHA-256 : 64 caractères hexadécimaux attendus.');
  return body.sha256;
}

/** Ce que la personne avait sous les yeux : la date des modifications enregistrées, ou null s'il n'y en avait pas. */
function basedOnOf(body: Body): string | null {
  if (!given(body, 'basedOn')) throw invalid('basedOn : la date des modifications lues à l’ouverture, ou null, est attendue.');
  if (body.basedOn === null) return null;
  if (typeof body.basedOn !== 'string' || Number.isNaN(Date.parse(body.basedOn))) throw invalid('basedOn : une date ISO 8601, ou null, est attendue.');
  return new Date(body.basedOn).toISOString();
}

const incomplete = () => invalid('L’envoi est incomplet : ce qui est arrivé n’a pas la taille annoncée. Recommencez l’enregistrement.');
const savedSince = () => conflict('Quelqu’un a enregistré des modifications depuis que vous avez ouvert cette version. Rouvrez-la pour les voir, puis reprenez les vôtres.');

interface Pending { objectId: string; key: string; size: number; uploadId: string | null }

/** Une place réservée jusqu'à l'échéance ; `finishObject` ou le ménage la suivent. */
const reserveObject = (db: Db, projectId: string, kind: 'version' | 'changes', id: string, key: string, size: number) => db.run(
  `insert into public.stored_objects (id, project_id, kind, key, size, expires_at) values ($1, $2, $3, $4, $5, now() + $6 * interval '1 hour')`, [id, projectId, kind, key, size, UPLOAD_HOURS]);
/** L'objet est là : il n'a plus d'échéance. Zéro ligne : la réservation a disparu entre-temps. */
const finishObject = async (db: Db, id: string) => {
  if (await db.run('update public.stored_objects set expires_at = null, upload_id = null where id = $1 and expires_at is not null', [id]) === 0) throw notFound();
};
const dropObject = (db: Db, id: string) => db.run('delete from public.stored_objects where id = $1 and expires_at is not null', [id]);

export function uploadRoutes(app: App, services: Services): void {
  const { config, storage } = services;

  /** Ouvre l'envoi dans le stockage et signe ses liens. Si le stockage ne répond pas, la place est rendue tout de suite. */
  async function ticket(c: Request, { objectId, key, size }: Omit<Pending, 'uploadId'>, versionId: string, fileId: string): Promise<UploadTicket> {
    try {
      const uploadId = await storage.start(key);
      await asMe(c, services, (db) => db.run('update public.stored_objects set upload_id = $2 where id = $1', [objectId, uploadId]));
      const parts = await storage.partLinks(key, uploadId, size, c.get('visit').base, UPLOAD_HOURS * 3600);
      return { versionId, fileId, parts, expiresAt: new Date(Date.now() + UPLOAD_HOURS * 3_600_000).toISOString() };
    } catch (error) {
      await asMe(c, services, (db) => dropObject(db, objectId));
      throw error;
    }
  }

  app.post('/projects/:id/uploads', async (c) => {
    const projectId = idOf(c.req.param('id'));
    const body = await readBody(c);
    const { name, extension } = fileName(body), size = sizeOf(body), sha256 = sha256Of(body);
    const versionId = globalThis.crypto.randomUUID(), objectId = globalThis.crypto.randomUUID();
    const { key, fileId } = await notingLimit(services, c.get('session').userId, () => asMe(c, services, async (db) => {
      await projectFor(db, projectId, 'editor');
      await moduleOpen(db, projectId, 'fichiers');
      const companyId = await checkSpace(db, config, projectId, size);
      // Sous le verrou de `checkSpace` : deux premiers envois du même nom trouvent le même fichier.
      let file = await db.first<{ id: string }>('select id from public.files where project_id = $1 and lower(name) = lower($2) and deleted_at is null', [projectId, name]);
      if (!file) {
        file = { id: globalThis.crypto.randomUUID() };
        await db.run('insert into public.files (id, project_id, name, extension) values ($1, $2, $3, $4)', [file.id, projectId, name, extension]);
      }
      const path = `${companyId}/${projectId}/${file.id}/${versionId}/original`;
      await reserveObject(db, projectId, 'version', objectId, path, size);
      await db.run('insert into public.file_versions (id, file_id, project_id, object_id, sha256) values ($1, $2, $3, $4, $5)', [versionId, file.id, projectId, objectId, sha256]);
      return { key: path, fileId: file.id };
    }));
    return c.json(await ticket(c, { objectId, key, size }, versionId, fileId), 201);
  });

  /** L'envoi en cours de cette version, visible de la seule personne qui l'a commencé. */
  const pendingVersion = (db: Db, id: string) => db.first<Pending & { projectId: string; fileId: string; number: number | null }>(
    `select v.object_id as "objectId", o.key, o.size, o.upload_id as "uploadId", v.project_id as "projectId", v.file_id as "fileId", v.number
     from public.file_versions v join public.stored_objects o on o.id = v.object_id where v.id = $1 and v.created_by = auth.uid()`, [id]);

  app.post('/versions/:id/complete', async (c) => {
    const id = idOf(c.req.param('id'));
    const found = await asMe(c, services, async (db) => {
      const version = await pendingVersion(db, id);
      if (!version) throw notFound();
      await projectFor(db, version.projectId, 'editor');
      await moduleOpen(db, version.projectId, 'fichiers');
      return version;
    });
    // La réponse d'une première demande s'est perdue : la version est déjà là.
    if (found.number === null && !(found.uploadId && await storage.finish(found.key, found.uploadId, found.size))) throw incomplete();
    return c.json(await asMe(c, services, async (db) => {
      if (found.number === null) {
        await projectFor(db, found.projectId, 'editor');
        // Le changement de date du fichier le verrouille : deux versions qui finissent ensemble ont deux numéros.
        const live = await db.run('update public.files set name = name where id = $1 and deleted_at is null', [found.fileId]);
        if (live === 0) throw conflict('Ce fichier a été mis à la corbeille pendant l’envoi. Restaurez-le, puis recommencez l’enregistrement.');
        const numbered = await db.run(
          `update public.file_versions set number = (select coalesce(max(v.number), 0) + 1 from public.file_versions v where v.file_id = $2 and v.number is not null), saved_at = now()
           where id = $1 and number is null`, [id, found.fileId]);
        if (numbered > 0) await finishObject(db, found.objectId);
      }
      return readFile(db, found.projectId, found.fileId);
    }));
  });

  // Sans effet sur une version déjà enregistrée : elle se supprime par la corbeille.
  app.post('/versions/:id/abort', async (c) => {
    const id = idOf(c.req.param('id'));
    await asMe(c, services, async (db) => {
      const version = await pendingVersion(db, id);
      if (!version) throw notFound();
      if (version.number === null) await dropObject(db, version.objectId);
    });
    return c.json(ok);
  });

  const savedChanges = async (db: Db, versionId: string) => (await db.first<{ savedAt: string }>('select saved_at as "savedAt" from public.file_changes where version_id = $1 and saved_at is not null', [versionId]))?.savedAt ?? null;

  app.post('/versions/:id/changes', async (c) => {
    const id = idOf(c.req.param('id'));
    const body = await readBody(c);
    const size = sizeOf(body), basedOn = basedOnOf(body);
    const objectId = globalThis.crypto.randomUUID();
    const { key, fileId } = await notingLimit(services, c.get('session').userId, () => asMe(c, services, async (db) => {
      const version = await versionFor(db, id, 'editor');
      if (await savedChanges(db, id) !== basedOn) throw savedSince();
      // Un enregistrement abandonné par la même personne rend sa place avant que la suivante soit comptée.
      await db.run('delete from public.file_changes where version_id = $1 and saved_at is null and created_by = auth.uid()', [id]);
      const companyId = await checkSpace(db, config, version.projectId, size);
      const path = `${companyId}/${version.projectId}/${version.id}/${id}/changes/${objectId}`;
      await reserveObject(db, version.projectId, 'changes', objectId, path, size);
      await db.run('insert into public.file_changes (version_id, project_id, object_id, based_on) values ($1, $2, $3, $4)', [id, version.projectId, objectId, basedOn]);
      return { key: path, fileId: version.id };
    }));
    return c.json(await ticket(c, { objectId, key, size }, id, fileId), 201);
  });

  app.post('/versions/:id/changes/complete', async (c) => {
    const id = idOf(c.req.param('id'));
    const found = await asMe(c, services, async (db) => {
      const version = await versionFor(db, id, 'editor');
      const pending = await db.first<Pending & { changesId: string; basedOn: string | null }>(
        `select c.id as "changesId", c.based_on as "basedOn", c.object_id as "objectId", o.key, o.size, o.upload_id as "uploadId"
         from public.file_changes c join public.stored_objects o on o.id = c.object_id where c.version_id = $1 and c.saved_at is null and c.created_by = auth.uid()`, [id]);
      if (!pending) throw notFound();
      return { ...version, ...pending };
    });
    if (!found.uploadId || !await storage.finish(found.key, found.uploadId, found.size)) throw incomplete();
    const saved = await asMe(c, services, async (db) => {
      const file = await fileFor(db, found.id, 'editor');
      // Le changement de date du fichier le verrouille : de deux enregistrements qui finissent ensemble, le second voit le premier.
      if (await db.run('update public.files set name = name where id = $1 and deleted_at is null', [file.id]) === 0) throw conflict(`« ${file.name} » a été mis à la corbeille. Restaurez-le, puis recommencez.`);
      if (await savedChanges(db, id) !== found.basedOn) {
        // Rendre null plutôt que lever le refus ici : il annulerait aussi le retour de la place.
        await dropObject(db, found.objectId);
        return null;
      }
      await db.run('delete from public.file_changes where version_id = $1 and saved_at is not null', [id]);
      if (await db.run(`update public.file_changes set saved_at = date_trunc('milliseconds', clock_timestamp()) where id = $1`, [found.changesId]) === 0) throw notFound();
      await finishObject(db, found.objectId);
      return readFile(db, file.projectId, file.id);
    });
    if (!saved) throw savedSince();
    return c.json(saved);
  });
}
