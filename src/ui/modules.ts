// Ce que l'interface montre : les modules que l'entreprise et le projet permettent, le métier choisi (« Mon métier », gardé dans ce
// navigateur) et les outils que la personne a gardés dans sa barre. Les données sont dans platform/modules.ts. Un bouton qui
// ouvre un outil fermé par l'entreprise porte `data-module` : la feuille de style le cache (components.css). Confort
// seulement : c'est le serveur qui refuse.

import { isModuleId, isProfileId, resolveModules, type ModuleId, type ProfileId } from '../platform/modules.ts';
import { stored } from './dom.ts';

const PROFILE_KEY = 'viewer-bim.metier';
const KEPT_KEY = 'viewer-bim.metier.outils';

export interface ModuleSets { available: ReadonlySet<ModuleId>; shown: ReadonlySet<ModuleId>; pinned: ReadonlySet<ModuleId> }

let companyOff: readonly string[] = [];
let projectOff: readonly string[] = [];
let profile: ProfileId | null = null;
let kept: readonly ModuleId[] = [];
const listeners = new Set<() => void>();

function read(): void {
  const value = stored.get(PROFILE_KEY);
  // « Tout afficher » est l'absence de choix : la barre entière, comme sans métier.
  profile = isProfileId(value) && value !== 'tout' ? value : null;
  kept = (stored.get(KEPT_KEY) ?? '').split(' ').filter(isModuleId);
}
read();

function changed(): void {
  document.documentElement.dataset.off = [...new Set([...companyOff, ...projectOff])].filter((id) => !currentModules().available.has(id as ModuleId)).join(' ');
  for (const listener of listeners) listener();
}

/** Les modules qui existent (`available`) et ceux que la barre montre d'emblée (`shown`). */
export const currentModules = (): ModuleSets => resolveModules({ companyOff, projectOff, profile, revealed: kept });
/** Le métier choisi, ou `null` : tout est montré. */
export const currentProfile = (): ProfileId | null => profile;

/** Choisit un métier : la barre reprend ses outils, ceux qu'on avait gardés en plus sont oubliés. */
export function setProfile(id: ProfileId | null): void {
  profile = id === 'tout' ? null : id;
  kept = [];
  stored.set(PROFILE_KEY, profile);
  stored.set(KEPT_KEY, null);
  changed();
}

/** Les modules gardés en plus dans la barre. */
export const keptModules = (): readonly ModuleId[] => kept;
/** Reprend le métier et la barre d'un compte (appelé par le code des comptes, à la connexion). */
export function restoreTrade(id: ProfileId | null, modules: readonly ModuleId[]): void {
  setProfile(id);
  if (modules.length === 0) return;
  kept = [...new Set(modules)];
  stored.set(KEPT_KEY, kept.join(' '));
  changed();
}

/** L'épingle : ce module est gardé dans la barre, quel que soit le métier, ou en est retiré. */
export function keepModule(id: ModuleId, keep = true): void {
  kept = keep ? [...new Set([...kept, id])] : kept.filter((item) => item !== id);
  stored.set(KEPT_KEY, kept.length > 0 ? kept.join(' ') : null);
  changed();
}

/** Ce que l'entreprise, puis le projet ouvert, ferment (appelé par le code des comptes). */
export function setModuleLimits(limits: { companyOff?: readonly string[]; projectOff?: readonly string[] }): void {
  companyOff = limits.companyOff ?? companyOff;
  projectOff = limits.projectOff ?? projectOff;
  changed();
}

/** Prévient quand le métier ou les modules changent, y compris depuis un autre onglet du navigateur. */
export function onModulesChange(listener: () => void): void {
  if (listeners.size === 0) {
    window.addEventListener('storage', (event) => {
      if (event.key !== null && event.key !== PROFILE_KEY && event.key !== KEPT_KEY) return;
      read();
      changed();
    });
  }
  listeners.add(listener);
}

// ------------------------------------------------------------------ la barre

/** Ce qu'il advient d'une entrée : dans son groupe, épinglée (son propre bouton dans la barre), derrière « Plus d'outils », ou absente. */
export type Place = 'shown' | 'pinned' | 'folded' | 'off';
export interface GroupPlan {
  /** Le contenu propre du groupe (l'arborescence, la liste des exports) ; absent s'il n'en a pas. */
  content?: Place;
  tools: Place[];
  /** Le groupe garde son bouton dans la barre : au moins une entrée est montrée. */
  onRail: boolean;
  /** Le groupe est là parce que son module est épinglé, pas parce que le métier le montre. */
  pinned?: true;
}

/** Place le contenu et les outils d'un groupe. Un outil sans module suit son groupe ; sans module du tout, il est toujours montré. */
export function planGroup(group: { module?: ModuleId; content?: readonly unknown[]; tools?: readonly { module?: ModuleId }[] }, { available, shown, pinned }: ModuleSets): GroupPlan {
  // Épingler le module d'un groupe ramène le groupe ; épingler un outil d'un groupe mêlé lui donne son bouton : rangé dans le groupe,
  // rien ne montrerait qu'il est là.
  const place = (module: ModuleId | undefined): Place => (module && module !== group.module && pinned.has(module) ? 'pinned' : !module || shown.has(module) ? 'shown' : available.has(module) ? 'folded' : 'off');
  const tools = (group.tools ?? []).map((tool) => place(tool.module ?? group.module));
  const content = group.content?.length ? place(group.module) : undefined;
  return { ...(content ? { content } : {}), tools, onRail: content === 'shown' || tools.includes('shown'), ...(group.module && pinned.has(group.module) ? { pinned: true as const } : {}) };
}
