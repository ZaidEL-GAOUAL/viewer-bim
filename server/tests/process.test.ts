// Le serveur tel qu'il est lancé en vrai : `node src/main.ts`, ses réglages en fichiers, son journal, son arrêt ; et un vrai échange SMTP.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openMailer } from '../src/mail.ts';
import { freshDatabase, testConfig } from './helpers.ts';

const MAIN = join(import.meta.dirname, '../src/main.ts');

function launch(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  after(() => { child.kill('SIGKILL'); });
  let output = '';
  const waiting = new Set<() => void>();
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => { output += chunk; for (const check of waiting) check(); });
  const exited = new Promise<number | null>((resolve) => { child.once('exit', resolve); });
  /** Attend une ligne du journal ; chaque ligne doit être du JSON. */
  const line = (event: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const check = () => {
      const found = output.split('\n').slice(0, -1).map((text) => JSON.parse(text) as Record<string, unknown>).find((item) => item.event === event);
      if (found) { waiting.delete(check); resolve(found); }
    };
    waiting.add(check);
    void exited.then(() => reject(new Error(`arrêté sans « ${event} » : ${output}`)));
    check();
  });
  return { child, exited, line, output: () => output };
}

test('démarre avec des secrets en fichiers, répond, et s’arrête proprement sur SIGTERM', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'serveur-'));
  after(() => rmSync(folder, { recursive: true }));
  const url = new URL(await freshDatabase());
  writeFileSync(join(folder, 'pg'), `${decodeURIComponent(url.password)}\n`);
  writeFileSync(join(folder, 'api'), 'mot-de-passe-du-role-api\n');
  const server = launch({ PGHOST: url.hostname, PGPORT: url.port, PGDATABASE: url.pathname.slice(1), PGUSER: url.username, PGPASSWORD_FILE: join(folder, 'pg'), API_DB_PASSWORD_FILE: join(folder, 'api'), PORT: '0' });
  const { port } = await server.line('listening');
  const answer = await fetch(`http://127.0.0.1:${port as number}/api/health`);
  assert.deepEqual([answer.status, await answer.json()], [200, { ok: true }]);
  assert.match((await server.line('setup')).link as string, /^http:\/\/localhost\/app\/compte\.html#installation=/);
  server.child.kill('SIGTERM');
  assert.equal(await server.exited, 0);
  assert.ok(!server.output().includes('mot-de-passe-du-role-api'));
});

test('un réglage manquant : une phrase dans le journal, et un arrêt en erreur', async () => {
  const server = launch({ DATABASE_URL: 'postgres://u:secret@h/b' });
  assert.match((await server.line('start.failed')).message as string, /API_DB_PASSWORD manque/);
  assert.equal(await server.exited, 1);
  assert.ok(!server.output().includes('secret@'));
});

/** Un serveur SMTP réduit à l'essentiel : il garde ce qu'il reçoit, ou refuse le destinataire. */
async function smtp(refuse = false): Promise<{ url: string; received: string[] }> {
  const received: string[] = [];
  const server: Server = createServer((socket: Socket) => {
    let data: string | null = null, buffer = '';
    socket.write('220 essai\r\n');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== null) {
          if (line === '.') { received.push(data); data = null; socket.write('250 ok\r\n'); } else data += `${line}\n`;
        } else if (line === 'DATA') { data = ''; socket.write('354 allez-y\r\n'); }
        else if (line === 'QUIT') socket.end('221 au revoir\r\n');
        else if (refuse && line.startsWith('RCPT')) socket.write('550 inconnu\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  after(() => { server.close(); });
  return { url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}?ignoreTLS=true`, received };
}

test('un e-mail part vraiment ; un refus ou une panne se dit sans rien casser ni écrire le lien au journal', async () => {
  const message = { to: 'quelqu.un@exemple.fr', subject: 'Votre compte est ouvert', text: 'Bonjour,\nhttps://bim.exemple.fr/app/compte.html#mot-de-passe=SECRET' };
  const lines: string[] = [];
  const mailer = (url: string) => openMailer(testConfig('postgres://u:p@h/b', { SMTP_URL: url, PUBLIC_URL: 'https://bim.exemple.fr' }), (level, event, details) => lines.push(JSON.stringify([level, event, details])));
  const works = await smtp();
  assert.equal(await mailer(works.url).send(message), true);
  const [mail] = works.received;
  assert.match(mail!, /^From: viewer-bim@bim\.exemple\.fr$/m);
  assert.match(mail!, /^To: quelqu\.un@exemple\.fr$/m);
  assert.match(mail!, /^Content-Type: text\/plain; charset=utf-8$/m);
  assert.equal(await mailer((await smtp(true)).url).send(message), false);
  assert.equal(await mailer('smtp://127.0.0.1:1').send(message), false);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => line.includes('mail.failed') && !line.includes('SECRET') && !line.includes('quelqu.un')), lines.join('\n'));
});
