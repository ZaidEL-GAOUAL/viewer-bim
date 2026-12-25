// L'assistant IA : le relais du site public (worker/src/providers.ts), avec un compte, une entreprise qui paie et des limites.
//
// Qui paie : l'entreprise du projet ouvert ; sans projet, celle choisie dans le compte. Il faut en être membre : un invité venu
// d'ailleurs n'a pas d'assistant, l'espace personnel non plus. « Désactivé » pour une entreprise vaut aussi pour les clés personnelles :
// ce sont ses données qui partiraient.
//
// Les jetons sont réservés avant l'appel (estimation haute), puis remplacés par le compte du fournisseur. La question et la réponse ne
// sont écrites nulle part, ni en base ni au journal.

import { normalizeUsage } from '../../src/assistant/usage.ts';
import { failureMessage } from '../../worker/src/diagnostics.ts';
import { ask, customProvider, MAX_TOKENS, openAiCompatible, readChat, type Chat, type Provider, type Reply } from '../../worker/src/providers.ts';
import { companyFor, moduleOpen, profileCloses, projectFor } from './access.ts';
import type { AiConfig } from './config.ts';
import type { Db } from './db.ts';
import { forbidden, invalid, Refusal } from './errors.ts';
import { asMe, readBody, type App, type Services } from './http.ts';
import { checkTokens, notingLimit } from './space.ts';
import { given, isRecord, uuid, type Body } from './validate.ts';

/** Un modèle local met parfois longtemps à répondre ; le navigateur, lui, attend 60 secondes. */
const TIMEOUT_MS = 55_000;

const providerOf = (ai: AiConfig): Provider => openAiCompatible(ai.name, ai.url, ai.key, ai.model, TIMEOUT_MS);
const missing = () => new Refusal('unavailable', 'L’assistant IA n’est pas réglé sur ce serveur. Les commandes courantes restent disponibles.');

interface Payer { companyId: string; projectId: string | null }

/** L'entreprise qui paie, si elle a ouvert l'assistant à cette personne. */
async function payerOf(db: Db, body: Body): Promise<Payer> {
  const projectId = given(body, 'projectId') && body.projectId !== null ? uuid(body, 'projectId', 'Projet') : null;
  const project = projectId ? await projectFor(db, projectId, 'guest') : null;
  let companyId = project?.companyId ?? (given(body, 'companyId') && body.companyId !== null ? uuid(body, 'companyId', 'Entreprise') : null);
  if (!companyId) {
    const mine = await db.rows<{ id: string }>(`select o.id from public.organisation_members m join public.organisations o on o.id = m.organisation_id where m.user_id = auth.uid() and o.kind = 'company'`);
    if (mine.length === 0) throw forbidden('L’assistant IA est ouvert par une entreprise : vous n’êtes membre d’aucune.');
    if (mine.length > 1) throw invalid('Vous êtes dans plusieurs entreprises : choisissez celle qui utilise l’assistant, ou ouvrez un projet.');
    companyId = mine[0]!.id;
  }
  // Membre du projet, mais pas de l'entreprise : on peut le lui dire, il voit déjà ce projet.
  if (project && !await db.first('select 1 from public.organisation_members where organisation_id = $1 and user_id = auth.uid()', [companyId])) {
    throw forbidden('L’assistant IA est réservé aux membres de l’entreprise du projet.');
  }
  const company = await companyFor(db, companyId, 'member');
  if (company.kind === 'personal') throw forbidden('L’assistant IA n’est pas disponible dans l’espace personnel : ouvrez le projet d’une entreprise.');
  const { open, mine } = (await db.first<{ open: boolean; mine: boolean }>(
    `select ai_enabled and not 'assistant' = any (modules_off) as open, private.profile_off(id, 'assistant') as mine from public.organisations where id = $1`, [companyId]))!;
  if (!open) throw new Refusal('module-off', `L’assistant IA est désactivé pour « ${company.name} ». Un administrateur de l’entreprise peut l’activer.`);
  if (mine) throw profileCloses('assistant');
  if (projectId) await moduleOpen(db, projectId, 'assistant');
  return { companyId, projectId };
}

/** Une estimation haute : un jeton fait en pratique trois à quatre octets de français ou de JSON, jamais moins de deux en moyenne. */
export const estimateInput = ({ messages, tools }: Pick<Chat, 'messages' | 'tools'>): number =>
  Math.ceil(Buffer.byteLength(JSON.stringify(messages) + (tools.length ? JSON.stringify(tools) : '')) / 2) + 8 * messages.length;

/** Ce que l'appel a consommé : le compte du fournisseur, sinon l'estimation de la question et de la réponse reçue. */
export function consumption(reply: Reply, input: number): { input: number; output: number; estimated: boolean } {
  const usage = normalizeUsage(reply.usage);
  if (usage.inputTokens !== null && usage.outputTokens !== null) return { input: usage.inputTokens, output: usage.outputTokens, estimated: false };
  if (usage.totalTokens !== null) return { input: Math.min(input, usage.totalTokens), output: Math.max(0, usage.totalTokens - input), estimated: false };
  return { input, output: Math.ceil(Buffer.byteLength(reply.content + (reply.tool_calls.length ? JSON.stringify(reply.tool_calls) : '')) / 2), estimated: true };
}

/**
 * Du texte seulement, et rien que les champs connus. Une image pèse cent octets ici et mille jetons chez le fournisseur : l'estimation
 * ne la verrait pas. Et un modèle local irait chercher son adresse depuis ce réseau.
 */
export function textOnly(messages: readonly unknown[]): unknown[] {
  return messages.map((message) => {
    if (!isRecord(message) || typeof message.role !== 'string') throw invalid('Conversation illisible.');
    const { role, content, name, tool_calls, tool_call_id } = message;
    const parts = Array.isArray(content) ? content.map((part) => (isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : null)) : [];
    if (parts.includes(null) || !(content === undefined || content === null || typeof content === 'string' || Array.isArray(content))) throw invalid('L’assistant ne reçoit que du texte.');
    return JSON.parse(JSON.stringify({ role, content: Array.isArray(content) ? parts.join('\n') : content, name, tool_calls, tool_call_id })) as unknown;
  });
}

/**
 * Le fournisseur a-t-il pu travailler, et donc compter, avant d'échouer ? Non s'il a répondu par un refus ou une panne, ou si personne n'a
 * répondu. Une passerelle qui cesse d'attendre (408, 502, 504, 524) ne dit pas jusqu'où il est allé.
 */
export function mayHaveWorked(error: unknown): boolean {
  const status = isRecord(error) ? Number(error.status ?? NaN) : NaN;
  if (Number.isNaN(status)) return !(error instanceof TypeError && error.message === 'fetch failed');
  return [408, 502, 504, 524].includes(status);
}

export function aiRoutes(app: App, services: Services): void {
  const { config, log } = services;

  // « Non réglé » est un refus et pas une liste vide : le panneau de l'assistant passe alors de lui-même aux commandes seules.
  app.get('/ai', (c) => {
    if (!config.ai) throw missing();
    return c.json({ ok: true, providers: [{ name: config.ai.name, model: config.ai.model }] });
  });

  app.post('/ai/chat', async (c) => {
    const body = await readBody(c);
    const read = readChat(body);
    if (!read) throw invalid('Conversation illisible.');
    const chat: Chat = { ...read, messages: textOnly(read.messages) };
    const own = body.api !== undefined;
    const { companyId, projectId } = await asMe(c, services, (db) => payerOf(db, body));
    let provider: Provider;
    if (own) {
      // Les phrases de `customProvider` sont écrites pour être montrées et ne citent ni la clé ni l'adresse.
      try { provider = customProvider(body.api, config.aiEndpoints, TIMEOUT_MS); } catch (error) { throw invalid(error instanceof TypeError ? 'Adresse de l’API illisible.' : (error as Error).message); }
    } else {
      if (!config.ai) throw missing();
      provider = providerOf(config.ai);
    }

    const id = globalThis.crypto.randomUUID(), input = estimateInput(chat);
    await notingLimit(services, c.get('session').userId, () => asMe(c, services, async (db) => {
      if (!own) await checkTokens(db, config, companyId, projectId, input + MAX_TOKENS);
      await db.run('insert into public.ai_calls (id, organisation_id, project_id, provider, model, input, output, own_key) values ($1, $2, $3, $4, $5, $6, $7, $8)', [id, companyId, projectId, provider.name.slice(0, 200), provider.model.slice(0, 200), input, MAX_TOKENS, own]);
    }));

    let worked = false;
    const watched: Provider = { ...provider, run: (...request) => provider.run(...request).catch((error: unknown) => { worked = mayHaveWorked(error); throw error; }) };
    const { reply, failures } = await ask([watched], chat, TIMEOUT_MS);
    if (!reply) {
      // Une question coupée au bout du délai a souvent été lue, et sera facturée : l'estimation de l'entrée reste comptée.
      const spent = worked || failures.some(({ kind }) => kind === 'timeout');
      await asMe(c, services, (db) => (spent
        ? db.run('update public.ai_calls set output = 0, pending = false where id = $1', [id])
        : db.run('delete from public.ai_calls where id = $1', [id])));
      log('warn', 'ai.failed', { id: c.get('requestId'), company: companyId, ownKey: own, failures });
      return c.json({ error: failureMessage(failures), code: 'unavailable', failures, unreportedAttempts: failures.length }, 503);
    }
    const used = consumption(reply, input);
    await asMe(c, services, (db) => db.run('update public.ai_calls set input = $2, output = $3, estimated = $4, pending = false where id = $1', [id, used.input, used.output, used.estimated]));
    return c.json(reply);
  });
}
