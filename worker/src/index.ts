// Relais entre le viewer et un LLM. Le worker garde les clés et protège le quota ; il ne voit
// passer que la conversation (résumé du modèle, résultats d'outils), jamais le fichier entier.
// Le format est celui des « chat completions » d'OpenAI, compris par Workers AI, Groq et Cerebras.
//
// Deux sortes de requêtes :
// - avec `tools` (le site déjà déployé) : appel d'outils natif, comme avant ;
// - sans `tools` (le viewer actuel) : simple conversation, le modèle répond par un objet JSON en
//   texte, mode JSON demandé aux fournisseurs compatibles OpenAI ; `provider` épingle le
//   fournisseur de la première étape pour tout le tour.
//
// Ce qui parle aux fournisseurs est dans providers.ts, partagé avec le serveur installé (server/src/ai.ts).
import { normalizeUsage } from '../../src/assistant/usage.ts';
import { failureMessage } from './diagnostics.ts';
import { MAX_BODY_BYTES, MAX_TOKENS, ask, customProvider, isRecord, openAiCompatible, readChat, replyParts, type Provider } from './providers.ts';

export { validateEndpoint } from './providers.ts';

interface Env {
  AI: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ALLOWED_ORIGINS: string;
  MODEL: string;
  GROQ_API_KEY?: string;
  GROQ_MODEL?: string;
  CEREBRAS_API_KEY?: string;
  CEREBRAS_MODEL?: string;
  /** Exact HTTPS chat-completions URLs authorised by the operator for enterprise BYOK. */
  AI_ALLOWED_ENDPOINTS?: string;
}

function workersAi(env: Env): Provider {
  const model = env.MODEL;
  return {
    name: 'Cloudflare Workers AI',
    model,
    // Mode JSON de Workers AI non utilisé : sa prise en charge par ce modèle n'est pas vérifiée, et le protocole s'en passe.
    async run(messages, tools) {
      // OpenAI autorise content: null lors d'un appel d'outil ; le binding Workers AI
      // exige une chaîne. Garder les appels et leurs identifiants pour relier les résultats.
      const workerMessages = messages.map((message) => isRecord(message) && message.content === null
        ? { ...message, content: '' }
        : message);
      const input: Record<string, unknown> = { messages: workerMessages, max_tokens: MAX_TOKENS, temperature: 0.2 };
      if (tools.length > 0) input.tools = tools;
      const output = await env.AI.run(model, input);
      if (!isRecord(output)) throw new Error('réponse inattendue du modèle');
      return { ...replyParts(output.response, output.tool_calls, tools), provider: 'Cloudflare Workers AI', model, usage: normalizeUsage(output.usage) };
    },
  };
}

function providers(env: Env): Provider[] {
  const list: Provider[] = [workersAi(env)];
  if (env.GROQ_API_KEY) list.push(openAiCompatible('Groq', 'https://api.groq.com/openai/v1/chat/completions', env.GROQ_API_KEY, env.GROQ_MODEL || 'llama-3.3-70b-versatile'));
  if (env.CEREBRAS_API_KEY) list.push(openAiCompatible('Cerebras', 'https://api.cerebras.ai/v1/chat/completions', env.CEREBRAS_API_KEY, env.CEREBRAS_MODEL || 'llama-3.3-70b'));
  return list;
}

// ------------------------------------------------------------------- HTTP

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin') ?? '';
    const allowed = env.ALLOWED_ORIGINS.split(',').map((item) => item.trim()).filter(Boolean);
    if (!allowed.includes(origin)) return json(403, { error: 'Origine non autorisée.' }, {});
    const headers = corsHeaders(origin);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    if (request.method === 'GET') {
      // État du service, affiché par le viewer : quels relais sont configurés.
      return json(200, { ok: true, providers: providers(env).map(({ name, model }) => ({ name, model })) }, headers);
    }
    if (request.method !== 'POST' || url.pathname !== '/chat') return json(404, { error: 'Inconnu.' }, headers);

    const ip = request.headers.get('CF-Connecting-IP') ?? 'inconnu';
    if (env.RATE_LIMITER) {
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return json(429, { error: 'Trop de requêtes : attendez une minute avant de réessayer.' }, headers);
    }

    const length = Number(request.headers.get('Content-Length') ?? 0);
    if (length > MAX_BODY_BYTES) return json(413, { error: 'Conversation trop longue : commencez une nouvelle conversation.' }, headers);
    let body: unknown;
    try {
      const text = await request.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return json(413, { error: 'Conversation trop longue : commencez une nouvelle conversation.' }, headers);
      body = JSON.parse(text);
    } catch {
      return json(400, { error: 'Corps de requête illisible.' }, headers);
    }
    const chat = readChat(body);
    if (!chat) return json(400, { error: 'Requête invalide.' }, headers);
    const { api } = body as { api?: unknown };
    let custom: Provider | null;
    try { custom = api === undefined ? null : customProvider(api, env.AI_ALLOWED_ENDPOINTS); }
    catch (error) { return json(400, { error: error instanceof Error ? error.message : 'Configuration de l’API invalide.' }, headers); }

    const { reply, failures: errors } = await ask(custom ? [custom] : providers(env), chat);
    if (reply) return json(200, { ...reply, ...(errors.length ? { unreportedAttempts: errors.length } : {}) }, headers);
    console.error(JSON.stringify({ event: 'ai_provider_failure', failures: errors }));
    return json(503, {
      unreportedAttempts: errors.length,
      failures: errors,
      error: failureMessage(errors),
    }, headers);
  },
};
