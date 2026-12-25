// Les quantités calculées, en deux feuilles pour un classeur : le détail (une ligne par élément) et les totaux par niveau et
// type. Les unités sont dans les en-têtes, les nombres restent des nombres.

import { PATH_SEP, compareValues } from './metadata.ts';
import { fold } from './text.ts';
import type { Sheet, SheetColumn } from './xlsx.ts';
import { QUANTITIES, QUANTITY_LABELS, reliabilityOf, type ElementQuantities, type QuantityName } from '../engine/quantities.ts';

export interface QuantityRow {
  key: string;
  label: string;
  /** Vides si le fichier ne les donne pas. */
  level: string;
  category: string;
  type: string;
  /** null : l'élément n'a pas de forme. */
  quantities: ElementQuantities | null;
}

const NAMES = { level: ['niveau', 'level', 'etage', 'storey', 'niveau de reference'], category: ['categorie', 'category', 'classe ifc', 'classe', 'class'], type: ['type', 'nom du type', 'type name'] } as const;

/** Les propriétés du fichier qui disent le niveau, la catégorie et le type : d'abord celles sans groupe, puis les autres. */
export function groupPaths(paths: readonly string[]): { level?: string; category?: string; type?: string } {
  const find = (names: readonly string[]): string | undefined => {
    for (const nested of [false, true]) {
      for (const name of names) {
        const path = paths.find((candidate) => candidate.includes(PATH_SEP) === nested && fold(candidate.slice(candidate.lastIndexOf(PATH_SEP) + (nested ? PATH_SEP.length : 1))) === name);
        if (path) return path;
      }
    }
    return undefined;
  };
  return { level: find(NAMES.level), category: find(NAMES.category), type: find(NAMES.type) };
}

const UNITS: Readonly<Record<QuantityName, string>> = { length: 'm', width: 'm', height: 'm', footprint: 'm²', sideArea: 'm²', outerArea: 'm²', volume: 'm³' };
/** Une largeur et une hauteur ne s'additionnent pas d'un élément à l'autre. */
const ADDITIVE: readonly QuantityName[] = QUANTITIES.filter((name) => name !== 'width' && name !== 'height');
const UNDEFINED = '(non défini)';

const header = (name: QuantityName): string => `${QUANTITY_LABELS[name]} (${UNITS[name]})`;
const quantityColumn = (name: QuantityName): SheetColumn => ({ header: header(name), format: 'number', width: 14, ...(ADDITIVE.includes(name) ? {} : { total: false }) });
/** Le dixième de millimètre : au-delà, ce n'est que le bruit du calcul. */
const rounded = (value: number): number => Math.round(value * 1e4) / 1e4;

/** `levels` : les noms des niveaux du plus bas au plus haut ; les autres suivent, dans l'ordre naturel. */
export function quantitySheets(rows: readonly QuantityRow[], levels: readonly string[]): [Sheet, Sheet] {
  const rank = new Map(levels.map((name, i) => [name, i]));
  const place = (level: string): number => (level === '' ? Infinity : rank.get(level) ?? levels.length);
  // Deux rangs infinis se valent : leur différence n'est pas un nombre.
  const byLevel = (a: string, b: string): number => (place(a) === place(b) ? compareValues(a, b) : place(a) < place(b) ? -1 : 1);
  const sorted = [...rows].sort((a, b) => byLevel(a.level, b.level) || compareValues(a.category, b.category) || compareValues(a.type, b.type) || compareValues(a.label, b.label) || compareValues(a.key, b.key));

  interface Total { level: string; category: string; type: string; count: number; sums: number[]; approximate: number; shapeless: number }
  const totals = new Map<string, Total>();
  for (const { level, category, type, quantities } of sorted) {
    const key = [level, category, type].join('\u001f');
    let total = totals.get(key);
    if (!total) totals.set(key, (total = { level, category, type, count: 0, sums: ADDITIVE.map(() => 0), approximate: 0, shapeless: 0 }));
    total.count++;
    if (!quantities) total.shapeless++;
    else {
      if (!quantities.exact) total.approximate++;
      ADDITIVE.forEach((name, i) => (total.sums[i] += quantities[name]));
    }
  }
  const groups: SheetColumn[] = [{ header: 'Niveau', width: 18 }, { header: 'Catégorie', width: 20 }, { header: 'Type', width: 34 }];
  return [
    {
      name: 'Détail', totals: true,
      columns: [...groups, { header: 'Élément', width: 34 }, { header: 'Identifiant', width: 26 }, ...QUANTITIES.map(quantityColumn), { header: 'Fiabilité', width: 12 }],
      rows: sorted.map(({ key, label, level, category, type, quantities }) => [
        level || UNDEFINED, category || UNDEFINED, type || UNDEFINED, label, key,
        ...QUANTITIES.map((name) => (quantities ? rounded(quantities[name]) : null)),
        quantities ? reliabilityOf(quantities) : 'sans forme',
      ]),
    },
    {
      name: 'Totaux par niveau et type', totals: true,
      columns: [...groups, { header: 'Nombre', format: 'integer', width: 10 }, ...ADDITIVE.map(quantityColumn), { header: 'Dont valeurs indicatives', format: 'integer', width: 14 }, { header: 'Dont sans forme', format: 'integer', width: 14 }],
      rows: [...totals.values()].map(({ level, category, type, count, sums, approximate, shapeless }) => [level || UNDEFINED, category || UNDEFINED, type || UNDEFINED, count, ...sums.map(rounded), approximate, shapeless]),
    },
  ];
}
