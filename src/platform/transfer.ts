// Déposer et reprendre un fichier de projet. Le navigateur parle directement au stockage, par des adresses signées que l'API donne :
// chaque partie se renvoie seule si le réseau tombe, et le fichier n'apparaît dans le projet qu'une fois complet et vérifié.

import { PlatformError, api, seg } from './api.ts';
import type { DownloadLink, ProjectFileDetail, UploadTicket } from './contract.ts';

export interface TransferOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** Envoie une partie ; `sent` suit les octets partis. Remplaçable dans les tests. */
export type PutPart = (url: string, part: Blob, sent: (bytes: number) => void, signal?: AbortSignal) => Promise<number>;

const PARALLEL = 3;
const ATTEMPTS = 5;
/** Au-delà, l'empreinte demanderait trop de mémoire : le serveur vérifie la taille, comme pour tous. */
const HASH_MAX = 256 * 1024 * 1024;

/** `fetch` ne dit pas où en est un envoi ; XMLHttpRequest, si. Rend le code de réponse, 0 sans réponse. */
const xhrPut: PutPart = (url, part, sent, signal) => new Promise((resolve, reject) => {
  const request = new XMLHttpRequest();
  const abort = () => request.abort();
  const done = (status: number) => {
    signal?.removeEventListener('abort', abort);
    resolve(status);
  };
  request.open('PUT', url);
  request.upload.onprogress = (event) => sent(event.loaded);
  request.onload = () => done(request.status);
  request.onerror = () => done(0);
  request.onabort = () => {
    signal?.removeEventListener('abort', abort);
    reject(new DOMException('Envoi annulé', 'AbortError'));
  };
  signal?.addEventListener('abort', abort);
  request.send(part);
});

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(new DOMException('Envoi annulé', 'AbortError'));
  }, { once: true });
});

/** Envoie toutes les parties, trois à la fois ; chacune a cinq essais, de plus en plus espacés. */
export async function sendParts(file: Blob, ticket: UploadTicket, { onProgress, signal }: TransferOptions = {}, put: PutPart = xhrPut, pause = 1000): Promise<void> {
  const sent = ticket.parts.map(() => 0);
  const report = () => onProgress?.(Math.min(file.size, sent.reduce((sum, bytes) => sum + bytes, 0)), file.size);
  let next = 0;
  const worker = async () => {
    while (next < ticket.parts.length) {
      const index = next++;
      const { url, start, size } = ticket.parts[index];
      const part = file.slice(start, start + size, '');
      for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted();
        const status = await put(url, part, (bytes) => { sent[index] = Math.min(size, bytes); report(); }, signal);
        if (status >= 200 && status < 300) break;
        sent[index] = 0;
        report();
        // Refusé (adresse expirée, taille différente) : insister ne changerait rien.
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) throw new PlatformError('unavailable', 'Le stockage a refusé l’envoi. Relancez l’enregistrement.', status);
        if (attempt >= ATTEMPTS) throw new PlatformError('offline', 'L’envoi s’est interrompu. Vérifiez la connexion, puis réessayez.');
        await wait(pause * 2 ** (attempt - 1), signal);
      }
      sent[index] = size;
      report();
    }
  };
  // Une partie en échec arrête les autres : rien ne sert de continuer un envoi perdu.
  const stop = new AbortController();
  const outer = signal;
  signal = outer ? AbortSignal.any([outer, stop.signal]) : stop.signal;
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, ticket.parts.length) }, worker));
  } catch (error) {
    stop.abort();
    throw error;
  }
}

async function sha256(file: Blob): Promise<string | undefined> {
  if (file.size > HASH_MAX || !globalThis.crypto?.subtle) return undefined;
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Enregistre un fichier dans un projet ; un fichier du même nom reçoit une version de plus. */
export async function saveFile(projectId: string, file: File, { name = file.name, ...options }: TransferOptions & { name?: string } = {}): Promise<ProjectFileDetail> {
  const ticket = await api<UploadTicket>('POST', `/projects/${seg(projectId)}/uploads`, { name, size: file.size, sha256: await sha256(file) }, options.signal);
  try {
    await sendParts(file, ticket, options);
    return await api<ProjectFileDetail>('POST', `/versions/${seg(ticket.versionId)}/complete`, {}, options.signal);
  } catch (error) {
    // La place réservée est rendue tout de suite ; à défaut, le serveur la reprend de lui-même au bout de 24 heures.
    void api('POST', `/versions/${seg(ticket.versionId)}/abort`, {}).catch(() => undefined);
    throw error;
  }
}

/** Enregistre les modifications à côté de leur version. `basedOn` : l'état relu à l'ouverture ; refusé si quelqu'un a enregistré depuis. */
export async function saveChanges(versionId: string, changes: Blob, basedOn: string | null, options: TransferOptions = {}): Promise<ProjectFileDetail> {
  const ticket = await api<UploadTicket>('POST', `/versions/${seg(versionId)}/changes`, { size: changes.size, basedOn }, options.signal);
  await sendParts(changes, ticket, options);
  return api<ProjectFileDetail>('POST', `/versions/${seg(versionId)}/changes/complete`, { basedOn }, options.signal);
}

/** Reprend un fichier du projet, ou les modifications de sa version. */
export async function openStored(versionId: string, what: 'file' | 'changes' = 'file', { onProgress, signal }: TransferOptions = {}): Promise<File> {
  const link = await api<DownloadLink>('POST', `/versions/${seg(versionId)}${what === 'changes' ? '/changes' : ''}/link`, {}, signal);
  let response: Response;
  try {
    response = await fetch(link.url, { signal, credentials: 'omit' });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new PlatformError('offline', 'Le stockage ne répond pas. Vérifiez la connexion, puis réessayez.');
  }
  if (!response.ok || !response.body) throw new PlatformError('unavailable', 'Ce fichier n’a pas pu être lu. Réessayez.', response.status);
  const chunks: BlobPart[] = [];
  let done = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    chunks.push(value);
    done += value.byteLength;
    onProgress?.(done, link.size);
  }
  if (done !== link.size) throw new PlatformError('offline', 'Le téléchargement s’est interrompu. Réessayez.');
  return new File(chunks, link.name);
}
