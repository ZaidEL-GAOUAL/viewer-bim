// Retrouver la même propriété sous deux noms : « Résistance au feu » dans Revit, « Pset_WallCommon / FireRating » dans l'IFC. Et
// comparer deux valeurs écrites autrement : « REI 120 » et « rei120 », « Oui » et « TRUE », 0,2 m et 200 mm sont égales.
//
// Dans l'ordre : la correspondance choisie par l'utilisateur, le même chemin, la table livrée (data/presets/correspondances-ifc.json),
// puis le même nom, écrit autrement ou rangé dans un autre groupe. Sans aucune de ces preuves, la correspondance est dite inconnue.

import table from './presets/correspondances-ifc.json' with { type: 'json' };
import { isRecord } from './json.ts';
import { PATH_SEP, type PropValue } from './metadata.ts';
import { fold } from './text.ts';

/** Une correspondance choisie ou importée : la propriété requise (son chemin dans l'IFC) et celle de la maquette. */
export interface NamePair {
  required: string;
  source: string;
}

/**
 * Comment deux valeurs présentes se comparent. `value` : elles doivent être égales ; `presence` : les deux logiciels ne les
 * composent pas pareil, seule leur présence compte ; `type` : l'IFC peut écrire « Famille:Type » ; `overlap` : des listes, une
 * valeur commune suffit.
 */
export type CompareMode = 'value' | 'presence' | 'type' | 'overlap';

export interface PropertyMatch {
  path: string;
  /** Vrai si c'est bien la propriété demandée ; faux si elle porte le même sens sous un autre nom ou dans un autre groupe. */
  exact: boolean;
  /** Traduit la valeur de Revit dans celle de l'IFC ; `undefined` si la table ne connaît pas cette valeur. */
  translate?: (value: PropValue) => PropValue | undefined;
}

export interface Resolution {
  /** Les propriétés possibles, de la plus sûre à la moins sûre : la première renseignée sur l'élément est retenue. */
  matches: PropertyMatch[];
  /** Faux : rien ne dit quelle propriété correspond. Vrai sans `matches` : on sait laquelle, mais aucun élément n'en a. */
  known: boolean;
  /** Les noms cherchés, pour le dire à l'utilisateur. */
  names: string[];
  compare: CompareMode;
}

interface TableEntry {
  ifc: string[];
  compare?: string;
  revit: { name: string; values?: Record<string, PropValue> }[];
}

const ENTRIES: readonly TableEntry[] = table.entries as TableEntry[];
/** Une classe IFC que le lecteur Revit déduit de la catégorie : ce n'est pas une valeur du fichier. */
export const DEDUCED_CLASS: Readonly<{ property: string; prefix: string }> = table.deducedClass;

const lastSegment = (path: string): string => {
  const at = path.lastIndexOf(PATH_SEP);
  return at < 0 ? path : path.slice(at + PATH_SEP.length);
};
const UNIT_SUFFIX = /\s*\((type|mm|cm|dm|m|km|mm²|cm²|m²|mm2|cm2|m2|mm³|cm³|m³|mm3|cm3|m3|l|°|rad)\)$/i;

/** L'unité écrite à la fin d'un nom de propriété : « Hauteur (m) (type) » → « m ». */
export function unitOf(path: string): string | undefined {
  const name = path.replace(/\s*\(type\)$/i, '');
  const unit = UNIT_SUFFIX.exec(name)?.[1];
  return unit && unit.toLowerCase() !== 'type' ? unit.toLowerCase() : undefined;
}

const TYPE_SUFFIX = /\(type\)$/i;

/** Un nom comparable : sans groupe, sans « (type) » ni unité, sans accents, casse, espaces ni tirets. */
function nameKey(path: string): string {
  let name = lastSegment(path);
  while (UNIT_SUFFIX.test(name)) name = name.replace(UNIT_SUFFIX, '');
  return fold(name).replace(/[\s_\-.’']/g, '');
}

/** Un chemin comparable : casse, accents, espaces et apostrophes ignorés, le groupe gardé. */
const pathKey = (path: string): string => path.split(PATH_SEP).map((part) => fold(part).replace(/[’`´]/g, "'").replace(/\s+/g, ' ')).join(PATH_SEP);

const patterns = new Map<string, RegExp>();
/** « Pset_*Common / FireRating » : l'étoile vaut pour toute suite de caractères. */
function matchesPattern(pattern: string, path: string): boolean {
  let expression = patterns.get(pattern);
  if (!expression) patterns.set(pattern, (expression = new RegExp(`^${pathKey(pattern).split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)));
  return expression.test(pathKey(path));
}

/** Les propriétés d'un élément passent avant celles de son type. */
const instancesFirst = (paths: string[]): string[] => [...paths.filter((path) => !TYPE_SUFFIX.test(path)), ...paths.filter((path) => TYPE_SUFFIX.test(path))];

/** Tout ce qui peut correspondre à la propriété requise, parmi celles d'un côté. */
export function resolveProperty(required: string, side: 'revit' | 'ifc', available: readonly string[], custom: readonly NamePair[]): Resolution {
  const matches: PropertyMatch[] = [];
  const names: string[] = [];
  const add = (path: string, exact: boolean, translate?: PropertyMatch['translate']) => {
    if (!matches.some((match) => match.path === path)) matches.push({ path, exact, ...(translate ? { translate } : {}) });
  };
  const key = pathKey(required), name = nameKey(required);
  const byName = (wanted: string): string[] => instancesFirst(available.filter((path) => nameKey(path) === wanted));
  const byPath = (wanted: string): string[] => available.filter((path) => pathKey(path) === wanted);
  const forward = ENTRIES.find((entry) => entry.ifc.some((pattern) => matchesPattern(pattern, required)));
  const compare = (forward?.compare ?? 'value') as CompareMode;
  let known = false;

  if (side === 'revit') {
    for (const pair of custom) {
      if (pathKey(pair.required) !== key) continue;
      known = true;
      names.push(pair.source);
      const exact = byPath(pathKey(pair.source));
      for (const path of exact.length > 0 ? exact : byName(nameKey(pair.source))) add(path, true);
    }
    // Un choix de l'utilisateur remplace la table : il a dit où lire la valeur.
    if (known) return { matches, known, names, compare: compare === 'presence' ? 'value' : compare };
    for (const path of byPath(key)) add(path, true);
    for (const { name: revit, values } of forward?.revit ?? []) {
      known = true;
      names.push(revit === '#nom' ? 'Nom' : revit);
      const translations = values && new Map(Object.entries(values).map(([from, to]) => [fold(from), to]));
      const paths = revit.startsWith('#') ? available.filter((path) => path === revit) : byName(nameKey(revit));
      for (const path of paths) add(path, true, translations && ((value) => translations.get(fold(value))));
    }
    // Le même nom rangé ailleurs : un paramètre partagé « FireRating ». Pas pour un nom seul que la table connaît : le « Repère » d'un
    // IFC est l'identifiant de l'élément, pas le « Repère » de Revit.
    for (const path of byName(name)) if (!forward || (path.includes(PATH_SEP) && required.includes(PATH_SEP))) add(path, true);
    return { matches, known: known || matches.length > 0, names: names.length > 0 ? names : [lastSegment(required)], compare };
  }

  // Côté IFC. Un nom de Revit (« Résistance au feu ») mène aux propriétés IFC que la table ou l'utilisateur lui donnent ; un chemin
  // complet (« Pset_SlabCommon / FireRating ») n'est satisfait que par lui-même : les autres sont signalés comme trouvés ailleurs.
  const qualified = required.includes(PATH_SEP);
  for (const path of byPath(key)) add(path, true);
  for (const pair of custom) {
    if (pathKey(pair.source) !== key && nameKey(pair.source) !== name) continue;
    for (const path of byPath(pathKey(pair.required))) add(path, !qualified || pathKey(pair.source) === key);
  }
  if (!qualified) for (const path of byName(name)) add(path, true);
  const related = forward ? [forward] : ENTRIES.filter((entry) => entry.revit.some((revit) => nameKey(revit.name) === name));
  for (const entry of related) {
    if (!forward || !qualified) for (const pattern of entry.ifc) for (const path of available) if (pattern.includes(PATH_SEP) && matchesPattern(pattern, path)) add(path, !qualified);
    if (forward && qualified) for (const revit of entry.revit) for (const path of byName(nameKey(revit.name))) add(path, false);
  }
  if (qualified) for (const path of byName(name)) add(path, false);
  return { matches, known: true, names: [required], compare };
}

/** Les chemins IFC que la table connaît pour une classe (« Wall » : « Pset_WallCommon / FireRating »…). */
export const usualPaths = (className: string): string[] => ENTRIES.flatMap(({ ifc }) => ifc).filter((path) => path.includes(PATH_SEP) && !lastSegment(path).includes('*')).map((path) => path.replaceAll('*', className));

/** La propriété qui correspond le mieux, ou null. */
export function matchProperty(required: string, side: 'revit' | 'ifc', available: readonly string[], custom: readonly NamePair[]): string | null {
  return resolveProperty(required, side, available, custom).matches[0]?.path ?? null;
}

// --- Valeurs ---------------------------------------------------------------------------------------------------------------------

/**
 * Une valeur à comparer : `si` si elle est déjà ramenée au système international, `unit` si le nom de sa propriété dit son unité,
 * `items` si la propriété a plusieurs valeurs.
 */
export interface Comparable {
  value: PropValue;
  kind?: string;
  si?: number;
  unit?: string;
  items?: readonly Comparable[];
  /** La valeur est là mais ne peut pas être comparée : pourquoi. */
  opaque?: string;
  /** Le type écrit dans l'IFC (« IFCLABEL ») ; `types` : ceux des bornes d'une plage ou des colonnes d'un tableau, `either` s'il suffit que l'un d'eux convienne. */
  type?: string;
  types?: readonly (string | undefined)[];
  either?: true;
}

const TRUE_WORDS = new Set(['oui', 'vrai', 'true', 'yes', '.t.', 't']);
const FALSE_WORDS = new Set(['non', 'faux', 'false', 'no', '.f.', 'f']);

function truth(value: PropValue): boolean | undefined {
  if (typeof value === 'boolean') return value;
  const word = fold(value);
  return TRUE_WORDS.has(word) ? true : FALSE_WORDS.has(word) ? false : undefined;
}

const UNITS: Readonly<Record<string, [kind: string, scale: number]>> = {
  mm: ['length', 1e-3], cm: ['length', 1e-2], dm: ['length', 0.1], m: ['length', 1], km: ['length', 1e3],
  'mm²': ['area', 1e-6], 'cm²': ['area', 1e-4], 'm²': ['area', 1], 'mm³': ['volume', 1e-9], 'cm³': ['volume', 1e-6], 'm³': ['volume', 1], l: ['volume', 1e-3],
  '°': ['angle', Math.PI / 180], rad: ['angle', 1],
};
const unitEntry = (unit: string | undefined): [string, number] | undefined => (unit ? UNITS[unit.toLowerCase().replace(/2$/, '²').replace(/3$/, '³')] : undefined);

interface Measure {
  number: number;
  kind?: string;
  si?: number;
}

/** Un nombre, seul ou suivi de son unité (« 1 234,5 », « 200 mm »), ou rien si c'est un texte. */
export function measure({ value, kind, si, unit }: Comparable): Measure | undefined {
  if (typeof value === 'boolean' || value === null) return undefined;
  let number: number, own = unitEntry(unit);
  if (typeof value === 'number') number = value;
  else {
    const match = /^([+-]?\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?(?:e[+-]?\d+)?)\s*(\S+)?$/i.exec(value.trim());
    if (!match) return undefined;
    number = Number(match[1].replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'));
    if (!Number.isFinite(number)) return undefined;
    if (match[2]) {
      own = unitEntry(match[2]);
      if (!own) return undefined;
    }
  }
  if (si !== undefined) return { number, kind, si };
  return own ? { number, kind: own[0], si: number * own[1] } : { number, kind };
}

/** À un dix-millième près : les deux logiciels n'arrondissent pas au même endroit. */
const close = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(1e-4 * Math.max(Math.abs(a), Math.abs(b)), 1e-9);

/** Vrai si seul un changement d'unité courant (mm, cm, m et leurs carrés et cubes) sépare les deux nombres. */
const powerApart = (a: number, b: number): boolean => a !== 0 && b !== 0 && [1e2, 1e3, 1e4, 1e6, 1e9].some((ratio) => close(a * ratio, b) || close(b * ratio, a));

/** Un texte comparable : sans accents ni casse, « REI 120 », « REI-120 » et « rei120 » se valant ; deux nombres restent séparés. */
function textKey(value: PropValue): string {
  return fold(value)
    .replace(/[’‘`´]/g, "'").replace(/[“”«»]/g, '"').replace(/["]\s*|\s*["]/g, '"')
    .replace(/[\s\u00a0\u202f_\-–—]+/g, ' ')
    .replace(/(?<=\p{L}) (?=\d)|(?<=\d) (?=\p{L})/gu, '').trim();
}

/** Deux textes sont-ils le même, écrit autrement ? */
export const sameText = (a: PropValue, b: PropValue): boolean => textKey(a) === textKey(b);

/** `unit` : les nombres ne diffèrent que d'une puissance de dix et l'unité de l'un n'est pas connue ; rien n'est prouvé. */
export type Verdict = 'same' | 'different' | 'unit';

/** Deux valeurs présentes sont-elles la même ? */
export function sameValue(a: Comparable, b: Comparable): Verdict {
  if (typeof a.value === 'boolean' || typeof b.value === 'boolean') {
    const binary = (value: PropValue) => (value === 1 || value === '1' ? true : value === 0 || value === '0' ? false : truth(value ?? ''));
    return binary(a.value) === binary(b.value) ? 'same' : 'different';
  }
  const x = measure(a), y = measure(b);
  if (x && y) {
    if (x.si !== undefined && y.si !== undefined && x.kind === y.kind) return close(x.si, y.si) || (x.kind === 'length' && Math.abs(x.si - y.si) <= 1e-4) ? 'same' : 'different';
    // Une seule unité connue : le nombre nu vaut dans l'unité du fichier ou dans celle du système international.
    if ([x.number, x.si].some((m) => m !== undefined && [y.number, y.si].some((n) => n !== undefined && close(m, n)))) return 'same';
    return powerApart(x.si ?? x.number, y.si ?? y.number) ? 'unit' : 'different';
  }
  const p = truth(a.value ?? ''), q = truth(b.value ?? '');
  if (p !== undefined && q !== undefined) return p === q ? 'same' : 'different';
  return textKey(a.value) === textKey(b.value) ? 'same' : 'different';
}

/** `sameValue` selon ce que la propriété demande. `source` : la valeur de la maquette, déjà traduite. */
export function compareWith(mode: CompareMode, source: Comparable, exported: Comparable): Verdict {
  if (mode === 'presence') return 'same';
  if (mode === 'type') {
    const written = textKey(exported.value).replace(/ ?: ?/g, ':'), wanted = textKey(source.value).replace(/ ?: ?/g, ':');
    return written === wanted || written.endsWith(`:${wanted}`) || wanted.endsWith(`:${written}`) ? 'same' : 'different';
  }
  if (mode === 'overlap') {
    const items = ({ value }: Comparable) => new Set(String(value).split(/[,;]/).map(textKey).filter(Boolean));
    const wanted = items(source);
    return [...items(exported)].some((item) => wanted.has(item)) ? 'same' : 'different';
  }
  return sameValue(source, exported);
}

// --- Correspondances enregistrées ------------------------------------------------------------------------------------------------

function pairList(values: readonly unknown[]): NamePair[] {
  return values.flatMap((value) => (isRecord(value) && typeof value.required === 'string' && value.required && typeof value.source === 'string' && value.source ? [{ required: value.required, source: value.source }] : []));
}

/** Les correspondances d'un fichier enregistré par le viewer. */
export function parsePairs(text: string): NamePair[] {
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw) || !Array.isArray(raw.pairs)) throw new Error('Ce fichier ne contient pas de correspondances.');
  return pairList(raw.pairs);
}

export const pairsToJson = (pairs: readonly NamePair[]): string => JSON.stringify({ version: 1, pairs }, null, 2);

/** Une correspondance par propriété requise : la dernière choisie remplace la précédente. */
export function mergePairs(pairs: readonly NamePair[], added: readonly NamePair[]): NamePair[] {
  const out = new Map(pairs.map((pair) => [pathKey(pair.required), pair]));
  for (const pair of added) out.set(pathKey(pair.required), pair);
  return [...out.values()];
}

/** Le texte d'un fichier écrit par Revit ou par le Bloc-notes : UTF-16, UTF-8 ou Windows-1252. */
function decodeBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * Les correspondances des fichiers que Revit utilise à l'export IFC, en texte séparé par des tabulations : le fichier de jeux de
 * propriétés personnalisés (`PropertySet:` puis une propriété par ligne, avec le paramètre Revit s'il porte un autre nom), et la
 * table à trois colonnes « jeu, propriété IFC, paramètre Revit ».
 */
export function parseMappingFile(bytes: Uint8Array): NamePair[] {
  const pairs: NamePair[] = [];
  let set: string | null = null;
  for (const line of decodeBytes(bytes).replace(/^\ufeff/, '').split(/\r\n?|\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const cells = line.split('\t').map((cell) => cell.trim());
    if (/^PropertySet:/i.test(cells[0])) {
      set = cells[0].slice('PropertySet:'.length).trim() || cells[1] || null;
      continue;
    }
    if (cells[0] === '') {
      const [property, , parameter] = cells.slice(1);
      if (set && property) pairs.push({ required: set + PATH_SEP + property, source: parameter || property });
    } else if (cells.length >= 3 && cells[1] && cells[2]) pairs.push({ required: cells[0] + PATH_SEP + cells[1], source: cells[2] });
  }
  if (pairs.length === 0) throw new Error('Aucune correspondance dans ce fichier : il doit contenir des lignes « PropertySet: » (jeux de propriétés personnalisés de l’export IFC de Revit).');
  return pairs;
}
