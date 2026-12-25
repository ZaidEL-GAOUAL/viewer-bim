// Une installation entière, vue de l'extérieur comme par un navigateur. Lancé par .github/workflows/installation.yml, ou à la main sur
// une installation neuve et sans valeur :
//   JETON=<fin du lien d'installation> node server/tests/installation.ts remplir
//   node server/tests/installation.ts relire
// ADRESSE : http://localhost par défaut. STOCKAGE : où vont les fichiers, s'ils ne passent pas par la même adresse.

import assert from 'node:assert/strict';
import type { CreatedInvitation, DownloadLink, Me, ProjectFile, ProjectFileDetail, ProjectSummary, UploadTicket } from '../../src/platform/contract.ts';

const site = process.env.ADRESSE ?? 'http://localhost', storage = process.env.STOCKAGE ?? site, email = 'admin@exemple.fr', password = 'correct cheval pile agrafe';
// Deux parties : la première fait 32 Mio.
const content = new Uint8Array(40 * 1024 * 1024 + 7).map((_, index) => index % 251);
let cookie = '';

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const answer = await fetch(`${site}/api${path}`, {
    method, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  for (const line of answer.headers.getSetCookie()) cookie = line.split(';')[0]!;
  const text = await answer.text();
  assert.ok(answer.ok, `${method} ${path} : ${answer.status} ${text}`);
  return JSON.parse(text) as T;
}

async function fill(): Promise<void> {
  const me = await api<Me>('POST', '/auth/setup', { token: process.env.JETON, displayName: 'Admin', email, password, companyName: 'Essai', companyType: 'autre' });
  const company = me.companies.find((item) => item.kind === 'company')!.id;
  const project = await api<ProjectSummary>('POST', `/companies/${company}/projects`, { name: 'Tour A' });
  const ticket = await api<UploadTicket>('POST', `/projects/${project.id}/uploads`, { name: 'Étage 1.ifc', size: content.byteLength });
  assert.equal(ticket.parts.length, 2);
  for (const { url, start, size } of ticket.parts) {
    assert.ok(url.startsWith(`${storage}/`), `adresse de dépôt inattendue : ${new URL(url).origin}`);
    assert.equal((await fetch(url, { method: 'PUT', body: content.slice(start, start + size) })).status, 200);
  }
  await api<ProjectFileDetail>('POST', `/versions/${ticket.versionId}/complete`, {});
  assert.ok((await api<CreatedInvitation>('POST', `/companies/${company}/invitations`, { email: 'futur@exemple.fr', role: 'member' })).link);
}

async function reread(): Promise<void> {
  cookie = '';
  await api('POST', '/auth/login', { email, password });
  const [project, ...others] = await api<ProjectSummary[]>('GET', '/projects');
  assert.deepEqual([project!.name, others.length], ['Tour A', 0]);
  const [file] = await api<ProjectFile[]>('GET', `/projects/${project!.id}/files`);
  assert.equal(file!.name, 'Étage 1.ifc');
  const { url } = await api<DownloadLink>('POST', `/versions/${file!.latest.id}/link`, {});
  assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(content), 'le fichier relu est différent');
  assert.equal((await fetch(url.split('?')[0]!)).status, 403, 'un fichier sans adresse signée');
}

async function pages(): Promise<void> {
  const home = await (await fetch(`${site}/`)).text();
  assert.match(home, /<h1/);
  assert.ok(!home.includes('{{'), 'un réglage de la page d’accueil n’est pas remplacé');
  for (const path of ['/robots.txt', '/sitemap.xml', '/app/', '/app/compte.html', '/app/chantier.html']) assert.equal((await fetch(site + path)).status, 200, path);
}

if (process.argv[2] === 'remplir') await fill();
await reread();
await pages();
console.log('Installation vérifiée.');
