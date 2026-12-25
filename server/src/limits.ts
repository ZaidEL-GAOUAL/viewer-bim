// Les limites en vigueur d'une entreprise : la plus petite entre celle qu'elle a choisie et le maximum fixé par l'administrateur du
// serveur (à défaut, le réglage du serveur). Un seul calcul, pour les écrans comme pour les refus.

import type { Config, Limits } from './config.ts';

export interface LimitColumns { kind: 'personal' | 'company'; tokens_limit: number | null; storage_limit: number | null; tokens_max: number | null; storage_max: number | null }

export function limitsOf(row: LimitColumns, config: Pick<Config, 'companyLimits' | 'personalLimits'>): Limits & { tokensMax: number; storageMax: number } {
  const defaults = row.kind === 'personal' ? config.personalLimits : config.companyLimits;
  const tokensMax = row.tokens_max ?? defaults.tokens, storageMax = row.storage_max ?? defaults.storage;
  return { tokens: Math.min(row.tokens_limit ?? tokensMax, tokensMax), storage: Math.min(row.storage_limit ?? storageMax, storageMax), tokensMax, storageMax };
}
