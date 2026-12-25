// Le stockage S3 : un compartiment, des clés que la base connaît (`stored_objects`), et des liens signés que le navigateur suit sans
// passer par ce serveur.
//
// Tout envoi du navigateur se fait en parties, même un petit fichier d'une seule. Un envoi terminé n'existe plus : ses liens, encore
// valables pour la signature, ne mènent alors nulle part, et personne ne peut remplacer le contenu d'une version enregistrée.
//
// Deux adresses pour le même stockage : celle que ce serveur appelle (`endpoint`) et celle que voit le navigateur, qui entre dans la
// signature. Derrière notre proxy, c'est celle du site : deploy/Caddyfile relaie /<compartiment>/ sans changer l'hôte.

import { AwsClient } from 'aws4fetch';
import type { UploadTicket } from '../../src/platform/contract.ts';
import type { StorageConfig } from './config.ts';
import { Refusal } from './errors.ts';
import type { Log } from './log.ts';

/** Une partie trop petite multiplie les liens, une trop grande se renvoie mal sur un réseau faible. */
export const PART_BYTES = 32 * 1024 * 1024;
/** Le maximum de S3 : au-delà, les parties grossissent. */
const PARTS_MAX = 10_000;
const TIMEOUT_MS = 60_000;
/** Une partie entière, vers un stockage hébergé loin d'ici. */
const PART_TIMEOUT_MS = 10 * 60_000;

export interface Storage {
  /** Commence un envoi en parties ; rend son nom chez le stockage. */
  start(key: string): Promise<string>;
  /** Les liens où le navigateur dépose chaque partie. Chacun n'accepte que sa longueur exacte. */
  partLinks(key: string, uploadId: string, size: number, base: string, seconds: number): Promise<UploadTicket['parts']>;
  /** Dépose une partie d'ici (restauration). */
  putPart(key: string, uploadId: string, number: number, body: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Assemble l'envoi. Vrai si l'objet est là et fait `size` octets ; sans danger à répéter. */
  finish(key: string, uploadId: string, size: number): Promise<boolean>;
  /** La taille de l'objet ; null s'il n'existe pas. */
  sizeOf(key: string): Promise<number | null>;
  /** Un lien de téléchargement, toujours sous la forme d'un fichier à enregistrer, jamais d'une page. */
  downloadLink(key: string, name: string, base: string, seconds: number): Promise<string>;
  put(key: string, body: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Le contenu ; null s'il n'existe pas. */
  get(key: string): Promise<ReadableStream<Uint8Array> | null>;
  /** `unfinished` : annule aussi les envois en cours sous cette clé. */
  remove(key: string, unfinished: boolean): Promise<void>;
}

export const partsOf = (size: number): { start: number; size: number }[] => {
  const step = Math.max(PART_BYTES, Math.ceil(size / PARTS_MAX));
  return Array.from({ length: Math.ceil(size / step) }, (_, index) => ({ start: index * step, size: Math.min(step, size - index * step) }));
};

/** Le nom proposé à l'enregistrement : une forme simple pour les vieux logiciels, et le vrai nom en UTF-8 (RFC 6266). */
export function attachment(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const exact = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${exact}`;
}

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
const blocks = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>(.*?)</${name}>`, 'gs'))].map((match) => match[1]!);

export function openStorage(config: StorageConfig, log: Log): Storage {
  const client = new AwsClient({ accessKeyId: config.accessKey, secretAccessKey: config.secretKey, region: config.region, service: 's3', retries: 2 });
  const address = (base: string, key: string, query: Record<string, string> = {}) => {
    // Une clé est faite d'identifiants et de noms connus : rien à échapper (vérifié par les expressions régulières des tables).
    const url = new URL(`${base}/${config.bucket}${key ? `/${key}` : ''}`);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url.href;
  };

  /** Un appel au stockage. Une réponse hors de `accepted` est une panne : son code va au journal, jamais l'adresse ni sa signature. */
  async function call(what: string, key: string, query: Record<string, string>, init: RequestInit & { method: string }, accepted: readonly number[] = []): Promise<Response> {
    let response: Response;
    try {
      response = await client.fetch(address(config.endpoint, key, query), { signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
    } catch (error) {
      const { name, cause } = error as { name?: string; cause?: { code?: string } };
      log('error', 'storage.failed', { what, reason: cause?.code ?? name });
      throw new Refusal('unavailable', 'Le stockage des fichiers ne répond pas. Réessayez dans un instant.');
    }
    if (response.ok || accepted.includes(response.status)) return response;
    log('error', 'storage.failed', { what, status: response.status, code: tag(await response.text().catch(() => ''), 'Code') });
    throw new Refusal('unavailable', 'Le stockage des fichiers a refusé la demande. Réessayez ; si cela revient, prévenez l’administrateur du serveur.');
  }

  const signed = async (url: string, method: string, seconds: number, headers: Record<string, string> = {}): Promise<string> => {
    const target = new URL(url);
    target.searchParams.set('X-Amz-Expires', String(seconds));
    // `allHeaders` : la longueur entre dans la signature, un envoi plus long ou plus court est refusé par le stockage lui-même.
    return (await client.sign(target, { method, headers, aws: { signQuery: true, allHeaders: true } })).url;
  };

  /** Les parties reçues ; null si l'envoi n'existe pas, ou plus. */
  async function received(key: string, uploadId: string): Promise<{ number: number; size: number; etag: string }[] | null> {
    const parts: { number: number; size: number; etag: string }[] = [];
    for (let marker = '0'; ;) {
      const response = await call('parts', key, { uploadId, 'part-number-marker': marker }, { method: 'GET' }, [404]);
      const xml = await response.text();
      if (response.status === 404) return null;
      // L'ETag est repris tel quel, avec ses caractères échappés : il repart dans le XML de la fin de l'envoi.
      for (const part of blocks(xml, 'Part')) parts.push({ number: Number(tag(part, 'PartNumber')), size: Number(tag(part, 'Size')), etag: tag(part, 'ETag') ?? '' });
      const next = tag(xml, 'NextPartNumberMarker');
      if (tag(xml, 'IsTruncated') !== 'true' || !next || next === marker) return parts;
      marker = next;
    }
  }

  async function sizeOf(key: string): Promise<number | null> {
    const response = await call('size', key, {}, { method: 'HEAD' }, [404]);
    return response.status === 404 ? null : Number(response.headers.get('content-length'));
  }

  return {
    start: async (key) => {
      const id = tag(await (await call('start', key, { uploads: '' }, { method: 'POST' })).text(), 'UploadId');
      if (!id) throw new Error('Le stockage n’a pas donné de nom à l’envoi.');
      return id;
    },
    partLinks: (key, uploadId, size, base, seconds) => Promise.all(partsOf(size).map(async (part, index) => ({
      ...part, url: await signed(address(config.publicUrl ?? base, key, { partNumber: String(index + 1), uploadId }), 'PUT', seconds, { 'content-length': String(part.size) }),
    }))),
    putPart: async (key, uploadId, number, body) => { await call('part', key, { partNumber: String(number), uploadId }, { method: 'PUT', body, signal: AbortSignal.timeout(PART_TIMEOUT_MS) }); },
    finish: async (key, uploadId, size) => {
      // Deux demandes de fin ensemble : la première efface l'envoi, et la seconde peut le voir à moitié effacé, ou déjà parti. Seul
      // l'objet lui-même fait foi ; un instant plus tard, il est là.
      for (const wait of [0, 100, 400]) {
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        const parts = await received(key, uploadId), expected = partsOf(size);
        if (parts?.length === expected.length && parts.every((part, index) => part.number === index + 1 && part.size === expected[index]!.size)) {
          const body = `<CompleteMultipartUpload>${parts.map((part) => `<Part><PartNumber>${part.number}</PartNumber><ETag>${part.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
          await (await call('finish', key, { uploadId }, { method: 'POST', body }, [404])).text();
        }
        if (await sizeOf(key) === size) return true;
      }
      return false;
    },
    sizeOf,
    downloadLink: (key, name, base, seconds) => signed(address(config.publicUrl ?? base, key, { 'response-content-disposition': attachment(name), 'response-content-type': 'application/octet-stream' }), 'GET', seconds),
    put: async (key, body) => { await call('put', key, {}, { method: 'PUT', body, headers: { 'content-type': 'application/octet-stream' } }); },
    get: async (key) => {
      // La durée totale dépend de la taille : c'est un silence d'une minute qui arrête la lecture, à chaque morceau.
      const silent = new AbortController(), timer = setTimeout(() => silent.abort(), TIMEOUT_MS).unref();
      const response = await call('get', key, {}, { method: 'GET', signal: silent.signal }, [404]).catch((error: unknown) => { clearTimeout(timer); throw error; });
      if (response.status === 404 || !response.body) {
        clearTimeout(timer);
        return null;
      }
      return response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, out) => { timer.refresh(); out.enqueue(chunk); },
        flush: () => clearTimeout(timer),
      }));
    },
    remove: async (key, unfinished) => {
      if (unfinished) {
        const xml = await (await call('uploads', '', { uploads: '', prefix: key }, { method: 'GET' })).text();
        for (const upload of blocks(xml, 'Upload')) {
          if (tag(upload, 'Key') === key) await call('abort', key, { uploadId: tag(upload, 'UploadId') ?? '' }, { method: 'DELETE' }, [404]);
        }
      }
      await call('remove', key, {}, { method: 'DELETE' }, [404]);
    },
  };
}

/** Sans stockage réglé, chaque demande dit pourquoi, au lieu d'une erreur. */
export const noStorage = (): Storage => {
  const refuse = async (): Promise<never> => { throw new Refusal('unavailable', 'Le stockage des fichiers n’est pas réglé sur ce serveur (S3_ENDPOINT).'); };
  return { start: refuse, partLinks: refuse, putPart: refuse, finish: refuse, sizeOf: refuse, downloadLink: refuse, put: refuse, get: refuse, remove: refuse };
};
