// Ce que l'interface montre : les modules que l'entreprise et le projet permettent, le profil que l'entreprise a donné à la personne, et
// ce qu'elle a changé à sa barre (gardé dans ce navigateur, et avec son compte s'il y en a un). Les données sont dans
// platform/modules.ts. Un bouton qui ouvre un outil fermé porte `data-module` : la feuille de style le cache (components.css). Confort
// seulement : c'est le serveur qui refuse.

import { FIXED, isModuleId, MODULE_IDS, resolveModules, type ModuleChoice, type ModuleId } from '../platform/modules.ts';
import { stored } from './dom.ts';

/** « conflits -couleurs » : ajouté, retiré. Avant les retraits, seulement les épingles : elles se relisent telles quelles. */
const BAR_KEY = 'viewer-bim.metier.outils';
// Le métier que chacun choisissait lui-même, avant les profils d'entreprise : il ne compte plus.
stored.set('viewer-bim.metier', null);

export interface ModuleSets { available: ReadonlySet<ModuleId>; bar: readonly ModuleId[] }
/** Ce que la personne a changé à la barre de son profil. */
export interface BarChoice { added: readonly ModuleId[]; removed: readonly ModuleId[] }

type Limits = Omit<ModuleChoice, 'added' | 'removed'>;
let limits: Limits = {};
let own: BarChoice = { added: [], removed: [] };
const listeners = new Set<() => void>();

const read = () => {
  const words = (stored.get(BAR_KEY) ?? '').split(' ');
  own = { added: words.filter(isModuleId), removed: words.filter((word) => word.startsWith('-')).map((word) => word.slice(1)).filter(isModuleId) };
};
read();

function changed(): void {
  const { available } = currentModules();
  document.documentElement.dataset.off = MODULE_IDS.filter((id) => !available.has(id)).join(' ');
  for (const listener of listeners) listener();
}

/** Les modules qui existent (`available`) et ceux de la barre, dans l'ordre (`bar`). */
export const currentModules = (): ModuleSets => resolveModules({ ...limits, ...own });

export const barChoice = (): BarChoice => own;
/** Remplace les choix de la personne : ceux du compte, à la connexion. */
export function restoreBar({ added, removed }: BarChoice): void {
  own = { added: [...new Set(added)], removed: [...new Set(removed)] };
  stored.set(BAR_KEY, [...own.added, ...own.removed.map((id) => `-${id}`)].join(' '));
  changed();
}
/** Met ces modules dans la barre, ou les en retire. Revenir à ce que donne le profil n'est pas un choix : rien n'en est gardé. */
export function setInBar(modules: readonly ModuleId[], inBar: boolean): void {
  const start = resolveModules(limits).bar;
  const others = (list: readonly ModuleId[]) => list.filter((id) => !modules.includes(id));
  restoreBar({
    added: [...others(own.added), ...(inBar ? modules.filter((id) => !start.includes(id)) : [])],
    removed: [...others(own.removed), ...(inBar ? [] : modules.filter((id) => start.includes(id) && id !== FIXED))],
  });
}

/** Ce que l'entreprise, le projet ouvert et le profil de la personne ferment (appelé par le code des comptes). */
export function setModuleLimits(next: Limits): void {
  limits = next;
  changed();
}

/** Prévient quand les modules ou la barre changent, y compris depuis un autre onglet du navigateur. */
export function onModulesChange(listener: () => void): void {
  if (listeners.size === 0) {
    window.addEventListener('storage', (event) => {
      if (event.key !== null && event.key !== BAR_KEY) return;
      read();
      changed();
    });
  }
  listeners.add(listener);
}
