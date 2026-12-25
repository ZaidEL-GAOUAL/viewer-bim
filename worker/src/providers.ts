// Parler à un fournisseur d'IA au format « chat completions » d'OpenAI : la demande vérifiée, l'appel, la réponse remise en forme, les
// échecs réduits à des codes. Partagé par le relais public (index.ts, Cloudflare) et par le serveur installé (server/src/ai.ts), qui
// ajoutent chacun leurs droits et leurs limites.
import { normalizeUsage, type TokenUsage } from '../../src/assistant/usage.ts';
import { describeFailure, type ProviderFailure } from './diagnostics.ts';

interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface Reply {
  content: string;
  tool_calls: ToolCall[];
  provider: string;
  model: string;
  usage: TokenUsage;
}

export interface Provider {
  name: string;
  model: string;
  /** `json` : réponse attendue en un objet JSON (mode JSON du fournisseur s'il en a un). */
  run(messages: unknown[], tools: unknown[], json: boolean): Promise<Reply>;
}

export const MAX_BODY_BYTES = 256_000;
const MAX_MESSAGES = 80;
const MAX_TOOLS = 20;
export const MAX_TOKENS = 1024;
/** Délai accordé à chaque fournisseur ; le navigateur attend 60 s au plus par étape. */
const PROVIDER_TIMEOUT_MS = 25_000;

// ------------------------------------------------------------------- outils

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Arguments d'un appel ; null s'ils sont illisibles (jamais un objet vide qui viserait tout le modèle). */
function parseArguments(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null || raw === '') return {};
  if (isRecord(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) return parsed;
    } catch {
      // illisible : signalé ci-dessous
    }
  }
  return null;
}

/** Identifiant propre à une réponse : deux étapes d'un même tour n'ont jamais le même. */
const callPrefix = () => `call_${crypto.randomUUID().slice(0, 8)}`;

/** Appels d'outils, quel que soit le dialecte : OpenAI ({function:{name,arguments}}) ou Workers AI ({name,arguments}). Les illisibles sont écartés et nommés. */
function normalizeToolCalls(raw: unknown, prefix = callPrefix()): { calls: ToolCall[]; unreadable: string[] } {
  const calls: ToolCall[] = [], unreadable: string[] = [];
  if (!Array.isArray(raw)) return { calls, unreadable };
  raw.forEach((item: unknown, index) => {
    if (!isRecord(item)) return;
    const fn = isRecord(item.function) ? item.function : item;
    if (typeof fn.name !== 'string') return;
    // Llama nomme les arguments « parameters » dans son format natif.
    const args = parseArguments(fn.arguments ?? fn.parameters);
    if (args === null) unreadable.push(fn.name);
    else calls.push({ id: typeof item.id === 'string' && item.id ? item.id : `${prefix}_${index}`, name: fn.name, arguments: args });
  });
  return { calls, unreadable };
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part: unknown) => (isRecord(part) && typeof part.text === 'string' ? part.text : '')).join('');
  }
  // Workers AI rend parfois un objet quand le texte du modèle est du JSON : ne pas le perdre.
  return isRecord(content) ? JSON.stringify(content) : '';
}

/**
 * Appel d'outil écrit dans le texte au lieu de tool_calls ({"name":…,"parameters":…}, parfois
 * précédé de <|python_tag|>, ou déjà relu en objet par Workers AI). Sans cela, le viewer affichait
 * ce JSON comme réponse et rien n'était fait. Seuls les outils proposés sont reconnus.
 */
function toolCallInText(content: unknown, tools: unknown[], prefix: string): { calls: ToolCall[]; unreadable: string[] } | null {
  let value = content;
  if (typeof value === 'string') {
    const text = value.trim().replace(/^<\|python_tag\|>/, '').trim();
    if (!text.startsWith('{')) return null;
    try { value = JSON.parse(text); } catch { return null; }
  }
  if (!isRecord(value)) return null;
  const name = isRecord(value.function) ? value.function.name : value.name;
  const offered = tools.some((tool) => isRecord(tool) && isRecord(tool.function) && tool.function.name === name);
  return offered ? normalizeToolCalls([{ ...value, id: `${prefix}_text` }], prefix) : null;
}

/**
 * Contenu et appels d'outils d'une réponse, quel que soit le fournisseur. Sans outils proposés
 * (protocole texte), un appel natif éventuel est rendu en texte : le viewer le relit lui-même.
 */
export function replyParts(content: unknown, rawCalls: unknown, tools: unknown[]): Pick<Reply, 'content' | 'tool_calls'> {
  if (tools.length === 0) {
    const text = textOf(content);
    return { content: text || (Array.isArray(rawCalls) && rawCalls.length > 0 ? JSON.stringify(rawCalls[0]) : ''), tool_calls: [] };
  }
  const prefix = callPrefix();
  const native = normalizeToolCalls(rawCalls, prefix);
  const { calls, unreadable } = native.calls.length === 0 && native.unreadable.length === 0 ? toolCallInText(content, tools, prefix) ?? native : native;
  // Des arguments illisibles ne deviennent jamais un appel à arguments vides : le viewer reçoit un message.
  if (calls.length === 0 && unreadable.length > 0) return { content: `Le modèle a demandé l’outil ${unreadable[0]} avec des arguments illisibles ; rien n’a été fait. Reformulez la demande.`, tool_calls: [] };
  return calls.length > 0 && native.calls.length === 0 ? { content: '', tool_calls: calls } : { content: textOf(content), tool_calls: calls };
}

// -------------------------------------------------------------- fournisseurs

/** Fournisseur compatible OpenAI (Groq, Cerebras, un modèle local…). Sans clé, aucun en-tête d'autorisation n'est envoyé. */
export function openAiCompatible(name: string, url: string, key: string, model: string, timeoutMs = PROVIDER_TIMEOUT_MS): Provider {
  return {
    name,
    model,
    async run(messages, tools, json) {
      const body: Record<string, unknown> = { model, messages, max_tokens: MAX_TOKENS, temperature: 0.2 };
      if (tools.length > 0) {
        body.tools = tools;
        body.tool_choice = 'auto';
      } else if (json) body.response_format = { type: 'json_object' };
      const post = (payload: Record<string, unknown>) => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(payload),
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs),
      });
      let response = await post(body);
      // Mode JSON refusé (option inconnue de ce service, ou JSON que le modèle n'a pas su produire) : une fois sans.
      if (response.status === 400 && body.response_format) {
        delete body.response_format;
        response = await post(body);
      }
      // Upstream error text can contain request data or credentials: never return or log it.
      if (!response.ok) throw Object.assign(new Error('Upstream HTTP error'), { status: response.status });
      const output: unknown = await response.json();
      const choice = isRecord(output) && Array.isArray(output.choices) ? (output.choices[0] as unknown) : null;
      const message = isRecord(choice) && isRecord(choice.message) ? choice.message : null;
      if (!message) throw new Error(`${name} : réponse inattendue`);
      return { ...replyParts(message.content, message.tool_calls, tools), provider: name, model, usage: normalizeUsage(isRecord(output) ? output.usage : undefined) };
    },
  };
}

const DEFAULT_ENDPOINTS = [
  'https://api.openai.com/v1/chat/completions',
  'https://api.groq.com/openai/v1/chat/completions',
  'https://api.cerebras.ai/v1/chat/completions',
];

/**
 * Destination validation precedes the exact operator allowlist; no arbitrary outbound proxy.
 * Twin of `normalizeApiSettings` in src/assistant/settings.ts (client side): separate packages, change both together.
 */
export function validateEndpoint(raw: string): string {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search ||
      !host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[') ||
      /(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid)$/.test(host)) {
    throw new Error('Une adresse HTTPS publique sans identifiants ni paramètres est requise.');
  }
  return url.href;
}

/** Le fournisseur de la personne, avec sa clé. `allowedEndpoints` : les adresses permises en plus de celles ci-dessus, séparées par des virgules. */
export function customProvider(raw: unknown, allowedEndpoints = '', timeoutMs = PROVIDER_TIMEOUT_MS): Provider {
  if (!isRecord(raw) || typeof raw.endpoint !== 'string' || typeof raw.apiKey !== 'string' || typeof raw.model !== 'string') throw new Error('Configuration de l’API incomplète.');
  const endpoint = validateEndpoint(raw.endpoint);
  const allowed = [...DEFAULT_ENDPOINTS, ...allowedEndpoints.split(',').map((value) => value.trim()).filter(Boolean)];
  if (!allowed.some((value) => { try { return validateEndpoint(value) === endpoint; } catch { return false; } })) {
    throw new Error('Cette adresse d’API doit être autorisée par l’administrateur du relais.');
  }
  const key = raw.apiKey.trim(), model = raw.model.trim();
  if (!key || key.length > 8192 || /[\r\n]/.test(key) || !model || model.length > 200 || /[\r\n]/.test(model)) throw new Error('Clé API ou modèle invalide.');
  return openAiCompatible(new URL(endpoint).hostname, endpoint, key, model, timeoutMs);
}

// ------------------------------------------------------------------- appel

/** Une demande au format du relais, vérifiée. `json` : protocole texte, la réponse attendue est un objet JSON. */
export interface Chat { messages: unknown[]; tools: unknown[]; json: boolean; provider?: string }

export function readChat(body: unknown): Chat | null {
  if (!isRecord(body) || !Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > MAX_MESSAGES) return null;
  // Avec `tools` : le dialogue d'avant (site déjà déployé). Sans : protocole texte, réponse en JSON.
  const legacy = Array.isArray(body.tools);
  return {
    messages: body.messages, tools: legacy ? (body.tools as unknown[]).slice(0, MAX_TOOLS) : [], json: !legacy,
    ...(typeof body.provider === 'string' ? { provider: body.provider } : {}),
  };
}

/** Abandonne un fournisseur qui ne répond pas à temps (le binding Workers AI n'accepte pas de signal). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`Provider timed out after ${ms / 1000} s`), { name: 'TimeoutError' })), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Chaque fournisseur est tenté dans l'ordre ; le premier qui répond l'emporte. Un fournisseur épinglé par le tour en cours est le seul
 * tenté : un tour ne change pas de modèle en route.
 */
export async function ask(configured: readonly Provider[], chat: Chat, timeoutMs = PROVIDER_TIMEOUT_MS): Promise<{ reply: Reply | null; failures: ProviderFailure[] }> {
  const pinned = chat.provider === undefined ? [] : configured.filter(({ name }) => name === chat.provider);
  const failures: ProviderFailure[] = [];
  for (const provider of pinned.length > 0 ? pinned : configured) {
    try {
      return { reply: await withTimeout(provider.run(chat.messages, chat.tools, chat.json), timeoutMs), failures };
    } catch (error) {
      failures.push(describeFailure(provider.name, error));
    }
  }
  return { reply: null, failures };
}
