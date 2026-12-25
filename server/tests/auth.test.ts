// Entrer sur le serveur : inscription, confirmation, connexion, sessions, mots de passe, essais limités, requêtes d'un autre site.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { ApiError, ApprovedUser, InstanceUser, Me, ProjectMember } from '../../src/platform/contract.ts';
import { ipKey, ipLimit } from '../src/attempts.ts';
import { ConfigError, readConfig } from '../src/config.ts';
import { companyOf, enter, newProject, PASSWORD, personalOf, testServer, tokenOf, unknownId } from './helpers.ts';

const register = (email: string, more: object = {}) => ({ displayName: 'Nom', email, ...more });

test('première installation : le lien du journal crée l’administrateur, une seule fois', async () => {
  const server = await testServer();
  const before = await server.browser().ok<{ needsSetup: boolean; registration: string }>('GET', '/instance');
  assert.deepEqual([before.needsSetup, before.registration], [true, 'approval']);
  const stranger = server.browser();
  await stranger.refused('not-found', 'POST', '/auth/setup', { token: 'A'.repeat(43), ...register('pirate@exemple.fr'), password: PASSWORD });
  const link = server.lines.find((line) => line.event === 'setup')!.details.link as string;
  assert.match(link, /\/app\/compte\.html#installation=/);
  // Le même formulaire envoyé deux fois ensemble : un seul administrateur.
  const token = tokenOf(link);
  const both = await Promise.all(['un@exemple.fr', 'deux@exemple.fr'].map((email) => server.browser().send('POST', '/auth/setup', { token, ...register(email), password: PASSWORD, companyName: 'Agence', companyType: 'architecture' })));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 404]);
  const me = both.find((answer) => answer.status === 200)!.body as Me;
  assert.equal(me.instanceAdmin, true);
  assert.deepEqual(me.companies.map((company) => [company.kind, company.role, company.modulesOff]), [['company', 'owner', ['conflits']], ['personal', 'owner', []]]);
  assert.equal((await server.browser().ok<{ needsSetup: boolean }>('GET', '/instance')).needsSetup, false);
});

test('validation par l’administrateur : rien avant, et il voit ce que le compte ouvrira', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont');
  const project = await newProject(alice, companyOf(alice), 'Tour A');
  await alice.ok('POST', `/projects/${project.id}/members`, { email: 'paul@exemple.fr', role: 'guest' });

  const paul = server.browser();
  assert.deepEqual(await paul.ok('POST', '/auth/register', register('Paul@Exemple.fr', { displayName: 'Paul', companyName: 'Durand', companyType: 'corps-etat' })), { status: 'pending-approval' });
  // Un mot de passe donné à l'inscription ne compte pas : la demande peut venir de n'importe qui.
  await server.browser().ok('POST', '/auth/register', { ...register('paul@exemple.fr', { displayName: 'Pirate' }), password: PASSWORD });
  const refused = await paul.refused('auth', 'POST', '/auth/login', { email: 'paul@exemple.fr', password: PASSWORD });
  assert.deepEqual(refused, await paul.refused('auth', 'POST', '/auth/login', { email: 'inconnu@exemple.fr', password: PASSWORD }));
  assert.equal(paul.cookies.size, 0);

  const admin = await server.admin();
  const user = (await admin.ok<InstanceUser[]>('GET', '/instance/users'))[0]!;
  assert.deepEqual([user.email, user.status, user.companyName, user.waiting], ['paul@exemple.fr', 'pending', 'Durand', ['Tour A (Dupont)']]);
  await alice.refused('forbidden', 'POST', `/instance/users/${user.id}/approve`);
  const { link } = await admin.ok<ApprovedUser>('POST', `/instance/users/${user.id}/approve`, { waiting: user.waiting });
  await admin.refused('conflict', 'POST', `/instance/users/${user.id}/approve`, { waiting: [] });
  const line = server.lines.find((item) => item.details.action === 'account.approve' && item.details.subject === 'paul@exemple.fr')!;
  assert.deepEqual([line.event, line.details.actor], ['activity', 'admin@exemple.fr']);

  // Validé ne suffit pas non plus : seul le lien, donné à la bonne personne, choisit le mot de passe. Refusé, il ne perd pas le lien.
  await paul.refused('auth', 'POST', '/auth/login', { email: 'paul@exemple.fr', password: PASSWORD });
  await paul.refused('invalid', 'POST', '/auth/reset', { token: tokenOf(link), password: 'court' });
  const me = await enter(paul, 'paul@exemple.fr', tokenOf(link));
  assert.deepEqual([me.displayName, me.companies.find((company) => company.kind === 'company')?.name], ['Paul', 'Durand']);
  assert.deepEqual((await paul.ok<{ name: string; role: string }[]>('GET', '/projects')).map((item) => [item.name, item.role]), [['Tour A', 'guest']]);
  const active = (await admin.ok<InstanceUser[]>('GET', '/instance/users')).find((item) => item.email === 'paul@exemple.fr')!;
  assert.deepEqual([active.status, active.waiting], ['active', []]);
});

test('par e-mail : s’inscrire avec l’adresse d’un invité ne donne rien sans le lien', async () => {
  const server = await testServer({ mail: 'works' });
  const admin = await server.admin();
  const project = await newProject(admin, companyOf(admin), 'Halle');
  const added = await admin.ok<ProjectMember>('POST', `/projects/${project.id}/members`, { email: 'invite@exemple.fr', role: 'editor' });
  assert.deepEqual([added.pending, added.displayName], [true, null]);

  const thief = server.browser();
  assert.deepEqual(await thief.ok('POST', '/auth/register', { ...register('invite@exemple.fr', { displayName: 'Voleur' }), password: 'mot de passe du voleur' }), { status: 'confirm-email' });
  await thief.refused('auth', 'POST', '/auth/login', { email: 'invite@exemple.fr', password: 'mot de passe du voleur' });
  await thief.refused('auth', 'GET', '/projects');
  assert.equal((await admin.ok<ProjectMember[]>('GET', `/projects/${project.id}/members`)).find((item) => item.email === 'invite@exemple.fr')!.pending, true);

  // Le vrai destinataire s'inscrit à son tour, et ouvre par erreur le lien demandé par le voleur : le mot de passe est quand même le sien.
  const guest = server.browser();
  await guest.ok('POST', '/auth/register', register('invite@exemple.fr', { displayName: 'Invité' }));
  const [first, second] = server.mails.filter((mail) => mail.to === 'invite@exemple.fr').map((mail) => tokenOf(mail.text));
  await guest.refused('invalid', 'POST', '/auth/confirm', { token: first });
  await guest.refused('invalid', 'POST', '/auth/confirm', { token: first, password: 'invite@exemple.fr1' });
  assert.equal((await guest.ok<Me>('POST', '/auth/confirm', { token: first, password: PASSWORD })).email, 'invite@exemple.fr');
  await guest.refused('not-found', 'POST', '/auth/confirm', { token: first, password: PASSWORD });
  await guest.refused('not-found', 'POST', '/auth/confirm', { token: second, password: PASSWORD });
  await thief.refused('auth', 'POST', '/auth/login', { email: 'invite@exemple.fr', password: 'mot de passe du voleur' });
  await guest.ok('POST', '/auth/login', { email: 'invite@exemple.fr', password: PASSWORD });
  assert.equal((await guest.ok<unknown[]>('GET', '/projects')).length, 1);
});

test('compte validé, serveur avec e-mail : le lien part à l’adresse, l’administrateur ne le voit que si l’envoi échoue', async () => {
  for (const mail of ['works', 'fails'] as const) {
    const server = await testServer({ mail, env: { REGISTRATION: 'approval' } });
    const admin = await server.admin(), paul = server.browser();
    await paul.ok('POST', '/auth/register', register('paul@exemple.fr'));
    const [user] = (await admin.ok<InstanceUser[]>('GET', '/instance/users')).filter((item) => item.status === 'pending');
    const { link } = await admin.ok<ApprovedUser>('POST', `/instance/users/${user!.id}/approve`, { waiting: [] });
    assert.equal(link === null, mail === 'works');
    assert.deepEqual(server.mails.map((item) => item.to), mail === 'works' ? ['paul@exemple.fr'] : []);
    assert.equal((await enter(paul, 'paul@exemple.fr', tokenOf(link ?? server.mails[0]!.text))).email, 'paul@exemple.fr');
  }
});

test('adresse connue ou inconnue : même réponse, même durée, à l’inscription, à la connexion et à l’oubli', async () => {
  const server = await testServer({ mail: 'works' });
  await server.admin();
  const measure = async (path: string, body: object, times = 3) => {
    const browser = server.browser();
    let best = Infinity, answer;
    for (let i = 0; i < times; i++) {
      const start = performance.now();
      answer = await browser.send('POST', path, body);
      best = Math.min(best, performance.now() - start);
    }
    return { ms: best, answer: [answer!.status, answer!.body] };
  };
  for (const [path, more] of [['/auth/register', { displayName: 'X' }], ['/auth/forgot', {}], ['/auth/login', { password: 'pas le bon du tout' }]] as const) {
    const known = await measure(path, { email: 'admin@exemple.fr', ...more });
    const unknown = await measure(path, { email: `${path.length}-personne@exemple.fr`, ...more });
    assert.deepEqual(known.answer, unknown.answer, path);
    assert.ok(Math.abs(known.ms - unknown.ms) < 60, `${path} : ${known.ms} ms contre ${unknown.ms} ms`);
    // Une durée plancher couvre ce qui diffère entre les deux chemins, quelle que soit la vitesse de la base.
    if (path !== '/auth/login') assert.ok(Math.min(known.ms, unknown.ms) >= 249, `${path} : ${known.ms} ms, ${unknown.ms} ms`);
  }
  // Le propriétaire du compte, lui, est prévenu par e-mail.
  assert.ok(server.mails.some((mail) => mail.to === 'admin@exemple.fr' && mail.subject === 'Vous avez déjà un compte'));
});

test('le lien de première installation porte le port choisi, et le contrôle de santé ne remplit pas le journal', async () => {
  const link = (server: Awaited<ReturnType<typeof testServer>>) => server.lines.find((line) => line.event === 'setup')!.details.link as string;
  assert.match(link(await testServer()), /^http:\/\/localhost\/app\//);
  assert.match(link(await testServer({ env: { LOCAL_URL: '' } })), /^http:\/\/localhost\/app\//);
  const server = await testServer({ env: { LOCAL_URL: 'http://localhost:8080' } });
  assert.match(link(server), /^http:\/\/localhost:8080\/app\//);
  assert.match(link(await testServer({ env: { LOCAL_URL: 'http://localhost:8080', PUBLIC_URL: 'https://bim.exemple.fr' } })), /^https:\/\/bim\.exemple\.fr\/app\//);
  await server.browser().ok('GET', '/health');
  await server.browser().ok('GET', '/instance');
  assert.deepEqual(server.lines.filter((line) => line.event === 'request').map((line) => line.details.path), ['/api/instance']);
});

test('sur invitation seulement : l’inscription est fermée', async () => {
  const server = await testServer({ env: { REGISTRATION: 'invite' } });
  await server.browser().refused('forbidden', 'POST', '/auth/register', register('x@exemple.fr'));
  assert.equal((await server.browser().ok<{ registration: string }>('GET', '/instance')).registration, 'invite');
});

test('dix essais par adresse, cinquante par adresse IP, puis 429', async () => {
  const server = await testServer();
  const admin = await server.admin();
  const thief = server.browser();
  const guess = () => thief.send<ApiError>('POST', '/auth/login', { email: 'admin@exemple.fr', password: 'pas le bon du tout' });
  // Ensemble, pour que le compte ne puisse pas être pris de vitesse.
  const answers = await Promise.all(Array.from({ length: 16 }, guess));
  assert.ok(answers.filter((answer) => answer.status === 401).length <= 10);
  assert.ok(answers.every((answer) => answer.status === 401 || answer.status === 429));
  while ((await guess()).status !== 429);
  // Le bon mot de passe aussi, et depuis une autre adresse IP : c'est le compte qui est protégé.
  await server.browser().refused('rate', 'POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });
  assert.equal((await admin.send('GET', '/me')).status, 200);
  await server.sql(`update auth.attempts set at = at - interval '16 minutes'`);
  await server.browser().ok('POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });

  // Beaucoup de comptes depuis une même adresse. Celles qu'un client écrit lui-même dans l'en-tête ne comptent pas : la dernière fait foi.
  const sprayer = server.browser();
  await server.sql(`insert into auth.attempts (key) select $1 from generate_series(1, 50)`, [ipKey('password', sprayer.ip)]);
  const answer = await sprayer.send<ApiError>('POST', '/auth/login', { email: 'autre@exemple.fr', password: 'x' }, { 'x-forwarded-for': `8.8.8.8, ${sprayer.ip}` });
  assert.equal(answer.status, 429);
});

test('une connexion réussie ne compte pas : un bureau entier peut se connecter', async () => {
  const server = await testServer();
  await server.admin();
  const browser = server.browser();
  for (let i = 0; i < 12; i++) await browser.ok('POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });
});

test('les adresses IP : IPv4 entière, IPv6 par réseau de 64 bits', () => {
  assert.equal(ipKey('link', '::ffff:192.0.2.7'), 'link:ip:192.0.2.7');
  assert.equal(ipKey('link', '2001:db8:0:12::1'), ipKey('link', '2001:0db8:0000:0012:ffff:1:2:3'));
  assert.notEqual(ipKey('link', '2001:db8:0:12::1'), ipKey('link', '2001:db8:0:13::1'));
});

test('une adresse privée est celle de tout un bureau : dix fois plus d’essais, et le compte reste protégé', async () => {
  for (const ip of ['10.1.2.3', '172.17.0.1', '172.31.255.255', '192.168.1.20', '127.0.0.1', '::1', 'fd00::1', 'fc12:3::4', '::ffff:172.18.0.1', 'fd00::1%eth0']) assert.equal(ipLimit('password', ip), 500, ip);
  for (const ip of ['172.15.0.1', '172.32.0.1', '11.0.0.1', '193.168.1.1', '2001:db8::1', 'fe00::1', '::ffff:8.8.8.8', 'inconnue']) assert.equal(ipLimit('password', ip), 50, ip);
  const server = await testServer();
  await server.admin();
  const office = server.browser();
  office.ip = '172.17.0.1';
  // Cinquante mots de passe manqués par des collègues : les autres entrent encore.
  await server.sql(`insert into auth.attempts (key) select $1 from generate_series(1, 60)`, [ipKey('password', office.ip)]);
  await office.ok('POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });
  await server.sql(`insert into auth.attempts (key) select $1 from generate_series(1, 440)`, [ipKey('password', office.ip)]);
  await office.refused('rate', 'POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });
  // Sur un même compte, dix essais comme partout.
  await server.sql('delete from auth.attempts');
  for (let index = 0; index < 10; index++) await office.refused('auth', 'POST', '/auth/login', { email: 'admin@exemple.fr', password: 'pas le bon' });
  await office.refused('rate', 'POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });
});

test('une demande qui vient d’un autre site est refusée, avec ou sans session', async () => {
  const server = await testServer();
  const admin = await server.admin();
  const send = (headers: Record<string, string>) => admin.send<ApiError>('PATCH', '/me', { displayName: 'Piraté' }, headers);
  for (const site of ['cross-site', 'same-site', 'none']) assert.equal((await send({ 'sec-fetch-site': site })).status, 403, site);
  // Sans Sec-Fetch-Site (page en HTTP simple) : Origin décide.
  const old = (origin?: string) => fetch(`${server.url}/api/auth/login`, {
    method: 'POST', body: JSON.stringify({ email: 'admin@exemple.fr', password: PASSWORD }),
    headers: { 'content-type': 'application/json', 'x-forwarded-host': 'bim.local:8080', 'x-forwarded-for': '203.0.113.200', ...(origin ? { origin } : {}) },
  });
  assert.equal((await old()).status, 403);
  assert.equal((await old('http://pirate.example')).status, 403);
  assert.equal((await old('null')).status, 403);
  assert.equal((await old('http://bim.local:8080')).status, 200);
  assert.equal((await admin.ok<Me>('GET', '/me')).displayName, 'Admin');
  // Un formulaire d'un autre site ne sait pas envoyer du JSON sans demander la permission.
  assert.equal((await admin.send('PATCH', '/me', { displayName: 'X' }, { 'content-type': 'text/plain' })).status, 400);
});

test('le cookie : illisible par les scripts, et lié au site en HTTPS', async () => {
  const server = await testServer();
  await server.admin();
  const login = (headers: Record<string, string>) => server.browser().send('POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD }, headers);
  const secure = (await login({})).headers.getSetCookie()[0]!;
  assert.match(secure, /^__Host-session=/);
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000']) assert.ok(secure.includes(attribute), attribute);
  const plain = (await login({ 'x-forwarded-proto': 'http' })).headers.getSetCookie()[0]!;
  assert.match(plain, /^session=/);
  assert.ok(plain.includes('HttpOnly') && !plain.includes('Secure'));
});

test('changer son mot de passe ferme les autres sessions, pas la sienne', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const phone = server.browser();
  await phone.ok('POST', '/auth/login', { email: alice.email, password: PASSWORD });
  await alice.refused('auth', 'POST', '/me/password', { current: 'pas le bon', next: 'un nouveau mot de passe' });
  await alice.refused('invalid', 'POST', '/me/password', { current: PASSWORD, next: 'court' });
  await alice.refused('invalid', 'POST', '/me/password', { current: PASSWORD, next: 'aaaaaaaaaaaa' });
  assert.equal((await phone.send('GET', '/me')).status, 200);
  await alice.ok('POST', '/me/password', { current: PASSWORD, next: 'un nouveau mot de passe' });
  assert.equal((await alice.send('GET', '/me')).status, 200);
  await phone.refused('auth', 'GET', '/me');
  await phone.refused('auth', 'POST', '/auth/login', { email: alice.email, password: PASSWORD });
  await phone.ok('POST', '/auth/login', { email: alice.email, password: 'un nouveau mot de passe' });
  await alice.ok('POST', '/me/sessions/close');
  await phone.refused('auth', 'GET', '/me');
});

test('se déconnecter efface la session elle-même, pas seulement le cookie', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const copy = new Map(alice.cookies);
  await alice.ok('POST', '/auth/logout');
  assert.equal(alice.cookies.size, 0);
  alice.cookies = copy;
  await alice.refused('auth', 'GET', '/me');
  await server.browser().ok('POST', '/auth/logout');
});

test('une session expire, et se prolonge quand elle sert', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  await server.sql(`update auth.sessions set last_used_at = now() - interval '1 day', expires_at = now() + interval '1 day' where user_id = $1`, [alice.id]);
  const answer = await alice.send('GET', '/me');
  assert.equal(answer.headers.getSetCookie().length, 1);
  const [session] = await server.sql<{ days: number }>(`select extract(day from expires_at - now())::int as days from auth.sessions where user_id = $1`, [alice.id]);
  assert.ok(session!.days >= 29);
  await server.sql(`update auth.sessions set expires_at = now() where user_id = $1`, [alice.id]);
  await alice.refused('auth', 'GET', '/me');
});

test('mot de passe oublié : un lien d’une heure, une fois, qui ferme toutes les sessions', async () => {
  const server = await testServer({ mail: 'works' });
  const admin = await server.admin();
  const browser = server.browser();
  assert.deepEqual(await browser.ok('POST', '/auth/forgot', { email: 'admin@exemple.fr' }), { ok: true });
  assert.deepEqual(await browser.ok('POST', '/auth/forgot', { email: 'personne@exemple.fr' }), { ok: true });
  assert.equal(server.mails.length, 1);
  const mail = server.mails[0]!;
  assert.match(mail.text, /https:\/\/bim\.exemple\.fr\/app\/compte\.html#mot-de-passe=/);
  const token = tokenOf(mail.text);
  // Un mot de passe refusé ne gâche pas le lien.
  await browser.refused('invalid', 'POST', '/auth/reset', { token, password: 'court' });
  await browser.ok('POST', '/auth/reset', { token, password: 'un nouveau mot de passe' });
  await browser.refused('not-found', 'POST', '/auth/reset', { token, password: 'encore un autre mot de passe' });
  await admin.refused('auth', 'GET', '/me');
  await browser.ok('POST', '/auth/login', { email: 'admin@exemple.fr', password: 'un nouveau mot de passe' });

  await browser.ok('POST', '/auth/forgot', { email: 'admin@exemple.fr' });
  await server.sql(`update auth.tokens set expires_at = now()`);
  await browser.refused('not-found', 'POST', '/auth/reset', { token: tokenOf(server.mails[1]!.text), password: 'un nouveau mot de passe' });
});

test('l’hôte d’une requête ne change pas l’adresse des liens envoyés par e-mail', async () => {
  const server = await testServer({ mail: 'works' });
  await server.admin();
  await server.browser().send('POST', '/auth/forgot', { email: 'admin@exemple.fr' }, { 'x-forwarded-host': 'pirate.example', host: 'pirate.example' });
  const links = server.mails[0]!.text.match(/https?:\/\/\S+/g)!;
  assert.deepEqual(links.map((link) => new URL(link).origin), ['https://bim.exemple.fr']);
  assert.ok(!server.mails[0]!.text.includes('pirate'));
});

test('le compte : nom, outils ajoutés à la barre et retirés', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const me = await alice.ok<Me>('PATCH', '/me', { displayName: ' Alice B. ', revealed: ['conflits', 'conflits'], removed: ['couleurs'] });
  assert.deepEqual([me.displayName, me.revealed, me.removed, me.email, me.instanceAdmin], ['Alice B.', ['conflits'], ['couleurs'], 'alice@exemple.fr', false]);
  // L'un sans l'autre : l'autre reste.
  assert.deepEqual((await alice.ok<Me>('PATCH', '/me', { revealed: [] })).removed, ['couleurs']);
  for (const wrong of [{ revealed: ['inconnu'] }, { removed: ['inconnu'] }]) await alice.refused('invalid', 'PATCH', '/me', wrong);
  await alice.refused('invalid', 'PATCH', '/me', { displayName: '' });
  // Ce qu'on ne sait pas changer est ignoré, jamais écrit.
  assert.equal((await alice.ok<Me>('PATCH', '/me', { instanceAdmin: true, email: 'autre@exemple.fr' })).instanceAdmin, false);
});

test('tout ce qui n’est pas ouvert demande une session, même une adresse qui n’existe pas', async () => {
  const server = await testServer();
  const id = unknownId();
  for (const [method, path] of [['GET', '/me'], ['PATCH', '/me'], ['DELETE', '/me'], ['GET', '/projects'], ['POST', '/companies'], ['GET', `/companies/${id}`], ['GET', `/companies/${id}/activity.csv`], ['PATCH', `/teams/${id}`],
    ['DELETE', `/projects/${id}`], ['GET', '/chantier/topics'], ['POST', '/chantier/push'], ['GET', '/instance/users'], ['PATCH', `/instance/companies/${id}`], ['GET', '/inconnue']] as const) {
    await server.browser().refused('auth', method, path, method === 'GET' ? undefined : {});
  }
});

test('le journal n’a ni mot de passe, ni jeton, ni cookie, ni paramètre d’adresse', async () => {
  const server = await testServer({ mail: 'fails' });
  const admin = await server.admin();
  await admin.ok('GET', `/companies/${companyOf(admin)}/activity?action=sign-in`);
  await admin.send('POST', '/auth/login', { email: 'admin@exemple.fr', password: PASSWORD });
  await admin.send('POST', '/auth/forgot', { email: 'admin@exemple.fr' });
  const lines = JSON.stringify(server.lines.filter((line) => line.event !== 'setup'));
  assert.ok(lines.includes('/api/auth/login') && lines.includes(personalOf(admin)) === false);
  for (const secret of [PASSWORD, ...admin.cookies.values(), 'action=sign-in', 'scrypt$']) assert.ok(!lines.includes(secret), secret);
});

test('les réglages contradictoires arrêtent le serveur avec une phrase claire', () => {
  const base = { DATABASE_URL: 'postgres://u:p@h/b', API_DB_PASSWORD: 'x' };
  const refuse = (env: Record<string, string>, pattern: RegExp) => assert.throws(() => readConfig(env), (error) => error instanceof ConfigError && pattern.test(error.message));
  refuse({}, /DATABASE_URL/);
  refuse({ DATABASE_URL: base.DATABASE_URL }, /API_DB_PASSWORD/);
  refuse({ ...base, SMTP_URL: 'smtp://x' }, /PUBLIC_URL/);
  refuse({ ...base, REGISTRATION: 'open' }, /SMTP_URL/);
  refuse({ ...base, REGISTRATION: 'oui' }, /REGISTRATION/);
  refuse({ ...base, PUBLIC_URL: 'bim.exemple.fr' }, /PUBLIC_URL/);
  refuse({ ...base, DEFAULT_STORAGE_GB: 'beaucoup' }, /DEFAULT_STORAGE_GB/);
  refuse({ DATABASE_URL: base.DATABASE_URL, API_DB_PASSWORD_FILE: '/nulle/part' }, /illisible/);
  refuse({ ...base, S3_ENDPOINT: 'http://storage:8333' }, /S3_ACCESS_KEY/);
  refuse({ ...base, AI_URL: 'https://api.exemple.fr/v1' }, /AI_MODEL/);
  refuse({ ...base, AI_URL: 'https://cle:secrete@api.exemple.fr/v1', AI_MODEL: 'm' }, /^(?!.*secrete).*AI_URL/);
  const config = readConfig({ PGHOST: 'db', PGUSER: 'viewer', PGPASSWORD: 'a/b@c', PGDATABASE: 'bim', API_DB_PASSWORD: 'd:e', SMTP_URL: 'smtp://x', PUBLIC_URL: 'https://bim.exemple.fr/', DEFAULT_PERSONAL_STORAGE_GB: '0,5' });
  assert.deepEqual([config.registration, config.publicUrl, config.personalLimits], ['open', 'https://bim.exemple.fr', { tokens: 0, storage: 512 * 1024 ** 2 }]);
  assert.equal(new URL(config.ownerUrl).password, 'a%2Fb%40c');
  assert.equal(new URL(config.apiUrl).username, 'api');
});

test('une valeur vide compte comme absente, et une valeur donnée passe avant son fichier', () => {
  const folder = mkdtempSync(join(tmpdir(), 'reglages-'));
  after(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, 'cle'), 'du-fichier\n');
  // Ce que compose.yaml donne à l'API : tout est nommé, presque tout est vide.
  const compose = {
    PUBLIC_URL: '', DATABASE_URL: '', PGHOST: 'db', PGDATABASE: 'viewer', PGUSER: 'viewer', PGPASSWORD_FILE: join(folder, 'cle'), API_DB_PASSWORD_FILE: join(folder, 'cle'),
    S3_ENDPOINT: 'http://storage:8333', S3_PUBLIC_URL: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: ' ', S3_ACCESS_KEY_FILE: join(folder, 'cle'), S3_SECRET_KEY_FILE: join(folder, 'cle'),
    REGISTRATION: '', SMTP_URL: '', MAIL_FROM: '', AI_URL: '', AI_KEY: '', AI_MODEL: '', AI_NAME: '',
  };
  const local = readConfig(compose);
  assert.deepEqual(local.storage, { endpoint: 'http://storage:8333', publicUrl: null, region: 'us-east-1', bucket: 'viewer-bim', accessKey: 'du-fichier', secretKey: 'du-fichier' });
  assert.deepEqual([local.ai, local.registration, local.publicUrl], [null, 'approval', null]);
  const hosted = readConfig({ ...compose, S3_ENDPOINT: 'https://s3.exemple.fr/', S3_ACCESS_KEY: 'directe', S3_SECRET_KEY: 'directe', S3_ACCESS_KEY_FILE: '/nulle/part' });
  assert.deepEqual([hosted.storage!.endpoint, hosted.storage!.accessKey, hosted.storage!.secretKey], ['https://s3.exemple.fr', 'directe', 'directe']);

  const ai = (AI_URL: string) => readConfig({ ...compose, AI_URL, AI_MODEL: 'un-modele' }).ai!;
  assert.deepEqual(ai('https://api.exemple.fr/v1'), { url: 'https://api.exemple.fr/v1/chat/completions', key: '', model: 'un-modele', name: 'api.exemple.fr' });
  assert.equal(ai('http://host.docker.internal:11434/v1/').url, 'http://host.docker.internal:11434/v1/chat/completions');
  assert.equal(ai('https://api.exemple.fr/v1/chat/completions').url, 'https://api.exemple.fr/v1/chat/completions');
});
