import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlatformError } from '../src/platform/api.ts';
import type { UploadTicket } from '../src/platform/contract.ts';
import { sendParts, type PutPart } from '../src/platform/transfer.ts';

const ticketFor = (size: number, part: number): UploadTicket => {
  const parts = [];
  for (let start = 0; start < size; start += part) parts.push({ url: `https://stockage/${parts.length}`, start, size: Math.min(part, size - start) });
  return { versionId: 'v', fileId: 'f', parts, expiresAt: '' };
};

test('un gros fichier part en morceaux contigus, trois à la fois au plus, et la progression finit à la taille exacte', async () => {
  const bytes = new Uint8Array(1050).map((_, index) => index % 251);
  const received = new Map<string, Uint8Array>();
  let running = 0, peak = 0;
  const put: PutPart = async (url, part, sent) => {
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    received.set(url, new Uint8Array(await part.arrayBuffer()));
    sent(part.size);
    running--;
    return 200;
  };
  const seen: number[] = [];
  await sendParts(new Blob([bytes]), ticketFor(1050, 100), { onProgress: (done) => seen.push(done) }, put, 0);
  assert.equal(received.size, 11);
  const joined = new Uint8Array(1050);
  [...received].sort((a, b) => Number(a[0].split('/').pop()) - Number(b[0].split('/').pop())).reduce((at, [, part]) => { joined.set(part, at); return at + part.length; }, 0);
  assert.deepEqual(joined, bytes);
  assert.equal(peak, 3);
  assert.equal(seen.at(-1), 1050);
});

test('une partie coupée par le réseau est renvoyée seule ; les autres ne repartent pas', async () => {
  const calls = new Map<string, number>();
  const put: PutPart = async (url, part, sent) => {
    const count = (calls.get(url) ?? 0) + 1;
    calls.set(url, count);
    if (url.endsWith('/1') && count < 3) { sent(part.size / 2); return 0; }
    return 200;
  };
  await sendParts(new Blob([new Uint8Array(300)]), ticketFor(300, 100), {}, put, 0);
  assert.deepEqual([...calls.values()].sort(), [1, 1, 3]);
});

test('un refus du stockage arrête l’envoi sans insister', async () => {
  let calls = 0;
  await assert.rejects(sendParts(new Blob([new Uint8Array(100)]), ticketFor(100, 100), {}, async () => { calls++; return 403; }, 0), (error) => error instanceof PlatformError && error.code === 'unavailable');
  assert.equal(calls, 1);
});

test('sans réseau, cinq essais puis une phrase claire', async () => {
  let calls = 0;
  await assert.rejects(sendParts(new Blob([new Uint8Array(10)]), ticketFor(10, 10), {}, async () => { calls++; return 0; }, 0), (error) => error instanceof PlatformError && error.code === 'offline');
  assert.equal(calls, 5);
});

test('annuler arrête l’envoi en cours', async () => {
  const stop = new AbortController();
  const put: PutPart = (_url, _part, _sent, signal) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
    queueMicrotask(() => stop.abort());
  });
  await assert.rejects(sendParts(new Blob([new Uint8Array(10)]), ticketFor(10, 10), { signal: stop.signal }, put, 0), { name: 'AbortError' });
});

test('un fichier vide n’envoie rien de travers', async () => {
  await sendParts(new Blob([]), { versionId: 'v', fileId: 'f', parts: [], expiresAt: '' }, {}, async () => 200, 0);
});
