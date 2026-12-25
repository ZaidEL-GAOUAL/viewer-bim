// Contrôle avant livraison : pour chaque valeur demandée et chaque élément concerné, la maquette et l'IFC qui en sort sont comparés
// pour dire si la valeur manque dès la maquette ou si elle s'est perdue à l'export. Pur : aucune lecture de fichier, aucun DOM.
//
// Trois règles d'honnêteté, tenues partout ici :
// - ce qui n'a pas pu être lu ou rapproché est « non vérifié », jamais une erreur ;
// - on dit ce qui est constaté (« renseigné dans Revit, absent de l'IFC »), pas une cause que rien ne prouve ;
// - un couple (élément, exigence) n'est compté qu'une fois, même si plusieurs règles le demandent.

import { isMissing, matchesCondition, type RuleCondition } from './conditions.ts';
import { ELEMENT_ID, ELEMENT_NAME } from './elementFields.ts';
import type { Level } from './levels.ts';
import { PATH_SEP, formatValue, ownValue, type FlatProps, type PropValue } from './metadata.ts';
import { DEDUCED_CLASS, compareWith, resolveProperty, sameValue, unitOf, type Comparable, type NamePair, type Resolution } from './propertyNames.ts';
import type { Requirement, RequirementRule } from './requirements.ts';
import { decimal, fold, integer, oneDecimal, plural } from './text.ts';

/**
 * `missing-source` : absente ou vide dans la maquette ; `lost` : renseignée dans la maquette, absente de l'IFC ; `different` : les
 * deux valeurs ne disent pas la même chose ; `wrong` : ce n'est pas la valeur demandée ; `not-exported` : l'élément n'est pas dans
 * l'IFC ; `missing` : absente de l'IFC, sans maquette pour dire d'où cela vient ; `unknown` : non vérifiée, avec la raison.
 */
export type DeliveryStatus = 'ok' | 'missing-source' | 'lost' | 'different' | 'wrong' | 'not-exported' | 'missing' | 'unknown';

/** Pourquoi une valeur n'est pas vérifiée. */
export type UnknownReason = 'no-match' | 'no-match-present' | 'duplicate' | 'unit' | 'untranslated';

export interface DeliveryFinding {
  status: Exclude<DeliveryStatus, 'ok'>;
  reason?: UnknownReason;
  rule: number;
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
  id: 'only-source' | 'only-export' | 'duplicates' | 'proxies' | 'class' | 'without-level' | 'level-of' | 'levels' | 'position' | 'classification';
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
  /** Par règle : les éléments concernés et ses comptes. Une règle qui ne concerne personne est dite. */
  rules: { name: string; elements: number; counts: Record<DeliveryStatus, number> }[];
  /** Éléments présents des deux côtés. */
  matched: number;
  onlySource: number[];
  onlyExport: number[];
  general: GeneralCheck[];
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
const STATUSES: readonly DeliveryStatus[] = ['ok', 'missing-source', 'lost', 'different', 'wrong', 'not-exported', 'missing', 'unknown'];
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

/** Les propriétés de l'IFC que le contrôle lira : elles seules sont à charger. */
export function neededPaths(rules: readonly RequirementRule[], pairs: readonly NamePair[], source: DeliverySide | null, paths: readonly string[]): string[] {
  const needed = new Set([CLASS, LEVEL, TAG].filter((path) => paths.includes(path)));
  for (const { applies, requirements } of rules) {
    for (const { property } of applies) {
      const path = conditionPath(property, paths);
      if (path) needed.add(path);
    }
    for (const { property } of requirements) for (const match of exportNames(property, source, paths, pairs).matches) needed.add(match.path);
  }
  return [...needed];
}

// --- Contrôle --------------------------------------------------------------------------------------------------------------------

interface Found { path: string; value: Comparable; translated: Comparable | null }

const requiredText = ({ value, cardinality }: Requirement): string => (cardinality === 'prohibited' ? (value === undefined ? 'absente' : `différente de ${formatValue(value)}`)
  : cardinality === 'optional' ? (value === undefined ? 'facultative' : `vide ou ${formatValue(value)}`) : value === undefined ? 'renseignée' : formatValue(value));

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
  const namesOf = (property: string): Names => {
    let known = names.get(property);
    if (!known) names.set(property, (known = { source: source && resolveProperty(property, 'revit', source.paths, pairs), export: exported && exportNames(property, source, exported.paths, pairs) }));
    return known;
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
  const classOf = (side: DeliverySide, index: number): string => String(side.value(index, CLASS)?.value ?? '');

  // Rapprochement par identifiant.
  const inExport = new Map<string, number>(), doubled = new Set<string>();
  exported?.keys.forEach((key, i) => {
    if (!key) return;
    if (inExport.has(key)) doubled.add(key);
    else inExport.set(key, i);
  });
  // Un identifiant porté aussi par un objet qui n'est pas un élément (une ouverture, un type) ne gêne pas le rapprochement.
  const couples: { source: number; export: number }[] = [];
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

  /** La propriété d'une condition se lit dans l'IFC si l'élément y est et qu'il la porte, sinon dans la maquette. */
  const conditionPaths = new Map<string, { source?: string; export?: string }>();
  const applies = (condition: RuleCondition, couple: { source: number; export: number }): boolean => {
    const { property } = condition;
    const [side, index] = couple.export >= 0 ? [exported!, couple.export] : [source!, couple.source];
    if (property === ELEMENT_ID) return matchesCondition(side.keys[index], condition);
    if (property === ELEMENT_NAME) return matchesCondition(side.label(index), condition);
    let paths = conditionPaths.get(property);
    if (!paths) conditionPaths.set(property, (paths = { source: source ? conditionPath(property, source.paths) : undefined, export: exported ? conditionPath(property, exported.paths) : undefined }));
    let value: PropValue | undefined;
    if (couple.export >= 0 && paths.export) value = exported!.value(couple.export, paths.export)?.value;
    else if (couple.source >= 0 && paths.source) value = source!.value(couple.source, paths.source)?.value;
    if (matchesCondition(value, condition)) return true;
    return property === CLASS && typeof value === 'string' && matchesCondition(baseClass(value), condition);
  };

  const judge = (requirement: Requirement, couple: { source: number; export: number }): { status: DeliveryStatus; reason?: UnknownReason } => {
    const { property, value: wanted, cardinality } = requirement;
    const resolved = namesOf(property);
    const inSource = source && couple.source >= 0;
    const mode = resolved.export?.compare ?? resolved.source?.compare ?? 'value';
    const meets = (found: Comparable) => (wanted === undefined ? 'same' : mode === 'type' || mode === 'overlap' ? compareWith(mode, { value: wanted }, found) : sameValue({ value: wanted }, found));

    if (!exported) {
      const found = read(source!, couple.source, resolved.source!);
      if (cardinality === 'prohibited') return { status: found && found.translated && meets(found.translated) === 'same' ? 'wrong' : 'ok' };
      if (!found) return cardinality === 'optional' ? { status: 'ok' } : resolved.source!.known ? { status: 'missing-source' } : { status: 'unknown', reason: 'no-match' };
      if (wanted === undefined) return { status: 'ok' };
      if (!found.translated) return { status: 'unknown', reason: 'untranslated' };
      const verdict = meets(found.translated);
      return verdict === 'same' ? { status: 'ok' } : verdict === 'unit' ? { status: 'unknown', reason: 'unit' } : { status: 'wrong' };
    }

    if (couple.export < 0) return { status: cardinality === 'required' ? 'not-exported' : 'ok' };
    if (inSource && doubled.has(source.keys[couple.source])) return { status: 'unknown', reason: 'duplicate' };
    const written = read(exported, couple.export, resolved.export!);
    if (cardinality === 'prohibited') return { status: written && meets(written.value) === 'same' ? 'wrong' : 'ok' };
    if (!written && cardinality === 'optional') return { status: 'ok' };
    const found = inSource ? read(source, couple.source, resolved.source!) : null;
    if (!written) {
      if (!inSource) return { status: 'missing' };
      if (found) return { status: 'lost' };
      return resolved.source!.known ? { status: 'missing-source' } : { status: 'unknown', reason: 'no-match' };
    }
    const verdict = meets(written.value);
    // La maquette et l'IFC, d'abord : si la maquette a la bonne valeur, c'est l'IFC qui s'en écarte.
    const agreement = found?.translated ? compareWith(resolved.source!.compare, found.translated, written.value) : null;
    if (verdict === 'different') return { status: agreement === 'different' && meets(found!.translated!) === 'same' ? 'different' : 'wrong' };
    if (agreement === 'different') return { status: 'different' };
    if (verdict === 'unit' || agreement === 'unit') return { status: 'unknown', reason: 'unit' };
    if (!inSource) return { status: 'ok' };
    if (!resolved.source!.known) return { status: 'unknown', reason: 'no-match-present' };
    return found && !found.translated && resolved.source!.compare !== 'presence' ? { status: 'unknown', reason: 'untranslated' } : { status: 'ok' };
  };

  // Un élément à la fois, toutes ses règles : une exigence déjà vue pour lui n'est pas comptée de nouveau.
  const summaries = rules.map(({ name }) => ({ name, elements: 0, counts: noCounts() }));
  const requirementKeys = rules.map(({ requirements }) => requirements.map(({ property, value, cardinality }) => `${property}\u0000${cardinality}\u0000${String(value)}`));
  let work = 0;
  for (const [k, couple] of couples.entries()) {
    const space = couple.export >= 0 && classOf(exported!, couple.export) === SPACE;
    const seen = new Set<string>();
    for (const [r, rule] of rules.entries()) {
      if (++work >= budget) {
        work = 0;
        yield (k / couples.length) * 0.9;
      }
      // « Tous les éléments » : les ouvrages et les équipements, pas les locaux, que la maquette ouverte ne montre pas.
      if (space && rule.applies.length === 0) continue;
      if (!rule.applies.every((condition) => applies(condition, couple))) continue;
      const summary = summaries[r];
      summary.elements++;
      rule.requirements.forEach((requirement, q) => {
        const key = requirementKeys[r][q];
        if (seen.has(key)) return;
        seen.add(key);
        work++;
        const { status, reason } = judge(requirement, couple);
        counts[status]++;
        summary.counts[status]++;
        if (status === 'ok') return;
        findings.push({ status, ...(reason ? { reason } : {}), rule: r, requirement: q, source: couple.source, export: couple.export });
        if (reason === 'no-match' || reason === 'no-match-present') {
          let entry = unknownNames.get(requirement.property);
          if (!entry) unknownNames.set(requirement.property, (entry = { property: requirement.property, present: 0, absent: 0 }));
          entry[reason === 'no-match' ? 'absent' : 'present']++;
        }
      });
    }
  }
  yield 0.95;

  const detail = (finding: DeliveryFinding): FindingDetail => {
    const requirement = rules[finding.rule].requirements[finding.requirement];
    const resolved = namesOf(requirement.property);
    const found = source && finding.source >= 0 ? read(source, finding.source, resolved.source!) : null;
    const written = exported && finding.export >= 0 ? read(exported, finding.export, resolved.export!) : null;
    const elsewhere = exported && finding.export >= 0 && !written ? read(exported, finding.export, resolved.export!, false) : null;
    const show = (item: Found | null, absent: string) => (item ? formatValue(item.value.value) + (item.value.unit && typeof item.value.value === 'number' ? ` ${item.value.unit}` : '') : absent);
    const unknown = resolved.source && !resolved.source.known;
    const notes: string[] = [];
    if (finding.reason === 'no-match') notes.push('Correspondance inconnue : rien ne dit quelle propriété de la maquette porte cette valeur');
    else if (finding.reason === 'no-match-present') notes.push('Présent dans l’IFC, non comparé à la maquette : correspondance inconnue');
    else if (finding.reason === 'duplicate') notes.push('Identifiant porté par plusieurs éléments de l’IFC : le rapprochement n’est pas sûr');
    else if (finding.reason === 'unit') notes.push('L’unité d’une des deux valeurs n’est pas écrite : elles ne diffèrent que d’une puissance de dix');
    else if (finding.reason === 'untranslated') notes.push('La valeur de la maquette n’a pas d’équivalent connu dans l’IFC');
    if (elsewhere) notes.push(`L’IFC a une valeur sous « ${elsewhere.path} » : ${formatValue(elsewhere.value.value)}`);
    return {
      property: requirement.property, required: requiredText(requirement),
      sourceValue: !source ? '' : finding.source < 0 ? 'élément absent' : unknown ? 'correspondance inconnue' : show(found, 'absent ou vide'),
      sourceName: found?.path === ELEMENT_NAME ? 'Nom' : found?.path ?? (unknown || !resolved.source ? '' : resolved.source.names.join(' ou ')),
      exportValue: !exported ? '' : finding.export < 0 ? 'élément absent' : show(written, 'absent'),
      note: notes.join('. '),
    };
  };
  const side = (finding: DeliveryFinding): [DeliverySide, number] => (finding.source >= 0 ? [source!, finding.source] : [exported!, finding.export]);

  return {
    findings, counts, rules: summaries, matched, onlySource, onlyExport,
    general: generalChecks(source, exported, couples, onlySource, onlyExport, classOf),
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

// --- Contrôles généraux ----------------------------------------------------------------------------------------------------------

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
