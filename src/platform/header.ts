// La case du compte dans l'en-tête des pages Maquette, Étude de site et Chantier : qui est connecté, ce que son entreprise permet.

import { hasPlatform } from './api.ts';
import type { Me, ProjectSummary } from './contract.ts';
import { accountMenu, applyContext, followPins, loadMe, signOut } from './session.ts';
import type { PageHeader } from '../ui/header.ts';

export interface AccountOptions {
  /** La page a sa propre façon de fermer la session (Chantier : ce qui n'est pas encore envoyé). */
  onSignOut?(): Promise<void>;
  /** Le compte vient de changer (lu à l'ouverture, déconnexion, connexion dans un autre onglet), ou ce que ses entreprises lui permettent. */
  onAccount?(me: Me | null): void;
  /** Le projet ouvert dans la page, dont dépendent les outils. */
  project?(): ProjectSummary | null;
  /** Dire que la session n'a pas pu être fermée. */
  say?(message: string): void;
}
export interface AccountSlot {
  readonly me: Me | null;
  /** Relit le compte au serveur. */
  refresh(): Promise<Me | null>;
}

/** Sans serveur (site public), l'en-tête reste sans compte. Un serveur injoignable n'empêche pas de travailler sur la maquette. */
export function connectAccount(header: Pick<PageHeader, 'setAccount'>, { onSignOut, onAccount, project, say }: AccountOptions = {}): AccountSlot {
  let me: Me | null = null;
  const show = () => header.setAccount(accountMenu(me, () => void leave()));
  const leave = async () => {
    try {
      await (onSignOut ?? signOut)();
    } catch (error) {
      // Hors ligne : la session reste ouverte sur le serveur, l'en-tête continue de le montrer.
      say?.(error instanceof Error ? error.message : String(error));
    }
    await refresh();
  };
  const refresh = async () => {
    const before = me;
    const next = await loadMe().catch(() => undefined);
    if (next === undefined) return me;
    me = next;
    if (me && me.id !== before?.id) followPins(me);
    // Un administrateur a pu lui donner un autre profil, ou fermer un outil, pendant que la page était ouverte.
    if (me?.id !== before?.id || JSON.stringify(me?.companies) !== JSON.stringify(before?.companies)) {
      show();
      applyContext(me, project?.() ?? null);
      onAccount?.(me);
    }
    return me;
  };
  if (hasPlatform()) {
    show();
    void refresh();
    // Connecté ou déconnecté dans un autre onglet : cette page suit, sans perdre la maquette ouverte.
    window.addEventListener('focus', () => void refresh());
  }
  return { get me() { return me; }, refresh };
}
