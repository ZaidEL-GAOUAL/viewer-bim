// Contrôle avant livraison : pour chaque valeur demandée et chaque élément concerné, la maquette et l'IFC qui en sort sont comparés
// pour dire si la valeur manque dès la maquette ou si elle s'est perdue à l'export. Pur : aucune lecture de fichier, aucun DOM.
//
// Trois règles d'honnêteté, tenues partout ici :
// - ce qui n'a pas pu être lu ou rapproché est « non vérifié », jamais une erreur ;
// - on dit ce qui est constaté (« renseigné dans Revit, absent de l'IFC »), pas une cause que rien ne prouve ;
// - un couple (élément, exigence) n'est compté qu'une fois, même si plusieurs règles le demandent.

import { isValueType, typeText } from '../ifc/dataTypes.ts';
import { SI_SYMBOLS } from '../ifc/measures.ts';
import { isMissing, matchesCondition } from './conditions.ts';
import { ELEMENT_ID, ELEMENT_NAME } from './elementFields.ts';
import type { Level } from './levels.ts';
import { PATH_SEP, formatValue, ownValue, type FlatProps, type PropValue } from './metadata.ts';
import { DEDUCED_CLASS, compareWith, resolveProperty, sameValue, unitOf, usualPaths, type Comparable, type NamePair, type Resolution } from './propertyNames.ts';
import { PATTERN_SLICE, judgeFacet, listedProperties, namedProperties, occursText, requiredText, type NameRule, type Named, type Requirement, type RequirementCondition, type RequirementRule } from './requirements.ts';
import { decimal, fold, integer, oneDecimal, plural } from './text.ts';
import { isOpen, testType, testValue, type ValueVerdict } from './valueRule.ts';
import { patternWork } from './xsdPattern.ts';

/**
 * `missing-source` : absente ou vide dans la maquette ; `lost` : renseignée dans la maquette, absente de l'IFC ; `different` : les
 * deux valeurs ne disent pas la même chose ; `wrong` : ce n'est pas la valeur demandée ; `not-exported` : l'élément n'est pas dans
 * l'IFC ; `missing` : absente de l'IFC, sans maquette pour dire d'où cela vient ; `wrong-type` : la valeur est dans l'IFC et rien ne
 * dit qu'elle soit fausse, mais elle n'y a pas le type de donnée demandé, qui se règle à l'export ; `forbidden` : une propriété ou
 * un élément que la règle interdit ; `unknown` : non vérifiée, avec la raison.
 */
export type DeliveryStatus = 'ok' | 'missing-source' | 'lost' | 'different' | 'wrong' | 'wrong-type' | 'forbidden' | 'not-exported' | 'missing' | 'unknown';

/**
 * Pourquoi une valeur n'est pas vérifiée. `rule` : la règle ou la valeur ne peut pas être évaluée ; `composed` : Revit et l'IFC ne
 * composent pas cette valeur de la même façon ; `type` : l'IFC ne donne pas le type de la valeur, ou la règle en demande un
 * inconnu ; `applies` : rien ne dit si la règle concerne l'élément.
 */
export type UnknownReason = 'no-match' | 'no-match-present' | 'duplicate' | 'unit' | 'untranslated' | 'rule' | 'composed' | 'type' | 'applies';

export interface DeliveryFinding {
  status: Exclude<DeliveryStatus, 'ok'>;
  reason?: UnknownReason;
  rule: number;
  /** Rang de l'exigence dans la règle ; -1 : la règle interdit l'élément lui-même. */
  requirement: number;
  /** Rang de l'élément dans la maquette et dans l'IFC ; -1 s'il n'y est pas. */
  source: number;
  export: number;
}

export interface FindingDetail {
  property: string;
  /** Ce qui est demandé : « renseignée », ou la valeur. */
  required: string;
  sourceValue: string;
  /** La propriété de la maquette où la valeur a été lue ou cherchée. */
  sourceName: string;
  exportValue: string;
  note: string;
}

/** Une vérification de tout le fichier : une information, jamais comptée comme une valeur manquante. */
export interface GeneralCheck {
  id: 'rule-count' | 'rule-type' | 'only-source' | 'only-export' | 'duplicates' | 'proxies' | 'class' | 'without-level' | 'level-of' | 'levels' | 'position' | 'classification';
  title: string;
  /** `attention` : à regarder avant l'envoi ; `info` : à savoir ; `ok` : rien à signaler. */
  level: 'attention' | 'info' | 'ok';
  text: string;
  /** Éléments concernés, de la maquette et de l'IFC. */
  source: number[];
  export: number[];
  lines: string[];
}

interface Position {
  latitude: number;
  longitude: number;
  trueNorth: readonly [number, number];
  northGiven?: boolean;
}

/** Un des deux fichiers comparés : ses éléments et de quoi lire leurs propriétés. */
export interface DeliverySide {
  name: string;
  keys: readonly string[];
  label(index: number): string;
  paths: readonly string[];
  value(index: number, path: string): Comparable | undefined;
  /** Un élément à ne pas contrôler : une pièce issue d'un découpage dans le viewer. */
  ignored?(index: number): boolean;
  levels: readonly Level[];
  georeference: Position | null;
}

export interface ExportSide extends DeliverySide {
  schema: string;
  truncated: boolean;
  duplicates: readonly { key: string; objects: readonly string[] }[];
  classifications: readonly string[];
  counts: { elements: number; spaces: number; withoutLevel: number; classified: number };
}

export interface DeliveryResult {
  /** Tout sauf ce qui est conforme. */
  findings: DeliveryFinding[];
  counts: Record<DeliveryStatus, number>;
  /** Par règle : les éléments concernés et ses comptes ; `idle` : elle ne concerne personne, et rien ne laisse penser le contraire ;
   * `notApplied` : pourquoi elle n'a pas été appliquée (« prévue pour IFC4, ce fichier est en IFC2X3 »). */
  rules: { name: string; elements: number; idle: boolean; counts: Record<DeliveryStatus, number>; notApplied?: string }[];
  /** Éléments présents des deux côtés. */
  matched: number;
  onlySource: number[];
  onlyExport: number[];
  general: GeneralCheck[];
  /** Ce que ce contrôle n'a pas pu comparer, à dire avec le résultat. */
  notes: string[];
  /** Les propriétés demandées dont rien ne dit l'équivalent dans la maquette, et ce que l'IFC en a. */
  unknownNames: { property: string; present: number; absent: number }[];
  detail(finding: DeliveryFinding): FindingDetail;
  keyOf(finding: DeliveryFinding): string;
  labelOf(finding: DeliveryFinding): string;
  /** De quoi retrouver l'élément dans Revit et dans l'IFC : son numéro Revit (le repère de l'IFC, à défaut), sa classe, son niveau. */
  placeOf(finding: DeliveryFinding): { mark: string; className: string; level: string };
}

export interface DeliveryInput {
  source: DeliverySide | null;
  export: ExportSide | null;
  rules: readonly RequirementRule[];
  pairs: readonly NamePair[];
}

const CLASS = 'Classe IFC', LEVEL = 'Niveau', TAG = 'Repère', REVIT_ID = 'Identifiant Revit', PROXY = 'IfcBuildingElementProxy', SPACE = 'IfcSpace';
const STATUSES: readonly DeliveryStatus[] = ['ok', 'missing-source', 'lost', 'different', 'wrong', 'wrong-type', 'forbidden', 'not-exported', 'missing', 'unknown'];
const noCounts = (): Record<DeliveryStatus, number> => Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<DeliveryStatus, number>;

/** Un mur « standard » reste un mur : IfcWallStandardCase → IfcWall. */
const baseClass = (name: string): string => name.replace(/(?:StandardCase|ElementedCase)$/i, '');

// --- Les deux côtés --------------------------------------------------------------------------------------------------------------

/** La maquette ouverte dans le viewer. */
export function storeSide(options: { name: string; keys: readonly string[]; label(index: number): string; props(index: number): FlatProps | undefined; paths?: readonly string[]; ignored?(index: number): boolean; levels: readonly Level[]; georeference: Position | null }): DeliverySide {
  const { name, keys, label, props, ignored, levels, georeference } = options;
  let paths = options.paths;
  if (!paths) {
    const found = new Set<string>();
    for (let i = 0; i < keys.length; i++) for (const path in props(i)) found.add(path);
    paths = [...found];
  }
  const units = new Map(paths.map((path) => [path, unitOf(path)]));
  return {
    name, keys, label, levels, georeference, paths: [...paths, ELEMENT_NAME], ...(ignored ? { ignored } : {}),
    value: (index, path) => {
      if (path === ELEMENT_NAME) return { value: label(index) };
      const value = ownValue(props(index), path);
      return value === undefined ? undefined : { value, unit: units.get(path) };
    },
  };
}

interface Column { path: string; codes: ArrayLike<number>; values: readonly Comparable[] }

/** L'IFC lu, avec les colonnes demandées à `neededPaths`. */
export function exportSide(data: { name: string; schema: string; truncated: boolean; keys: readonly string[]; labels: readonly string[]; paths: readonly string[]; levels: readonly Level[]; georeference: Position | null; duplicates: ExportSide['duplicates']; classifications: readonly string[]; counts: ExportSide['counts'] }, columns: readonly Column[]): ExportSide {
  const byPath = new Map(columns.map((column) => [column.path, column]));
  const known = new Set(data.paths);
  return {
    ...data,
    label: (index) => data.labels[index],
    value: (index, path) => {
      const column = byPath.get(path);
      if (!column) {
        // Une colonne oubliée ferait passer une valeur présente pour manquante : mieux vaut s'arrêter.
        if (known.has(path)) throw new Error(`Propriété « ${path} » non chargée.`);
        return undefined;
      }
      const code = column.codes[index];
      return code === 0 ? undefined : column.values[code - 1];
    },
  };
}

const samePath = (a: string, b: string): boolean => a.split(PATH_SEP).map(fold).join(PATH_SEP) === b.split(PATH_SEP).map(fold).join(PATH_SEP);
/** Où lire la propriété d'une condition (« pour quels éléments ») : le même chemin, casse et accents ignorés. */
const conditionPath = (property: string, paths: readonly string[]): string | undefined => (paths.includes(property) ? property : paths.find((path) => samePath(path, property)));

interface Names { source: Resolution | null; export: Resolution | null }

/** Une propriété Revit écrite telle quelle dans la liste (« Données d'identification / Résistance au feu ») mène à son équivalent IFC. */
function exportNames(property: string, source: DeliverySide | null, paths: readonly string[], pairs: readonly NamePair[]): Resolution {
  const direct = resolveProperty(property, 'ifc', paths, pairs);
  if (direct.matches.some((match) => match.exact) || !property.includes(PATH_SEP) || !source?.paths.some((path) => samePath(path, property))) return direct;
  return resolveProperty(property.slice(property.lastIndexOf(PATH_SEP) + PATH_SEP.length), 'ifc', paths, pairs);
}

// Une propriété de l'IFC peut être une plage, un tableau ou un ensemble : le lecteur la range sous « propriété / UpperBoundValue »…
const COMPOSITE = / \/ (?:UpperBoundValue|LowerBoundValue|SetPointValue|DefiningValues|DefinedValues|properties \/ .*)$/;
const OPAQUE: Comparable = { value: '(plage, tableau ou ensemble de valeurs)', opaque: 'l’IFC donne cette valeur par une plage, un tableau ou un ensemble : sa présence est constatée, elle n’est pas comparée' };
/** Une plage, un tableau ou un ensemble de propriétés, avec ce que l'IFC dit de son type : celui de chaque borne, de chaque colonne. */
function opaque(parts: readonly { path: string; value: Comparable }[]): Comparable {
  if (parts.some(({ path }) => path.includes(`${PATH_SEP}properties${PATH_SEP}`))) return OPAQUE;
  return { ...OPAQUE, types: parts.map(({ value }) => value.type), ...(parts.some(({ path }) => /Defin(?:ing|ed)Values$/.test(path)) ? { either: true as const } : {}) };
}
interface FilePaths {
  /** Les propriétés telles que l'IFC les nomme : une plage y est une seule propriété. */
  names: string[];
  /** Ce que le lecteur range sous une propriété composée. */
  parts: Map<string, string[]>;
  /** Les propriétés désignées par une restriction ; null : le motif est trop long à évaluer sur tous les noms. */
  designated: Map<NameRule, Named | null>;
}
const filePaths = new WeakMap<readonly string[], FilePaths>();
function pathsOf(paths: readonly string[]): FilePaths {
  let known = filePaths.get(paths);
  if (!known) {
    const parts = new Map<string, string[]>(), names: string[] = [];
    for (const path of paths) {
      const base = path.replace(COMPOSITE, '');
      if (base === path) names.push(path);
      else if (parts.has(base)) parts.get(base)!.push(path);
      else parts.set(base, [path]);
    }
    filePaths.set(paths, (known = { names: [...new Set([...names, ...parts.keys()])], parts, designated: new Map() }));
  }
  return known;
}
function designatedBy(names: NameRule, paths: readonly string[]): Named | null {
  const { names: available, designated } = pathsOf(paths);
  let found = designated.get(names);
  if (found === undefined) designated.set(names, (found = namedProperties(names, available)));
  return found;
}

/** Les propriétés de l'IFC que le contrôle lira : elles seules sont à charger. */
export function neededPaths(rules: readonly RequirementRule[], pairs: readonly NamePair[], source: DeliverySide | null, paths: readonly string[]): string[] {
  const needed = new Set([CLASS, LEVEL, TAG].filter((path) => paths.includes(path)));
  const { parts } = pathsOf(paths), known = new Set(paths);
  const start = patternWork.steps;
  const add = (path: string | undefined) => {
    if (path === undefined) return;
    if (known.has(path)) needed.add(path);
    for (const part of parts.get(path) ?? []) needed.add(part);
  };
  const addNamed = (names: NameRule) => {
    // Un IDS hostile peut répéter un motif coûteux : la part de travail de tous les motifs de nom est bornée.
    if (patternWork.steps - start > 4e7) pathsOf(paths).designated.set(names, null);
    const found = designatedBy(names, paths);
    found?.paths.forEach(add);
    // « Pset_WallCommon / », sans nom : l'élément porte-t-il ce jeu ?
    for (const set of found?.sets ?? []) needed.add(set + PATH_SEP);
  };
  for (const { applies, requirements } of rules) {
    for (const { property, names } of applies) {
      if (names) addNamed(names);
      else add(conditionPath(property, pathsOf(paths).names));
    }
    for (const { property, names } of requirements) {
      if (names) addNamed(names);
      else {
        add(conditionPath(property, pathsOf(paths).names));
        for (const match of exportNames(property, source, paths, pairs).matches) needed.add(match.path);
      }
    }
  }
  return [...needed];
}

// --- Contrôle --------------------------------------------------------------------------------------------------------------------

interface Found { path: string; value: Comparable; translated: Comparable | null }
interface Couple { source: number; export: number }
/** Le verdict sur une exigence. `property` : la propriété qui en décide, quand le nom demandé en désigne plusieurs. */
interface Judgement { status: DeliveryStatus; reason?: UnknownReason; why?: string; property?: string }
/** `typed` : la règle ne concerne pas l'élément à cause du seul type de sa valeur, celui qui est écrit. */
interface Concern { met: 'yes' | 'no' | 'unknown'; why?: string; typed?: string }

const FORBIDDEN: Judgement = { status: 'forbidden' };
/** Une propriété interdite sous un type : la documentation d'IDS n'admet pas cette demande, et ne dit donc rien de la même valeur sous un autre type. */
function typedBan(dataType: string, written: Comparable): Judgement {
  const { verdict, why } = testType(dataType, written);
  if (verdict === 'same') return FORBIDDEN;
  return { status: 'unknown', reason: 'type', why: verdict === 'unknown' ? why : `la règle interdit cette valeur sous le type ${typeText(dataType)}, et l’IFC l’écrit sous un autre : l’IDS ne dit pas si elle est permise` };
}
const TOO_LONG = 'le motif donné pour le nom est trop long à évaluer sur toutes les propriétés de l’IFC';
const NO_UNIT = 'l’unité de la valeur n’est pas écrite : elle ne peut pas être comparée à celle demandée';
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function checkDelivery(input: DeliveryInput): DeliveryResult {
  const job = checkDeliveryJob(input);
  for (;;) {
    const next = job.next();
    if (next.done) return next.value;
  }
}

/** `checkDelivery` par tranches (voir `runSliced`) : une pause, avec l'avancement de 0 à 1, toutes les `budget` vérifications. */
export function* checkDeliveryJob({ source, export: exported, rules, pairs }: DeliveryInput, budget = 20_000): Generator<number, DeliveryResult, unknown> {
  const names = new Map<string, Names>();
  /** `asked` : l'exigence dont le nom est donné par une restriction, quand `property` est une des propriétés qu'elle désigne. */
  const namesOf = (property: string, asked?: string): Names => {
    const key = asked === undefined ? property : `${property}\u0000${asked}`;
    let known = names.get(key);
    if (!known) {
      // Une correspondance choisie pour l'exigence vaut pour toutes les propriétés qu'elle désigne.
      const chosen = asked !== undefined && pairs.some(({ required }) => samePath(required, asked)) ? asked : property;
      const direct = exported && (asked === undefined ? exportNames(property, source, exported.paths, pairs) : resolveProperty(property, 'ifc', exported.paths, pairs));
      names.set(key, (known = { source: source && resolveProperty(chosen, 'revit', source.paths, pairs), export: direct && asked !== undefined ? { ...direct, matches: exported!.paths.includes(property) ? [{ path: property, exact: true }] : [] } : direct }));
    }
    return known;
  };
  /** Les morceaux d'une plage, d'un tableau ou d'un ensemble de l'IFC, s'il en a pour cette propriété. */
  const parts = new Map<string, readonly string[]>();
  const partsOf = (property: string): readonly string[] => {
    let known = parts.get(property);
    if (!known) {
      const { names: all, parts: found } = pathsOf(exported!.paths), path = found.size > 0 ? conditionPath(property, all) : undefined;
      parts.set(property, (known = path === undefined ? [] : found.get(path) ?? []));
    }
    return known;
  };
  const opaqueAt = (index: number, property: string): Comparable | undefined => {
    const found = partsOf(property).flatMap((path) => {
      const value = exported!.value(index, path);
      return value && !isMissing(value.value) ? [{ path, value }] : [];
    });
    return found.length > 0 ? opaque(found) : undefined;
  };
  /** La première valeur renseignée. Côté IFC, seulement sous le nom demandé ; `elsewhere` : sous un nom de même sens. */
  const read = (side: DeliverySide, index: number, resolution: Resolution, exact = true): Found | null => {
    for (const { path, exact: right, translate } of resolution.matches) {
      if (right !== exact) continue;
      const value = side.value(index, path);
      if (!value || isMissing(value.value)) continue;
      if (!translate) return { path, value, translated: value };
      const translated = translate(value.value);
      return { path, value, translated: translated === undefined ? null : { value: translated } };
    }
    return null;
  };
  const readExport = (index: number, property: string, resolution: Resolution): Found | null => {
    const found = read(exported!, index, resolution), whole = found ? undefined : opaqueAt(index, property);
    return whole ? { path: property, value: whole, translated: whole } : found;
  };
  const classOf = (side: DeliverySide, index: number): string => String(side.value(index, CLASS)?.value ?? '');

  // Rapprochement par identifiant.
  const inExport = new Map<string, number>(), doubled = new Set<string>();
  exported?.keys.forEach((key, i) => {
    if (!key) return;
    if (inExport.has(key)) doubled.add(key);
    else inExport.set(key, i);
  });
  // Un identifiant porté aussi par un objet qui n'est pas un élément (une ouverture, un type) ne gêne pas le rapprochement.
  const couples: Couple[] = [];
  const onlySource: number[] = [], onlyExport: number[] = [];
  const paired = new Set<string>();
  let matched = 0;
  source?.keys.forEach((key, i) => {
    if (source.ignored?.(i)) return;
    const other = inExport.get(key) ?? -1;
    if (other >= 0) {
      matched++;
      paired.add(key);
    } else if (exported) onlySource.push(i);
    couples.push({ source: i, export: other });
  });
  exported?.keys.forEach((key, i) => {
    if (paired.has(key)) return;
    couples.push({ source: -1, export: i });
    if (source) onlyExport.push(i);
  });

  const findings: DeliveryFinding[] = [];
  const counts = noCounts();
  const unknownNames = new Map<string, { property: string; present: number; absent: number }>();

  // --- La règle concerne-t-elle l'élément ? ---

  /** Un mur « standard » répond aussi à la classe IfcWall. */
  const withBase = (value: Comparable): Comparable => {
    const name = String(value.value), base = baseClass(name);
    return base === name ? value : { value: name, items: [{ value: name }, { value: base }] };
  };
  /** Une propriété de l'IFC, comme `judgeFacet` la lit. */
  const reader = (index: number) => (path: string): Comparable | undefined => {
    const value = exported!.value(index, path);
    if (value && !isMissing(value.value)) return path === CLASS ? withBase(value) : value;
    return opaqueAt(index, path) ?? value;
  };
  const hasSet = (index: number) => (set: string): boolean => exported!.value(index, set + PATH_SEP) !== undefined;

  /** La propriété d'une condition se lit dans l'IFC si l'élément y est et qu'il la porte, sinon dans la maquette. */
  const conditionPaths = new Map<string, { source?: string; export?: string }>();
  const pathsFor = (property: string): { source?: string; export?: string } => {
    let paths = conditionPaths.get(property);
    if (!paths) conditionPaths.set(property, (paths = { source: source ? conditionPath(property, source.paths) : undefined, export: exported ? conditionPath(property, pathsOf(exported.paths).names) : undefined }));
    return paths;
  };
  const applies = (condition: RequirementCondition, couple: Couple): Concern => {
    const { property, expected, names: named } = condition;
    const [side, index] = couple.export >= 0 ? [exported!, couple.export] : [source!, couple.source];
    if (expected || named) {
      const any = condition.any || property === CLASS ? { any: true as const } : {};
      if (couple.export >= 0) {
        const found = named ? designatedBy(named, exported!.paths) : { paths: [pathsFor(property).export ?? property], sets: [] };
        if (!found) return { met: 'unknown', why: TOO_LONG };
        const verdict = judgeFacet({ ...condition, ...any }, found, reader(index), hasSet(index));
        return { met: verdict.met, why: verdict.unit ? NO_UNIT : verdict.why, typed: verdict.typed };
      }
      // La classe d'un élément de la maquette tranche, qu'elle soit demandée par une valeur, une liste ou un motif.
      const own = property === CLASS && expected ? classOf(source!, couple.source) : '';
      if (own) {
        const { verdict, why } = testValue(expected!, withBase({ value: own }), true);
        return verdict === 'same' ? { met: 'yes' } : verdict === 'different' ? { met: 'no' } : { met: 'unknown', why };
      }
      // Dans la maquette, une propriété de l'IFC se lit dans le paramètre qui lui correspond.
      const verdict = inSource(condition, couple);
      return verdict.status === 'ok' ? { met: 'yes' } : verdict.status === 'unknown' ? { met: 'unknown', why: whyOf(verdict) } : { met: 'no' };
    }
    if (property === ELEMENT_ID) return { met: matchesCondition(side.keys[index], condition) ? 'yes' : 'no' };
    if (property === ELEMENT_NAME) return { met: matchesCondition(side.label(index), condition) ? 'yes' : 'no' };
    const paths = pathsFor(property);
    let value: PropValue | undefined;
    if (couple.export >= 0 && paths.export) value = exported!.value(couple.export, paths.export)?.value;
    else if (couple.source >= 0 && paths.source) value = source!.value(couple.source, paths.source)?.value;
    return { met: matchesCondition(value, condition) || property === CLASS && typeof value === 'string' && matchesCondition(baseClass(value), condition) ? 'yes' : 'no' };
  };

  // --- La valeur demandée ---

  const isPresence = ({ value, expected }: Requirement | RequirementCondition): boolean => (expected ? isOpen(expected) : value === undefined);
  /** La valeur est-elle celle demandée ? `own` : elle vient de la maquette, où les matériaux sont un seul texte. */
  const meets = ({ property, value: wanted, expected, any }: Requirement | RequirementCondition, found: Comparable, mode: Resolution['compare'], own = false): ValueVerdict => {
    if (expected) {
      let value = property === CLASS ? withBase(found) : found;
      if (own && any && typeof value.value === 'string' && value.value.includes(',')) value = { ...value, items: [value.value, ...value.value.split(',')].map((item) => ({ value: item.trim() })) };
      const verdict = testValue(expected, value, any || property === CLASS);
      return verdict.verdict === 'different' && mode === 'type' && expected.simple ? { verdict: compareWith(mode, { value: expected.oneOf![0] }, found) } : verdict;
    }
    if (wanted === undefined) return { verdict: 'same' };
    if (mode === 'type' || mode === 'overlap') return { verdict: compareWith(mode, { value: wanted }, found) };
    const verdict = sameValue({ value: wanted }, found);
    return { verdict: verdict === 'different' && property === CLASS ? sameValue({ value: wanted }, { value: baseClass(String(found.value)) }) : verdict };
  };
  const doubt = ({ verdict, why }: ValueVerdict): Judgement => (verdict === 'unit' ? { status: 'unknown', reason: 'unit' } : { status: 'unknown', reason: 'rule', why });
  const NO_MATCH: Judgement = { status: 'unknown', reason: 'no-match' };

  /** La maquette seule, pour une propriété. */
  const judgeSource = (requirement: Requirement, property: string, couple: Couple, asked?: string): Judgement => {
    const resolved = namesOf(property, asked).source!, found = read(source!, couple.source, resolved), prohibited = requirement.cardinality === 'prohibited';
    if (!found) return !resolved.known ? NO_MATCH : { status: requirement.cardinality === 'required' ? 'missing-source' : 'ok' };
    if (isPresence(requirement)) return { status: prohibited ? 'forbidden' : 'ok' };
    if (!found.translated) return { status: 'unknown', reason: 'untranslated' };
    const verdict = meets(requirement, found.translated, resolved.compare, true);
    if (verdict.verdict === 'same') return { status: prohibited ? 'forbidden' : 'ok' };
    if (verdict.verdict !== 'different') return doubt(verdict);
    if (prohibited) return { status: 'ok' };
    return requirement.expected && (resolved.compare === 'presence' || resolved.compare === 'type') ? { status: 'unknown', reason: 'composed' } : { status: 'wrong' };
  };

  /** Les propriétés, une à une, que peut désigner un nom donné par une restriction : écrites en toutes lettres, sinon celles de l'IFC et celles que la table connaît pour la classe. */
  const candidates = new Map<NameRule, Map<string, string[]>>();
  const candidatesOf = (named: NameRule, couple: Couple): string[] => {
    const className = baseClass(couple.source >= 0 ? classOf(source!, couple.source) : classOf(exported!, couple.export)).replace(/^Ifc/i, '');
    let byClass = candidates.get(named);
    if (!byClass) candidates.set(named, (byClass = new Map()));
    let known = byClass.get(className);
    if (!known) {
      const listed = listedProperties(named);
      const usual = namedProperties(named, usualPaths(className))?.paths ?? [];
      byClass.set(className, (known = listed.length > 0 ? listed : [...new Set([...usual, ...(exported ? designatedBy(named, exported.paths)?.paths ?? [] : [])])].slice(0, 50)));
    }
    return known;
  };

  /** La première qui n'est pas conforme : une erreur prouvée, sinon un doute. */
  const worst = (verdicts: readonly Judgement[]): Judgement => verdicts.find(({ status }) => status !== 'ok' && status !== 'unknown') ?? verdicts.find(({ status }) => status === 'unknown') ?? { status: 'ok' };
  const each = (paths: readonly string[], judge: (property: string) => Judgement): Judgement[] => paths.map((property) => ({ property, ...judge(property) }));

  /** La maquette seule, pour une exigence ou une condition dont le nom peut en désigner plusieurs. */
  const inSource = (facet: Requirement | RequirementCondition, couple: Couple): Judgement => {
    const requirement: Requirement = 'cardinality' in facet ? facet : { ...facet, cardinality: 'required' };
    const { property, names: named, any, cardinality } = requirement;
    if (!named) return judgeSource(requirement, property, couple);
    const chosen = pairs.some(({ required }) => samePath(required, property));
    const verdicts = chosen ? [judgeSource(requirement, property, couple)] : each(candidatesOf(named, couple), (path) => judgeSource(requirement, path, couple, property));
    if (verdicts.length === 0) return NO_MATCH;
    if (cardinality !== 'required') return worst(verdicts);
    // Une propriété absente de la maquette n'en est pas forcément une que l'élément devrait porter : une autre suffit.
    const present = verdicts.filter(({ status, reason }) => status !== 'missing-source' && reason !== 'no-match');
    if (present.length > 0) return any && present.some(({ status }) => status === 'ok') ? { status: 'ok' } : worst(present);
    return verdicts.find(({ status }) => status === 'unknown') ?? verdicts[0];
  };

  /** Une propriété de l'IFC, et la maquette à côté. */
  const judgeExport = (requirement: Requirement, property: string, couple: Couple, asked?: string): Judgement => {
    const { cardinality } = requirement, resolved = namesOf(property, asked), own = source && couple.source >= 0;
    const mode = resolved.export?.compare ?? resolved.source?.compare ?? 'value';
    const written = readExport(couple.export, property, resolved.export!);
    if (cardinality === 'prohibited') {
      // « Même vide », dit la documentation d'IDS : la propriété ne doit pas exister.
      const banned = written && requirement.dataType !== undefined ? typedBan(requirement.dataType, written.value) : FORBIDDEN;
      if (isPresence(requirement)) return written ? banned : { status: resolved.export!.matches.some(({ path, exact }) => exact && exported!.value(couple.export, path) !== undefined) ? 'forbidden' : 'ok' };
      const verdict = written && meets(requirement, written.value, mode);
      return !verdict || verdict.verdict === 'different' ? { status: 'ok' } : verdict.verdict === 'same' ? banned : doubt(verdict);
    }
    if (!written && cardinality === 'optional') return { status: 'ok' };
    const found = own ? read(source, couple.source, resolved.source!) : null;
    if (!written) {
      if (!own) return { status: 'missing' };
      if (found) return { status: 'lost' };
      return resolved.source!.known ? { status: 'missing-source' } : NO_MATCH;
    }
    // Un type demandé que l'IFC ne connaît pas : rien ne dit alors ce que la valeur devait être.
    const type = requirement.dataType === undefined ? undefined : testType(requirement.dataType, written.value);
    const verdict: ValueVerdict = requirement.dataType !== undefined && !isValueType(requirement.dataType) ? { verdict: 'unknown', why: type!.why } : meets(requirement, written.value, mode);
    // La maquette et l'IFC, d'abord : si la maquette a la bonne valeur, c'est l'IFC qui s'en écarte.
    const compared = found?.translated && !written.value.opaque ? found.translated : null;
    const agreement = compared && (written.value.items && resolved.source!.compare === 'value' && written.value.items.some((item) => sameValue(compared, item) === 'same') ? 'same' : compareWith(resolved.source!.compare, compared, written.value));
    if (verdict.verdict === 'different') return { status: agreement === 'different' && meets(requirement, compared!, mode, true).verdict === 'same' ? 'different' : 'wrong' };
    if (agreement === 'different') return { status: 'different' };
    // Le type est constaté dans l'IFC seul : ni la maquette ni une correspondance inconnue n'y changent rien.
    if (type?.verdict === 'different') return { status: 'wrong-type', ...(verdict.verdict === 'same' ? {} : { why: 'la valeur elle-même n’a pas pu être comparée à celle demandée' }) };
    if (type?.verdict === 'unknown' && (verdict.verdict === 'same' || type.why === verdict.why)) return { status: 'unknown', reason: 'type', why: type.why };
    if (verdict.verdict !== 'same') return doubt(verdict);
    if (agreement === 'unit') return { status: 'unknown', reason: 'unit' };
    if (!own) return { status: 'ok' };
    if (!resolved.source!.known) return { status: 'unknown', reason: 'no-match-present' };
    return found && !found.translated && resolved.source!.compare !== 'presence' ? { status: 'unknown', reason: 'untranslated' } : { status: 'ok' };
  };

  const judge = (requirement: Requirement, couple: Couple): Judgement => {
    const { property, names: named, any, cardinality, unverified } = requirement;
    if (exported && couple.export < 0) return { status: cardinality === 'required' ? 'not-exported' : 'ok' };
    if (exported && source && couple.source >= 0 && doubled.has(source.keys[couple.source])) return { status: 'unknown', reason: 'duplicate' };
    // Une règle qui ne s'évalue pas ne dit rien, même d'une valeur absente : ni conforme, ni manquante.
    if (unverified) return { status: 'unknown', reason: 'rule', why: unverified };
    if (!exported) return inSource(requirement, couple);
    if (!named) return judgeExport(requirement, property, couple);

    const found = designatedBy(named, exported.paths), at = reader(couple.export);
    if (!found) return { status: 'unknown', reason: 'rule', why: TOO_LONG };
    const here = found.paths.filter((path) => (cardinality === 'prohibited' ? at(path) !== undefined : !isMissing(at(path)?.value)));
    const verdicts = each(here, (path) => judgeExport(requirement, path, couple, property));
    if (cardinality !== 'required') return worst(verdicts);
    if (verdicts.length > 0) {
      if (any) return verdicts.find(({ status }) => status === 'ok') ?? worst(verdicts);
      const bare = found.sets.filter((set) => hasSet(couple.export)(set) && !here.some((path) => path.startsWith(set + PATH_SEP)));
      const missing = bare.map((set): Judgement => (named.name?.simple ? { property: set + PATH_SEP + named.name.oneOf![0], ...judgeExport(requirement, set + PATH_SEP + named.name.oneOf![0], couple, property) } : { status: 'missing', why: `le jeu « ${set} » n’a pas la propriété demandée` }));
      return worst([...verdicts, ...missing]);
    }
    // Rien dans l'IFC : la maquette dit si la valeur s'est perdue ou si elle n'y était pas.
    if (couple.source < 0) return { status: 'missing' };
    const chosen = pairs.some(({ required }) => samePath(required, property));
    const sources = chosen ? [judgeExport(requirement, property, couple)] : each(candidatesOf(named, couple), (path) => judgeExport(requirement, path, couple, property));
    return sources.find(({ status }) => status === 'lost') ?? sources.find(({ status }) => status === 'unknown') ?? sources[0] ?? NO_MATCH;
  };

  /** La raison d'un doute, en une phrase sans majuscule ni point. */
  const whyOf = ({ reason, why }: Pick<Judgement, 'reason' | 'why'>): string => why ?? {
    'no-match': 'correspondance inconnue : rien ne dit quelle propriété de la maquette porte cette valeur',
    'no-match-present': 'présent dans l’IFC, non comparé à la maquette : correspondance inconnue',
    duplicate: 'identifiant porté par plusieurs éléments de l’IFC : le rapprochement n’est pas sûr',
    unit: 'l’unité d’une des valeurs n’est pas écrite : elles ne peuvent pas être comparées',
    untranslated: 'la valeur de la maquette n’a pas d’équivalent connu dans l’IFC',
    composed: 'Revit et l’export IFC n’écrivent pas cette valeur de la même façon : à vérifier sur l’IFC',
    rule: 'la règle n’a pas pu être évaluée', type: 'l’IFC ne donne pas le type de cette valeur', applies: 'rien ne dit si la règle concerne cet élément',
  }[reason ?? 'rule'];

  // Un élément à la fois, toutes ses règles : une exigence déjà vue pour lui n'est pas comptée de nouveau.
  const summaries: DeliveryResult['rules'] = rules.map(({ name }) => ({ name, elements: 0, idle: false, counts: noCounts() }));
  /** Par règle, les éléments du fichier contrôlé qu'elle concerne, et ceux dont on ne sait pas s'ils le sont. */
  const tally = rules.map(() => ({ found: 0, undecided: 0 }));
  /** Par règle, les éléments que seul le type d'une valeur en écarte. */
  const aside = rules.map(() => ({ elements: [] as number[], types: new Set<string>() }));
  rules.forEach((rule, r) => {
    const gap = exported && versionGap(rule, exported.schema);
    if (gap) summaries[r].notApplied = gap;
  });
  const requirementKeys = rules.map(({ requirements }) => requirements.map(({ property, cardinality, ...rest }) => `${property}\u0000${cardinality}\u0000${JSON.stringify(rest)}`));
  let work = 0, steps = patternWork.steps;
  for (const [k, couple] of couples.entries()) {
    const space = couple.export >= 0 && classOf(exported!, couple.export) === SPACE;
    const seen = new Set<string>(), unsure: number[] = [];
    const record = (r: number, requirement: number, { status, reason }: Judgement) => {
      counts[status]++;
      summaries[r].counts[status]++;
      if (status === 'ok') return;
      findings.push({ status, ...(reason ? { reason } : {}), rule: r, requirement, source: couple.source, export: couple.export });
    };
    /** Vrai la première fois que cette exigence est vue pour l'élément. */
    const first = (r: number, q: number): boolean => {
      const key = requirementKeys[r][q];
      return !seen.has(key) && Boolean(seen.add(key));
    };
    for (const [r, rule] of rules.entries()) {
      if (++work >= budget || patternWork.steps - steps > PATTERN_SLICE) {
        work = 0;
        steps = patternWork.steps;
        yield (k / couples.length) * 0.9;
      }
      // « Tous les éléments » : les ouvrages et les équipements, pas les locaux, que la maquette ouverte ne montre pas.
      if (space && rule.applies.length === 0 || summaries[r].notApplied) continue;
      const answers = rule.applies.map((condition) => applies(condition, couple)), concerned = answers.map(({ met }) => met);
      if (concerned.includes('no')) {
        if (answers.every(({ met, typed }) => met === 'yes' || typed)) {
          aside[r].elements.push(couple.export);
          rule.applies.forEach(({ property, dataType }, c) => { if (answers[c].typed) aside[r].types.add(`« ${property} » est en ${answers[c].typed} au lieu de ${typeText(dataType!)}`); });
        }
        continue;
      }
      const counted = !exported || couple.export >= 0;
      if (concerned.includes('unknown')) {
        if (counted) tally[r].undecided++;
        unsure.push(r);
        continue;
      }
      summaries[r].elements++;
      if (counted) tally[r].found++;
      if (rule.occurs?.max === 0 && counted) record(r, -1, { status: 'forbidden' });
      rule.requirements.forEach((requirement, q) => {
        if (!first(r, q)) return;
        work++;
        const verdict = judge(requirement, couple), { reason } = verdict;
        record(r, q, verdict);
        if (reason === 'no-match' || reason === 'no-match-present') {
          let entry = unknownNames.get(requirement.property);
          if (!entry) unknownNames.set(requirement.property, (entry = { property: requirement.property, present: 0, absent: 0 }));
          entry[reason === 'no-match' ? 'absent' : 'present']++;
        }
      });
    }
    // En dernier : la même exigence, demandée par une règle qui concerne l'élément à coup sûr, a déjà été jugée.
    for (const r of unsure) {
      if (rules[r].occurs?.max === 0) record(r, -1, { status: 'unknown', reason: 'applies' });
      rules[r].requirements.forEach((_, q) => { if (first(r, q)) record(r, q, { status: 'unknown', reason: 'applies' }); });
    }
  }
  // Une règle qui interdit un élément est respectée quand elle n'en trouve aucun.
  summaries.forEach((summary, r) => { summary.idle = summary.elements === 0 && tally[r].undecided === 0 && aside[r].elements.length === 0 && summary.counts.unknown === 0 && rules[r].occurs?.max !== 0 && !summary.notApplied; });
  yield 0.95;

  const detail = (finding: DeliveryFinding): FindingDetail => {
    const rule = rules[finding.rule], couple = { source: finding.source, export: finding.export };
    const doubtful = finding.reason === 'applies' ? rule.applies.map((condition) => applies(condition, couple)).find(({ met }) => met === 'unknown') : undefined;
    const concern = finding.reason === 'applies' ? `Rien ne dit si la règle concerne cet élément : ${doubtful?.why ?? 'la condition n’a pas pu être évaluée'}` : '';
    const place = (index: number, side: DeliverySide | null) => (!side ? '' : index < 0 ? 'élément absent' : 'élément présent');
    if (finding.requirement < 0) return { property: 'Présence de l’élément', required: 'aucun élément de ce type', sourceName: '', sourceValue: place(finding.source, source), exportValue: place(finding.export, exported), note: concern };
    const requirement = rule.requirements[finding.requirement], judgement: Judgement = concern ? { status: finding.status } : judge(requirement, couple);
    const property = judgement.property ?? requirement.property;
    const resolved = namesOf(property, judgement.property === undefined ? undefined : requirement.property);
    const found = source && finding.source >= 0 ? read(source, finding.source, resolved.source!) : null;
    const written = exported && finding.export >= 0 ? readExport(finding.export, property, resolved.export!) : null;
    const elsewhere = exported && finding.export >= 0 && !written && !requirement.names ? read(exported, finding.export, resolved.export!, false) : null;
    const empty = exported && finding.export >= 0 && !written && finding.status === 'forbidden';
    const measure = requirement.expected?.measure, symbol = (measure && SI_SYMBOLS[measure]) ?? '';
    const show = (item: Found | null, absent: string) => {
      if (!item) return absent;
      const { value, unit, si, kind } = item.value, text = formatValue(value) + (unit && typeof value === 'number' ? ` ${unit}` : '');
      // La valeur demandée est dans l'unité du système international : celle de l'IFC est montrée des deux façons.
      return measure && kind === measure && si !== undefined ? (si === value ? `${text} ${symbol}`.trim() : `${text} (${formatValue(si)}${symbol && ` ${symbol}`})`) : text;
    };
    const unknown = resolved.source && !resolved.source.known;
    const notes: string[] = [];
    const type = requirement.dataType !== undefined && written && (finding.status !== 'unknown' || finding.reason === 'type') ? testType(requirement.dataType, written.value) : undefined;
    const mistyped = finding.status === 'wrong-type';
    if (concern) notes.push(concern);
    else if (finding.status === 'unknown' || judgement.why) notes.push(sentence(whyOf(judgement)));
    if (type?.verdict === 'different' && (finding.status === 'wrong' || finding.status === 'different')) notes.push(`Son type de donnée n’est pas non plus celui demandé : ${type.found} au lieu de ${typeText(requirement.dataType!)}`);
    if (judgement.property !== undefined) notes.push(`Propriété en cause : ${judgement.property}`);
    if (elsewhere) notes.push(`L’IFC a une valeur sous « ${elsewhere.path} » : ${formatValue(elsewhere.value.value)}`);
    return {
      property: requirement.property, required: requiredText(requirement) + (mistyped ? `, de type ${typeText(requirement.dataType!)}` : ''),
      sourceValue: !source ? '' : finding.source < 0 ? 'élément absent' : unknown ? 'correspondance inconnue' : show(found, 'absent ou vide'),
      sourceName: found?.path === ELEMENT_NAME ? 'Nom' : found?.path ?? (unknown || !resolved.source ? '' : resolved.source.names.join(' ou ')),
      exportValue: !exported ? '' : finding.export < 0 ? 'élément absent' : empty ? 'présent, sans valeur' : (type?.verdict === 'different' && (mistyped || finding.reason === 'type') ? `${type.found} : ` : '') + show(written, 'absent'),
      note: notes.join('. '),
    };
  };
  const side = (finding: DeliveryFinding): [DeliverySide, number] => (finding.source >= 0 ? [source!, finding.source] : [exported!, finding.export]);

  return {
    findings, counts, rules: summaries, matched, onlySource, onlyExport,
    notes: limits(rules, exported),
    general: [...countCheck(rules.map((rule, r) => (summaries[r].notApplied ? { ...rule, occurs: undefined } : rule)), tally, exported), ...typeCheck(rules, aside), ...generalChecks(source, exported, couples, onlySource, onlyExport, classOf)],
    unknownNames: [...unknownNames.values()],
    detail,
    keyOf: (finding) => {
      const [from, index] = side(finding);
      return from.keys[index];
    },
    labelOf: (finding) => {
      const [from, index] = side(finding);
      return from.label(index);
    },
    placeOf: ({ source: a, export: b }) => {
      const first = (...tries: [DeliverySide | null, number, string][]): string => {
        for (const [from, index, path] of tries) {
          const value = from && index >= 0 ? from.value(index, path)?.value : undefined;
          if (!isMissing(value)) return formatValue(value!);
        }
        return '';
      };
      return { mark: first([source, a, REVIT_ID], [exported, b, TAG]), className: first([exported, b, CLASS], [source, a, CLASS]), level: first([source, a, LEVEL], [exported, b, LEVEL]) };
    },
  };
}

// --- La version de l'IFC et les types --------------------------------------------------------------------------------------------

/** « IFC4X3_ADD2 » → « IFC4X3 » : un additif ne change pas de version. Rien si ce n'est pas une version d'IFC. */
const versionOf = (schema: string): string | undefined => /^IFC\d+(?:X\d+)?(?=$|_)/i.exec(schema.trim())?.[0].toUpperCase();

/** Pourquoi une règle ne s'applique pas à un fichier de cette version, ou rien. */
function versionGap({ versions }: RequirementRule, schema: string): string | undefined {
  const own = versionOf(schema);
  return !versions || !own || versions.some((version) => versionOf(version) === own) ? undefined : `prévue pour ${versions.join(' ou ')}, ce fichier est en ${own}`;
}

/** Ce qui n'a pas été comparé, faute d'IFC ou de version lisible. */
function limits(rules: readonly RequirementRule[], exported: ExportSide | null): string[] {
  const notes: string[] = [], versions = [...new Set(rules.flatMap((rule) => rule.versions ?? []))].join(', ');
  if (versions && !exported) notes.push(`Sans IFC, la version prévue par l’IDS (${versions}) n’est comparée à rien : toutes les règles sont appliquées.`);
  else if (versions && !versionOf(exported!.schema)) notes.push(`La version de l’IFC n’est pas reconnue (« ${exported!.schema} ») : toutes les règles sont appliquées, sans savoir si elles sont prévues pour elle (${versions}).`);
  if (!exported && rules.some(({ applies, requirements }) => [...applies, ...requirements].some(({ dataType }) => dataType !== undefined))) notes.push('Un paramètre Revit n’a pas de type IFC : le type de donnée demandé par l’IDS se vérifie sur l’IFC, il ne l’est pas ici.');
  return notes;
}

/** Les éléments qu'une règle laisse de côté pour le seul type d'une valeur : sans cela, elle semblerait ne concerner personne. */
function typeCheck(rules: readonly RequirementRule[], aside: readonly { elements: number[]; types: Set<string> }[]): GeneralCheck[] {
  const lines = rules.flatMap(({ name }, r) => (aside[r].elements.length > 0 ? [`« ${name} » : ${plural(aside[r].elements.length, 'élément')}, car ${[...aside[r].types].slice(0, 5).join(', ')}`] : []));
  if (lines.length === 0) return [];
  return [{ id: 'rule-type', title: 'Éléments écartés par un type de donnée', level: 'attention', text: `${plural(lines.length, 'règle')} de l’IDS ${lines.length > 1 ? 'ne s’appliquent' : 'ne s’applique'} pas à des éléments dont une valeur n’a pas le type de donnée demandé : le type se règle à l’export IFC.`, source: [], export: [...new Set(aside.flatMap(({ elements }) => elements))], lines }];
}

// --- Contrôles généraux ----------------------------------------------------------------------------------------------------------

/** Les règles qui demandent un nombre d'éléments. Une règle qui n'en admet aucun est signalée élément par élément. */
function countCheck(rules: readonly RequirementRule[], tally: readonly { found: number; undecided: number }[], exported: ExportSide | null): GeneralCheck[] {
  const asked = rules.flatMap(({ name, occurs }, r) => (occurs && occurs.max !== 0 ? [{ name, occurs, ...tally[r] }] : []));
  if (asked.length === 0) return [];
  const where = exported ? 'dans l’IFC' : 'dans la maquette';
  const off = asked.filter(({ occurs: { min, max }, found }) => found < min || max !== null && found > max);
  // Un fichier coupé, un élément dont on ne sait pas s'il est concerné, ou la maquette sans son IFC : rien n'est prouvé.
  const proven = off.filter(({ occurs: { min }, found, undecided }) => exported && (found >= min || !exported.truncated && found + undecided < min));
  const lines = off.map(({ name, occurs, found, undecided }) => `« ${name} » : ${occursText(occurs)} demandé${(occurs.max ?? occurs.min) > 1 ? 's' : ''}, ${found === 0 ? 'aucun trouvé' : `${integer.format(found)} trouvé${found > 1 ? 's' : ''}`} ${where}${undecided > 0 ? `, ${integer.format(undecided)} non vérifié${undecided > 1 ? 's' : ''}` : ''}`);
  const text = off.length === 0 ? 'Chaque règle qui demande un nombre d’éléments le trouve.'
    : proven.length > 0 ? `${plural(proven.length, 'règle')} sans le nombre d’éléments demandé.` : `${plural(off.length, 'règle')} dont le nombre d’éléments reste à vérifier${exported ? '' : ' sur l’IFC'}.`;
  return [{ id: 'rule-count', title: 'Nombre d’éléments demandé', level: proven.length > 0 ? 'attention' : off.length > 0 ? 'info' : 'ok', text, source: [], export: [], lines }];
}

/** Deux altitudes à moins d'un millimètre sont la même. */
const SAME_HEIGHT = 1e-3;

function generalChecks(source: DeliverySide | null, exported: ExportSide | null, couples: readonly { source: number; export: number }[], onlySource: number[], onlyExport: number[], classOf: (side: DeliverySide, index: number) => string): GeneralCheck[] {
  const checks: GeneralCheck[] = [];
  const add = (id: GeneralCheck['id'], title: string, level: GeneralCheck['level'], text: string, elements: { source?: number[]; export?: number[] } = {}, lines: string[] = []) => checks.push({ id, title, level, text, source: elements.source ?? [], export: elements.export ?? [], lines });
  if (!exported) return checks;
  const spaces = new Set<number>(), proxies: number[] = [], withoutLevel: number[] = [];
  const hasLevels = exported.paths.includes(LEVEL);
  exported.keys.forEach((_, i) => {
    const name = classOf(exported, i);
    if (name === SPACE) spaces.add(i);
    else if (!hasLevels || isMissing(exported.value(i, LEVEL)?.value)) withoutLevel.push(i);
    if (name === PROXY) proxies.push(i);
  });

  if (source) {
    if (onlySource.length > 0) add('only-source', 'Éléments de la maquette absents de l’IFC', 'attention', `${plural(onlySource.length, 'élément')} de la maquette ${onlySource.length > 1 ? 'ne sont' : 'n’est'} pas dans l’IFC.`, { source: onlySource });
    else add('only-source', 'Éléments de la maquette absents de l’IFC', 'ok', 'Tous les éléments affichés de la maquette sont dans l’IFC.');
    const extra = onlyExport.filter((i) => !spaces.has(i)), rooms = onlyExport.length - extra.length;
    if (onlyExport.length > 0) {
      const parts = [...(extra.length > 0 ? [`${plural(extra.length, 'élément')} de l’IFC ${extra.length > 1 ? 'ne sont' : 'n’est'} pas dans la maquette ouverte.`] : []), ...(rooms > 0 ? [`${plural(rooms, 'local', 'locaux')} dans l’IFC : le viewer ne montre pas les pièces de Revit, ${rooms > 1 ? 'ils ne sont' : 'il n’est'} pas comparé${rooms > 1 ? 's' : ''}.`] : [])];
      add('only-export', 'Éléments seulement dans l’IFC', 'info', parts.join(' '), { export: extra });
    }
  }

  const { duplicates } = exported;
  if (duplicates.length > 0) {
    const doubledKeys = new Set(duplicates.map(({ key }) => key));
    add('duplicates', 'Identifiants en double', 'attention', `${plural(duplicates.length, 'identifiant IFC est porté', 'identifiants IFC sont portés')} par plusieurs objets : un logiciel qui suit les éléments par leur identifiant les confondra.`,
      { export: exported.keys.flatMap((key, i) => (doubledKeys.has(key) ? [i] : [])) }, duplicates.map(({ key, objects }) => `${key} : ${objects.join(', ')}`));
  } else add('duplicates', 'Identifiants en double', 'ok', 'Aucun identifiant en double.');

  if (proxies.length > 0) add('proxies', 'Objets sans classe précise', 'attention', `${plural(proxies.length, 'élément')} en « ${PROXY} » : l’IFC ne dit pas ce que c’est.`, { export: proxies });
  else add('proxies', 'Objets sans classe précise', 'ok', `Aucun élément en « ${PROXY} ».`);

  if (source) {
    const lines = new Map<string, number>();
    const other: { source: number[]; export: number[] } = { source: [], export: [] };
    for (const couple of couples) {
      if (couple.source < 0 || couple.export < 0) continue;
      const expected = classOf(source, couple.source), written = classOf(exported, couple.export);
      if (!expected || fold(baseClass(expected)) === fold(baseClass(written))) continue;
      other.source.push(couple.source);
      other.export.push(couple.export);
      const deduced = String(source.value(couple.source, DEDUCED_CLASS.property)?.value ?? '').startsWith(DEDUCED_CLASS.prefix);
      const line = `${expected}${deduced ? ' (attendue d’après la catégorie)' : ' (écrite dans la maquette)'} → ${written}`;
      lines.set(line, (lines.get(line) ?? 0) + 1);
    }
    if (other.source.length > 0) add('class', 'Classe IFC inattendue', 'info', `${plural(other.source.length, 'élément')} ${other.source.length > 1 ? 'ont' : 'a'} dans l’IFC une autre classe que celle attendue. Les règles ci-dessus s’appliquent d’après la classe de l’IFC.`, other, [...lines].map(([line, count]) => `${line} : ${plural(count, 'élément')}`));
  }

  if (withoutLevel.length > 0) add('without-level', 'Éléments sans niveau', 'attention', `${plural(withoutLevel.length, 'élément')} de l’IFC ${withoutLevel.length > 1 ? 'ne sont rattachés' : 'n’est rattaché'} à aucun niveau.`, { export: withoutLevel });
  else add('without-level', 'Éléments sans niveau', 'ok', 'Tous les éléments de l’IFC sont rattachés à un niveau.');

  if (source) {
    const moved: { source: number[]; export: number[] } = { source: [], export: [] };
    for (const couple of couples) {
      if (couple.source < 0 || couple.export < 0 || !hasLevels) continue;
      const a = source.value(couple.source, LEVEL), b = exported.value(couple.export, LEVEL);
      if (!a || !b || isMissing(a.value) || isMissing(b.value) || sameValue({ value: String(a.value) }, { value: String(b.value) }) !== 'different') continue;
      moved.source.push(couple.source);
      moved.export.push(couple.export);
    }
    if (moved.source.length > 0) add('level-of', 'Éléments sur un autre niveau', 'info', `${plural(moved.source.length, 'élément')} n’${moved.source.length > 1 ? 'ont' : 'a'} pas le même niveau dans la maquette et dans l’IFC.`, moved);
  }

  add('levels', 'Niveaux', ...compareLevels(source, exported));
  add('position', 'Position et nord vrai', ...comparePosition(source, exported));

  const { classified, elements } = exported.counts;
  const total = elements + exported.counts.spaces;
  add('classification', 'Classification', 'info', classified === 0 ? 'L’IFC ne contient aucune classification.' : `${integer.format(classified)} élément${classified > 1 ? 's' : ''} sur ${integer.format(total)} rangé${classified > 1 ? 's' : ''} dans une classification${exported.classifications.length > 0 ? ` (${exported.classifications.join(', ')})` : ''}.`);
  return checks;
}

type Verdict = [level: GeneralCheck['level'], text: string, elements?: Record<string, never>, lines?: string[]];
const metres = (value: number): string => `${decimal.format(Math.round(value * 1000) / 1000)} m`;

function compareLevels(source: DeliverySide | null, exported: ExportSide): Verdict {
  const list = (levels: readonly Level[]) => levels.map(({ name, elevation }) => `« ${name} » à ${metres(elevation)}`);
  const { levels } = exported;
  if (levels.length === 0) return ['attention', 'L’IFC ne contient aucun niveau.'];
  if (!source || source.levels.length === 0) return ['info', `L’IFC contient ${plural(levels.length, 'niveau', 'niveaux')}.`, {}, list(levels)];
  const wanted = new Map(source.levels.map((level) => [fold(level.name), level]));
  const written = new Map(levels.map((level) => [fold(level.name), level]));
  const missing = source.levels.filter((level) => !written.has(fold(level.name))), extra = levels.filter((level) => !wanted.has(fold(level.name)));
  const common = levels.flatMap((level) => {
    const own = wanted.get(fold(level.name));
    return own ? [{ name: level.name, from: own.elevation, to: level.elevation, gap: level.elevation - own.elevation }] : [];
  });
  const sentences: string[] = [], lines: string[] = [];
  const quoted = (items: readonly Level[]) => items.slice(0, 5).map((level) => `« ${level.name} »`).join(', ') + (items.length > 5 ? '…' : '');
  if (missing.length > 0) sentences.push(`${plural(missing.length, 'niveau', 'niveaux')} de la maquette sans équivalent dans l’IFC : ${quoted(missing)}.`);
  if (extra.length > 0) sentences.push(`${plural(extra.length, 'niveau', 'niveaux')} seulement dans l’IFC : ${quoted(extra)}.`);
  const apart = common.filter(({ gap }) => Math.abs(gap) > SAME_HEIGHT);
  if (apart.length > 0) {
    const shift = common[0].gap;
    if (common.length > 1 && common.every(({ gap }) => Math.abs(gap - shift) <= SAME_HEIGHT)) sentences.push(`Altitudes : décalage constant de ${metres(shift)} entre la maquette et l’IFC, sur les ${integer.format(common.length)} niveaux.`);
    else {
      sentences.push(`${plural(apart.length, 'niveau n’est', 'niveaux ne sont')} pas à la même altitude.`);
      lines.push(...apart.map(({ name, from, to }) => `« ${name} » : ${metres(from)} dans la maquette, ${metres(to)} dans l’IFC`));
    }
  }
  if (sentences.length === 0) return ['ok', `Les ${integer.format(common.length)} niveau${common.length > 1 ? 'x' : ''} ont le même nom et la même altitude dans les deux fichiers.`.replace(/^Les 1 niveau ont/, 'Le niveau a')];
  return ['info', sentences.join(' '), {}, lines];
}

const EARTH = 6_371_000;
const radians = (degrees: number): number => (degrees * Math.PI) / 180;

function comparePosition(source: DeliverySide | null, exported: ExportSide): Verdict {
  const theirs = exported.georeference;
  const place = ({ latitude, longitude }: Position) => `${decimal.format(Math.abs(latitude))}° ${latitude < 0 ? 'S' : 'N'}, ${decimal.format(Math.abs(longitude))}° ${longitude < 0 ? 'O' : 'E'}`;
  const angle = ({ trueNorth: [x, y] }: Position) => (Math.atan2(x, y) * 180) / Math.PI;
  const north = (position: Position) => (position.northGiven === false ? 'nord vrai non précisé' : `nord vrai à ${oneDecimal.format(angle(position))}°`);
  if (!theirs) return ['info', 'L’IFC ne donne pas la position du projet sur Terre (latitude et longitude du site).'];
  if (!source) return ['info', `L’IFC place le projet à ${place(theirs)}, ${north(theirs)}.`];
  const ours = source.georeference;
  if (!ours) return ['info', `L’IFC place le projet à ${place(theirs)}, ${north(theirs)}. La maquette ouverte ne donne pas sa position : rien à comparer.`];
  const dLat = radians(theirs.latitude - ours.latitude), dLon = radians(theirs.longitude - ours.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(ours.latitude)) * Math.cos(radians(theirs.latitude)) * Math.sin(dLon / 2) ** 2;
  const distance = 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  const turn = ((angle(theirs) - angle(ours) + 540) % 360) - 180;
  const sentences: string[] = [];
  if (distance > 1) sentences.push(`Les deux fichiers placent le site à ${distance >= 1000 ? `${oneDecimal.format(distance / 1000)} km` : `${integer.format(Math.round(distance))} m`} l’un de l’autre.`);
  if (theirs.northGiven !== false && Math.abs(turn) > 0.01) sentences.push(`Le nord vrai diffère de ${oneDecimal.format(Math.abs(turn))}°.`);
  if (sentences.length === 0) return ['ok', 'Même position et même nord vrai dans les deux fichiers.'];
  return ['info', sentences.join(' ')];
}
