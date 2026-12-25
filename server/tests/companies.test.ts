// Entreprises, équipes, invitations, départs. Chaque route : un rôle admis, un rôle refusé, et quelqu'un d'une autre entreprise, pour
// qui un identifiant existant et un identifiant inventé ont la même réponse.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GIB, type CompanyDetail, type CreatedInvitation, type Invitation, type InvitationPreview, type Me, type Member, type ProjectSummary, type Team } from '../../src/platform/contract.ts';
import { companyOf, detail, newProject, PASSWORD, personalOf, sameAsUnknown, testServer, tokenOf, unknownId, type Person, type TestServer } from './helpers.ts';

/** Deux entreprises : Dupont (alice propriétaire, adam administrateur, marie membre) et Martin (bob). */
async function twoCompanies(server: TestServer) {
  const alice = await server.person('Alice', 'Dupont'), bob = await server.person('Bob', 'Martin');
  const dupont = companyOf(alice), martin = companyOf(bob);
  const adam = await server.member(alice, dupont, 'Adam', 'admin'), marie = await server.member(alice, dupont, 'Marie', 'member');
  return { alice, adam, marie, bob, dupont, martin };
}
const people = async (person: Person, company: string) => (await person.ok<Member[]>('GET', `/companies/${company}/members`)).map((member) => [member.displayName, member.role]);

test('lire et régler une entreprise', async () => {
  const server = await testServer();
  const { alice, adam, marie, bob, dupont } = await twoCompanies(server);
  const seen = await detail(marie, dupont);
  assert.deepEqual([seen.name, seen.type, seen.role, seen.members, seen.projects, seen.aiEnabled, seen.memberProjects, seen.suspended], ['Dupont', 'ingenierie', 'member', 3, 0, false, true, false]);
  assert.deepEqual(seen.limits, { tokens: 500_000, storage: 5 * GIB, tokensMax: 500_000, storageMax: 5 * GIB });

  const changed = await adam.ok<CompanyDetail>('PATCH', `/companies/${dupont}`, { name: 'Dupont & fils', type: 'architecture', modulesOff: ['conflits', 'planning'], aiEnabled: true, memberProjects: false, limits: { tokens: 1000 } });
  assert.deepEqual([changed.name, changed.type, changed.modulesOff, changed.aiEnabled, changed.memberProjects, changed.limits.tokens, changed.limits.storage], ['Dupont & fils', 'architecture', ['conflits', 'planning'], true, false, 1000, 5 * GIB]);
  assert.equal((await alice.ok<CompanyDetail>('PATCH', `/companies/${dupont}`, { limits: { tokens: null } })).limits.tokens, 500_000);
  await alice.refused('invalid', 'PATCH', `/companies/${dupont}`, { limits: { storage: 5 * GIB + 1 } });
  await alice.refused('invalid', 'PATCH', `/companies/${dupont}`, { limits: { storage: -1 } });
  await alice.refused('invalid', 'PATCH', `/companies/${dupont}`, { modulesOff: ['inconnu'] });
  // Le maximum appartient à l'administrateur du serveur : donné ici, il est ignoré.
  assert.equal((await alice.ok<CompanyDetail>('PATCH', `/companies/${dupont}`, { tokensMax: 9e9, limits: { tokensMax: 9e9 } })).limits.tokensMax, 500_000);

  await marie.refused('forbidden', 'PATCH', `/companies/${dupont}`, { name: 'x' });
  await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}`, dupont);
  await sameAsUnknown(bob, 'PATCH', (id) => `/companies/${id}`, dupont, { name: 'x' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/companies/${id}`, dupont, { password: PASSWORD });
  await bob.refused('not-found', 'GET', '/companies/pas-un-identifiant');
});

test('l’espace personnel : 1 Gio, sans jetons, une seule personne', async () => {
  const server = await testServer();
  const alice = await server.person('Alice');
  const personal = personalOf(alice);
  assert.deepEqual((await detail(alice, personal)).limits, { tokens: 0, storage: GIB, tokensMax: 0, storageMax: GIB });
  await alice.refused('invalid', 'PATCH', `/companies/${personal}`, { limits: { tokens: 1 } });
  await alice.refused('conflict', 'POST', `/companies/${personal}/invitations`, { email: 'x@exemple.fr', role: 'member' });
  await alice.refused('conflict', 'POST', `/companies/${personal}/teams`, { name: 'x' });
  await alice.refused('conflict', 'DELETE', `/companies/${personal}/members/${alice.id}`);
  await alice.refused('conflict', 'PATCH', `/companies/${personal}/members/${alice.id}`, { role: 'member' });
  await alice.refused('conflict', 'DELETE', `/companies/${personal}`, { password: PASSWORD });
  // Un invité de projet, lui, peut recevoir un lien.
  const project = await newProject(alice, personal, 'Maison');
  const { link } = await alice.ok<CreatedInvitation>('POST', `/companies/${personal}/invitations`, { email: 'ami@exemple.fr', projectId: project.id, projectRole: 'guest' });
  const preview = await server.browser().ok<InvitationPreview>('POST', '/invitations/preview', { token: tokenOf(link) });
  assert.deepEqual(preview, { email: 'ami@exemple.fr', companyName: null, projectName: 'Maison', invitedBy: 'Alice', hasAccount: false, approval: true });
});

test('une entreprise par personne : en créer d’autres contournerait les limites', async () => {
  const server = await testServer({ mail: 'works', env: { REGISTRATION: 'open' } });
  const alice = await server.person('Alice');
  // Deux demandes ensemble : une seule passe.
  const answers = await Promise.all(['Un', 'Deux'].map((name) => alice.send<CompanyDetail>('POST', '/companies', { name, type: 'architecture' })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 403]);
  const company = answers.find((answer) => answer.status === 201)!.body;
  assert.deepEqual([company.role, company.modulesOff], ['owner', ['conflits']]);
  assert.match((await alice.refused('forbidden', 'POST', '/companies', { name: 'Trois', type: 'autre' })).error, /déjà une entreprise/);
  // La céder n'en rend pas une autre.
  const zoe = await server.member(alice, company.id, 'Zoé', 'owner');
  await alice.ok('PATCH', `/companies/${company.id}/members/${alice.id}`, { role: 'member' });
  await alice.refused('forbidden', 'POST', '/companies', { name: 'Trois', type: 'autre' });
  await zoe.refused('forbidden', 'POST', '/companies', { name: 'Quatre', type: 'autre' });
  // Par le suivi de chantier non plus.
  await alice.refused('forbidden', 'POST', '/chantier/push', { table: 'organisations', id: unknownId(), op: 'insert', fields: { name: 'Cinq' } });
  const admin = await server.admin();
  await admin.ok('POST', '/companies', { name: 'Cliente', type: 'autre' });
});

test('les personnes d’une entreprise', async () => {
  const server = await testServer();
  const { alice, adam, marie, bob, dupont } = await twoCompanies(server);
  assert.deepEqual(await people(marie, dupont), [['Alice', 'owner'], ['Adam', 'admin'], ['Marie', 'member']]);
  // La dernière visite n'est montrée qu'aux administrateurs.
  assert.ok((await marie.ok<Member[]>('GET', `/companies/${dupont}/members`)).every((member) => member.lastSeenAt === null));
  assert.ok((await adam.ok<Member[]>('GET', `/companies/${dupont}/members`)).every((member) => member.lastSeenAt !== null));
  await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}/members`, dupont);

  await adam.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'admin', profile: 'economiste', tokenLimit: 10, storageLimit: 20 });
  assert.equal((await marie.ok<Me>('GET', '/me')).profile, 'economiste');
  await adam.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'member' });
  await marie.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${adam.id}`, { role: 'member' });
  await marie.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'owner' });
  // Un administrateur ne nomme pas de propriétaire et n'en touche pas un.
  await adam.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${adam.id}`, { role: 'owner' });
  await adam.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${alice.id}`, { role: 'member' });
  await adam.refused('forbidden', 'DELETE', `/companies/${dupont}/members/${alice.id}`);
  await sameAsUnknown(bob, 'PATCH', (id) => `/companies/${id}/members/${marie.id}`, dupont, { role: 'admin' });
  await sameAsUnknown(alice, 'PATCH', (id) => `/companies/${dupont}/members/${id}`, bob.id, { role: 'admin' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/companies/${id}/members/${marie.id}`, dupont);
  await sameAsUnknown(alice, 'DELETE', (id) => `/companies/${dupont}/members/${id}`, bob.id);
  await marie.refused('forbidden', 'DELETE', `/companies/${dupont}/members/${adam.id}`);
});

test('une entreprise garde toujours un propriétaire', async () => {
  const server = await testServer();
  const { alice, marie, dupont } = await twoCompanies(server);
  await alice.refused('conflict', 'PATCH', `/companies/${dupont}/members/${alice.id}`, { role: 'admin' });
  await alice.refused('conflict', 'DELETE', `/companies/${dupont}/members/${alice.id}`);
  const refusal = await alice.refused('conflict', 'DELETE', '/me', { password: PASSWORD, deleteCompanies: true });
  assert.match(refusal.error, /seul propriétaire de « Dupont »/);
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'owner' });
  // Deux propriétaires qui se retirent l'un l'autre au même moment : l'un des deux reste.
  const both = await Promise.all([
    alice.send('PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'member' }),
    marie.send('PATCH', `/companies/${dupont}/members/${alice.id}`, { role: 'member' }),
  ]);
  assert.equal(both.filter((answer) => answer.status === 200).length, 1, JSON.stringify(both.map((answer) => answer.body)));
  const [row] = await server.sql<{ owners: number }>(`select count(*)::int as owners from public.organisation_members where organisation_id = $1 and role = 'owner'`, [dupont]);
  assert.equal(row!.owners, 1);
});

test('partir : l’accès se ferme, les projets et les invitations faites restent à l’entreprise', async () => {
  const server = await testServer();
  const { alice, adam, marie, dupont } = await twoCompanies(server);
  const project = await newProject(marie, dupont, 'Tour A');
  const { link } = await adam.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: 'x@exemple.fr', role: 'member' });
  await marie.ok('DELETE', `/companies/${dupont}/members/${marie.id}`);
  await marie.refused('not-found', 'PATCH', `/projects/${project.id}`, { name: 'x' });
  assert.deepEqual(await marie.ok('GET', '/projects'), []);
  await marie.refused('not-found', 'GET', `/companies/${dupont}`);
  assert.deepEqual((await alice.ok<ProjectSummary[]>('GET', '/projects')).map((item) => [item.name, item.role]), [['Tour A', 'admin']]);
  // Une invitation ne vaut que tant que celui qui l'a faite pourrait la faire.
  await alice.ok('PATCH', `/companies/${dupont}/members/${adam.id}`, { role: 'member' });
  await server.browser().refused('not-found', 'POST', '/invitations/preview', { token: tokenOf(link) });
});

test('les équipes', async () => {
  const server = await testServer();
  const { alice, adam, marie, bob, dupont, martin } = await twoCompanies(server);
  const project = await newProject(alice, dupont, 'Tour A'), theirs = await newProject(bob, martin, 'Pont');
  const team = await adam.ok<Team>('POST', `/companies/${dupont}/teams`, { name: 'Structure' });
  assert.deepEqual([team.name, team.members, team.projects], ['Structure', [], []]);
  await adam.refused('conflict', 'POST', `/companies/${dupont}/teams`, { name: 'structure' });
  await marie.refused('forbidden', 'POST', `/companies/${dupont}/teams`, { name: 'x' });
  await sameAsUnknown(bob, 'POST', (id) => `/companies/${id}/teams`, dupont, { name: 'x' });

  assert.deepEqual(await marie.ok('GET', '/projects'), []);
  const changed = await adam.ok<Team>('PATCH', `/teams/${team.id}`, { name: 'Structures', members: [marie.id], projects: [{ projectId: project.id, role: 'editor' }] });
  assert.deepEqual([changed.name, changed.members, changed.projects], ['Structures', [marie.id], [{ projectId: project.id, name: 'Tour A', role: 'editor' }]]);
  assert.deepEqual((await marie.ok<ProjectSummary[]>('GET', '/projects')).map((item) => item.role), ['editor']);
  assert.deepEqual((await adam.ok<Member[]>('GET', `/companies/${dupont}/members`)).find((member) => member.userId === marie.id)!.teams, [team.id]);
  // Le rôle le plus fort l'emporte : une adhésion directe d'invité n'affaiblit pas celui de l'équipe.
  await alice.ok('POST', `/projects/${project.id}/members`, { email: marie.email, role: 'guest' });
  assert.equal((await marie.ok<ProjectSummary[]>('GET', '/projects'))[0]!.role, 'editor');

  // Ni la personne ni le projet d'une autre entreprise ; la même réponse que pour un identifiant inventé.
  for (const [body, invented] of [[{ members: [bob.id] }, { members: [unknownId()] }], [{ projects: [{ projectId: theirs.id, role: 'admin' }] }, { projects: [{ projectId: unknownId(), role: 'admin' }] }]]) {
    assert.deepEqual(await adam.refused('invalid', 'PATCH', `/teams/${team.id}`, body), await adam.refused('invalid', 'PATCH', `/teams/${team.id}`, invented));
  }
  assert.deepEqual((await marie.ok<Team[]>('GET', `/companies/${dupont}/teams`)).map((item) => item.members), [[marie.id]]);
  // Le nom d'un projet qu'un membre ne voit pas ne lui est pas donné par l'équipe.
  const secret = await newProject(alice, dupont, 'Confidentiel');
  const other = await adam.ok<Team>('POST', `/companies/${dupont}/teams`, { name: 'Direction' });
  await adam.ok('PATCH', `/teams/${other.id}`, { projects: [{ projectId: secret.id, role: 'guest' }] });
  assert.ok(!JSON.stringify(await marie.ok('GET', `/companies/${dupont}/teams`)).includes('Confidentiel'));

  await marie.refused('forbidden', 'PATCH', `/teams/${team.id}`, { members: [] });
  await marie.refused('forbidden', 'DELETE', `/teams/${team.id}`);
  await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}/teams`, dupont);
  await sameAsUnknown(bob, 'PATCH', (id) => `/teams/${id}`, team.id, { name: 'x' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/teams/${id}`, team.id);
  await adam.ok('DELETE', `/teams/${team.id}`);
  assert.equal((await marie.ok<ProjectSummary[]>('GET', '/projects'))[0]!.role, 'guest');
});

test('inviter : qui le peut, ce qu’on voit, ce qui est refusé', async () => {
  const server = await testServer({ mail: 'works' });
  const { alice, adam, marie, bob, dupont, martin } = await twoCompanies(server);
  const project = await newProject(alice, dupont, 'Tour A'), theirs = await newProject(bob, martin, 'Pont');
  server.mails.length = 0;
  const made = await adam.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: ' Nouveau@Exemple.fr ', role: 'member', projectId: project.id, projectRole: 'editor', profile: 'travaux' });
  assert.deepEqual([made.emailed, made.link], [true, null]);
  assert.deepEqual([made.invitation.email, made.invitation.role, made.invitation.projectName, made.invitation.projectRole, made.invitation.createdBy], ['nouveau@exemple.fr', 'member', 'Tour A', 'editor', 'Adam']);
  assert.ok(/« Adam » vous invite à rejoindre « Dupont »/.test(server.mails[0]!.text));
  const listed = await adam.ok<Invitation[]>('GET', `/companies/${dupont}/invitations`);
  assert.deepEqual(listed, [made.invitation]);
  assert.ok(!JSON.stringify([made, listed]).includes(tokenOf(server.mails[0]!.text)));

  const path = `/companies/${dupont}/invitations`;
  await marie.refused('forbidden', 'GET', path);
  await marie.refused('forbidden', 'POST', path, { email: 'x@exemple.fr', role: 'member' });
  await marie.refused('forbidden', 'DELETE', `${path}/${made.invitation.id}`);
  await adam.refused('forbidden', 'POST', path, { email: 'x@exemple.fr', role: 'owner' });
  await adam.refused('conflict', 'POST', path, { email: marie.email, role: 'admin' });
  await adam.refused('invalid', 'POST', path, { email: 'x@exemple.fr' });
  await adam.refused('invalid', 'POST', path, { email: 'pas une adresse', role: 'member' });
  await adam.refused('invalid', 'POST', path, { email: 'x@exemple.fr\r\nBcc: y@exemple.fr', role: 'member' });
  assert.deepEqual(
    await adam.refused('invalid', 'POST', path, { email: 'x@exemple.fr', projectId: theirs.id, projectRole: 'admin' }),
    await adam.refused('invalid', 'POST', path, { email: 'x@exemple.fr', projectId: unknownId(), projectRole: 'admin' }));
  await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}/invitations`, dupont);
  await sameAsUnknown(bob, 'POST', (id) => `/companies/${id}/invitations`, dupont, { email: 'x@exemple.fr', role: 'member' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/companies/${martin}/invitations/${id}`, made.invitation.id);
  await sameAsUnknown(bob, 'DELETE', (id) => `/companies/${id}/invitations/${made.invitation.id}`, dupont);
});

test('accepter avec un compte neuf, puis avec un compte existant', async () => {
  const server = await testServer({ mail: 'works' });
  const { alice, bob, dupont } = await twoCompanies(server);
  const project = await newProject(alice, dupont, 'Tour A');
  const team = await alice.ok<Team>('POST', `/companies/${dupont}/teams`, { name: 'Structure' });
  const invite = async (body: object) => {
    await alice.ok('POST', `/companies/${dupont}/invitations`, body);
    return tokenOf(server.mails.at(-1)!.text);
  };

  const token = await invite({ email: 'neuf@exemple.fr', role: 'member', teamId: team.id, projectId: project.id, projectRole: 'guest', profile: 'travaux' });
  const fresh = server.browser();
  assert.deepEqual(await fresh.ok('POST', '/invitations/preview', { token }), { email: 'neuf@exemple.fr', companyName: 'Dupont', projectName: 'Tour A', invitedBy: 'Alice', hasAccount: false, approval: false });
  await fresh.refused('invalid', 'POST', '/invitations/accept', { token, password: PASSWORD });
  await fresh.refused('invalid', 'POST', '/invitations/accept', { token, displayName: 'Neuf', password: 'court' });
  const me = await fresh.ok<Me>('POST', '/invitations/accept', { token, displayName: 'Neuf', password: PASSWORD });
  assert.deepEqual([me.displayName, me.profile, me.companies.map((company) => [company.name, company.role])], ['Neuf', 'travaux', [['Dupont', 'member'], ['Personnel', 'owner']]]);
  assert.equal((await fresh.ok<ProjectSummary[]>('GET', '/projects'))[0]!.role, 'guest');
  assert.deepEqual((await alice.ok<Team[]>('GET', `/companies/${dupont}/teams`))[0]!.members, [me.id]);
  // Le lien a servi : il n'existe plus.
  const used = await server.browser().refused('not-found', 'POST', '/invitations/accept', { token, displayName: 'Autre', password: PASSWORD });
  assert.deepEqual(used, await server.browser().refused('not-found', 'POST', '/invitations/accept', { token: 'A'.repeat(43), displayName: 'Autre', password: PASSWORD }));

  // Bob a déjà un compte : son mot de passe, pas un nouveau.
  const second = await invite({ email: bob.email, projectId: project.id, projectRole: 'editor' });
  const elsewhere = server.browser();
  assert.equal((await elsewhere.ok<InvitationPreview>('POST', '/invitations/preview', { token: second })).hasAccount, true);
  await elsewhere.refused('auth', 'POST', '/invitations/accept', { token: second, displayName: 'Bob', password: 'un mot de passe au hasard' });
  assert.equal((await elsewhere.ok<Me>('POST', '/invitations/accept', { token: second, password: PASSWORD })).id, bob.id);
  assert.deepEqual((await bob.ok<ProjectSummary[]>('GET', '/projects')).map((item) => [item.name, item.role]), [['Tour A', 'editor']]);
  // Invité d'un projet, il n'est pas de l'entreprise.
  await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}`, dupont);

  // Une invitation plus faible n'enlève rien.
  await elsewhere.ok('POST', '/invitations/accept', { token: await invite({ email: bob.email, projectId: project.id, projectRole: 'guest' }), password: PASSWORD });
  assert.equal((await bob.ok<ProjectSummary[]>('GET', '/projects'))[0]!.role, 'editor');

  // Deux acceptations au même moment : une seule passe.
  const twice = await invite({ email: 'double@exemple.fr', role: 'member' });
  const answers = await Promise.all([1, 2].map(() => server.browser().send('POST', '/invitations/accept', { token: twice, displayName: 'Double', password: PASSWORD })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 404]);
});

test('une invitation périmée, retirée, remplacée ou d’une entreprise suspendue ne vaut plus rien', async () => {
  const server = await testServer();
  const admin = await server.admin();
  const company = companyOf(admin);
  const invite = () => admin.ok<CreatedInvitation>('POST', `/companies/${company}/invitations`, { email: 'x@exemple.fr', role: 'member' });
  const dead = async (link: string | null) => {
    for (const [path, more] of [['/invitations/preview', {}], ['/invitations/accept', { displayName: 'X', password: PASSWORD }]] as const) await server.browser().refused('not-found', 'POST', path, { token: tokenOf(link), ...more });
  };
  const first = await invite();
  assert.equal(first.emailed, false);
  const second = await invite();
  await dead(first.link);
  await admin.ok('DELETE', `/companies/${company}/invitations/${second.invitation.id}`);
  await dead(second.link);
  const third = await invite();
  await server.sql('update public.invitations set expires_at = now()');
  await dead(third.link);
  const fourth = await invite();
  await admin.ok('PATCH', `/instance/companies/${company}`, { suspended: true });
  await dead(fourth.link);
  await admin.ok('PATCH', `/instance/companies/${company}`, { suspended: false });
  await server.browser().ok('POST', '/invitations/accept', { token: tokenOf(fourth.link), displayName: 'X', password: PASSWORD });
});

test('une invitation reçue par e-mail remplace le mot de passe d’un compte demandé par un autre avec cette adresse', async () => {
  const server = await testServer({ mail: 'works' });
  const alice = await server.person('Alice', 'Dupont');
  const thief = server.browser();
  await thief.ok('POST', '/auth/register', { displayName: 'Voleur', email: 'cible@exemple.fr', password: 'mot de passe du voleur' });
  await alice.ok('POST', `/companies/${companyOf(alice)}/invitations`, { email: 'cible@exemple.fr', role: 'admin' });
  const link = server.mails.at(-1)!.text;
  const target = server.browser();
  assert.equal((await target.ok<InvitationPreview>('POST', '/invitations/preview', { token: tokenOf(link) })).hasAccount, false);
  await target.ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Cible', password: PASSWORD });
  await thief.refused('auth', 'POST', '/auth/login', { email: 'cible@exemple.fr', password: 'mot de passe du voleur' });
  assert.equal((await target.ok<Me>('GET', '/me')).displayName, 'Cible');
});

test('supprimer une entreprise', async () => {
  const server = await testServer();
  const { alice, adam, dupont } = await twoCompanies(server);
  const project = await newProject(alice, dupont, 'Tour A');
  await adam.refused('forbidden', 'DELETE', `/companies/${dupont}`, { password: PASSWORD });
  await alice.refused('auth', 'DELETE', `/companies/${dupont}`, { password: 'pas le bon' });
  await alice.ok('DELETE', `/companies/${dupont}`, { password: PASSWORD });
  await sameAsUnknown(alice, 'GET', (id) => `/companies/${id}`, dupont);
  await sameAsUnknown(alice, 'GET', (id) => `/projects/${id}/members`, project.id);
  assert.deepEqual((await adam.ok<Me>('GET', '/me')).companies.map((company) => company.kind), ['personal']);
});

test('supprimer son compte : ce qui est à l’entreprise lui reste, l’espace personnel part', async () => {
  const server = await testServer();
  const { alice, marie, dupont } = await twoCompanies(server);
  const project = await newProject(marie, dupont, 'Tour A');
  await newProject(marie, personalOf(marie), 'Maison');
  const topic = unknownId();
  await marie.ok('POST', '/chantier/push', { table: 'topics', id: topic, op: 'insert', fields: { project_id: project.id, title: 'Joint', creation_author: 'Marie' } });
  await marie.refused('auth', 'DELETE', '/me', { password: 'pas le bon' });
  await marie.ok('DELETE', '/me', { password: PASSWORD });
  assert.equal(marie.cookies.size, 0);
  await marie.refused('auth', 'POST', '/auth/login', { email: marie.email, password: PASSWORD });

  assert.deepEqual((await alice.ok<ProjectSummary[]>('GET', '/projects')).map((item) => item.name), ['Tour A']);
  const [row] = await alice.ok<{ creation_author: string; created_by: string | null }[]>('GET', `/chantier/topics?projectId=${project.id}`);
  assert.deepEqual([row!.creation_author, row!.created_by], ['Compte supprimé', null]);
  const activity = await alice.ok<{ actor: string; actorId: string | null; action: string; subject: string }[]>('GET', `/companies/${dupont}/activity`);
  assert.ok(activity.some((entry) => entry.action === 'project.create' && entry.actor === 'Compte supprimé' && entry.actorId === null));
  assert.deepEqual(activity.filter((entry) => entry.action === 'member.remove').map((entry) => [entry.actor, entry.subject]), [['Compte supprimé', 'Compte supprimé']]);
  assert.ok(activity.every((entry) => entry.actor !== 'Marie' && entry.actorId !== marie.id));
  const [left] = await server.sql<{ n: number }>(`select count(*)::int as n from public.projects where name = 'Maison'`);
  assert.equal(left!.n, 0);
});

test('supprimer son compte : ni son nom ni son adresse ne restent dans l’activité, invitations comprises', async () => {
  const server = await testServer({ mail: 'works', env: { REGISTRATION: 'open' } });
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice), other = await server.person('Oscar', 'Martin');
  // Un projet qui porte le même mot que la personne, et une autre personne : leurs lignes ne changent pas.
  const project = await newProject(alice, dupont, 'Marie');
  const marie = await server.member(alice, dupont, 'Marie', 'member');
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'admin' });
  await other.ok('POST', `/companies/${companyOf(other)}/invitations`, { email: marie.email.toUpperCase(), role: 'member' });
  await alice.ok('POST', `/companies/${dupont}/invitations`, { email: 'paul@exemple.fr', role: 'member' });
  const subjects = () => server.sql<{ action: string; subject: string }>('select action, subject from public.activity order by at, id');
  assert.ok((await subjects()).some((row) => row.subject.toLowerCase() === marie.email));

  await marie.ok('DELETE', '/me', { password: PASSWORD });
  const rows = await subjects();
  assert.ok(!JSON.stringify(await server.sql('select * from public.activity')).toLowerCase().includes(marie.email));
  assert.deepEqual(rows.filter((row) => row.subject === 'Marie').map((row) => row.action), ['project.create']);
  assert.ok(rows.filter((row) => ['member.role', 'member.join'].includes(row.action)).every((row) => row.subject === 'Compte supprimé'));
  assert.deepEqual(rows.filter((row) => row.action === 'member.invite').map((row) => row.subject).sort(), ['Compte supprimé', 'Compte supprimé', 'paul@exemple.fr']);
  assert.equal(project.name, 'Marie');
  // Rien d'autre ne se récrit, même pour le propriétaire de la base.
  await assert.rejects(server.sql(`update public.activity set subject = 'autre'`), /ne se modifie pas/);
  await assert.rejects(server.sql(`update public.activity set action = 'sign-in'`), /ne se modifie pas/);
});

test('supprimer son compte quand on est seul dans son entreprise demande de le confirmer', async () => {
  const server = await testServer();
  const bob = await server.person('Bob', 'Martin');
  await newProject(bob, companyOf(bob), 'Pont');
  const refusal = await bob.refused('conflict', 'DELETE', '/me', { password: PASSWORD });
  assert.match(refusal.error, /seul membre de « Martin »/);
  assert.equal((await bob.send('GET', '/me')).status, 200);
  await bob.ok('DELETE', '/me', { password: PASSWORD, deleteCompanies: true });
  const [left] = await server.sql<{ n: number }>(`select count(*)::int as n from public.organisations where name = 'Martin' or created_by = $1`, [bob.id]);
  assert.equal(left!.n, 0);
  // Le dernier administrateur du serveur reste.
  const admin = await server.admin();
  await admin.refused('conflict', 'DELETE', '/me', { password: PASSWORD, deleteCompanies: true });
});
