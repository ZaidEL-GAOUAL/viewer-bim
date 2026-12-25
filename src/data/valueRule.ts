// Ce qu'un IDS 1.0 exige d'une valeur ou d'un nom : une valeur simple (`ids:simpleValue`) ou une restriction de XML Schema
// (`xs:restriction`) : liste de valeurs, motifs, bornes, longueurs. Des facettes de sortes différentes s'ajoutent ; plusieurs valeurs
// énumérées, ou plusieurs motifs, sont des alternatives.
//
// Ce qui ne peut pas être évalué (un motif hors syntaxe, une facette inconnue, une unité qui n'est pas dite) n'est jamais jugé : la
// règle ou le verdict porte sa raison.

import { isValueType, typeText } from '../ifc/dataTypes.ts';
import { isPlainType, isTextType, measureKind, SI_SYMBOLS } from '../ifc/measures.ts';
import { measure, sameText, sameValue, type Comparable } from './propertyNames.ts';
import { fold } from './text.ts';
import type { XmlNode } from './xml.ts';
import { MAX_TEXT, PatternError, compilePattern } from './xsdPattern.ts';

export interface ValueRule {
  /** Une de ces valeurs. */
  oneOf?: string[];
  /** Vrai pour une valeur simple : si la propriété en a plusieurs, une seule suffit. */
  simple?: true;
  /** Un de ces motifs, sur la valeur entière. */
  patterns?: string[];
  min?: { value: number; exclusive: boolean };
  max?: { value: number; exclusive: boolean };
  minLength?: number;
  maxLength?: number;
  /** Ce que mesure la valeur, d'après le type annoncé par l'IDS : le nombre demandé est dans l'unité du système international. */
  measure?: string;
  /** Le type annoncé est un texte, ou un nombre sans unité. Sans `measure` ni `type`, l'IDS ne dit pas ce qu'est la valeur. */
  type?: 'text' | 'plain';
  /** Le nom d'une classe : en capitales dans un IDS, « IfcWall » dans les propriétés. */
  upper?: true;
  /** Pourquoi la règle ne peut pas être évaluée. */
  unverified?: string;
}

/** `unit` : l'unité de la valeur n'est pas connue ; `unknown` : la valeur ne peut pas être jugée, `why` dit pourquoi. */
export interface ValueVerdict {
  verdict: 'same' | 'different' | 'unit' | 'unknown';
  why?: string;
}
const SAME: ValueVerdict = { verdict: 'same' }, DIFFERENT: ValueVerdict = { verdict: 'different' }, UNIT: ValueVerdict = { verdict: 'unit' };

const compiled = new Map<string, ReturnType<typeof compilePattern>>();
const matcher = (pattern: string) => {
  let found = compiled.get(pattern);
  if (!found) {
    if (compiled.size > 500) compiled.clear();
    compiled.set(pattern, (found = compilePattern(pattern)));
  }
  return found;
};

const number = (text: string | undefined): number | undefined => (text !== undefined && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim()) ? Number(text) : undefined);

// --- Lecture ---------------------------------------------------------------------------------------------------------------------

/** Lit une valeur d'IDS (`<ids:value>`, `<ids:name>`, `<ids:baseName>`…). `dataType` : le type IFC annoncé, s'il y en a un. */
export function readRule(node: XmlNode, dataType?: string): ValueRule {
  const kind = dataType && measureKind(dataType);
  const rule: ValueRule = kind ? { measure: kind } : !dataType ? {} : isTextType(dataType) ? { type: 'text' } : isPlainType(dataType) ? { type: 'plain' } : {};
  const content = node.children.find(({ name }) => name === 'simpleValue' || name === 'restriction');
  if (!content) return { ...rule, unverified: node.children.length > 0 ? `« ${node.children[0].name} » n’est pas pris en charge` : 'la valeur est vide' };
  if (content.name === 'simpleValue') return { ...rule, oneOf: [content.text.trim()], simple: true };
  for (const { name, attributes: { value } } of content.children) {
    if (name === 'annotation') continue;
    const count = /^\d+$/.test(value?.trim() ?? '') ? Number(value) : undefined, bound = number(value);
    if (value === undefined) rule.unverified ??= `« ${name} » est sans valeur`;
    else if (name === 'enumeration') (rule.oneOf ??= []).push(value);
    else if (name === 'pattern') {
      (rule.patterns ??= []).push(value);
      try {
        matcher(value);
      } catch (error) {
        if (!(error instanceof PatternError)) throw error;
        rule.unverified ??= `le motif « ${value.length > 60 ? `${value.slice(0, 60)}…` : value} » n’a pas pu être évalué : ${error.message}`;
      }
    } else if (name === 'length' || name === 'minLength' || name === 'maxLength') {
      if (count === undefined) rule.unverified ??= `la longueur « ${name} = ${value} » n’est pas un nombre`;
      if (name !== 'maxLength') rule.minLength = count;
      if (name !== 'minLength') rule.maxLength = count;
    } else if (/^(?:min|max)(?:In|Ex)clusive$/.test(name)) {
      if (bound === undefined) rule.unverified ??= `la borne « ${value} » n’est pas un nombre`;
      else rule[name.startsWith('min') ? 'min' : 'max'] = { value: bound, exclusive: name.endsWith('Exclusive') };
    } else rule.unverified ??= `la restriction « ${name} » n’est pas prise en charge`;
  }
  return rule;
}

/** Vrai si la règle compare des nombres : sans unité connue, elle ne peut rien dire d'une mesure. */
export const isNumeric = ({ oneOf, min, max, type }: ValueRule): boolean => min !== undefined || max !== undefined || type !== 'text' && (oneOf ?? []).some((value) => number(value) !== undefined);

/** Vrai si toute valeur renseignée convient. */
export const isOpen = ({ oneOf, patterns, min, max, minLength, maxLength }: ValueRule): boolean => !oneOf && !patterns && !min && !max && minLength === undefined && maxLength === undefined;

// --- En clair --------------------------------------------------------------------------------------------------------------------

const orList = (items: readonly string[]): string => (items.length > 8 ? `${items.slice(0, 7).join(', ')}… (${items.length} possibilités)` : [items.slice(0, -1).join(', '), items.at(-1)].filter(Boolean).join(' ou '));

/** Ce qui est demandé, en une expression : « REI 60 ou REI 120 », « au moins 0,2 m ». */
export function ruleText(rule: ValueRule): string {
  const symbol = rule.measure ? SI_SYMBOLS[rule.measure] : undefined;
  const written = (value: number) => `${String(value).replace('.', ',')}${symbol ? ` ${symbol}` : rule.measure ? ' (unité du système international)' : ''}`;
  const parts: string[] = [];
  if (rule.oneOf) parts.push(orList(rule.oneOf.map((value) => (rule.measure && number(value) !== undefined ? written(number(value)!) : value))));
  if (rule.patterns) parts.push(`motif ${orList(rule.patterns)}`);
  if (rule.min) parts.push(`${rule.min.exclusive ? 'plus de' : 'au moins'} ${written(rule.min.value)}`);
  if (rule.max) parts.push(`${rule.max.exclusive ? 'moins de' : 'au plus'} ${written(rule.max.value)}`);
  const characters = (count: number) => `${count} caractère${count > 1 ? 's' : ''}`;
  if (rule.minLength !== undefined && rule.minLength === rule.maxLength) parts.push(characters(rule.minLength));
  else {
    if (rule.minLength !== undefined) parts.push(`au moins ${characters(rule.minLength)}`);
    if (rule.maxLength !== undefined) parts.push(`au plus ${characters(rule.maxLength)}`);
  }
  return parts.join(' et ');
}

// --- Évaluation ------------------------------------------------------------------------------------------------------------------

/** Douze chiffres : 200 mm ramenés au mètre font 0,2, pas 0,20000000000000001. */
const rounded = (value: number): number => Number(value.toPrecision(12));

/** Le nombre à comparer, `unit` si son unité n'est pas connue, `null` si ce n'est pas un nombre. */
function numberIn(rule: ValueRule, found: Comparable): number | 'unit' | null {
  const own = measure(found);
  if (!own) return null;
  if (rule.measure) return own.si !== undefined && own.kind === rule.measure ? rounded(own.si) : 'unit';
  return own.si !== undefined ? rounded(own.si) : own.kind ? 'unit' : own.number;
}

/** L'égalité de deux nombres selon IDS : un millionième de la valeur, plus un millionième. */
const near = (value: number, wanted: number): boolean => Math.abs(value - wanted) < Math.abs(wanted) * 1e-6 + 1e-6;

function oneOf(rule: ValueRule, wanted: readonly string[], found: Comparable): ValueVerdict {
  const text = rule.type === 'text', own = text ? null : numberIn(rule, found);
  let unit = false;
  for (const item of wanted) {
    const value = text || typeof found.value === 'boolean' ? undefined : number(item);
    if (value === undefined || own === null) {
      if (text ? sameText(item, found.value) : sameValue({ value: item }, { value: found.value }) === 'same') return SAME;
    } else if (own === 'unit') unit = true;
    else if (near(own, value)) return SAME;
  }
  return unit ? UNIT : DIFFERENT;
}

function testOne(rule: ValueRule, found: Comparable): ValueVerdict {
  const { patterns, min, max, minLength, maxLength } = rule, { value } = found;
  const verdicts: ValueVerdict[] = [];
  if (rule.oneOf) verdicts.push(oneOf(rule, rule.oneOf, found));
  if (min || max) {
    const own = numberIn(rule, found);
    // La tolérance d'IDS ne vaut que pour l'égalité, pas pour les bornes.
    if (own === 'unit') verdicts.push(UNIT);
    else if (own === null || min && (min.exclusive ? own <= min.value : own < min.value) || max && (max.exclusive ? own >= max.value : own > max.value)) return DIFFERENT;
  }
  if (patterns || minLength !== undefined || maxLength !== undefined) {
    if (typeof value !== 'string') verdicts.push({ verdict: 'unknown', why: 'la règle porte sur un texte, la valeur est un nombre ou un oui/non' });
    else {
      const length = [...value].length;
      if (minLength !== undefined && length < minLength || maxLength !== undefined && length > maxLength) return DIFFERENT;
      if (patterns) {
        const answers = patterns.map((pattern) => matcher(pattern)(rule.upper ? value.toUpperCase() : value));
        if (!answers.includes(true)) verdicts.push(answers.includes(null) ? { verdict: 'unknown', why: `valeur de plus de ${MAX_TEXT} caractères : le motif n’a pas été évalué` } : DIFFERENT);
      }
    }
  }
  return verdicts.find(({ verdict }) => verdict === 'different') ?? verdicts.find(({ verdict }) => verdict !== 'same') ?? SAME;
}

/**
 * La valeur répond-elle à la règle ? Une propriété peut avoir plusieurs valeurs : une seule suffit pour une valeur simple, toutes
 * doivent être entre les bornes. Entre les deux (une liste dont certaines valeurs seulement répondent au motif), la documentation
 * d'IDS ne tranche pas : non vérifié. `any` : une seule suffit toujours (les matériaux d'un élément, ses classifications).
 */
export function testValue(rule: ValueRule, found: Comparable, any = false): ValueVerdict {
  if (rule.unverified) return { verdict: 'unknown', why: rule.unverified };
  if (found.opaque) return isOpen(rule) ? SAME : { verdict: 'unknown', why: found.opaque };
  if (!found.items?.length) return testOne(rule, found);
  const verdicts = found.items.map((item) => testOne(rule, item));
  const same = verdicts.filter(({ verdict }) => verdict === 'same').length;
  if (same === verdicts.length || same > 0 && (any || rule.simple)) return SAME;
  const undecided = verdicts.find(({ verdict }) => verdict === 'unit' || verdict === 'unknown');
  if ((rule.min || rule.max) && verdicts.some(({ verdict }) => verdict === 'different')) return DIFFERENT;
  if (undecided) return undecided;
  return same === 0 ? DIFFERENT : { verdict: 'unknown', why: 'propriété à plusieurs valeurs : certaines seulement conviennent' };
}

/** `found` : le ou les types écrits dans l'IFC, en clair. */
export interface TypeVerdict {
  verdict: 'same' | 'different' | 'unknown';
  found?: string;
  why?: string;
}

/**
 * La valeur a-t-elle le type demandé (`dataType` d'un IDS) ? Le même nom exactement : une « longueur positive » n'est pas une
 * « longueur ». Toutes les valeurs d'une liste ou d'une plage doivent l'avoir ; pour un tableau, une de ses deux colonnes suffit.
 */
export function testType(asked: string, found: Comparable): TypeVerdict {
  const wanted = asked.toUpperCase(), types: readonly (string | undefined)[] = found.types ?? (found.items?.length ? found.items.map(({ type }) => type) : [found.type]);
  const known = [...new Set(types.filter((type): type is string => type !== undefined))], written = known.length > 0 ? { found: known.map(typeText).join(' et ') } : {};
  if (!isValueType(asked)) return { verdict: 'unknown', ...written, why: unknownType(asked) };
  if (found.either ? known.includes(wanted) : types.every((type) => type === wanted)) return { verdict: 'same', ...written };
  if (found.either ? known.length > 0 && !types.includes(undefined) : known.some((type) => type !== wanted)) return { verdict: 'different', ...written };
  return { verdict: 'unknown', why: `l’IFC ne donne pas le type de cette valeur : rien ne dit si c’est celui demandé, ${typeText(asked)}` };
}
export const unknownType = (asked: string): string => `le type de donnée demandé, « ${asked} », n’est pas un type de valeur connu de l’IFC`;

/** Un nom (de jeu, de propriété, de classe) répond-il à la règle ? Comme ailleurs dans le contrôle, un nom écrit en toutes lettres ne tient pas compte de la casse. */
export function matchesName(rule: ValueRule, name: string): boolean {
  if (rule.unverified) return false;
  if (rule.oneOf && !rule.oneOf.some((item) => fold(item) === fold(name))) return false;
  const length = [...name].length;
  if (rule.minLength !== undefined && length < rule.minLength || rule.maxLength !== undefined && length > rule.maxLength || rule.min || rule.max) return false;
  return !rule.patterns || rule.patterns.some((pattern) => matcher(pattern)(name) === true);
}
