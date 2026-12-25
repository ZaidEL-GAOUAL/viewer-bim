// Limiter les essais : par adresse e-mail (deviner un mot de passe) et par adresse IP (essayer beaucoup de comptes), sur 15 minutes.
// Comptés dans la base, pour valoir pour toutes les copies du serveur et survivre à un redémarrage.

import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { Database } from './db.ts';
import { Refusal } from './errors.ts';

const PER_EMAIL = 10;
/**
 * Par adresse IP, et par sorte : `password`, vérifier un mot de passe ; `mail`, demander un compte ou un nouveau mot de passe ; `link`,
 * ouvrir un lien reçu ; `invite`, inviter (une personne connectée, qui peut avoir toute une entreprise à inviter).
 */
const PER_IP = { password: 50, mail: 50, link: 50, invite: 200 } as const;
export type AttemptKind = keyof typeof PER_IP;

/**
 * Docker sur un ordinateur de bureau, le proxy d'une entreprise ou une visite en IPv6 donnent la même adresse privée à tous les visiteurs :
 * la limite d'une seule personne y bloquerait tout le monde. Elle est dix fois plus haute ; celle par adresse e-mail ne change pas.
 */
const SHARED_FACTOR = 10;
const shared = new BlockList();
for (const [network, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8]] as const) shared.addSubnet(network, bits, 'ipv4');
for (const [network, bits] of [['fc00::', 7], ['::1', 128]] as const) shared.addSubnet(network, bits, 'ipv6');
export function ipLimit(kind: AttemptKind, ip: string): number {
  const address = ip.split('%')[0]!, version = isIP(address);
  return PER_IP[kind] * (version !== 0 && shared.check(address, version === 6 ? 'ipv6' : 'ipv4') ? SHARED_FACTOR : 1);
}

const emailKey = (kind: AttemptKind, email: string) => `${kind}:e-mail:${createHash('sha256').update(email).digest('base64url')}`;
/** En IPv6, un abonné reçoit un /64 entier : le compter par adresse ne compterait rien. */
export const ipKey = (kind: AttemptKind, ip: string) => {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4 || !ip.includes(':')) return `${kind}:ip:${v4?.[1] ?? ip}`;
  const [head = '', tail = ''] = ip.split('%')[0]!.toLowerCase().split('::');
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${kind}:ip:${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}`;
};

/**
 * Compte un essai, puis refuse s'il y en a trop. L'essai est écrit avant d'être compté : cent essais lancés ensemble se voient tous.
 * Rend de quoi l'oublier s'il réussit : une journée de connexions normales depuis un même bureau ne doit bloquer personne.
 */
export async function attempt(database: Database, kind: AttemptKind, ip: string, email?: string): Promise<{ succeeded(): Promise<void> }> {
  const keys = [ipKey(kind, ip), ...(email ? [emailKey(kind, email)] : [])];
  const ids = await database.system(async (db) => (await db.rows<{ id: number }>(`insert into auth.attempts (key) select unnest($1::text[]) returning id`, [keys])).map((row) => row.id));
  const counts = await database.system((db) => db.rows<{ key: string; count: number }>(
    `select key, count(*) from auth.attempts where key = any ($1) and at > now() - interval '15 minutes' group by key`, [keys]));
  if (counts.some(({ key, count }) => count > (key === keys[0] ? ipLimit(kind, ip) : PER_EMAIL))) {
    // Un essai refusé n'a rien essayé : le compter prolongerait le blocage tant que quelqu'un insiste.
    await database.system((db) => db.run('delete from auth.attempts where id = any ($1)', [ids]));
    throw new Refusal('rate', 'Trop de tentatives : réessayez dans 15 minutes.');
  }
  return {
    succeeded: async () => {
      await database.system((db) => db.run(`delete from auth.attempts where id = any ($1) or key = $2`, [ids, email ? emailKey(kind, email) : null]));
    },
  };
}
