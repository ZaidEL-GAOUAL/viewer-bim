// L'ordre des étages dans une liste (arborescence, filtres, légendes) : du plus bas au plus haut, pas par ordre alphabétique
// (« R+1, R+2, RDC »). L'altitude vient des niveaux du fichier (section `levels`) ; à défaut, de la hauteur des éléments de
// l'étage ; à défaut, de ce que dit son nom (sous-sol, RDC, R+1, toiture).

import { UNDEFINED_LABEL, PATH_SEP, compareValues } from './metadata.ts';
import type { Level } from './levels.ts';
import { fold } from './text.ts';

const STOREY_PATH = /^(?:niveau(?: de (?:reference|base))?|etages?|(?:building |ifcbuilding)?storey|(?:reference |base |schedule )?level|contrainte inferieure|base constraint)$/;

/** Une propriété qui range par étage : « Niveau », « Étage », « Niveau de référence », « Reference Level »… */
export const isStoreyPath = (path: string): boolean => STOREY_PATH.test(fold(path.split(PATH_SEP).pop() ?? '').replace(/_/g, ' '));

/** La place d'un étage d'après son nom : 0 au rez-de-chaussée, négatif en sous-sol ; `null` si le nom ne dit rien. */
export function storeyRank(name: string): number | null {
  const text = fold(name).replace(/[’'-]/g, (sign) => (sign === '-' ? sign : ' ')).replace(/−/g, '-');
  const relative = /(?:^|[^a-z])r\s*([+-])\s*(\d+)/.exec(text);
  if (relative) return Number(relative[2]) * (relative[1] === '-' ? -1 : 1);
  if (/(?:^|[^a-z])(?:rdc|rez[ -]de[ -]chaussee|ground floor)(?![a-z])/.test(text)) return 0;
  if (/(?:^|[^a-z])(?:rdj|rez[ -]de[ -]jardin)(?![a-z])/.test(text)) return -0.5;
  const below = /(?:^|[^a-z])(?:ss|sous[ -]sol|basement)\s*-?\s*(\d*)/.exec(text);
  if (below) return -(Number(below[1]) || 1);
  if (/entresol|mezzanine/.test(text)) return 0.5;
  if (/fondation|semelle/.test(text)) return -1000;
  if (/attique/.test(text)) return 1000;
  if (/comble/.test(text)) return 1001;
  if (/toit|terrasse|roof|acrotere/.test(text)) return 1002;
  const numbered = /^(?:niveau|niv\.?|etage|level|floor|n)\s*([+-]?)\s*(\d+)(?!\d)/.exec(text) ?? /^()(\d+)\s*(?:er|e|eme|ere|nd|de|st|rd|th)?\s*(?:etage|niveau|floor|level)/.exec(text);
  return numbered ? Number(numbered[2]) * (numbered[1] === '-' ? -1 : 1) : null;
}

/**
 * L'ordre de ces étages, du plus bas au plus haut, les éléments sans étage en dernier. `heightOf` donne la hauteur d'un étage que
 * `levels` ne nomme pas (dans le même repère), ou `null`. Renvoie `null` si ces valeurs ne sont pas des étages : moins de la moitié
 * est connue du fichier ou se lit comme un étage.
 */
export function storeyOrder(labels: Iterable<string>, levels: readonly Level[], heightOf: (label: string) => number | null = () => null): ((a: string, b: string) => number) | null {
  const names = [...labels].filter((label) => label !== UNDEFINED_LABEL);
  const known = new Map(levels.map((level) => [fold(level.name), level.elevation]));
  const recognised = names.filter((name) => known.has(fold(name)) || storeyRank(name) !== null).length;
  if (names.length === 0 || recognised * 2 < names.length) return null;
  const heights = new Map(names.map((name) => [name, known.get(fold(name)) ?? heightOf(name)]));
  const ranks = new Map(names.map((name) => [name, storeyRank(name)]));
  // Une seule échelle pour toute la liste (les altitudes, sinon les noms) : deux échelles mêlées ne donnent pas un ordre.
  const scale = [heights, ranks].find((values) => [...values.values()].every((value) => value !== null)) ?? heights;
  return (a, b) => {
    const x = scale.get(a) ?? null, y = scale.get(b) ?? null;
    if (a === UNDEFINED_LABEL || b === UNDEFINED_LABEL || (x === null && y === null) || x === y) return compareValues(a, b);
    return x === null ? 1 : y === null ? -1 : x - y;
  };
}

/** Ces noms d'étages, sans doublon, du plus bas au plus haut (par ordre naturel s'ils ne se lisent pas comme des étages). */
export function sortedStoreys(names: Iterable<string>, levels: readonly Level[] = []): string[] {
  const list = [...new Set(names)];
  return list.sort(storeyOrder(list, levels) ?? compareValues);
}
