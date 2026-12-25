// À qui appartient une adresse : ce qu'une invitation prouve, et ce qu'elle ne prouve pas.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CreatedInvitation, InstanceUser, Invitation, InvitationPreview, Me, ProjectMember, ProjectSummary } from '../../src/platform/contract.ts';
import { companyOf, newProject, PASSWORD, personalOf, testServer, tokenOf, type Person, type TestServer } from './helpers.ts';

const TARGET = 'cible@exemple.fr', OTHER = 'un autre mot de passe';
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
  assert.equal((await thief.ok<InvitationPreview>('POST', '/invitations/preview', { token: tokenOf(link) })).approval, true);
  assert.deepEqual(await thief.ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD }), PENDING);
  assert.equal(thief.cookies.size, 0);
  await thief.refused('forbidden', 'POST', '/auth/login', { email: TARGET, password: PASSWORD });
  assert.equal((await alice.ok<ProjectMember[]>('GET', `/projects/${tower.id}/members`)).find((person) => person.email === TARGET)!.pending, true);
  // L'administrateur voit qui invite et tout ce que le compte ouvrirait.
  const [user] = await waiting(server);
  assert.deepEqual([user!.email, user!.waiting], [TARGET, ['Appât (invitation de Mallory)', 'Tour A (Dupont)']]);
  // Refusée : le compte part, et l'invitation avec lui.
  await (await server.admin()).ok('POST', `/instance/users/${user!.id}/reject`);
  assert.deepEqual(await mallory.ok('GET', `/companies/${personalOf(mallory)}/invitations`), []);
});

test('sans e-mail : le compte validé entre dans tout ce qu’il a accepté', async () => {
  const server = await testServer();
  const { alice, mallory, trap } = await awaited(server), dupont = companyOf(alice);
  const invite = () => alice.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: TARGET, role: 'member' });
  const { link } = await invite(), target = server.browser();
  assert.deepEqual(await target.ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD }), PENDING);
  await target.refused('not-found', 'POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD });
  assert.deepEqual((await alice.ok<Invitation[]>('GET', `/companies/${dupont}/invitations`)).map((item) => item.accepted), [true]);
  // Une deuxième invitation rejoint la même demande avec le même mot de passe, et n'en change jamais le mot de passe.
  const second = await inviteToTrap(mallory, trap);
  await target.refused('conflict', 'POST', '/invitations/accept', { token: tokenOf(second.link), displayName: 'X', password: OTHER });
  assert.deepEqual(await target.ok('POST', '/invitations/accept', { token: tokenOf(second.link), displayName: 'X', password: PASSWORD }), PENDING);
  await server.approve(TARGET);
  const me = await target.ok<Me>('POST', '/auth/login', { email: TARGET, password: PASSWORD });
  assert.deepEqual([me.displayName, me.companies.map((company) => company.name).sort()], ['Cible', ['Dupont', 'Personnel']]);
  assert.deepEqual(await names(target), ['Appât', 'Tour A']);
  assert.deepEqual(await alice.ok('GET', `/companies/${dupont}/invitations`), []);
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
  assert.equal((await target.ok<InvitationPreview>('POST', '/invitations/preview', { token: tokenOf(mail.text) })).approval, false);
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
