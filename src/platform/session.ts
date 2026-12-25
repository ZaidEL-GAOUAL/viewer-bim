// Le compte ouvert dans ce navigateur, partagé par les quatre pages : qui est là, quelle entreprise et quel projet disent ce qui
// existe et qui paie l'assistant. La session elle-même est un cookie que la page ne peut pas lire ; ici, seulement ce que /api/me
// en dit.

import { setAssistantPayer } from '../assistant/client.ts';
import { stored } from '../ui/dom.ts';
import { menu, type MenuEntry } from '../ui/kit.ts';
import { barChoice, onModulesChange, restoreBar, setModuleLimits } from '../ui/modules.ts';
import { PlatformError, api } from './api.ts';
import type { CompanyRef, Me, ProjectSummary } from './contract.ts';
import type { ModuleId } from './modules.ts';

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

/** Les outils que l'entreprise ferme à toutes ses personnes ; l'assistant a son propre interrupteur. */
export const closedByCompany = (company: CompanyRef): ModuleId[] => [...company.modulesOff, ...(company.aiEnabled ? [] : ['assistant' as const])];

/** Ce qui ferme des outils à la personne : l'entreprise, le projet, et son profil dans cette entreprise (l'invité d'un projet n'en a pas). */
export const limitsOf = (company: CompanyRef | null | undefined, project: ProjectSummary | null) =>
  ({ companyOff: company ? closedByCompany(company) : [], projectOff: project?.modulesOff, profile: company?.profile });

/** Ce qui existe et qui paie, d'après le projet ouvert ou, sans projet, l'entreprise choisie. */
export function applyContext(me: Me | null, project: ProjectSummary | null): void {
  const company = me && (project ? me.companies.find((item) => item.id === project.companyId) ?? null : chosenCompany(me));
  setModuleLimits(limitsOf(company, project));
  setAssistantPayer({ projectId: project?.id, companyId: company?.id });
}

const bar = () => JSON.stringify(barChoice());
let followed = false;

/** Sa barre d'outils suit la personne d'un appareil à l'autre : reprise du compte à l'ouverture, renvoyée à chaque changement. */
export function followBar(me: Me): void {
  // Ce qui a été changé avant d'avoir un compte n'est pas perdu : c'est cela qui part.
  const own = barChoice(), fresh = me.revealed.length + me.removed.length === 0 && own.added.length + own.removed.length > 0;
  if (!fresh) restoreBar({ added: me.revealed, removed: me.removed });
  let sent = fresh ? '' : bar();
  const send = () => {
    if (bar() === sent) return;
    sent = bar();
    // Un confort : en échec, la barre reste valable dans ce navigateur.
    const { added, removed } = barChoice();
    void api('PATCH', '/me', { revealed: added, removed }).catch(() => undefined);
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
