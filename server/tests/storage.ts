// Le stockage d'essai derrière une porte qu'on peut fermer : ce que voit le serveur quand son stockage tombe, puis revient.

import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openStorage, type Storage } from '../src/storage.ts';
import { atEnd, storageEnv, testConfig } from './helpers.ts';

export interface Gate {
  /** Les réglages d'un serveur dont tous les appels et tous les liens passent par la porte. */
  env: Record<string, string>;
  /** Le même stockage, sans la porte : pour vérifier ce qui s'y trouve vraiment. */
  direct: Storage;
  /** Faux : chaque connexion est coupée net. */
  open: boolean;
  /** Les demandes passées, « MÉTHODE /chemin ». */
  seen: string[];
}

export async function storageGate(): Promise<Gate> {
  const env = storageEnv(), target = new URL(env.S3_ENDPOINT!);
  const gate: Gate = { env, direct: openStorage(testConfig('postgres://u:p@h/b', env).storage!, () => {}), open: true, seen: [] };
  const server = createServer((incoming, outgoing) => {
    if (!gate.open) return void incoming.socket.destroy();
    gate.seen.push(`${incoming.method} ${incoming.url!.split('?')[0]}`);
    // L'hôte demandé est gardé : il fait partie de la signature, comme derrière deploy/Caddyfile.
    const forward = request({ host: target.hostname, port: target.port, method: incoming.method, path: incoming.url, headers: incoming.headers }, (answer) => {
      outgoing.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(outgoing);
    });
    forward.on('error', () => outgoing.destroy());
    incoming.pipe(forward);
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  atEnd(async () => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  gate.env = { ...env, S3_ENDPOINT: url, S3_PUBLIC_URL: url };
  return gate;
}
