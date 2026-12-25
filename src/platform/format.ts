// Les quantités et les dates des écrans de compte, à la française.

import { GIB } from './contract.ts';

const UNITS = ['octets', 'Kio', 'Mio', 'Gio', 'Tio'] as const;

/** « 4,1 Gio » : trois chiffres au plus, une décimale sous 100. */
export function bytes(value: number): string {
  let unit = 0;
  let amount = Math.max(0, value);
  while (amount >= 1024 && unit < UNITS.length - 1) {
    amount /= 1024;
    unit++;
  }
  // 1 023,97 Kio s'arrondirait à « 1 024 Kio ».
  if (unit > 0 && unit < UNITS.length - 1 && Math.round(amount) >= 1024) {
    amount /= 1024;
    unit++;
  }
  return `${amount.toLocaleString('fr-FR', { maximumFractionDigits: unit === 0 || amount >= 100 ? 0 : 1 })} ${unit === 0 && amount < 2 ? 'octet' : UNITS[unit]}`;
}

export const count = (value: number): string => value.toLocaleString('fr-FR');
export const day = (iso: string): string => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
export const moment = (iso: string): string => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Le mois en cours et les précédents, du plus récent au plus ancien : `AAAA-MM` et son nom. Le serveur compte en UTC. */
export function lastMonths(total: number, now = new Date()): { value: string; label: string }[] {
  return Array.from({ length: total }, (_, back) => {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return { value: first.toISOString().slice(0, 7), label: first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  });
}

/** « 1er février » : le jour où les jetons repartent de zéro. */
export function nextReset(now = new Date()): string {
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString('fr-FR', { month: 'long', timeZone: 'UTC' });
  return `1er ${month}`;
}

/** Une limite saisie en Gio, en octets ; `null` si le texte n'est pas un nombre positif. */
export function gibToBytes(text: string): number | null {
  const compact = text.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  // Pas de « 1e9 » ni de signe : une faute de frappe ne doit pas devenir une limite énorme.
  return /^\d+(\.\d+)?$/.test(compact) ? Math.round(Number(compact) * GIB) : null;
}
export const bytesToGib = (value: number): string => String(Math.round((value / GIB) * 100) / 100).replace('.', ',');

/** Un nombre entier saisi avec ou sans espaces ; `null` sinon. */
export function wholeNumber(text: string): number | null {
  const compact = text.replace(/[\s\u00a0\u202f]/g, '');
  return /^\d{1,15}$/.test(compact) ? Number(compact) : null;
}
