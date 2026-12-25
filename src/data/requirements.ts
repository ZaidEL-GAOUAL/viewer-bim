// Propriétés requises : une liste de règles (« pour ces éléments, ces propriétés doivent avoir une valeur ») vérifiée sur les
// métadonnées, et la lecture d'un fichier IDS 1.0 de buildingSMART (facettes entité, attribut, propriété ; valeurs simples et
// restrictions, voir valueRule.ts). Ce qu'un IDS demande et que ce module ne sait pas vérifier est listé, jamais ignoré en silence.
// Aucun nom de propriété n'est connu ici : la correspondance IFC → propriétés du viewer est une donnée (data/presets).

import { isMissing, matchesCondition, valueAt, type ElementIdentity, type RuleCondition } from './conditions.ts';
import { PATH_SEP, formatValue, type PropValue, type PropertyStore } from './metadata.ts';
import { unitOf, type Comparable } from './propertyNames.ts';
import { csvCell } from './text.ts';
import { isValueType } from '../ifc/dataTypes.ts';
import { isNumeric, isOpen, matchesName, readRule, ruleText, testType, testValue, unknownType, type ValueRule, type ValueVerdict } from './valueRule.ts';
import { child, parseXml, type XmlNode } from './xml.ts';
import { patternWork } from './xsdPattern.ts';

/**
 * Des propriétés désignées par une restriction sur leur nom ou sur celui de leur jeu : elle peut en désigner plusieurs sur un même
 * élément. La documentation d'IDS 1.0 ne dit pas quoi en faire ; la règle suivie est celle d'IfcTester, l'outil de vérification
 * d'IfcOpenShell : il en faut au moins une, toutes celles que l'élément porte doivent convenir, et chaque jeu désigné que
 * l'élément porte doit avoir la propriété.
 */
export interface NameRule {
  /** Des propriétés du viewer, une à une : les attributs IFC désignés. */
  paths?: string[];
  /** Le jeu de propriétés et le nom de la propriété. */
  set?: ValueRule;
  name?: ValueRule;
  /** Un groupe du viewer qui n'est pas un jeu de propriétés de l'IFC (les classifications). */
  except?: string;
}

/** Ce qu'une facette d'IDS ajoute à une propriété et à sa valeur simple. */
interface Facet {
  /** La valeur demandée par un IDS, unité comprise ; une règle vide : toute valeur renseignée. */
  expected?: ValueRule;
  /** `property` est alors un texte à montrer, pas le nom d'une propriété. */
  names?: NameRule;
  /** Une valeur conforme suffit, parmi celles de l'élément (ses matériaux, ses classifications). */
  any?: true;
  /** Le type que la valeur doit avoir dans l'IFC (« IFCLABEL »). Une propriété de la maquette n'en a pas. */
  dataType?: string;
}

export interface Requirement extends Facet {
  property: string;
  /** Valeur exigée ; absente, sans `expected` : seule la présence compte. */
  value?: PropValue;
  /** `required` : doit être renseignée ; `prohibited` : doit être absente ; `optional` : si elle est renseignée, elle vaut `value`. */
  cardinality: 'required' | 'optional' | 'prohibited';
  /** Pourquoi cette exigence ne peut pas être vérifiée ; seulement pour un appelant qui le dit élément par élément (`IdsScope`). */
  unverified?: string;
}

export interface RequirementCondition extends RuleCondition, Facet {}

export interface RequirementRule {
  name: string;
  /** Les éléments concernés : toutes les conditions (ET) ; vide : tous les éléments. */
  applies: RequirementCondition[];
  requirements: Requirement[];
  /** Combien d'éléments la règle doit concerner ; `max` à null : sans limite, à 0 : aucun ne doit exister. */
  occurs?: { min: number; max: number | null };
  /** Les versions d'IFC pour lesquelles l'IDS a écrit la règle (« IFC2X3 », « IFC4X3_ADD2 ») ; rien s'il ne le dit pas. */
  versions?: string[];
}

/** Un manquement : la règle (son rang), l'élément, la propriété, ce qui est requis et ce qui est en place. */
export interface Failure {
  rule: number;
  element: number;
  property: string;
  required: string;
  actual: string;
  /** `required` : une valeur à saisir corrige le manquement. */
  cardinality: Requirement['cardinality'];
  /** `property` est une restriction (« motif Pset_.* / Feu »), pas le nom d'une propriété où écrire. */
  several?: true;
}

/** Ce qui est demandé, en clair : « renseignée », « REI 120 », « vide ou au moins 0,2 m ». */
export function requiredText({ value, expected, cardinality }: Pick<Requirement, 'value' | 'expected' | 'cardinality'>): string {
  const wanted = expected && !isOpen(expected) ? ruleText(expected) : value === undefined ? '' : formatValue(value);
  if (cardinality === 'prohibited') return !wanted ? 'absente' : `différente de ${expected && !expected.simple ? ': ' : ''}${wanted}`;
  if (cardinality === 'optional') return wanted ? `vide ou ${wanted}` : 'facultative';
  return wanted || 'renseignée';
}

// ------------------------------------------------------------------ propriétés désignées par une restriction

/** Un nom de jeu peut contenir « / » : toutes les façons de couper un chemin en un jeu et une propriété. */
function* splits(path: string): Generator<[set: string, name: string]> {
  for (let at = path.indexOf(PATH_SEP); at >= 0; at = path.indexOf(PATH_SEP, at + 1)) yield [path.slice(0, at), path.slice(at + PATH_SEP.length)];
}

export interface Named {
  paths: string[];
  /** Les jeux désignés, qu'ils aient ou non la propriété. */
  sets: string[];
}

/** Le travail au plus pour comparer un motif à tous les noms d'un modèle : quelques dixièmes de seconde. */
const NAME_WORK = 2e7;

/** Les propriétés et les jeux désignés, parmi ceux du modèle ; null si le motif est trop long à évaluer sur tant de noms. */
export function namedProperties({ paths, set, name, except }: NameRule, available: readonly string[]): Named | null {
  if (paths) return { paths: paths.filter((path) => available.includes(path)), sets: [] };
  if (!set || !name) return { paths: [], sets: [] };
  const designated = new Map<string, boolean>(), found: string[] = [], start = patternWork.steps;
  const isSet = (text: string): boolean => {
    let known = designated.get(text);
    if (known === undefined) designated.set(text, (known = text !== except && matchesName(set, text)));
    return known;
  };
  for (const path of available) {
    if ([...splits(path)].filter(([group]) => isSet(group)).some(([, item]) => matchesName(name, item))) found.push(path);
    if (patternWork.steps - start > NAME_WORK) return null;
  }
  return { paths: found, sets: [...designated].flatMap(([text, known]) => (known ? [text] : [])) };
}

/** Les chemins écrits en toutes lettres : un jeu et un nom donnés chacun par une valeur ou une liste. */
export function listedProperties({ paths, set, name }: NameRule): string[] {
  if (paths) return paths;
  const listed = (rule?: ValueRule) => (rule?.oneOf && !rule.patterns ? rule.oneOf : []);
  return listed(set).flatMap((group) => listed(name).map((item) => group + PATH_SEP + item)).slice(0, 200);
}

export interface FacetVerdict extends Omit<ValueVerdict, 'verdict'> {
  /** `yes` : la facette est satisfaite ; `unknown` : l'unité ou la valeur ne permet pas de le dire. */
  met: 'yes' | 'no' | 'unknown';
  /** Vrai si l'élément porte au moins une des propriétés désignées. */
  present: boolean;
  unit?: boolean;
  /** Seul le type de la valeur ne convient pas : celui qui est écrit. */
  typed?: string;
  /** La valeur qui décide. */
  value?: Comparable;
}

/** Une facette sur un élément : les propriétés désignées qu'il porte, et leur valeur. */
export function judgeFacet({ expected = {}, any, dataType }: Facet, { paths, sets }: Named, read: (path: string) => Comparable | undefined, hasSet: (set: string) => boolean): FacetVerdict {
  const found = paths.flatMap((path) => {
    const value = read(path);
    if (!value || isMissing(value.value)) return [];
    const verdict: ValueVerdict & { typed?: string } = testValue(expected, value, any);
    if (!dataType || verdict.verdict === 'different') return [{ path, value, ...verdict }];
    const type = testType(dataType, value);
    if (type.verdict === 'different') return [{ path, value, verdict: 'different' as const, typed: type.found }];
    return [{ path, value, ...(type.verdict === 'unknown' ? { verdict: 'unknown' as const, why: type.why } : verdict) }];
  });
  if (found.length === 0) return { met: 'no', present: false };
  const say = (item: (typeof found)[number], met: FacetVerdict['met']): FacetVerdict => ({ met, present: true, value: item.value, ...(item.verdict === 'unit' ? { unit: true } : {}), ...(item.why ? { why: item.why } : {}), ...(item.typed ? { typed: item.typed } : {}) });
  const same = found.find(({ verdict }) => verdict === 'same'), different = found.find(({ verdict, typed }) => verdict === 'different' && !typed) ?? found.find(({ verdict }) => verdict === 'different'), undecided = found.find(({ verdict }) => verdict === 'unit' || verdict === 'unknown');
  if (any) return same ? say(same, 'yes') : undecided ? say(undecided, 'unknown') : say(found[0], 'no');
  if (different) return say(different, 'no');
  if (sets.some((set) => hasSet(set) && !found.some(({ path }) => path.startsWith(set + PATH_SEP)))) return { met: 'no', present: true };
  return undecided ? say(undecided, 'unknown') : say(found[0], 'yes');
}

// ------------------------------------------------------------------ vérification

/** Vérifie les règles sur les éléments donnés (tous par défaut). Pur : ne lit que les propriétés. */
export function checkRequirements(store: PropertyStore, rules: readonly RequirementRule[], identity?: ElementIdentity, elements?: Iterable<number>, undecided?: Map<string, number>): Failure[] {
  const job = checkRequirementsJob(store, rules, identity, elements, undefined, undecided);
  for (;;) {
    const next = job.next();
    if (next.done) return next.value;
  }
}

/** Au-delà de ce travail sur des motifs, une pause : quelques millisecondes. */
export const PATTERN_SLICE = 200_000;

/**
 * `checkRequirements` par tranches (voir `runSliced`) : une pause, avec l'avancement de 0 à 1, toutes les `budget` vérifications
 * d'élément. `undecided` reçoit ce qui n'a pas pu être jugé (« règle : propriété : raison ») et le nombre d'éléments.
 */
export function* checkRequirementsJob(store: PropertyStore, rules: readonly RequirementRule[], identity?: ElementIdentity, elements?: Iterable<number>, budget = 20_000, undecided?: Map<string, number>): Generator<number, Failure[], unknown> {
  const failures: Failure[] = [];
  const indices = elements ? [...elements] : Array.from({ length: store.count }, (_, i) => i);
  const named = new Map<Facet, Named | null>();
  const judge = (element: number, facet: Facet & { property: string }): FacetVerdict => {
    let known = named.get(facet);
    if (known === undefined) named.set(facet, (known = facet.names ? namedProperties(facet.names, facet.names.paths ?? store.paths) : { paths: [facet.property], sets: [] }));
    if (!known) return { met: 'unknown', present: false, why: 'le motif donné pour le nom est trop long à évaluer sur toutes les propriétés' };
    return judgeFacet(facet, known, (path) => {
      const value = valueAt(store, identity, element, path);
      return value === undefined ? undefined : { value, unit: unitOf(path) };
    }, (set) => Object.keys(store.propsOf(element) ?? {}).some((path) => path.startsWith(set + PATH_SEP)));
  };
  const doubt = (rule: RequirementRule, property: string, why = 'l’unité de la valeur n’est pas connue') => {
    const text = `« ${rule.name} » : « ${property} » : ${why}`;
    undecided?.set(text, (undecided.get(text) ?? 0) + 1);
  };
  let work = 0, steps = patternWork.steps;
  for (const [r, rule] of rules.entries()) {
    for (const [k, element] of indices.entries()) {
      if (++work >= budget || patternWork.steps - steps > PATTERN_SLICE) {
        work = 0;
        steps = patternWork.steps;
        yield (r * indices.length + k) / (rules.length * indices.length);
      }
      const concerned = rule.applies.every((condition) => {
        if (!condition.expected && !condition.names) return matchesCondition(valueAt(store, identity, element, condition.property), condition);
        const { met, why } = judge(element, condition);
        if (met === 'unknown') doubt(rule, condition.property, why);
        return met === 'yes';
      });
      if (!concerned) continue;
      for (const requirement of rule.requirements) {
        const { property, cardinality } = requirement;
        let fails: boolean, actual: PropValue | undefined;
        if (requirement.expected || requirement.names) {
          const { met, present, value, why } = judge(element, requirement);
          actual = value?.value;
          if (met === 'unknown') doubt(rule, property, why);
          fails = cardinality === 'required' ? met === 'no' : cardinality === 'prohibited' ? met === 'yes' : present && met === 'no';
        } else {
          actual = valueAt(store, identity, element, property);
          const missing = isMissing(actual);
          const equal = requirement.value === undefined || matchesCondition(actual, { property, op: 'equals', value: requirement.value });
          fails = cardinality === 'required' ? missing || !equal : cardinality === 'prohibited' ? !missing && equal : !missing && !equal;
        }
        if (fails) failures.push({ rule: r, element, property, required: requiredText(requirement), actual: formatValue(actual), cardinality, ...(requirement.names ? { several: true as const } : {}) });
      }
    }
  }
  return failures;
}

// ------------------------------------------------------------------ liste simple

/**
 * Une règle par ligne : `éléments -> propriétés`. Les éléments : `*` (tous) ou `Propriété = valeur` ; les propriétés, séparées
 * par `;`, chacune seule (doit être renseignée) ou `Propriété = valeur`. Une ligne vide ou commençant par `#` est ignorée.
 */
export function parseRequirementList(text: string): RequirementRule[] {
  const rules: RequirementRule[] = [];
  text.split(/\r?\n/).forEach((raw, line) => {
    const content = raw.trim();
    if (!content || content.startsWith('#')) return;
    const match = /^(.*?)\s*(?:->|=>|→)\s*(.*)$/.exec(content);
    if (!match) throw new Error(`Ligne ${line + 1} : « éléments -> propriétés » attendu (par exemple « Catégorie = Mur -> Résistance au feu »).`);
    const pair = (part: string): [string, string | undefined] => {
      const at = part.indexOf('=');
      return at < 0 ? [part.trim(), undefined] : [part.slice(0, at).trim(), part.slice(at + 1).trim()];
    };
    const target = match[1].trim();
    const applies: RuleCondition[] = [];
    if (target && target !== '*') {
      const [property, value] = pair(target);
      if (!property || value === undefined) throw new Error(`Ligne ${line + 1} : les éléments s’écrivent « Propriété = valeur » ou « * ».`);
      applies.push({ property, op: 'equals', value });
    }
    const requirements = match[2].split(';').map((part) => part.trim()).filter(Boolean).map((part): Requirement => {
      const [property, value] = pair(part);
      return value === undefined || value === '' ? { property, cardinality: 'required' } : { property, value, cardinality: 'required' };
    });
    if (requirements.length === 0) throw new Error(`Ligne ${line + 1} : aucune propriété requise après « -> ».`);
    rules.push({ name: content, applies, requirements });
  });
  return rules;
}

// ------------------------------------------------------------------ IDS

/** Correspondance entre l'IFC et les propriétés du viewer (le préréglage IFC de data/presets). */
export interface IdsMapping {
  /** Propriété qui porte la classe IFC (facette entité). */
  classProperty: string;
  /** Propriété qui porte le type prédéfini, si le modèle en a une. */
  predefinedTypeProperty?: string;
  /** Attribut IFC → propriété du viewer (`#nom` pour le nom affiché). */
  attributes?: Record<string, string>;
  /** Propriété qui porte les matériaux, si l'appelant sait les vérifier ; sans elle, une facette matériau est listée comme non lue. */
  materialProperty?: string;
  /** Groupe qui porte les classifications (« groupe / système » = code), aux mêmes conditions. */
  classificationProperty?: string;
}

/** Les attributs IFC des ouvrages : un motif de nom qui en désigne un que le viewer ne lit pas ne peut pas être vérifié en entier. */
const ATTRIBUTES = ['GlobalId', 'OwnerHistory', 'Name', 'Description', 'ObjectType', 'ObjectPlacement', 'Representation', 'Tag', 'PredefinedType', 'LongName', 'CompositionType', 'OverallHeight', 'OverallWidth', 'OperationType', 'PartitioningType',
  'UserDefinedOperationType', 'UserDefinedPartitioningType', 'ElevationWithFlooring', 'NumberOfRisers', 'NumberOfTreads', 'RiserHeight', 'TreadLength', 'NumberOfRiser', 'SteelGrade', 'NominalDiameter', 'NominalLength', 'CrossSectionArea', 'BarLength', 'AssemblyPlace'];

/**
 * Ce que sait faire un appelant qui contrôle élément par élément : dire « non vérifié » pour l'un d'eux, connaître l'unité et le type
 * de chaque valeur, la version de l'IFC, compter les éléments d'une règle. Tout ce que l'IDS demande lui est alors rendu ; sans
 * cela, ce qui ne se vérifie pas dans les propriétés affichées est listé dans `unsupported`.
 */
export interface IdsScope {
  /** Les classes IFC connues ; `seen` : ses objets font partie de ceux que l'appelant contrôle. */
  classes: readonly { name: string; seen: boolean }[];
}

/**
 * Lit un fichier IDS 1.0 : une règle par spécification. Les facettes entité, attribut et propriété sont reprises, noms et valeurs
 * donnés simplement ou par une restriction ; le reste (partOf, ce qui ne s'évalue pas) est listé dans
 * `unsupported`. Une spécification dont l'applicabilité ne peut pas être lue est écartée, listée et comptée dans `skipped`.
 */
export function parseIds(xml: string, mapping: IdsMapping, scope?: IdsScope): { title: string; rules: RequirementRule[]; unsupported: string[]; skipped: number } {
  const root = child(parseXml(xml), 'ids');
  if (!root) throw new Error('Ce fichier n’est pas un IDS : l’élément <ids> manque.');
  const unsupported = new Set<string>();
  const rules: RequirementRule[] = [];
  const announced = new Set<string>();
  let skipped = 0;
  const specifications = child(root, 'specifications')?.children.filter((node) => node.name === 'specification') ?? [];
  for (const [index, specification] of specifications.entries()) {
    const name = specification.attributes.name || `Spécification ${index + 1}`;
    const versions = (specification.attributes.ifcVersion ?? '').toUpperCase().split(/\s+/).filter(Boolean);
    versions.forEach((version) => announced.add(version));
    if (scope && versions.length === 0) unsupported.add(`« ${name} » : la règle ne dit pas pour quelle version d’IFC elle est prévue ; elle est appliquée`);
    /** Une facette ne se lit pas : la raison remplace l'exigence, ou rejoint la liste. */
    class Unread extends Error {
      readonly property: string;
      constructor(property: string, reason: string) {
        super(reason);
        this.property = property;
      }
    }
    /** Un nom : une règle s'il est donné par une restriction, sinon le texte. */
    const named = (node: XmlNode | undefined, what: string): ValueRule => {
      if (!node) throw new Unread('', `${what} manque`);
      const rule = readRule(node, 'IFCLABEL');
      if (rule.unverified || rule.simple && !rule.oneOf![0]) throw new Unread('', `${what} : ${rule.unverified ?? 'nom vide'}`);
      return rule;
    };

    /** La valeur demandée, dans la forme que l'appelant sait vérifier. `restricted` : le nom est donné par une restriction. */
    const valued = (node: XmlNode | undefined, property: string, dataType?: string, restricted = false): Pick<Requirement, 'value' | 'expected' | 'unverified'> => {
      if (!node) return {};
      const rule = readRule(node, dataType);
      if (scope) return { expected: rule, ...(rule.unverified ? { unverified: rule.unverified } : {}) };
      if (rule.simple && !restricted) return { value: rule.oneOf![0] };
      if (rule.unverified) throw new Unread(property, rule.unverified);
      if (isNumeric(rule) && rule.type !== 'plain') throw new Unread(property, `valeur demandée dans l’unité du système international (${ruleText(rule)}), l’unité des propriétés affichées n’est pas connue`);
      return { expected: rule };
    };

    /** Une facette en conditions (applicabilité) ou en exigences. */
    const facet = (node: XmlNode, applicability: boolean): Requirement[] => {
      const cardinality = (applicability ? 'required' : node.attributes.cardinality ?? 'required') as Requirement['cardinality'];
      if (!['required', 'optional', 'prohibited'].includes(cardinality)) throw new Unread('', `cardinalité « ${cardinality} » inconnue`);
      if (node.name === 'entity') {
        const entity = named(child(node, 'name'), 'la classe');
        const classes = scope?.classes.filter((item) => matchesName(entity, item.name.toUpperCase())) ?? [];
        if (scope && applicability) {
          const unseen = classes.filter(({ seen }) => !seen).map((item) => item.name);
          if (classes.length === 0) throw new Unread('', `« ${ruleText(entity)} » ne désigne aucune classe IFC connue du viewer`);
          if (unseen.length === classes.length) throw new Unread('', `« ${ruleText(entity)} » : le viewer ne contrôle que les ouvrages, les équipements et les locaux`);
          if (unseen.length > 0) unsupported.add(`« ${name} » : la règle vise aussi des objets que le viewer ne contrôle pas (${unseen.slice(0, 5).join(', ')}${unseen.length > 5 ? '…' : ''})`);
        }
        const out: Requirement[] = [{ property: mapping.classProperty, ...(entity.simple ? { value: entity.oneOf![0] } : { expected: { ...entity, upper: true } }), cardinality: 'required' }];
        const type = child(node, 'predefinedType');
        if (!type) return out;
        const predefined = named(type, 'le type prédéfini');
        if (!mapping.predefinedTypeProperty) throw new Unread('', `type prédéfini « ${ruleText(predefined)} » sans propriété correspondante dans le viewer`);
        // Le viewer garde le type écrit par l'utilisateur à la place de USERDEFINED, et rien pour NOTDEFINED.
        const special = scope && ['USERDEFINED', 'NOTDEFINED'].find((item) => matchesName(predefined, item));
        if (special && !predefined.patterns?.includes('.*')) throw new Unread(mapping.predefinedTypeProperty, `le type prédéfini « ${special} » ne se distingue pas dans les propriétés lues`);
        out.push({ property: mapping.predefinedTypeProperty, ...(predefined.simple ? { value: predefined.oneOf![0] } : { expected: predefined }), cardinality: 'required' });
        return out;
      }
      if (node.name === 'attribute') {
        const attribute = named(child(node, 'name'), 'le nom d’attribut');
        const { attributes = {} } = mapping;
        const listed = attribute.simple || attribute.oneOf && !attribute.patterns ? attribute.oneOf! : ATTRIBUTES.filter((item) => matchesName(attribute, item));
        const unmapped = listed.filter((item) => !Object.hasOwn(attributes, item));
        if (attribute.simple && unmapped.length > 0) throw new Unread('', `attribut IFC « ${unmapped[0]} » sans propriété correspondante dans le viewer`);
        if (unmapped.length > 0) throw new Unread(`Attribut ${ruleText(attribute)}`, `le nom désigne des attributs IFC que le viewer ne lit pas (${unmapped.slice(0, 5).join(', ')}${unmapped.length > 5 ? '…' : ''})`);
        if (listed.length === 0) throw new Unread(`Attribut ${ruleText(attribute)}`, 'le nom ne désigne aucun attribut IFC connu du viewer');
        const paths = listed.map((item) => attributes[item]), property = attribute.simple ? paths[0] : `Attribut ${ruleText(attribute)}`;
        return [{ property, ...(attribute.simple ? {} : { names: { paths } }), ...valued(child(node, 'value'), property, 'IFCLABEL', !attribute.simple), cardinality }];
      }
      if (node.name === 'property') {
        const set = named(child(node, 'propertySet'), 'le jeu de propriétés'), base = named(child(node, 'baseName'), 'le nom de propriété');
        const property = `${ruleText(set)}${PATH_SEP}${ruleText(base)}`, { dataType } = node.attributes;
        const restricted = !set.simple || !base.simple, value = valued(child(node, 'value'), property, dataType, restricted);
        return [{ property, ...(restricted ? { names: { set, name: base, ...(mapping.classificationProperty ? { except: mapping.classificationProperty } : {}) } } : {}), ...value, cardinality }];
      }
      if (node.name === 'material' && mapping.materialProperty) {
        const value = valued(child(node, 'value'), mapping.materialProperty, 'IFCLABEL');
        return [{ property: mapping.materialProperty, ...value, ...(value.expected ? { any: true } : {}), cardinality }];
      }
      if (node.name === 'classification' && mapping.classificationProperty) {
        const group = mapping.classificationProperty, given = child(node, 'system');
        if (!given && !scope) throw new Unread('', 'classification demandée sans dire laquelle, non vérifiée');
        const system: ValueRule = given ? named(given, 'le système de classification') : {};
        const property = `${group}${PATH_SEP}${given ? ruleText(system) : 'tout système'}`;
        const value = valued(child(node, 'value'), property, 'IFCLABEL', !system.simple), names = system.simple ? undefined : { set: { oneOf: [group] }, name: system };
        return [{ property, ...(names ? { names } : {}), ...value, ...(names || value.expected ? { any: true } : {}), cardinality }];
      }
      throw new Unread(node.name === 'partOf' ? 'Lien avec un autre objet (partOf)' : node.name, `facette « ${node.name} » non prise en charge`);
    };
    /** La même, avec le type de donnée demandé : seul un appelant qui lit l'IFC peut le vérifier. */
    const typedFacet = (node: XmlNode, applicability: boolean): Requirement[] => {
      const found = facet(node, applicability), dataType = node.attributes.dataType?.trim().toUpperCase();
      if (!dataType) return found;
      if (!scope) unsupported.add(`« ${name} » : type de données (${node.attributes.dataType}) non vérifié`);
      else if (!isValueType(dataType)) unsupported.add(`« ${name} » : ${unknownType(dataType)}`);
      return scope ? found.map((item) => ({ ...item, dataType })) : found;
    };
    const refuse = (error: unknown): Unread => {
      if (!(error instanceof Unread)) throw error;
      return error;
    };
    const list = ({ property, message }: Unread) => unsupported.add(`« ${name} » : ${property && !message.startsWith('facette') ? `« ${property} » : ` : ''}${message}`);

    const applicability = child(specification, 'applicability');
    const applies: RequirementCondition[] = [];
    let readable = true;
    for (const node of applicability?.children ?? []) {
      try {
        for (const { property, value, expected, names, any, dataType, unverified } of typedFacet(node, true)) {
          if (unverified) throw new Unread(property, unverified);
          // Avec les unités, une condition simple sur une propriété se compare comme une exigence ; la classe reste comparée par son nom.
          const rule = expected ?? (names || scope && property !== mapping.classProperty && value === undefined ? {} : undefined);
          applies.push({ property, op: value === undefined ? 'present' : 'equals', ...(value === undefined ? {} : { value }), ...(rule ? { expected: rule } : {}), ...(names ? { names } : {}), ...(any ? { any } : {}), ...(dataType ? { dataType } : {}) });
        }
      } catch (error) {
        list(refuse(error));
        readable = false;
      }
    }
    if (!readable) {
      skipped++;
      unsupported.add(`« ${name} » : spécification non vérifiée, son applicabilité utilise ce que le viewer ne sait pas lire`);
      continue;
    }

    // Sans `minOccurs` écrit, rien n'est exigé : IDS n'admet que les couples (1, sans limite), (0, sans limite) et (0, 0).
    const count = (text: string | undefined) => (text !== undefined && /^\d+$/.test(text) ? Number(text) : null);
    const min = count(applicability?.attributes.minOccurs) ?? 0, max = count(applicability?.attributes.maxOccurs);
    const occurs = min > 0 || max !== null ? { min, max } : undefined;
    if (occurs && !scope) unsupported.add(`« ${name} » : ${occursText(occurs)} demandé, non vérifié ici : voir « Contrôle avant livraison »`);

    const requirements: Requirement[] = [];
    // Aucun élément ne doit exister : la documentation d'IDS dit que les exigences sont alors ignorées.
    for (const node of scope && max === 0 ? [] : child(specification, 'requirements')?.children ?? []) {
      try {
        requirements.push(...typedFacet(node, false));
      } catch (error) {
        const { property, message } = refuse(error);
        if (scope) requirements.push({ property: property || node.name, cardinality: 'required', unverified: message });
        else list(error as Unread);
      }
    }
    if (requirements.length > 0 || scope && occurs) rules.push({ name, applies, requirements, ...(scope && occurs ? { occurs } : {}), ...(scope && versions.length > 0 ? { versions } : {}) });
  }
  if (!scope && announced.size > 0) unsupported.add(`version d’IFC prévue par les règles (${[...announced].join(', ')}) non comparée ici à celle du modèle : voir « Contrôle avant livraison »`);
  return { title: child(child(root, 'info'), 'title')?.text.trim() ?? '', rules, unsupported: [...unsupported], skipped };
}

/** « au moins 1 élément », « aucun élément », « entre 2 et 5 éléments ». */
export function occursText({ min, max }: NonNullable<RequirementRule['occurs']>): string {
  const items = (count: number) => `${count} élément${count > 1 ? 's' : ''}`;
  if (max === 0) return 'aucun élément';
  if (max === null) return `au moins ${items(min)}`;
  return min === 0 ? `au plus ${items(max)}` : min === max ? items(min) : `entre ${min} et ${items(max)}`;
}

// ------------------------------------------------------------------ rapport

/** Le rapport en CSV (séparateur « ; », pour un tableur réglé en français) : une ligne par manquement. */
export function failuresCsv(failures: readonly Failure[], rules: readonly RequirementRule[], keys: readonly string[], labelOf: (element: number) => string): string {
  const lines = [['Règle', 'Élément', 'Identifiant', 'Propriété', 'Requis', 'Valeur actuelle'].join(';')];
  for (const failure of failures) {
    lines.push([rules[failure.rule]?.name ?? '', labelOf(failure.element), keys[failure.element] ?? '', failure.property, failure.required, failure.actual].map((cell) => csvCell(cell)).join(';'));
  }
  return lines.join('\r\n');
}
