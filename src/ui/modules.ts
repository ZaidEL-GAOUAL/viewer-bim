// Ce que l'interface montre : les modules que l'entreprise et le projet permettent, le profil que l'entreprise a donné à la personne, et
// les outils qu'elle a épinglés dans sa barre (gardés dans ce navigateur). Les données sont dans platform/modules.ts. Un bouton qui
// ouvre un outil fermé porte `data-module` : la feuille de style le cache (components.css). Confort seulement : c'est le serveur qui
// refuse.

import { isModuleId, MODULE_IDS, resolveModules, type ModuleChoice, type ModuleId } from '../platform/modules.ts';
import { stored } from './dom.ts';

const KEPT_KEY = 'viewer-bim.metier.outils';
// Le métier que chacun choisissait lui-même, avant les profils d'entreprise : il ne compte plus.
stored.set('viewer-bim.metier', null);

export interface ModuleSets { available: ReadonlySet<ModuleId>; shown: ReadonlySet<ModuleId>; pinned: ReadonlySet<ModuleId> }

type Limits = Omit<ModuleChoice, 'revealed'>;
let limits: Limits = {};
let kept: readonly ModuleId[] = [];
const listeners = new Set<() => void>();

const read = () => { kept = (stored.get(KEPT_KEY) ?? '').split(' ').filter(isModuleId); };
read();

function changed(): void {
  const { available } = currentModules();
  document.documentElement.dataset.off = MODULE_IDS.filter((id) => !available.has(id)).join(' ');
  for (const listener of listeners) listener();
}

/** Les modules qui existent (`available`) et ceux que la barre montre d'emblée (`shown`). */
export const currentModules = (): ModuleSets => resolveModules({ ...limits, revealed: kept });

/** Les modules épinglés dans la barre. */
export const keptModules = (): readonly ModuleId[] => kept;
/** Remplace les épingles : celles du compte, à la connexion. */
export function restoreKept(modules: readonly ModuleId[]): void {
  kept = [...new Set(modules)];
  stored.set(KEPT_KEY, kept.length > 0 ? kept.join(' ') : null);
  changed();
}
/** L'épingle : ce module est gardé dans la barre, ou en est retiré. */
export const keepModule = (id: ModuleId, keep = true): void => restoreKept(keep ? [...kept, id] : kept.filter((item) => item !== id));

/** Ce que l'entreprise, le projet ouvert et le profil de la personne ferment (appelé par le code des comptes). */
export function setModuleLimits(next: Limits): void {
  limits = next;
  changed();
}

/** Prévient quand les modules ou les épingles changent, y compris depuis un autre onglet du navigateur. */
export function onModulesChange(listener: () => void): void {
  if (listeners.size === 0) {
    window.addEventListener('storage', (event) => {
      if (event.key !== null && event.key !== KEPT_KEY) return;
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
  /** Le groupe est là parce que son module est épinglé, pas parce que le profil le montre. */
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
