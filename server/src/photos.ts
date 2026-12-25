// Les photos et les plans du suivi de chantier, avec les droits de l'observation ou du projet auxquels ils appartiennent : ceux de
// `storage.objects`, écrits pour Supabase (supabase/migrations/). Le chemin dit le projet, l'observation et l'empreinte du contenu :
// un contenu qui n'a pas cette empreinte est refusé, une photo ne peut donc pas en remplacer une autre.
//
// Elles passent par ce serveur, qui les relit : dix mégaoctets au plus, et rien d'autre qu'une vraie image JPEG, PNG ou WebP.

import { createHash } from 'node:crypto';
import { moduleOpen } from './access.ts';
import type { Db } from './db.ts';
import { forbidden, invalid, notFound } from './errors.ts';
import { asMe, ok, readBody, type App, type Request, type Services } from './http.ts';
import { checkSpace, notingLimit } from './space.ts';
import { list } from './validate.ts';

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PATH = new RegExp(`^(${ID})/(plans|${ID})/([0-9a-f]{64})\\.(jpg|png|webp)$`);

/** Ce que le contenu est vraiment, d'après ses premiers octets, et le type sous lequel il est rendu. */
const IMAGES = {
  jpg: { type: 'image/jpeg', is: (bytes: Buffer) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  png: { type: 'image/png', is: (bytes: Buffer) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  webp: { type: 'image/webp', is: (bytes: Buffer) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP' },
} as const;

interface Path { path: string; projectId: string; sha256: string; image: keyof typeof IMAGES }

function pathOf(value: unknown): Path {
  const match = typeof value === 'string' ? PATH.exec(value) : null;
  if (!match) throw notFound();
  return { path: match[0], projectId: match[1]!, sha256: match[3]!, image: match[4] as keyof typeof IMAGES };
}
const PREFIX = '/api/chantier/objects/';
const wanted = (c: Request) => pathOf(c.req.path.slice(PREFIX.length));

/** Une clé ne sert qu'une fois : la même photo, retirée puis remise, a un nouvel objet que l'effacement du premier ne touche pas. */
const keyOf = (path: string, id: string) => `chantier/${path}/${id}`;
const stored = (db: Db, path: string) => db.first<{ id: string; size: number }>(`select id, size from storage.objects where bucket_id = 'photos' and name = $1`, [path]);

export function photoRoutes(app: App, services: Services): void {
  const { config, storage } = services;

  app.put('/chantier/objects/*', async (c) => {
    const { path, projectId, sha256, image } = wanted(c);
    const body = Buffer.from(await c.req.arrayBuffer());
    if (!IMAGES[image].is(body)) throw invalid('Une image JPEG, PNG ou WebP est attendue.');
    if (createHash('sha256').update(body).digest('hex') !== sha256) throw invalid('Le contenu ne correspond pas à son nom.');

    const id = globalThis.crypto.randomUUID(), key = keyOf(path, id);
    const reserved = await notingLimit(services, c.get('session').userId, () => asMe(c, services, async (db) => {
      await moduleOpen(db, projectId, 'chantier');
      const allowed = await db.first<{ yes: boolean }>('select private.can_use_object($1, true) as yes', [path]);
      if (!allowed?.yes) throw forbidden('Vous ne pouvez pas ajouter d’image ici.');
      // Nommée par son contenu : déjà là, c'est la même image. Un appareil renvoie ce dont il n'a pas reçu la réponse.
      if (await stored(db, path)) return false;
      await checkSpace(db, config, projectId, body.byteLength);
      await db.run(`insert into public.stored_objects (id, project_id, kind, key, size, expires_at) values ($1, $2, 'site', $3, $4, now() + interval '1 hour')`, [id, projectId, key, body.byteLength]);
      return true;
    }));
    if (!reserved) return c.json(ok);

    const release = (db: Db) => db.run('delete from public.stored_objects where id = $1 and expires_at is not null', [id]);
    try {
      await storage.put(key, body);
      await asMe(c, services, async (db) => {
        // Le droit est vérifié une seconde fois, par la règle de la table : l'observation a pu changer de mains pendant l'envoi.
        const added = await db.run(`insert into storage.objects (id, bucket_id, name, size) values ($1, 'photos', $2, $3) on conflict (bucket_id, name) do nothing`, [id, path, body.byteLength]);
        if (added === 0) await release(db);
        else await db.run('update public.stored_objects set expires_at = null where id = $1', [id]);
      });
    } catch (error) {
      await asMe(c, services, release);
      throw error;
    }
    return c.json(ok);
  });

  app.get('/chantier/objects/*', async (c) => {
    const { path, projectId, image } = wanted(c);
    const found = await asMe(c, services, async (db) => {
      await moduleOpen(db, projectId, 'chantier');
      return stored(db, path);
    });
    const content = found && await storage.get(keyOf(path, found.id));
    if (!content) throw notFound();
    // Le type vient du nom vérifié à l'envoi, jamais de ce qu'a dit le navigateur ; avec `nosniff` et la politique de contenu posés sur
    // toutes les réponses, rien ici ne peut s'afficher comme une page.
    c.header('Content-Type', IMAGES[image].type);
    c.header('Content-Length', String(found.size));
    c.header('Content-Disposition', 'attachment');
    return c.body(content);
  });

  // Une image déjà retirée, ou que la personne n'a pas le droit de retirer, est laissée telle quelle, comme sur Supabase.
  app.post('/chantier/objects/remove', async (c) => {
    const paths = list(await readBody(c), 'paths', 'Images', 1000, (value) => pathOf(value));
    await asMe(c, services, async (db) => {
      for (const projectId of new Set(paths.map((path) => path.projectId))) await moduleOpen(db, projectId, 'chantier');
      await db.run(`delete from storage.objects where bucket_id = 'photos' and name = any ($1)`, [paths.map((path) => path.path)]);
    });
    return c.json(ok);
  });
}
