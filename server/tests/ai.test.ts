// L'assistant IA, devant un faux fournisseur : qui y a droit, qui paie, les jetons réservés puis comptés, et rien de ce qui est dit gardé.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { ActivityEntry, Instance, Meter, UsageReport } from '../../src/platform/contract.ts';
import { estimateInput, mayHaveWorked, textOnly } from '../src/ai.ts';
import { openDatabase, type Db } from '../src/db.ts';
import { checkTokens } from '../src/space.ts';
import { sweep } from '../src/sweeper.ts';
import { atEnd, companyOf, newProject, overlap, personalOf, restrict, sameAsUnknown, testConfig, testServer, type Person, type TestServer } from './helpers.ts';

const QUESTION = 'question-tres-secrete', ANSWER = 'reponse-tres-secrete', KEY = 'cle-du-serveur-secrete';
const messages = [{ role: 'user', content: QUESTION }];
const quiet = () => {};
/** Ce qu'un appel réserve avant que le fournisseur ait répondu. */
const RESERVED = estimateInput({ messages, tools: [] }) + 1024;

interface Asked { authorization: string | undefined; body: { model: string; max_tokens: number } }
interface Fake { url: string; asked: Asked[]; status: number; usage: unknown; hold: Promise<void> | undefined }

async function fakeProvider(): Promise<Fake> {
  const fake: Fake = { url: '', asked: [], status: 200, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, hold: undefined };
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => { text += chunk; });
    request.on('end', async () => {
      fake.asked.push({ authorization: request.headers.authorization, body: JSON.parse(text) as Asked['body'] });
      await fake.hold;
      // Un vrai fournisseur répète parfois la clé ou la question dans son message d'erreur.
      response.writeHead(fake.status, { 'content-type': 'application/json' }).end(JSON.stringify(fake.status === 200
        ? { choices: [{ message: { content: ANSWER } }], ...(fake.usage ? { usage: fake.usage } : {}) } : { error: { message: `${request.headers.authorization} ${text}` } }));
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  atEnd(async () => { server.closeAllConnections(); server.close(); });
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return fake;
}

async function site(more: Record<string, string> = {}) {
  const fake = await fakeProvider();
  const server = await testServer({ env: { AI_URL: fake.url, AI_KEY: KEY, AI_MODEL: 'un-modele', AI_NAME: 'IA maison', ...more } });
  const alice = await server.person('Alice', 'Dupont'), dupont = companyOf(alice);
  const marie = await server.member(alice, dupont, 'Marie', 'member');
  const tower = (await newProject(alice, dupont, 'Tour A')).id;
  await alice.ok('POST', `/projects/${tower}/members`, { email: marie.email, role: 'guest' });
  await alice.ok('PATCH', `/companies/${dupont}`, { aiEnabled: true });
  return { fake, server, alice, marie, dupont, tower };
}

interface Answer { content: string; provider: string; model: string; usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } }
const ask = (person: Person, more: object = {}) => person.ok<Answer>('POST', '/ai/chat', { messages, ...more });
const calls = (server: TestServer) => server.sql<{ input: string; output: string; estimated: boolean; pending: boolean; own_key: boolean; project_id: string | null; provider: string; model: string }>(
  'select input, output, estimated, pending, own_key, project_id, provider, model from public.ai_calls order by at');
const usage = (person: Person, company: string) => person.ok<UsageReport>('GET', `/companies/${company}/usage`);

test('une question : la réponse du relais, les jetons du fournisseur, et rien de ce qui est dit', async () => {
  const { fake, server, alice, marie, dupont, tower } = await site();
  assert.deepEqual(await marie.ok('GET', '/ai'), { ok: true, providers: [{ name: 'IA maison', model: 'un-modele' }] });
  assert.deepEqual((await alice.ok<Instance>('GET', '/instance')).ai, { available: true, provider: 'IA maison', model: 'un-modele' });
  const answer = await ask(marie, { projectId: tower });
  assert.deepEqual([answer.content, answer.provider, answer.model, answer.usage.totalTokens], [ANSWER, 'IA maison', 'un-modele', 120]);
  assert.deepEqual([fake.asked[0]!.authorization, fake.asked[0]!.body.model, fake.asked[0]!.body.max_tokens], [`Bearer ${KEY}`, 'un-modele', 1024]);
  assert.deepEqual(await calls(server), [{ input: '100', output: '20', estimated: false, pending: false, own_key: false, project_id: tower, provider: 'IA maison', model: 'un-modele' }]);
  // Sans projet : l'entreprise de la personne, qui n'en a qu'une.
  await ask(alice);
  assert.deepEqual((await calls(server)).map((call) => call.project_id), [tower, null]);
  const { tokens } = await usage(alice, dupont);
  assert.deepEqual([tokens.used, tokens.input, tokens.output, tokens.calls, tokens.estimated], [240, 200, 40, 2, 0]);

  const kept = JSON.stringify([server.lines, await server.sql('select * from public.ai_calls'), await server.sql('select * from public.activity')]);
  for (const secret of [QUESTION, ANSWER, KEY]) assert.ok(!kept.includes(secret), secret);
});

test('le fournisseur ne donne pas de compte : une estimation, marquée comme telle', async () => {
  const { fake, server, alice, dupont } = await site();
  fake.usage = undefined;
  await ask(alice);
  const [call] = await calls(server);
  assert.deepEqual([call!.estimated, call!.pending, Number(call!.input), Number(call!.output)], [true, false, RESERVED - 1024, Math.ceil(ANSWER.length / 2)]);
  const { tokens } = await usage(alice, dupont);
  assert.deepEqual([tokens.used > 0, tokens.estimated], [true, tokens.used]);
  // Seulement un total : il est exact, sa répartition non.
  fake.usage = { total_tokens: 7 };
  await ask(alice);
  assert.deepEqual((await calls(server)).slice(1).map((row) => [Number(row.input) + Number(row.output), row.estimated]), [[7, false]]);
});

test('l’appel échoue : les jetons sont rendus, et l’erreur ne répète ni clé ni question', async () => {
  const { fake, server, alice } = await site();
  for (const status of [401, 429, 500]) {
    fake.status = status;
    const refusal = await alice.refused('unavailable', 'POST', '/ai/chat', { messages });
    assert.ok(!JSON.stringify(refusal).includes('secrete'), JSON.stringify(refusal));
  }
  assert.deepEqual(await calls(server), []);
  const failed = server.lines.filter((line) => line.event === 'ai.failed');
  assert.equal(failed.length, 3);
  assert.ok(!JSON.stringify(server.lines).includes('secrete'));
  await alice.refused('invalid', 'POST', '/ai/chat', { messages: [] });
  await alice.refused('invalid', 'POST', '/ai/chat', {});
  const long = await alice.refused('invalid', 'POST', '/ai/chat', { messages: [{ role: 'user', content: 'a'.repeat(256_001) }] });
  assert.match(long.error, /nouvelle conversation/);
});

test('qui a l’assistant : les membres de l’entreprise qui paie, si elle l’a ouvert', async () => {
  const { fake, server, alice, marie, dupont, tower } = await site();
  // Invité du projet, venu d'ailleurs ; sans entreprise ; espace personnel ; entreprise d'un autre.
  const ingrid = await server.person('Ingrid'), karim = await server.person('Karim', 'Martin');
  await alice.ok('POST', `/projects/${tower}/members`, { email: ingrid.email, role: 'editor' });
  assert.match((await ingrid.refused('forbidden', 'POST', '/ai/chat', { messages, projectId: tower })).error, /réservé aux membres/);
  assert.match((await ingrid.refused('forbidden', 'POST', '/ai/chat', { messages })).error, /membre d’aucune/);
  assert.match((await alice.refused('forbidden', 'POST', '/ai/chat', { messages, companyId: personalOf(alice) })).error, /espace personnel/);
  const own = (await newProject(alice, personalOf(alice), 'Essais')).id;
  await alice.refused('forbidden', 'POST', '/ai/chat', { messages, projectId: own });
  const theirs = async (body: object) => karim.refused('not-found', 'POST', '/ai/chat', { messages, ...body });
  assert.deepEqual(await theirs({ projectId: tower }), await theirs({ projectId: crypto.randomUUID() }));
  assert.deepEqual(await theirs({ companyId: dupont }), await theirs({ companyId: crypto.randomUUID() }));
  await sameAsUnknown(karim, 'GET', (id) => `/companies/${id}/usage`, dupont);

  // Désactivé : par l'entreprise, par son module, par celui du projet. La clé personnelle n'y change rien.
  const api = { endpoint: 'https://api.openai.com/v1/chat/completions', apiKey: 'cle', model: 'm' };
  const closed = async (body: object) => { for (const more of [{}, { api }]) await marie.refused('module-off', 'POST', '/ai/chat', { messages, ...body, ...more }); };
  await alice.ok('PATCH', `/companies/${dupont}`, { aiEnabled: false });
  await closed({});
  await closed({ projectId: tower });
  await alice.ok('PATCH', `/companies/${dupont}`, { aiEnabled: true, modulesOff: ['assistant'] });
  await closed({});
  await alice.ok('PATCH', `/companies/${dupont}`, { modulesOff: [] });
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: ['assistant'] });
  await closed({ projectId: tower });
  await ask(marie);
  assert.equal(fake.asked.length, 1);
  // Par son profil, avec ou sans projet, et sa clé n'y change rien non plus ; ses collègues gardent l'assistant.
  await alice.ok('PATCH', `/projects/${tower}`, { modulesOff: [] });
  await restrict(alice, dupont, marie, 'assistant');
  await closed({});
  await closed({ companyId: dupont });
  await closed({ projectId: tower });
  assert.match((await marie.refused('module-off', 'POST', '/ai/chat', { messages })).error, /Votre profil/);
  await ask(alice, { projectId: tower });
  assert.equal(fake.asked.length, 2);
});

test('les limites : entreprise, projet, personne ; refusé avant d’appeler le fournisseur', async () => {
  const { fake, alice, marie, dupont, tower } = await site();
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { tokens: RESERVED + 119 } });
  await ask(marie, { projectId: tower });
  // Il reste moins que l'estimation haute : même si la réponse avait tenu.
  const refusal = await marie.refused('limit', 'POST', '/ai/chat', { messages });
  assert.match(refusal.error, /« Dupont ».*repart de zéro le/);
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { tokens: null } });
  await alice.ok('PATCH', `/projects/${tower}`, { tokenLimit: RESERVED });
  assert.match((await alice.refused('limit', 'POST', '/ai/chat', { messages, projectId: tower })).error, /de ce projet/);
  await alice.ok('PATCH', `/companies/${dupont}/members/${marie.id}`, { tokenLimit: RESERVED });
  assert.match((await marie.refused('limit', 'POST', '/ai/chat', { messages })).error, /qui vous sont attribués/);
  await ask(alice);
  assert.equal(fake.asked.length, 2);
  const activity = await alice.ok<ActivityEntry[]>('GET', `/companies/${dupont}/activity?action=limit.reached`);
  assert.deepEqual(activity.map((entry) => entry.subject).reverse(), ['Jetons de l’entreprise', 'Jetons du projet', 'Jetons de la personne']);
  assert.deepEqual((await marie.ok<{ tokens: Meter }>('GET', '/me/usage')).tokens, { used: 120, limit: RESERVED });
});

test('des appels simultanés ne dépassent pas la limite ensemble', async () => {
  const { fake, server, alice, marie, dupont } = await site();
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { tokens: 2 * RESERVED - 1 } });
  // Le fournisseur se tait tant que toutes les demandes ne sont pas arrivées : la réservation seule les départage.
  let release!: () => void;
  fake.hold = new Promise((resolve) => { release = resolve; });
  const answers = Array.from({ length: 10 }, (_, index) => (index % 2 ? alice : marie).send('POST', '/ai/chat', { messages }));
  const refused = Promise.all(answers.map((answer) => answer.then(({ status }) => { if (status === 402 && ++count === 9) release(); return status; })));
  let count = 0;
  assert.deepEqual((await refused).sort(), [200, ...Array.from({ length: 9 }, () => 402)]);
  assert.equal(fake.asked.length, 1);

  await server.sql('delete from public.ai_calls');
  const config = testConfig(server.database), database = openDatabase(config, quiet);
  atEnd(() => database.close());
  const reserve = async (db: Db) => {
    await checkTokens(db, config, dupont, null, RESERVED);
    await db.run(`insert into public.ai_calls (id, organisation_id, provider, model, input, output, own_key) values (gen_random_uuid(), $1, 'p', 'm', $2, 0, false)`, [dupont, RESERVED]);
  };
  const second = await overlap(server, [(work) => database.asUser(alice.id, work), reserve], [(work) => database.asUser(marie.id, work), reserve]);
  assert.equal(second.status, 'rejected');
  assert.match(String((second as PromiseRejectedResult).reason), /assez de jetons/);
});

test('sa propre clé : pour les adresses permises, notée et jamais comptée', async () => {
  const { fake, server, alice, dupont } = await site();
  const api = (endpoint: string) => ({ endpoint, apiKey: 'cle-personnelle-secrete', model: 'm' });
  for (const endpoint of ['https://api.inconnu.fr/v1', 'http://127.0.0.1/v1', 'https://169.254.169.254/latest', 'pas une adresse', fake.url]) {
    const refusal = await alice.refused('invalid', 'POST', '/ai/chat', { messages, api: api(endpoint) });
    assert.ok(!refusal.error.includes('secrete'));
  }
  assert.equal(fake.asked.length, 0);
  assert.deepEqual(await calls(server), []);
  // Le fournisseur de la personne n'est pas joint d'ici : l'appel échoue, et rien n'est compté ni répété.
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { tokens: 0 } });
  await alice.refused('limit', 'POST', '/ai/chat', { messages });
  await server.sql(`insert into public.ai_calls (organisation_id, user_id, provider, model, input, output, estimated, pending, own_key) values ($1, $2, 'p', 'm', 500, 500, false, false, true)`, [dupont, alice.id]);
  const report = await usage(alice, dupont);
  assert.deepEqual([report.tokens.used, report.tokens.calls, report.byDay], [0, 0, []]);
  assert.equal((await alice.ok<{ tokens: Meter }>('GET', '/me/usage')).tokens.used, 0);
  // Une limite juste suffisante : les mille jetons de sa clé ne l'entament pas.
  await alice.ok('PATCH', `/companies/${dupont}`, { limits: { tokens: RESERVED } });
  await ask(alice);
  assert.ok(!JSON.stringify(server.lines).includes('secrete'));
});

test('un appel coupé par l’arrêt du serveur garde son estimation ; les vieux mois partent', async () => {
  const { server, alice, dupont } = await site();
  await ask(alice);
  await server.sql(`insert into public.ai_calls (organisation_id, user_id, provider, model, input, output, at) values ($1, $2, 'p', 'm', 10, 1024, now() - interval '11 minutes'), ($1, $2, 'p', 'm', 1, 1, now() - interval '14 months')`, [dupont, alice.id]);
  const database = openDatabase(testConfig(server.database), quiet);
  atEnd(() => database.close());
  await sweep(database, quiet);
  assert.deepEqual((await calls(server)).map((call) => [Number(call.output), call.pending, call.estimated]), [[1024, false, true], [20, false, false]]);
});

test('sans fournisseur réglé : indisponible, et dit comme tel', async () => {
  const server = await testServer();
  const alice = await server.person('Alice', 'Dupont');
  assert.equal((await alice.ok<Instance>('GET', '/instance')).ai.available, false);
  await alice.refused('unavailable', 'GET', '/ai');
  // Fermé pour une entreprise nouvelle, tant que son administrateur ne l'ouvre pas.
  await alice.refused('module-off', 'POST', '/ai/chat', { messages });
  await alice.ok('PATCH', `/companies/${companyOf(alice)}`, { aiEnabled: true });
  assert.match((await alice.refused('unavailable', 'POST', '/ai/chat', { messages })).error, /n’est pas réglé/);
});

test('du texte seulement : une image échapperait au compte, et son adresse serait ouverte depuis ce serveur', () => {
  const plain = { role: 'user', content: 'Combien de murs ?' };
  assert.deepEqual(textOnly([plain, { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], images: ['http://10.0.0.1/x'] }]), [plain, { role: 'user', content: 'a\nb' }]);
  for (const content of [[{ type: 'image_url', image_url: { url: 'http://10.0.0.1/' } }], [{ type: 'text', text: 'a' }, { type: 'input_audio' }], { url: 'x' }, 3]) assert.throws(() => textOnly([{ role: 'user', content }]), /texte/);
  assert.throws(() => textOnly(['x']), /illisible/);
});

test('un appel échoué reste compté si le fournisseur a pu travailler', () => {
  for (const [error, worked] of [
    [Object.assign(new Error('Upstream HTTP error'), { status: 429 }), false], [{ status: 503 }, false], [{ status: 500 }, false], [{ status: 504 }, true], [{ status: 502 }, true], [new TypeError('fetch failed'), false],
    [new SyntaxError('Unexpected token'), true], [new TypeError('terminated'), true], [new Error('IA : réponse inattendue'), true],
    [Object.assign(new Error('x'), { name: 'TimeoutError' }), true],
  ] as const) assert.equal(mayHaveWorked(error), worked, String(error));
});
