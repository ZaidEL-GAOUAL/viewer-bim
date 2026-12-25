// Les réglages du serveur, lus une fois au démarrage dans les variables d'environnement. Chacune existe aussi en `<NOM>_FILE` : le
// chemin d'un fichier qui contient la valeur (secrets de Docker, mots de passe créés au premier démarrage). Une valeur vide compte comme
// absente, et une valeur donnée directement passe avant le fichier : compose.yaml désigne toujours les deux, .env n'en remplit qu'une.
// Un réglage illisible arrête le serveur avec une phrase claire, plutôt que de le laisser tourner autrement que prévu.

import { readFileSync } from 'node:fs';
import type { RegistrationMode } from '../../src/platform/contract.ts';
import { DEFAULT_LIMITS, GIB, PERSONAL_LIMITS } from '../../src/platform/contract.ts';

export interface Limits { tokens: number; storage: number }

/** Le stockage S3. `endpoint` : l'adresse que ce serveur appelle ; `publicUrl` : celle des liens signés, null pour l'adresse visitée. */
export interface StorageConfig { endpoint: string; publicUrl: string | null; region: string; bucket: string; accessKey: string; secretKey: string }
/** L'assistant IA. `url` : l'adresse complète des « chat completions » ; `key` vide : un modèle local n'en demande pas toujours. */
export interface AiConfig { url: string; key: string; model: string; name: string }

export interface Config {
  port: number;
  /** La connexion propriétaire (migrations, connexion des comptes) et celle des personnes connectées (rôle `api`, sans droit propre). */
  ownerUrl: string;
  apiUrl: string;
  apiPassword: string;
  /** L'adresse publique, sans `/` final ; null : celle de la requête. */
  publicUrl: string | null;
  /** L'adresse du serveur vue de sa propre machine, port compris ; sert au lien de première installation quand `publicUrl` manque. */
  localUrl: string | null;
  /** Vrai derrière notre proxy : l'adresse IP, l'hôte et le protocole viennent de ses en-têtes. */
  trustProxy: boolean;
  smtpUrl: string | null;
  mailFrom: string;
  registration: RegistrationMode;
  companyLimits: Limits;
  personalLimits: Limits;
  maxFile: number;
  /** Null : pas de stockage réglé, les fichiers sont refusés avec une phrase claire. */
  storage: StorageConfig | null;
  /** Null : pas d'assistant sur ce serveur. */
  ai: AiConfig | null;
  /** Les adresses d'API, en plus des trois du relais public, où une personne peut utiliser sa propre clé. */
  aiEndpoints: string;
  /** Le dossier des sauvegardes. */
  backupFolder: string;
}

export class ConfigError extends Error {}

type Env = Readonly<Record<string, string | undefined>>;

function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  if (value) return value;
  const path = env[`${name}_FILE`]?.trim();
  if (!path) return undefined;
  try {
    return readFileSync(path, 'utf8').trim() || undefined;
  } catch {
    throw new ConfigError(`${name}_FILE : le fichier « ${path} » est illisible.`);
  }
}

function required(env: Env, name: string, why: string): string {
  const value = setting(env, name);
  if (!value) throw new ConfigError(`${name} manque : ${why}`);
  return value;
}

function number(env: Env, name: string, fallback: number, unit = 1): number {
  const text = setting(env, name);
  if (text === undefined) return fallback;
  const value = Number(text.replace(',', '.'));
  if (!Number.isFinite(value) || value < 0) throw new ConfigError(`${name} : un nombre positif est attendu, pas « ${text} ».`);
  return Math.round(value * unit);
}

function address(env: Env, name: string): string | null {
  const text = setting(env, name);
  if (!text) return null;
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
    throw new ConfigError(`${name} : une adresse comme https://bim.exemple.fr est attendue, sans chemin.`);
  }
  return url.origin;
}

/** L'adresse de la base : DATABASE_URL, ou les réglages PG* habituels. */
function databaseUrl(env: Env): URL {
  const text = setting(env, 'DATABASE_URL');
  if (text) {
    if (!URL.canParse(text)) throw new ConfigError('DATABASE_URL : une adresse comme postgres://utilisateur:motdepasse@hote:5432/base est attendue.');
    return new URL(text);
  }
  const host = setting(env, 'PGHOST');
  if (!host) throw new ConfigError('La base n’est pas réglée : donnez DATABASE_URL, ou PGHOST, PGDATABASE, PGUSER et PGPASSWORD.');
  const url = new URL('postgres://base');
  url.hostname = host;
  url.port = setting(env, 'PGPORT') ?? '5432';
  url.pathname = `/${setting(env, 'PGDATABASE') ?? 'postgres'}`;
  url.username = encodeURIComponent(setting(env, 'PGUSER') ?? 'postgres');
  url.password = encodeURIComponent(setting(env, 'PGPASSWORD') ?? '');
  const ssl = setting(env, 'PGSSLMODE');
  if (ssl) url.searchParams.set('sslmode', ssl);
  return url;
}

function storageOf(env: Env): StorageConfig | null {
  const endpoint = address(env, 'S3_ENDPOINT');
  if (!endpoint) return null;
  const bucket = setting(env, 'S3_BUCKET') ?? 'viewer-bim';
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new ConfigError(`S3_BUCKET : « ${bucket} » n’est pas un nom de compartiment S3 (minuscules, chiffres, tirets).`);
  return {
    endpoint, publicUrl: address(env, 'S3_PUBLIC_URL'), region: setting(env, 'S3_REGION') ?? 'us-east-1', bucket,
    accessKey: required(env, 'S3_ACCESS_KEY', 'S3_ENDPOINT est réglé, le stockage demande une clé.'),
    secretKey: required(env, 'S3_SECRET_KEY', 'S3_ENDPOINT est réglé, le stockage demande une clé.'),
  };
}

function aiOf(env: Env): AiConfig | null {
  const text = setting(env, 'AI_URL');
  if (!text) return null;
  const url = URL.canParse(text) ? new URL(text) : null;
  // La valeur n'est pas répétée : une adresse peut porter un mot de passe.
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.hash) throw new ConfigError('AI_URL : une adresse comme https://api.exemple.fr/v1 est attendue, sans identifiants.');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/(\/chat\/completions)?$/, '/chat/completions');
  return { url: url.href, key: setting(env, 'AI_KEY') ?? '', model: required(env, 'AI_MODEL', 'AI_URL est réglé, dites aussi quel modèle appeler.'), name: setting(env, 'AI_NAME') ?? url.hostname };
}

export function readConfig(env: Env): Config {
  const owner = databaseUrl(env);
  const apiPassword = required(env, 'API_DB_PASSWORD', 'le mot de passe du rôle « api » de la base, choisi par vous (long, au hasard).');
  const api = new URL(owner);
  api.username = 'api';
  api.password = encodeURIComponent(apiPassword);

  const smtpUrl = setting(env, 'SMTP_URL') ?? null;
  const publicUrl = address(env, 'PUBLIC_URL');
  // Un e-mail de nouveau mot de passe part à la demande de n'importe qui. Si son lien suivait l'hôte de la requête, un étranger
  // pourrait y mettre le sien et recevoir le jeton de sa victime : l'adresse doit donc être réglée.
  if (smtpUrl && !publicUrl) throw new ConfigError('SMTP_URL demande aussi PUBLIC_URL : les liens des e-mails doivent porter l’adresse publique du serveur.');

  const mode = setting(env, 'REGISTRATION') ?? (smtpUrl ? 'open' : 'approval');
  if (mode !== 'open' && mode !== 'approval' && mode !== 'invite') throw new ConfigError(`REGISTRATION : open, approval ou invite, pas « ${mode} ».`);
  if (mode === 'open' && !smtpUrl) throw new ConfigError('REGISTRATION=open demande SMTP_URL : sans e-mail, une adresse ne peut pas être confirmée. Utilisez approval.');

  return {
    port: number(env, 'PORT', 3000),
    ownerUrl: owner.href,
    apiUrl: api.href,
    apiPassword,
    publicUrl,
    localUrl: address(env, 'LOCAL_URL'),
    trustProxy: ['1', 'true'].includes(setting(env, 'TRUST_PROXY') ?? ''),
    smtpUrl,
    mailFrom: setting(env, 'MAIL_FROM') ?? `viewer-bim@${publicUrl ? new URL(publicUrl).hostname : 'localhost'}`,
    registration: mode,
    companyLimits: { tokens: number(env, 'DEFAULT_TOKENS_MONTH', DEFAULT_LIMITS.tokens), storage: number(env, 'DEFAULT_STORAGE_GB', DEFAULT_LIMITS.storage, GIB) },
    personalLimits: { tokens: PERSONAL_LIMITS.tokens, storage: number(env, 'DEFAULT_PERSONAL_STORAGE_GB', PERSONAL_LIMITS.storage, GIB) },
    maxFile: number(env, 'MAX_FILE_GB', DEFAULT_LIMITS.file, GIB),
    storage: storageOf(env),
    ai: aiOf(env),
    aiEndpoints: setting(env, 'AI_ALLOWED_ENDPOINTS') ?? '',
    backupFolder: setting(env, 'BACKUP_FOLDER') ?? '/sauvegardes',
  };
}
