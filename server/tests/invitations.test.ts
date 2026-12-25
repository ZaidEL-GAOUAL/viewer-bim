// À qui appartient une adresse : ce qu'une invitation prouve, et ce qu'elle ne prouve pas.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CreatedInvitation, InstanceUser, Invitation, InvitationPreview, Me, ProjectMember, ProjectSummary, Team } from '../../src/platform/contract.ts';
import { companyOf, enter, newProject, PASSWORD, personalOf, testServer, tokenOf, type Person, type TestServer } from './helpers.ts';

const TARGET = 'cible@exemple.fr';
const PENDING = { status: 'pending-approval' };

/** Une entreprise attend quelqu'un à cette adresse dans un de ses projets ; une autre personne, sans rapport avec elle, a un compte. */
async function awaited(server: TestServer) {
  const alice = await server.person('Alice', 'Dupont'), mallory = await server.person('Mallory');
  const tower = await newProject(alice, companyOf(alice), 'Tour A');
  await alice.ok('POST', `/projects/${tower.id}/members`, { email: TARGET, role: 'admin' });
  const trap = await newProject(mallory, personalOf(mallory), 'Appât');
  return { alice, mallory, tower, trap };
}
const inviteToTrap = (mallory: Person, trap: ProjectSummary) =>
  mallory.ok<CreatedInvitation>('POST', `/companies/${personalOf(mallory)}/invitations`, { email: TARGET, projectId: trap.id, projectRole: 'guest' });
const waiting = async (server: TestServer) => (await (await server.admin()).ok<InstanceUser[]>('GET', '/instance/users')).filter((user) => user.status === 'pending');
const names = async (person: Person | ReturnType<TestServer['browser']>) => (await person.ok<ProjectSummary[]>('GET', '/projects')).map((project) => project.name).sort();

test('qui invite une adresse ne devient pas cette personne : sans e-mail, l’administrateur du serveur valide le compte', async () => {
  const server = await testServer();
  const { alice, mallory, tower, trap } = await awaited(server);
  const { link } = await inviteToTrap(mallory, trap);
  const thief = server.browser();
  assert.deepEqual(await thief.ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD }), PENDING);
  assert.equal(thief.cookies.size, 0);
  await thief.refused('auth', 'POST', '/auth/login', { email: TARGET, password: PASSWORD });
  await thief.refused('auth', 'POST', '/invitations/accept', { token: tokenOf(link), password: PASSWORD });
  assert.equal((await alice.ok<ProjectMember[]>('GET', `/projects/${tower.id}/members`)).find((person) => person.email === TARGET)!.pending, true);
  // L'administrateur voit qui invite et tout ce que le compte ouvrirait. Validé, le compte n'a toujours pas le mot de passe du voleur.
  const [user] = await waiting(server);
  assert.deepEqual([user!.email, user!.waiting], [TARGET, ['Appât (invitation de Mallory)', 'Tour A (Dupont)']]);
  await server.approve(TARGET);
  await thief.refused('auth', 'POST', '/auth/login', { email: TARGET, password: PASSWORD });
});

test('l’administrateur ne valide que ce qu’il a vu, rôle compris', async () => {
  const server = await testServer(), admin = await server.admin();
  const { mallory } = await awaited(server), bruno = await server.person('Bruno', 'Piège');
  await server.browser().ok('POST', '/auth/register', { displayName: 'Cible', email: TARGET });
  const [seen] = await waiting(server);
  // Pendant qu'il lit, quelqu'un invite cette adresse et accepte à sa place.
  const { link } = await bruno.ok<CreatedInvitation>('POST', `/companies/${companyOf(bruno)}/invitations`, { email: TARGET, role: 'owner' });
  await mallory.ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'X' });
  assert.match((await admin.refused('conflict', 'POST', `/instance/users/${seen!.id}/approve`, { waiting: seen!.waiting })).error, /vient de changer/);
  await admin.refused('invalid', 'POST', `/instance/users/${seen!.id}/approve`, {});
  const [now] = await waiting(server);
  assert.deepEqual([now!.status, now!.waiting], ['pending', ['Piège, comme propriétaire (invitation de Bruno)', 'Tour A (Dupont)']]);
});

test('une demande refusée part avec l’invitation qui l’a faite', async () => {
  const server = await testServer(), { mallory, trap } = await awaited(server);
  await server.browser().ok('POST', '/invitations/accept', { token: tokenOf((await inviteToTrap(mallory, trap)).link), displayName: 'Cible' });
  await (await server.admin()).ok('POST', `/instance/users/${(await waiting(server))[0]!.id}/reject`);
  assert.deepEqual(await mallory.ok('GET', `/companies/${personalOf(mallory)}/invitations`), []);
});

test('sans e-mail : le compte validé entre dans tout ce qu’il a accepté', async () => {
  const server = await testServer();
  const { alice, mallory, trap } = await awaited(server), dupont = companyOf(alice);
  const { link } = await alice.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: TARGET, role: 'member' });
  const target = server.browser(), accept = (of: string | null) => target.ok('POST', '/invitations/accept', { token: tokenOf(of), displayName: 'Cible' });
  assert.deepEqual([await accept(link), await accept(link)], [PENDING, PENDING]);
  assert.deepEqual((await alice.ok<Invitation[]>('GET', `/companies/${dupont}/invitations`)).map((item) => item.accepted), [true]);
  await accept((await inviteToTrap(mallory, trap)).link);
  const me = await enter(target, TARGET, await server.approve(TARGET));
  assert.deepEqual([me.displayName, me.companies.map((company) => company.name).sort()], ['Cible', ['Dupont', 'Personnel']]);
  assert.deepEqual(await names(target), ['Appât', 'Tour A']);
  assert.deepEqual(await alice.ok('GET', `/companies/${dupont}/invitations`), []);
  await target.refused('not-found', 'POST', '/invitations/preview', { token: tokenOf(link) });
});

test('sans e-mail : un lien d’invitation n’apprend pas si l’adresse a un compte', async () => {
  const server = await testServer();
  const { alice, mallory, trap } = await awaited(server);
  /** Tout ce que peut voir une personne qui s'invite elle-même au nom d'une autre. */
  const seen = async (email: string) => {
    const { link } = await mallory.ok<CreatedInvitation>('POST', `/companies/${personalOf(mallory)}/invitations`, { email, projectId: trap.id, projectRole: 'guest' });
    const token = tokenOf(link), stranger = server.browser(), steps: unknown[] = [];
    const look = async () => {
      steps.push({ ...await stranger.ok<InvitationPreview>('POST', '/invitations/preview', { token }), email: '' });
      const [listed] = (await mallory.ok<Invitation[]>('GET', `/companies/${personalOf(mallory)}/invitations`)).filter((item) => item.email === email);
      steps.push([listed!.accepted, Date.parse(listed!.expiresAt) > Date.now() + 8 * 86_400_000]);
    };
    await look();
    steps.push(await stranger.refused('auth', 'POST', '/invitations/accept', { token, password: 'au hasard, bien long' }));
    const start = performance.now();
    steps.push(await stranger.ok('POST', '/invitations/accept', { token, displayName: 'X' }));
    assert.ok(performance.now() - start >= 249);
    await look();
    return steps;
  };
  const known = await seen(alice.email);
  assert.deepEqual(known, await seen('personne@exemple.fr'));
  assert.deepEqual((known[0] as InvitationPreview).hasAccount, null);
  // Et rien n'est arrivé à Alice, qui peut encore accepter elle-même.
  assert.deepEqual(await names(alice), ['Tour A']);
  const { link } = await mallory.ok<CreatedInvitation>('POST', `/companies/${personalOf(mallory)}/invitations`, { email: alice.email, projectId: trap.id, projectRole: 'guest' });
  await server.browser().ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'X' });
  assert.equal((await server.browser().ok<Me>('POST', '/invitations/accept', { token: tokenOf(link), password: PASSWORD })).displayName, 'Alice');
  assert.deepEqual(await names(alice), ['Appât', 'Tour A']);
});

test('ce qu’un autre a accepté à sa place ne suit pas une personne qui prouve son adresse', async () => {
  const server = await testServer(), admin = await server.admin();
  const { mallory, trap } = await awaited(server);
  await server.browser().ok('POST', '/invitations/accept', { token: tokenOf((await inviteToTrap(mallory, trap)).link), displayName: 'Faux nom' });
  const { link } = await admin.ok<CreatedInvitation>('POST', `/companies/${companyOf(admin)}/invitations`, { email: TARGET, role: 'member' });
  const target = server.browser();
  const me = await target.ok<Me>('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD });
  assert.deepEqual([me.displayName, await names(target)], ['Cible', ['Tour A']]);
});

test('retirée ou rétrogradée, une personne ne revient pas avec une autre invitation', async () => {
  const server = await testServer({ mail: 'works' });
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice), tower = await newProject(alice, dupont, 'Tour A');
  const invite = async (body: object) => {
    await alice.ok('POST', `/companies/${dupont}/invitations`, { email: TARGET, ...body });
    return tokenOf(server.mails.at(-1)!.text);
  };
  const target = server.browser(), dead = (token: string) => target.refused('not-found', 'POST', '/invitations/accept', { token, password: PASSWORD });
  const first = await invite({ role: 'admin' }), second = await invite({ role: 'admin', projectId: tower.id, projectRole: 'admin' });
  const { id } = await target.ok<Me>('POST', '/invitations/accept', { token: first, displayName: 'Cible', password: PASSWORD });
  await alice.ok('PATCH', `/companies/${dupont}/members/${id}`, { role: 'member' });
  await dead(second);
  // Dans un projet aussi, où l'on peut être invité par l'entreprise et ajouté directement.
  const editor = await invite({ projectId: tower.id, projectRole: 'editor' });
  const { id: memberId } = await alice.ok<ProjectMember>('POST', `/projects/${tower.id}/members`, { email: TARGET, role: 'editor' });
  await alice.ok('PATCH', `/projects/${tower.id}/members/${memberId}`, { role: 'guest' });
  await dead(editor);
  const guest = await invite({ projectId: tower.id, projectRole: 'guest' });
  await alice.ok('DELETE', `/projects/${tower.id}/members/${memberId}`);
  await dead(guest);
  // Une équipe quittée ne revient pas non plus ; le reste de l'invitation, si.
  const team = await alice.ok<Team>('POST', `/companies/${dupont}/teams`, { name: 'Structure' });
  await alice.ok('PATCH', `/teams/${team.id}`, { members: [id] });
  await alice.ok('PATCH', `/companies/${dupont}/members/${id}`, { role: 'admin' });
  await server.sql(`insert into public.invitations (organisation_id, token_hash, email, role, team_id, created_by, expires_at, proven) values ($1, sha256($2::bytea), $3, 'member', $4, $5, now() + interval '1 day', true)`, [dupont, 'B'.repeat(43), TARGET, team.id, alice.id]);
  await alice.ok('PATCH', `/teams/${team.id}`, { members: [] });
  await target.ok('POST', '/invitations/accept', { token: 'B'.repeat(43), password: PASSWORD });
  assert.deepEqual((await alice.ok<Team[]>('GET', `/companies/${dupont}/teams`))[0]!.members, []);
  const last = await invite({ projectId: tower.id, projectRole: 'guest' });
  await alice.ok('DELETE', `/companies/${dupont}/members/${id}`);
  await dead(last);
  assert.deepEqual(await names(target), []);
});

test('par e-mail : le lien n’est rendu à personne d’autre, et l’ouvrir suffit', async () => {
  const server = await testServer({ mail: 'works', env: { REGISTRATION: 'approval' } });
  const { mallory, trap } = await awaited(server);
  const created = await inviteToTrap(mallory, trap);
  assert.deepEqual([created.link, created.emailed], [null, true]);
  const mail = server.mails.at(-1)!;
  assert.equal(mail.to, TARGET);
  assert.ok(!JSON.stringify([created, await mallory.ok('GET', `/companies/${personalOf(mallory)}/invitations`)]).includes(tokenOf(mail.text)));
  const target = server.browser();
  assert.equal((await target.ok<InvitationPreview>('POST', '/invitations/preview', { token: tokenOf(mail.text) })).hasAccount, false);
  assert.equal((await target.ok<Me>('POST', '/invitations/accept', { token: tokenOf(mail.text), displayName: 'Cible', password: PASSWORD })).email, TARGET);
  assert.deepEqual(await names(target), ['Appât', 'Tour A']);
});

test('un e-mail qui ne part pas : pas de lien à la place, et pas d’invitation', async () => {
  const server = await testServer({ mail: 'fails', env: { REGISTRATION: 'approval' } });
  const { mallory, trap } = await awaited(server);
  const refusal = await mallory.refused('unavailable', 'POST', `/companies/${personalOf(mallory)}/invitations`, { email: TARGET, projectId: trap.id, projectRole: 'guest' });
  assert.ok(!JSON.stringify(refusal).includes('#'));
  assert.deepEqual(await mallory.ok('GET', `/companies/${personalOf(mallory)}/invitations`), []);
});

test('l’administrateur du serveur invite sans avoir à valider ensuite', async () => {
  const server = await testServer(), admin = await server.admin();
  const { link } = await admin.ok<CreatedInvitation>('POST', `/companies/${companyOf(admin)}/invitations`, { email: TARGET, role: 'member' });
  const target = server.browser();
  assert.equal((await target.ok<Me>('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD })).displayName, 'Cible');
});

test('ajouter une adresse à son projet n’apprend pas qui a un compte', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont'), bruno = await server.person('Bruno'), marie = await server.member(alice, companyOf(alice), 'Marie', 'member');
  const mine = await newProject(bruno, personalOf(bruno), 'Sonde');
  const add = async (email: string) => { const { id: _id, email: _email, ...rest } = await bruno.ok<ProjectMember>('POST', `/projects/${mine.id}/members`, { email, role: 'guest' }); return rest; };
  assert.deepEqual(await add(marie.email), await add('personne@exemple.fr'));
  const seen = async () => (await bruno.ok<ProjectMember[]>('GET', `/projects/${mine.id}/members`)).find((person) => person.email === marie.email)!;
  // La liste des projets et le suivi de chantier se lisent tout seuls : ce n'est pas encore entrer.
  await marie.ok('GET', '/projects');
  await marie.ok('GET', `/chantier/topics?projectId=${mine.id}`);
  assert.deepEqual([(await seen()).displayName, (await seen()).pending], [null, true]);
  await marie.ok('GET', `/projects/${mine.id}/files`);
  assert.deepEqual([(await seen()).displayName, (await seen()).pending], ['Marie', false]);
  // Dans sa propre entreprise, on la connaît.
  const tower = await newProject(alice, companyOf(alice), 'Tour A');
  assert.equal((await alice.ok<ProjectMember>('POST', `/projects/${tower.id}/members`, { email: marie.email, role: 'editor' })).displayName, 'Marie');
});

test('une entreprise de plus : l’administrateur du serveur, ou chacun si l’inscription est libre', async () => {
  const closed = await testServer(), alice = await closed.person('Alice', 'Dupont');
  await alice.ok('DELETE', `/companies/${companyOf(alice)}`, { password: PASSWORD });
  await alice.refused('forbidden', 'POST', '/companies', { name: 'Dupont', type: 'autre' });
  // La synchronisation du suivi de chantier n'est pas une autre porte.
  await alice.refused('forbidden', 'POST', '/chantier/push', { table: 'organisations', id: globalThis.crypto.randomUUID(), op: 'insert', fields: { name: 'Dupont' } });
  await (await closed.admin()).ok('POST', '/companies', { name: 'Dupont', type: 'autre' });
});

test('sortir d’un projet : chacun le peut seul, sauf son dernier administrateur', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont'), bruno = await server.person('Bruno'), zoe = await server.person('Zoé');
  const add = (by: Person, project: ProjectSummary, email: string, role: string) => by.ok<ProjectMember>('POST', `/projects/${project.id}/members`, { email, role });
  const leave = (project: ProjectSummary, member: ProjectMember) => `/projects/${project.id}/members/${member.id}`;
  // Ajoutée par un inconnu, elle s'en va, même administratrice : l'espace de Bruno garde le sien.
  const trap = await newProject(bruno, personalOf(bruno), 'Appât'), inside = await add(bruno, trap, alice.email, 'admin');
  await alice.ok('DELETE', leave(trap, inside));
  assert.deepEqual(await names(alice), []);
  assert.deepEqual(await names(bruno), ['Appât']);
  // Un invité ne retire que lui.
  const guest = await add(bruno, trap, zoe.email, 'guest'), other = await add(bruno, trap, alice.email, 'guest');
  await zoe.refused('forbidden', 'DELETE', leave(trap, other));
  await zoe.ok('DELETE', leave(trap, guest));
  // Bruno efface son compte ; Alice, dernière administratrice d'un projet partagé, ne peut plus partir.
  await bruno.ok('DELETE', leave(trap, other));
  const last = await add(bruno, trap, alice.email, 'admin');
  await add(bruno, trap, zoe.email, 'guest');
  await bruno.ok('DELETE', '/me', { password: PASSWORD });
  assert.match((await alice.refused('conflict', 'DELETE', leave(trap, last))).error, /seul administrateur/);
  const [second] = (await alice.ok<ProjectMember[]>('GET', `/projects/${trap.id}/members`)).filter((person) => person.email === zoe.email);
  await alice.ok('PATCH', leave(trap, second!), { role: 'admin' });
  await alice.ok('DELETE', leave(trap, last));
  assert.deepEqual(await names(zoe), ['Appât']);
});
