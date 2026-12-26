// Les profils d'une entreprise : qui les écrit, qui les donne, et que personne ne change le sien. Ce qu'un profil ferme est essayé avec
// chaque module, dans son fichier (chantier, photos, fichiers, assistant).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActivityEntry, CompanyProfile, CreatedInvitation, Invitation, Me, Member } from '../../src/platform/contract.ts';
import { MODULE_IDS, resolveModules, STARTER_PROFILES, type ModuleId } from '../../src/platform/modules.ts';
import { openDatabase, type Db } from '../src/db.ts';
import { migrate, migrations } from '../src/migrate.ts';
import { atEnd, companyOf, detail, enter, freshDatabase, newProject, overlap, PASSWORD, personalOf, restrict, sameAsUnknown, testConfig, testServer, tokenOf, unknownId, withClient, type Person, type TestServer } from './helpers.ts';

const quiet = () => {};

/** Dupont (alice propriétaire, adam administrateur, marie membre) et Martin (bob). */
async function site(options: Parameters<typeof testServer>[0] = {}) {
  const server = await testServer(options);
  const alice = await server.person('Alice', 'Dupont'), bob = await server.person('Bob', 'Martin');
  const dupont = companyOf(alice), martin = companyOf(bob);
  const adam = await server.member(alice, dupont, 'Adam', 'admin'), marie = await server.member(alice, dupont, 'Marie', 'member');
  return { server, alice, adam, marie, bob, dupont, martin };
}
const list = (person: Person, company: string) => person.ok<CompanyProfile[]>('GET', `/companies/${company}/profiles`);
const named = async (person: Person, company: string, name: string) => (await list(person, company)).find((profile) => profile.name === name)!;
const give = (person: Person, company: string, to: Person, profileId: string | null) => person.ok('PATCH', `/companies/${company}/members/${to.id}`, { profileId });
const mine = async (person: Person, company: string) => (await person.ok<Me>('GET', '/me')).companies.find((item) => item.id === company)!.profile;
function databaseOf(server: TestServer) {
  const database = openDatabase(testConfig(server.database), quiet);
  atEnd(() => database.close());
  return database;
}

test('une entreprise commence avec des profils tout prêts, qui ne ferment rien', async () => {
  const { alice, marie, dupont } = await site();
  const profiles = await list(alice, dupont);
  assert.deepEqual(profiles.map((profile) => profile.name).sort(), STARTER_PROFILES.map((profile) => profile.name).sort());
  const works = profiles.find((profile) => profile.name === 'Conducteur de travaux, entreprise')!;
  assert.deepEqual([works.shown, works.people], [['consulter', 'assistant', 'chantier', 'planning', 'impression', 'fichiers'], 0]);
  for (const profile of profiles) assert.equal(resolveModules({ profile }).available.size, MODULE_IDS.length, profile.name);
  // Personne n'en a au départ ; un membre peut les lire.
  assert.deepEqual(await list(marie, dupont), profiles);
  assert.equal(await mine(marie, dupont), null);
  // Une ligne d'activité pour l'entreprise créée, aucune par profil de départ.
  assert.deepEqual(await alice.ok('GET', `/companies/${dupont}/activity?action=profile.change`), []);
});

test('créer, changer, supprimer un profil : les administrateurs seulement', async () => {
  const { alice, adam, marie, bob, dupont, martin } = await site();
  const path = `/companies/${dupont}/profiles`;
  const made = await adam.ok<CompanyProfile>('POST', path, { name: ' Façades ', shown: ['couleurs', 'conflits', 'couleurs'], available: ['conflits', 'planning'] });
  // « Consulter » y est toujours, et un outil n'est qu'à un endroit.
  assert.deepEqual([made.name, made.shown, made.available, made.people], ['Façades', ['consulter', 'couleurs', 'conflits'], ['planning'], 0]);
  await adam.refused('conflict', 'POST', path, { name: 'façades', shown: [], available: [] });
  for (const body of [{ name: '', shown: [], available: [] }, { name: 'x'.repeat(81), shown: [], available: [] }, { name: 'X', shown: ['inconnu'], available: [] }, { name: 'X', shown: [], available: 'planning' }, { name: 'X' }]) await adam.refused('invalid', 'POST', path, body);

  // Seul le nom change ; puis une seule liste, l'autre s'y accorde.
  const at = `/profiles/${made.id}`;
  assert.deepEqual(await alice.ok('PATCH', at, { name: 'FAÇADES' }), { ...made, name: 'FAÇADES' });
  assert.deepEqual(await alice.ok('PATCH', at, { shown: ['planning'] }), { ...made, name: 'FAÇADES', shown: ['consulter', 'planning'], available: [] });
  await alice.refused('conflict', 'PATCH', at, { name: 'Architecte' });
  await alice.refused('invalid', 'PATCH', at, { available: ['inconnu'] });

  await marie.refused('forbidden', 'POST', path, { name: 'x', shown: [], available: [] });
  await marie.refused('forbidden', 'PATCH', at, { shown: [...MODULE_IDS] });
  await marie.refused('forbidden', 'DELETE', at);
  await sameAsUnknown(bob, 'GET', (id) => `/companies/${id}/profiles`, dupont);
  await sameAsUnknown(bob, 'POST', (id) => `/companies/${id}/profiles`, dupont, { name: 'x', shown: [], available: [] });
  await sameAsUnknown(bob, 'PATCH', (id) => `/profiles/${id}`, made.id, { name: 'x' });
  await sameAsUnknown(bob, 'DELETE', (id) => `/profiles/${id}`, made.id);
  await alice.refused('conflict', 'POST', `/companies/${personalOf(alice)}/profiles`, { name: 'x', shown: [], available: [] });

  await adam.ok('DELETE', at);
  assert.equal(await named(alice, dupont, 'FAÇADES'), undefined);
  assert.equal((await list(bob, martin)).length, STARTER_PROFILES.length);
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=profile.change`);
  assert.deepEqual(activity.map((entry) => [entry.actor, entry.subject, entry.details.change]).reverse(), [['Adam', 'Façades', 'create'], ['Alice', 'FAÇADES', 'update'], ['Alice', 'FAÇADES', 'update'], ['Adam', 'FAÇADES', 'delete']]);
  assert.deepEqual(activity[1]!.details, { change: 'update', shown: 'consulter, planning', available: '' });
});

test('le profil est donné par un administrateur, et la personne ne peut pas le changer', async () => {
  const { server, alice, adam, marie, bob, dupont, martin } = await site();
  const works = await named(adam, dupont, 'Conducteur de travaux, entreprise'), other = await named(adam, dupont, 'Architecte');
  await give(adam, dupont, marie, works.id);
  const { people: _, ...given } = works;
  assert.deepEqual(await mine(marie, dupont), given);
  assert.equal(await mine(marie, personalOf(marie)), null);
  const seen = (await marie.ok<Member[]>('GET', `/companies/${dupont}/members`)).map((member) => [member.displayName, member.profileId, member.profileName]);
  assert.deepEqual(seen, [['Alice', null, null], ['Adam', null, null], ['Marie', works.id, works.name]]);
  assert.equal((await named(marie, dupont, works.name)).people, 1);

  // Par aucun chemin : son compte (le champ est ignoré, comme tout ce qu'on ne sait pas changer), sa fiche, celle d'un collègue.
  assert.deepEqual((await marie.ok<Me>('PATCH', '/me', { profile: null, profileId: other.id, companies: [{ id: dupont, profile: null }] })).companies.find((item) => item.id === dupont)!.profile, given);
  await marie.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${marie.id}`, { profileId: null });
  await marie.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${adam.id}`, { profileId: works.id });
  // En base non plus, même sans passer par ces routes.
  const database = databaseOf(server);
  const tried = (person: Person, sql: string, ...values: unknown[]) => database.asUser(person.id, (db) => db.run(sql, values));
  assert.equal(await tried(marie, 'update public.organisation_members set profile_id = null where user_id = $1 and organisation_id = $2', marie.id, dupont), 0);
  assert.equal(await tried(marie, `update public.company_profiles set shown = $1`, [...MODULE_IDS]), 0);
  assert.equal(await tried(marie, 'delete from public.company_profiles'), 0);
  await assert.rejects(tried(marie, `insert into public.company_profiles (organisation_id, name, shown) values ($1, 'x', '{consulter}')`, dupont), /row-level security/);
  assert.equal((await database.asUser(bob.id, (db) => db.rows('select 1 from public.company_profiles where organisation_id = $1', [dupont]))).length, 0);

  // Le profil d'une autre entreprise a la même réponse qu'un profil inventé, dans les deux sens.
  const theirs = await named(bob, martin, 'Architecte');
  assert.deepEqual(await adam.refused('invalid', 'PATCH', `/companies/${dupont}/members/${marie.id}`, { profileId: theirs.id }), await adam.refused('invalid', 'PATCH', `/companies/${dupont}/members/${marie.id}`, { profileId: unknownId() }));
  await sameAsUnknown(bob, 'PATCH', (id) => `/companies/${id}/members/${marie.id}`, dupont, { profileId: theirs.id });
  await assert.rejects(tried(adam, 'update public.organisation_members set profile_id = $1 where user_id = $2 and organisation_id = $3', theirs.id, marie.id, dupont), { code: '23503' });
  assert.equal((await mine(marie, dupont))!.id, works.id);

  // Le rôle change sans toucher au profil ; un administrateur ne touche pas au propriétaire, même pour son profil.
  await adam.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { role: 'admin' });
  assert.equal((await mine(marie, dupont))!.id, works.id);
  await adam.refused('forbidden', 'PATCH', `/companies/${dupont}/members/${alice.id}`, { profileId: works.id });
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=member.profile`);
  assert.deepEqual(activity.map((entry) => [entry.actor, entry.subject, entry.details]), [['Adam', marie.email, { to: works.name }]]);
});

test('un administrateur peut se donner un profil, et gère toujours l’entreprise', async () => {
  const { alice, marie, dupont } = await site();
  const profile = await restrict(alice, dupont, alice, ...MODULE_IDS.filter((id) => id !== 'consulter'));
  assert.deepEqual([(await mine(alice, dupont))!.shown, (await mine(alice, dupont))!.available], [['consulter'], []]);
  await detail(alice, dupont);
  await alice.ok('PATCH', `/companies/${dupont}`, { aiEnabled: true, modulesOff: ['carte'] });
  await alice.ok('GET', `/companies/${dupont}/usage`);
  await alice.ok('GET', `/companies/${dupont}/activity`);
  await alice.ok('POST', `/companies/${dupont}/invitations`, { email: 'x@exemple.fr', role: 'member' });
  const project = await newProject(alice, dupont, 'Tour A');
  await alice.ok('PATCH', `/projects/${project.id}`, { modulesOff: ['planning'] });
  await give(alice, dupont, marie, profile.id);
  await give(alice, dupont, alice, null);
  assert.equal(await mine(alice, dupont), null);
});

test('un profil que quelqu’un a ne se supprime pas', async () => {
  const { server, alice, adam, marie, dupont } = await site();
  const profile = await named(alice, dupont, 'Architecte'), at = `/profiles/${profile.id}`;
  for (const person of [adam, marie]) await give(alice, dupont, person, profile.id);
  assert.match((await alice.refused('conflict', 'DELETE', at)).error, /2 personnes/);
  await give(alice, dupont, adam, null);
  assert.match((await alice.refused('conflict', 'DELETE', at)).error, /1 personne\b/);
  await give(alice, dupont, marie, null);
  // Une invitation en attente le garde aussi ; périmée, elle part avec lui.
  const { invitation } = await alice.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: 'x@exemple.fr', role: 'member', profileId: profile.id });
  assert.match((await alice.refused('conflict', 'DELETE', at)).error, /1 invitation en attente/);
  await server.sql(`update public.invitations set expires_at = now() - interval '1 minute' where id = $1`, [invitation.id]);
  await alice.ok('DELETE', at);
  assert.equal((await server.sql('select 1 from public.invitations')).length, 0);

  // Donné au moment même où il est supprimé : la suppression attend, et voit la personne.
  const second = await named(alice, dupont, 'Économiste'), database = databaseOf(server);
  const result = await overlap(server,
    [(work) => database.asUser(adam.id, work), (db: Db) => db.run('update public.organisation_members set profile_id = $1 where user_id = $2 and organisation_id = $3', [second.id, marie.id, dupont])],
    [async (work) => work(undefined as unknown as Db), () => alice.refused('conflict', 'DELETE', `/profiles/${second.id}`)]);
  assert.equal(result.status, 'fulfilled', String((result as PromiseRejectedResult).reason));
  // L'entreprise supprimée emporte ses profils, donnés ou non.
  await alice.ok('DELETE', `/companies/${dupont}`, { password: PASSWORD });
  assert.equal((await server.sql('select 1 from public.company_profiles where organisation_id = $1', [dupont])).length, 0);
});

test('une invitation porte un profil, donné à l’arrivée', async () => {
  const { server, alice, marie, bob, dupont, martin } = await site({ mail: 'works' });
  const profile = await named(alice, dupont, 'Conducteur de travaux, entreprise'), theirs = await named(bob, martin, 'Architecte');
  const path = `/companies/${dupont}/invitations`, project = await newProject(alice, dupont, 'Tour A');
  const made = await alice.ok<CreatedInvitation>('POST', path, { email: 'neuf@exemple.fr', role: 'member', profileId: profile.id });
  assert.deepEqual([made.invitation.profileId, made.invitation.profileName], [profile.id, profile.name]);
  assert.deepEqual(await alice.ok<Invitation[]>('GET', path), [made.invitation]);
  const token = tokenOf(server.mails.at(-1)!.text), neuf = server.browser() as Person;
  // Qui accepte n'a rien à choisir : un profil glissé dans sa réponse ne compte pas.
  neuf.me = await neuf.ok<Me>('POST', '/invitations/accept', { token, displayName: 'Neuf', password: PASSWORD, profileId: null, profile: null });
  assert.equal(neuf.me.companies.find((item) => item.id === dupont)!.profile?.name, profile.name);
  const join = (await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=member.join`))[0]!;
  assert.deepEqual([join.subject, join.details], ['neuf@exemple.fr', { role: 'member', profile: profile.name }]);

  assert.deepEqual(await alice.refused('invalid', 'POST', path, { email: 'x@exemple.fr', role: 'member', profileId: theirs.id }), await alice.refused('invalid', 'POST', path, { email: 'x@exemple.fr', role: 'member', profileId: unknownId() }));
  // Un invité de projet n'est pas de l'entreprise.
  assert.match((await alice.refused('invalid', 'POST', path, { email: 'x@exemple.fr', projectId: project.id, projectRole: 'guest', profileId: profile.id })).error, /Profil/);
  await marie.refused('forbidden', 'POST', path, { email: 'x@exemple.fr', role: 'member', profileId: profile.id });
});

test('deux invitations : le profil déjà donné reste, une personne déjà là sans profil prend celui de la seconde', async () => {
  const { server, alice, dupont } = await site({ mail: 'works' });
  const [first, second] = [await named(alice, dupont, 'Architecte'), await named(alice, dupont, 'Économiste')];
  const [a, b] = [(await newProject(alice, dupont, 'A')).id, (await newProject(alice, dupont, 'B')).id];
  const invite = async (email: string, projectId: string, profileId?: string) => {
    await alice.ok('POST', `/companies/${dupont}/invitations`, { email, role: 'member', projectId, projectRole: 'guest', ...(profileId ? { profileId } : {}) });
    return tokenOf(server.mails.at(-1)!.text);
  };
  for (const [name, profiles, expected] of [['Paul', [first.id, second.id], first.id], ['Zoé', [undefined, second.id], second.id]] as const) {
    const email = `${name === 'Paul' ? 'paul' : 'zoe'}@exemple.fr`;
    const tokens = [await invite(email, a, profiles[0]), await invite(email, b, profiles[1])];
    const person = server.browser();
    await person.ok('POST', '/invitations/accept', { token: tokens[0], displayName: name, password: PASSWORD });
    const me = await person.ok<Me>('POST', '/invitations/accept', { token: tokens[1], password: PASSWORD });
    assert.equal(me.companies.find((item) => item.id === dupont)!.profile?.id, expected, name);
  }
});

test('une invitation sans e-mail : le profil attend avec elle que le compte soit validé', async () => {
  const { server, alice, dupont } = await site();
  const profile = await named(alice, dupont, 'Architecte');
  const { link } = await alice.ok<CreatedInvitation>('POST', `/companies/${dupont}/invitations`, { email: 'neuf@exemple.fr', role: 'member', profileId: profile.id });
  const neuf = server.browser() as Person;
  await neuf.ok('POST', '/invitations/accept', { token: tokenOf(link), displayName: 'Neuf' });
  neuf.me = await enter(neuf, 'neuf@exemple.fr', await server.approve('neuf@exemple.fr'));
  assert.equal((await mine(neuf, dupont))!.name, 'Architecte');
});

test('mise à jour : les métiers proposés avant deviennent des profils, sans rien fermer', async () => {
  const url = await freshDatabase(), config = testConfig(url), files = migrations();
  await migrate(config, quiet, files.slice(0, files.findIndex((file) => file.name === '200_profils.sql')));
  const company = unknownId();
  await withClient(url, async (client) => {
    const user = async (email: string) => (await client.query<{ id: string }>(`insert into auth.users (email, email_confirmed_at) values ($1, now()) returning id`, [email])).rows[0]!.id;
    const [owner, works, all, chosen] = [await user('o@exemple.fr'), await user('t@exemple.fr'), await user('b@exemple.fr'), await user('c@exemple.fr')];
    await client.query(`insert into public.organisations (id, name, kind, created_by) values ($1, 'Dupont', 'company', $2)`, [company, owner]);
    await client.query(`insert into public.organisation_members (organisation_id, user_id, role, profile) values ($1, $2, 'member', 'travaux'), ($1, $3, 'member', 'tout'), ($1, $4, 'member', null)`, [company, works, all, chosen]);
    // Choisi par la personne elle-même : un ordre d'affichage, pas une décision de l'entreprise.
    await client.query(`update public.profiles set metier = 'moa' where id = $1`, [chosen]);
    await client.query(`insert into public.invitations (organisation_id, token_hash, email, role, profile, created_by, expires_at) values ($1, sha256('a'), 'i@exemple.fr', 'member', 'economiste', $2, now() + interval '1 day'), ($1, sha256('b'), 'j@exemple.fr', 'member', null, $2, now() + interval '1 day')`, [company, owner]);
  });
  await migrate(config, quiet);
  await withClient(url, async (client) => {
    const people = await client.query(`select u.email, f.name from public.organisation_members m join auth.users u on u.id = m.user_id left join public.company_profiles f on f.id = m.profile_id where m.organisation_id = $1 order by 1`, [company]);
    assert.deepEqual(people.rows, [{ email: 'b@exemple.fr', name: null }, { email: 'c@exemple.fr', name: null }, { email: 'o@exemple.fr', name: null }, { email: 't@exemple.fr', name: 'Conducteur de travaux, entreprise' }]);
    const invited = await client.query(`select i.email, f.name from public.invitations i left join public.company_profiles f on f.id = i.profile_id order by 1`);
    assert.deepEqual(invited.rows, [{ email: 'i@exemple.fr', name: 'Économiste' }, { email: 'j@exemple.fr', name: null }]);
    const profiles = await client.query<{ kind: string; name: string; shown: ModuleId[]; available: ModuleId[] }>(`select o.kind, f.name, f.shown, f.available from public.company_profiles f join public.organisations o on o.id = f.organisation_id`);
    assert.deepEqual([profiles.rows.length, new Set(profiles.rows.map((row) => row.kind))], [7, new Set(['company'])]);
    // Ceux que personne n'a changés prennent la barre courte des nouveaux ; rien ne s'est fermé en route.
    for (const row of profiles.rows) {
      assert.equal(resolveModules({ profile: row }).available.size, MODULE_IDS.length, row.name);
      assert.deepEqual([...row.shown].sort(), [...STARTER_PROFILES.find((starter) => starter.name === row.name)!.shown].sort(), row.name);
    }
    assert.equal((await client.query(`select 1 from public.activity where action like '%profile%'`)).rows.length, 0);
  });
});
