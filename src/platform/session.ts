// Le compte ouvert dans ce navigateur, partagé par les quatre pages : qui est là, quelle entreprise et quel projet disent ce qui
// existe et qui paie l'assistant. La session elle-même est un cookie que la page ne peut pas lire ; ici, seulement ce que /api/me
// en dit.

import { setAssistantPayer } from '../assistant/client.ts';
import { stored } from '../ui/dom.ts';
import { menu, type MenuEntry } from '../ui/kit.ts';
import { currentProfile, keptModules, onModulesChange, restoreTrade, setModuleLimits } from '../ui/modules.ts';
import { PlatformError, api } from './api.ts';
import type { CompanyRef, Me, ProjectSummary } from './contract.ts';

const COMPANY_KEY = 'viewer-bim.entreprise';

/** Le compte ouvert, ou `null` sans session. Un serveur injoignable reste une erreur : ce n'est pas « déconnecté ». */
export async function loadMe(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/me');
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'auth') return null;
    throw error;
  }
}

/** L'entreprise où l'on travaille sans projet ouvert : la dernière choisie, sinon la première vraie entreprise, sinon l'espace personnel. */
export function chosenCompany(me: Me): CompanyRef | null {
  const usable = me.companies.filter((company) => !company.suspended);
  return usable.find((company) => company.id === stored.get(COMPANY_KEY)) ?? usable.find((company) => company.kind === 'company') ?? usable[0] ?? null;
}
export const chooseCompany = (id: string): void => stored.set(COMPANY_KEY, id);

/** Ce qui existe et qui paie, d'après le projet ouvert ou, sans projet, l'entreprise choisie. */
export function applyContext(me: Me | null, project: ProjectSummary | null): void {
  const company = me && (project ? me.companies.find((item) => item.id === project.companyId) ?? null : chosenCompany(me));
  setModuleLimits({ companyOff: company ? [...company.modulesOff, ...(company.aiEnabled ? [] : ['assistant'])] : [], projectOff: project?.modulesOff ?? [] });
  setAssistantPayer({ projectId: project?.id, companyId: company?.id });
}

const tradeKey = () => `${currentProfile() ?? ''}|${[...keptModules()].sort().join(' ')}`;
let followed = false;

/** « Mon métier » suit la personne d'un appareil à l'autre : repris du compte à l'ouverture, renvoyé à chaque changement. */
export function followTrade(me: Me): void {
  // Un métier choisi avant d'avoir un compte n'est pas perdu : c'est lui qui part.
  const fresh = me.profile === null && me.revealed.length === 0 && tradeKey() !== '|';
  if (!fresh) restoreTrade(me.profile, me.revealed);
  let sent = fresh ? '' : tradeKey();
  const send = () => {
    if (tradeKey() === sent) return;
    sent = tradeKey();
    // Un confort : en échec, le choix reste valable dans ce navigateur.
    void api('PATCH', '/me', { profile: currentProfile(), revealed: keptModules() }).catch(() => undefined);
  };
  send();
  if (followed) return;
  followed = true;
  onModulesChange(send);
}

export async function signOut(): Promise<void> {
  await api('POST', '/auth/logout', {});
  stored.set(COMPANY_KEY, null);
  stored.set('viewer-bim.compte', null);
}

/** L'adresse de l'écran de connexion, qui ramène ensuite à la page d'où l'on vient. */
export function signInHref(): string {
  const here = `${location.pathname.split('/').pop() || 'index.html'}${location.search}${location.hash}`;
  return isOwnPage(here) ? `compte.html?retour=${encodeURIComponent(here)}#connexion` : 'compte.html#connexion';
}
/** Seulement une page de l'application, jamais une adresse extérieure glissée dans un lien. */
export const isOwnPage = (value: string): boolean => /^(index|site|chantier)\.html(\?[\w=&-]*)?(#\/[\w/-]*)?$/.test(value);

/** La case du compte dans l'en-tête des autres pages : le menu de la personne, ou « Se connecter ». */
export function accountMenu(me: Me | null, onSignOut: () => void, extra: readonly MenuEntry[] = []): HTMLElement {
  const box = menu({
    label: me ? `Compte de ${me.displayName}` : 'Compte', look: 'icon', icon: 'user',
    items: () => (me ? [
      { heading: me.displayName },
      ...extra,
      { label: 'Projets', href: 'compte.html#/' },
      { label: 'Entreprise', href: 'compte.html#/entreprise' },
      { label: 'Mon compte', href: 'compte.html#/compte' },
      ...(me.instanceAdmin ? [{ label: 'Serveur', href: 'compte.html#/serveur' }] : []),
      { label: 'Se déconnecter', run: onSignOut },
    ] : [
      { label: 'Se connecter', summary: 'Retrouver ses projets et ses fichiers', href: signInHref() },
      { label: 'Créer un compte', href: 'compte.html#inscription' },
    ]),
  });
  return box;
}
