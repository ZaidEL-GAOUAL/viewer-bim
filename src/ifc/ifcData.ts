// Les données d'un IFC, sans sa géométrie : les éléments, leurs propriétés (celles du type comprises), les niveaux, la position,
// la classification, les identifiants en double. Écrit pour ce projet, sans bibliothèque : le fichier est lu une fois, en flux ;
// la géométrie est sautée et le reste gardé en octets, décodé à la demande. C'est ce qui permet de contrôler un fichier bien plus
// gros que ce que la conversion en 3D accepte.
//
// Les propriétés portent les mêmes chemins que celles d'un IFC converti par le viewer (pipeline/ifc_to_glb.py, `describe`) :
// « Classe IFC », « Niveau », « Pset_WallCommon / FireRating »… Une même liste d'exigences sert donc aux deux.

import type { Level } from '../data/levels.ts';
import { PATH_SEP, type FlatProps, type PropValue } from '../data/metadata.ts';
import { IFC_CLASSES, type IfcClass } from './classes.ts';
import { measureKind, unitKind } from './measures.ts';
import { StepEnum, StepRef, StepScanner, StepTyped, firstText, parseArguments, type StepSink, type StepValue } from './step.ts';

/** Au-delà, le fichier est refusé : ses propriétés ne tiendraient pas à coup sûr dans la mémoire d'un navigateur. */
export const MAX_IFC_DATA_BYTES = 1e9;

/**
 * Une valeur telle qu'écrite dans l'IFC. `type` : son type (« IFCLABEL »), si le fichier ou la norme le donne ;
 * `kind` : ce qu'elle mesure (voir measures.ts) ; `si` : la même dans l'unité du système
 * international, si le fichier dit son unité ; `items` : chacune de ses valeurs, quand elle en a plusieurs (une liste, des matériaux).
 */
export interface IfcValue {
  value: PropValue;
  type?: string;
  kind?: string;
  si?: number;
  items?: IfcValue[];
}

/** Les valeurs d'une propriété pour tous les éléments : `codes[i]` est 0 (absente) ou le rang + 1 dans `values`. */
export interface IfcColumn {
  path: string;
  codes: Uint32Array<ArrayBuffer>;
  values: IfcValue[];
}

export interface IfcElement {
  key: string;
  label: string;
  /** « IfcWall », à l'orthographe officielle. */
  className: string;
  readonly properties: FlatProps;
}

export interface IfcGeoreference {
  latitude: number;
  longitude: number;
  elevation: number;
  origin: [number, number, number];
  trueNorth: [number, number];
  source: string;
  /** Faux si le fichier ne donne pas le nord vrai : `trueNorth` est alors le nord du projet. */
  northGiven: boolean;
  /** Coordonnées projetées (IfcMapConversion), recopiées telles quelles. */
  projected?: { crs: string | null; eastings: number; northings: number; height: number; xAxis: [number, number]; scale: number };
}

export interface IfcDuplicate {
  key: string;
  /** Les objets qui partagent cet identifiant : « IfcWall · Mur 12 ». */
  objects: string[];
}

export interface IfcCounts {
  /** Ouvrages et équipements, sans les locaux ni les ouvertures. */
  elements: number;
  spaces: number;
  /** Trames, annotations, axes, ports : lus, jamais vérifiés. */
  others: number;
  /** Éléments sans niveau (ni par leur parent, ni par ce qui les contient). */
  withoutLevel: number;
  /** Éléments rangés dans une classification. */
  classified: number;
  /** Instructions de données du fichier. */
  statements: number;
}

export interface IfcData {
  /** « IFC2X3 », « IFC4 », « IFC4X3 »… */
  schema: string;
  /** Le logiciel qui a écrit le fichier, et sa version, tels qu'il se nomme. */
  application: string | null;
  /** La date d'écriture dite par le fichier. */
  written: string | null;
  /** Vrai si le fichier s'arrête avant sa dernière ligne. */
  truncated: boolean;
  /** Éléments et locaux, dans l'ordre du fichier. */
  elements: IfcElement[];
  levels: Level[];
  georeference: IfcGeoreference | null;
  /** Les classifications citées : « Uniclass 2015 ». */
  classifications: string[];
  duplicates: IfcDuplicate[];
  counts: IfcCounts;
  /** Les propriétés présentes et leur nombre d'éléments. */
  paths(): { path: string; count: number }[];
  /** Les valeurs des propriétés demandées. « Pset_WallCommon / », sans nom de propriété : l'élément porte-t-il ce jeu ? */
  columns(paths: readonly string[]): IfcColumn[];
}

/** Le fichier ne peut pas être lu : le message s'adresse à l'utilisateur. */
export class IfcReadError extends Error {}

// --- Les classes, reconnues sur les octets ---------------------------------------------------------------------------------------

const NAME_BYTES = IFC_CLASSES.map(({ name }) => new TextEncoder().encode(name.toUpperCase()));
const SLOTS = 2048;
const slots = new Int16Array(SLOTS).fill(-1);
const upper = (c: number): number => (c >= 97 && c <= 122 ? c - 32 : c);
const slotOf = (hash: number): number => (hash ^ (hash >>> 11)) & (SLOTS - 1);
NAME_BYTES.forEach((bytes, code) => {
  let hash = 0;
  for (const c of bytes) hash = (hash * 31 + c) | 0;
  let slot = slotOf(hash);
  while (slots[slot] >= 0) slot = (slot + 1) & (SLOTS - 1);
  slots[slot] = code;
});

/** Le rang de la classe dans `IFC_CLASSES`, ou -1. */
function classCode(buffer: Uint8Array, start: number, end: number): number {
  let hash = 0;
  for (let p = start; p < end; p++) hash = (hash * 31 + upper(buffer[p])) | 0;
  for (let slot = slotOf(hash); slots[slot] >= 0; slot = (slot + 1) & (SLOTS - 1)) {
    const name = NAME_BYTES[slots[slot]];
    if (name.length !== end - start) continue;
    let i = 0;
    while (i < name.length && name[i] === upper(buffer[start + i])) i++;
    if (i === name.length) return slots[slot];
  }
  return -1;
}

const CODES = new Map(IFC_CLASSES.map(({ name }, code) => [name.slice(3), code]));
const code = (name: string): number => CODES.get(name)!;

// --- Les instructions gardées ----------------------------------------------------------------------------------------------------

const SEGMENT = 4 << 20;
/** Un repère tous les 256 Ko : de quoi retrouver une instruction sautée (un placement, une direction) sans relire le fichier. */
const BLOCK = 256 << 10;

class Table {
  ids = new Float64Array(1 << 14);
  codes = new Uint16Array(1 << 14);
  segments = new Uint16Array(1 << 14);
  offsets = new Uint32Array(1 << 14);
  count = 0;

  add(id: number, classIndex: number, segment: number, offset: number): void {
    if (this.count === this.ids.length) {
      const size = this.count * 2;
      const grow = <T extends Float64Array | Uint16Array | Uint32Array>(old: T, next: T): T => {
        next.set(old);
        return next;
      };
      this.ids = grow(this.ids, new Float64Array(size));
      this.codes = grow(this.codes, new Uint16Array(size));
      this.segments = grow(this.segments, new Uint16Array(size));
      this.offsets = grow(this.offsets, new Uint32Array(size));
    }
    this.ids[this.count] = id;
    this.codes[this.count] = classIndex;
    this.segments[this.count] = segment;
    this.offsets[this.count++] = offset;
  }
}

class Store implements StepSink {
  readonly table = new Table();
  private readonly segments: Uint8Array[] = [];
  private used = SEGMENT;
  private code = -1;
  /** Rangs triés par numéro, seulement si le fichier ne les donne pas dans l'ordre. */
  private order: Uint32Array | null = null;
  readonly blocks: { start: number; min: number; max: number }[] = [];

  wants(id: number, buffer: Uint8Array, nameStart: number, nameEnd: number, offset: number): boolean {
    let block = this.blocks[this.blocks.length - 1];
    if (!block || offset >= block.start + BLOCK) this.blocks.push((block = { start: offset, min: id, max: id }));
    if (id < block.min) block.min = id;
    if (id > block.max) block.max = id;
    this.code = classCode(buffer, nameStart, nameEnd);
    return this.code >= 0;
  }

  keep(id: number, buffer: Uint8Array, start: number, end: number): void {
    // Avec la parenthèse fermante et le point-virgule, qui arrêtent la lecture.
    const length = Math.min(end + 1, buffer.length) - start;
    if (this.used + length > (this.segments[this.segments.length - 1]?.length ?? 0)) {
      this.segments.push(new Uint8Array(Math.max(SEGMENT, length)));
      this.used = 0;
    }
    const segment = this.segments.length - 1;
    this.segments[segment].set(buffer.subarray(start, start + length), this.used);
    this.table.add(id, this.code, segment, this.used);
    this.used += length;
  }

  /** À appeler une fois tout lu. */
  sort(): void {
    const { ids, count } = this.table;
    for (let i = 1; i < count; i++) {
      if (ids[i] > ids[i - 1]) continue;
      this.order = Uint32Array.from({ length: count }, (_, row) => row).sort((a, b) => ids[a] - ids[b] || a - b);
      return;
    }
  }

  /** Le rang d'une instruction gardée, ou -1. */
  find(id: number): number {
    const { order } = this;
    const { ids, count } = this.table;
    let low = 0, high = count - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const row = order ? order[middle] : middle;
      if (ids[row] === id) return row;
      if (ids[row] < id) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }

  /** Le rang visé par un renvoi, ou -1. */
  target(value: StepValue | undefined): number {
    return value instanceof StepRef ? this.find(value.id) : -1;
  }

  classOf(row: number): IfcClass {
    return IFC_CLASSES[this.table.codes[row]];
  }

  read(row: number): StepValue[] {
    return parseArguments(this.segments[this.table.segments[row]], this.table.offsets[row]);
  }

  name(row: number): string {
    return firstText(this.segments[this.table.segments[row]], this.table.offsets[row]);
  }
}

// --- Les valeurs -----------------------------------------------------------------------------------------------------------------

const text = (value: StepValue | undefined): string => (typeof value === 'string' ? value : '');
const number = (value: StepValue | undefined): number | null => {
  const inner = value instanceof StepTyped ? value.value : value;
  return typeof inner === 'number' && Number.isFinite(inner) ? inner : null;
};
const list = (value: StepValue | undefined): StepValue[] => (Array.isArray(value) ? value : value instanceof StepTyped && Array.isArray(value.value) ? value.value : []);

/** Une unité : ce qu'elle mesure, son facteur vers le système international et, pour les degrés Celsius, son décalage. */
interface Unit { kind: string; scale: number; offset: number }
/** L'exposant du préfixe : un millimètre carré vaut un millième au carré. */
const POWER: Readonly<Record<string, number>> = { area: 2, volume: 3 };
const PREFIXES: Readonly<Record<string, number>> = {
  EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10, DECI: 0.1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6,
  NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18,
};

/** Le fichier n'écrit pas le type d'une quantité : la norme le fixe d'après sa classe. */
const QUANTITIES: Readonly<Record<string, string>> = {
  IfcQuantityLength: 'IFCLENGTHMEASURE', IfcQuantityArea: 'IFCAREAMEASURE', IfcQuantityVolume: 'IFCVOLUMEMEASURE', IfcQuantityWeight: 'IFCMASSMEASURE', IfcQuantityTime: 'IFCTIMEMEASURE',
  IfcQuantityCount: 'IFCCOUNTMEASURE', IfcQuantityNumber: 'IFCNUMERICMEASURE',
};

/** Une valeur STEP en valeur de propriété : les listes deviennent un texte, comme dans les métadonnées. */
function plain(value: StepValue): PropValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof StepTyped) return plain(value.value);
  if (value instanceof StepEnum) return value.name === 'U' ? 'UNKNOWN' : value.name;
  if (value instanceof StepRef) return `#${value.id}`;
  return value.map((item) => String(plain(item))).join(', ');
}

/** Un seul texte par nom de type, quel que soit le nombre de valeurs. */
const typeNames = new Map<string, string>();
function typeOf(written: string): string {
  let name = typeNames.get(written);
  if (name === undefined) {
    if (typeNames.size > 1000) typeNames.clear();
    typeNames.set(written, (name = written.toUpperCase()));
  }
  return name;
}

/** Latitude ou longitude : degrés, minutes, secondes, millionièmes de seconde. */
function degrees(value: StepValue | undefined): number | null {
  const parts = list(value).map(number);
  if (parts.length < 3 || parts.some((part) => part === null)) return null;
  const [d, m, s, micro = 0] = parts as number[];
  return (d < 0 || Object.is(d, -0) || m < 0 || s < 0 ? -1 : 1) * (Math.abs(d) + Math.abs(m) / 60 + (Math.abs(s) + Math.abs(micro) / 1e6) / 3600);
}

const round = (value: number, digits: number): number => {
  const rounded = Number(value.toFixed(digits));
  return rounded === 0 ? 0 : rounded;
};

// Les jeux de propriétés à attributs fixes de l'IFC (portes et fenêtres).
const FIXED_SETS: Readonly<Record<string, readonly string[]>> = {
  IfcDoorLiningProperties: ['LiningDepth', 'LiningThickness', 'ThresholdDepth', 'ThresholdThickness', 'TransomThickness', 'TransomOffset', 'LiningOffset', 'ThresholdOffset', 'CasingThickness', 'CasingDepth', 'ShapeAspectStyle', 'LiningToPanelOffsetX', 'LiningToPanelOffsetY'],
  IfcDoorPanelProperties: ['PanelDepth', 'PanelOperation', 'PanelWidth', 'PanelPosition', 'ShapeAspectStyle'],
  IfcWindowLiningProperties: ['LiningDepth', 'LiningThickness', 'TransomThickness', 'MullionThickness', 'FirstTransomOffset', 'SecondTransomOffset', 'FirstMullionOffset', 'SecondMullionOffset', 'ShapeAspectStyle', 'LiningOffset', 'LiningToPanelOffsetX', 'LiningToPanelOffsetY'],
  IfcWindowPanelProperties: ['OperationType', 'PanelPosition', 'FrameDepth', 'FrameThickness', 'ShapeAspectStyle'],
  IfcPermeableCoveringProperties: ['OperationType', 'PanelPosition', 'FrameDepth', 'FrameThickness', 'ShapeAspectStyle'],
};

/** Où sont le nom et la catégorie d'un matériau, d'une couche, d'un profil, d'un constituant et de leurs ensembles. */
const MATERIAL_TEXTS: Readonly<Record<string, readonly number[]>> = {
  IfcMaterial: [0, 2], IfcMaterialLayer: [3, 5], IfcMaterialLayerSet: [1], IfcMaterialProfile: [0, 5], IfcMaterialProfileSet: [0], IfcMaterialConstituent: [0, 4], IfcMaterialConstituentSet: [0],
};

/** Chemin d'une valeur dans son jeu, et la valeur. */
type Entry = [sub: string, value: IfcValue];

const SPATIAL_LABELS: Readonly<Record<string, string>> = { IfcSite: 'Site', IfcBuilding: 'Bâtiment', IfcBuildingStorey: 'Niveau', IfcSpace: 'Local' };
const SPATIAL_ORDER = ['Site', 'Bâtiment', 'Niveau', 'Local'] as const;
export const CLASSIFICATION = 'Classification';
const MATERIALS = 'Matériaux';

/** Un jeu de valeurs sans doublon, numérotées dans l'ordre d'arrivée. */
class Names {
  readonly list: string[] = [];
  private readonly index = new Map<string, number>();
  id(name: string): number {
    let id = this.index.get(name);
    if (id === undefined) {
      id = this.list.length;
      this.index.set(name, id);
      this.list.push(name);
    }
    return id;
  }
}

type Fetch = (ids: readonly number[]) => Promise<Map<number, StepValue[]>>;
type Point = [number, number, number];

/** Range une valeur dans la liste d'une clé. */
function put<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

class Reader {
  private readonly store: Store;
  private readonly schema: string;
  /** Rangs des éléments et des locaux, dans l'ordre du fichier. */
  readonly rows: number[] = [];
  private readonly typeOf = new Map<number, number>();
  private readonly container = new Map<number, number>();
  private readonly parent = new Map<number, number>();
  private readonly nest = new Map<number, number>();
  private readonly fills = new Map<number, number>();
  private readonly voids = new Map<number, number>();
  private readonly sets = new Map<number, number[]>();
  private readonly typeSets = new Map<number, number[]>();
  private readonly materials = new Map<number, number>();
  private readonly classifications = new Map<number, number[]>();
  private readonly spatialCache = new Map<number, Readonly<Record<string, string>>>();
  private readonly materialCache = new Map<number, string>();
  private readonly classificationCache = new Map<number, [system: string, value: string]>();
  private readonly setNames = new Map<number, string>();
  private readonly units = new Map<string, Unit>();
  private readonly unitCache = new Map<number, Unit | null>();
  private readonly materialItems = new Map<number, IfcValue[]>();
  private readonly others: Record<'storeys' | 'sites' | 'contexts' | 'conversions' | 'spatial' | 'products' | 'types' | 'hidden', number[]> = { storeys: [], sites: [], contexts: [], conversions: [], spatial: [], products: [], types: [], hidden: [] };
  private application: string | null = null;

  constructor(store: Store, schema: string) {
    this.store = store;
    this.schema = schema;
    this.index();
  }

  /** Un passage sur tout ce qui est gardé : les objets par genre, puis les liens entre eux. */
  private index(): void {
    const { store } = this;
    const { codes, count } = store.table;
    const project = code('Project'), application = code('Application'), storey = code('BuildingStorey'), site = code('Site'), space = code('Space');
    const context = code('GeometricRepresentationContext'), conversion = code('MapConversion'), scaled = code('MapConversionScaled');
    const byProperties = code('RelDefinesByProperties'), byType = code('RelDefinesByType'), contained = code('RelContainedInSpatialStructure');
    const aggregates = code('RelAggregates'), nests = code('RelNests'), voids = code('RelVoidsElement'), fills = code('RelFillsElement');
    const material = code('RelAssociatesMaterial'), classification = code('RelAssociatesClassification');
    // Le premier lien écrit l'emporte, comme dans la conversion.
    const first = (map: Map<number, number>, row: number, target: number) => {
      if (row >= 0 && target >= 0 && !map.has(row)) map.set(row, target);
    };
    const units: number[] = [];
    for (let row = 0; row < count; row++) {
      const c = codes[row];
      const { kind } = IFC_CLASSES[c];
      if (kind === 'element' || c === space) this.rows.push(row);
      if (kind === 'spatial') this.others.spatial.push(row);
      else if (kind === 'product') this.others.products.push(row);
      else if (kind === 'type') this.others.types.push(row);
      else if (kind === 'hidden') this.others.hidden.push(row);
      if (c === storey) this.others.storeys.push(row);
      else if (c === site) this.others.sites.push(row);
      else if (c === context) this.others.contexts.push(row);
      else if (c === conversion || c === scaled) this.others.conversions.push(row);
      else if (c === project) units.push(row);
      else if (c === application && this.application === null) {
        const args = store.read(row);
        this.application = [text(args[2]), text(args[1])].filter(Boolean).join(' ').trim() || null;
      } else if (c === byProperties) {
        const args = store.read(row);
        const definitions = list(args[5]).length > 0 ? list(args[5]) : [args[5]];
        for (const definition of definitions) {
          let targets = [store.target(definition)];
          if (targets[0] >= 0 && codes[targets[0]] === code('PropertySetDefinitionSet')) targets = list(store.read(targets[0])[0]).map((ref) => store.target(ref));
          for (const set of targets) if (set >= 0) for (const object of list(args[4])) {
            const target = store.target(object);
            if (target >= 0) put(this.sets, target, set);
          }
        }
      } else if (c === byType) {
        const args = store.read(row);
        const type = store.target(args[5]);
        for (const object of list(args[4])) first(this.typeOf, store.target(object), type);
      } else if (c === contained) {
        const args = store.read(row);
        const structure = store.target(args[5]);
        for (const object of list(args[4])) first(this.container, store.target(object), structure);
      } else if (c === aggregates || c === nests) {
        const args = store.read(row);
        const whole = store.target(args[4]);
        for (const part of list(args[5])) first(c === nests ? this.nest : this.parent, store.target(part), whole);
      } else if (c === fills) {
        const args = store.read(row);
        first(this.fills, store.target(args[5]), store.target(args[4]));
      } else if (c === voids) {
        const args = store.read(row);
        first(this.voids, store.target(args[5]), store.target(args[4]));
      } else if (c === material) {
        const args = store.read(row);
        const target = store.target(args[5]);
        for (const object of list(args[4])) first(this.materials, store.target(object), target);
      } else if (c === classification) {
        const args = store.read(row);
        const target = store.target(args[5]);
        for (const object of list(args[4])) {
          const element = store.target(object);
          if (element >= 0 && target >= 0) put(this.classifications, element, target);
        }
      }
    }
    for (const row of this.others.types) {
      const sets = list(store.read(row)[5]).map((ref) => store.target(ref)).filter((set) => set >= 0);
      if (sets.length > 0) this.typeSets.set(row, sets);
    }
    if (units.length > 0) {
      const assignment = store.target(store.read(units[0])[8]);
      for (const ref of assignment >= 0 ? list(store.read(assignment)[0]) : []) {
        const unit = this.unit(store.target(ref));
        if (unit && !this.units.has(unit.kind)) this.units.set(unit.kind, unit);
      }
    }
  }

  // --- Unités ---

  /** Une unité du fichier, ou null si elle ne se ramène pas au système international par un facteur connu. */
  private unit(row: number): Unit | null {
    if (row < 0) return null;
    const known = this.unitCache.get(row);
    if (known !== undefined) return known;
    this.unitCache.set(row, null);
    const { store } = this;
    const args = store.read(row);
    const { name } = store.classOf(row);
    const kind = args[1] instanceof StepEnum ? unitKind(args[1].name) : undefined;
    if (!kind) return null;
    let scale: number | null = null, offset = 0;
    if (name === 'IfcSIUnit') {
      const own = args[3] instanceof StepEnum ? args[3].name : '';
      // L'unité de masse du système international est le kilogramme, l'IFC part du gramme.
      scale = (args[2] instanceof StepEnum ? (PREFIXES[args[2].name] ?? 1) ** (POWER[kind] ?? 1) : 1) * (own === 'GRAM' ? 1e-3 : 1);
      if (own === 'DEGREE_CELSIUS') offset = 273.15;
    } else if (name === 'IfcConversionBasedUnit') {
      const factor = store.target(args[3]);
      const measure = factor >= 0 ? store.read(factor) : [];
      const value = number(measure[0]), base = this.unit(store.target(measure[1]));
      if (value !== null) scale = value * (base?.scale ?? 1);
    } else if (name === 'IfcDerivedUnit') {
      scale = list(args[0]).reduce<number | null>((product, ref) => {
        const element = store.target(ref);
        const [of, exponent] = element >= 0 ? store.read(element) : [];
        const base = this.unit(store.target(of)), power = number(exponent);
        return product === null || !base || power === null ? null : product * base.scale ** power;
      }, 1);
    }
    const result = scale !== null && scale > 0 && Number.isFinite(scale) ? { kind, scale, offset } : null;
    this.unitCache.set(row, result);
    return result;
  }

  private get lengthScale(): number {
    return this.units.get('length')?.scale ?? 1;
  }

  /** `unit` : l'unité écrite avec la valeur, qui passe avant celle du projet. */
  private measured(value: StepValue, type: string | undefined, unit: StepValue | undefined): IfcValue {
    const shown = plain(value), kind = type && measureKind(type), head: IfcValue = type && shown !== null ? { value: shown, type } : { value: shown };
    if (!kind || typeof shown !== 'number') return head;
    const own = this.unit(this.store.target(unit));
    const known = own?.kind === kind ? own : unit instanceof StepRef ? undefined : this.units.get(kind);
    return known === undefined ? { ...head, kind } : { ...head, kind, si: Number((shown * known.scale + known.offset).toPrecision(12)) };
  }

  // --- Propriétés ---

  private setName(row: number): string {
    let name = this.setNames.get(row);
    if (name === undefined) this.setNames.set(row, (name = text(this.store.read(row)[2]) || this.store.classOf(row).name));
    return name;
  }

  /** Les propriétés d'un jeu ou d'une propriété composée. */
  private *entriesOf(refs: StepValue[], prefix = '', depth = 0): Generator<Entry> {
    const { store } = this;
    for (const ref of refs) {
      const row = store.target(ref);
      if (row < 0) continue;
      const args = store.read(row);
      const { name: className } = store.classOf(row);
      const name = prefix + text(args[0]);
      const typed = (value: StepValue | undefined, unit?: StepValue): IfcValue => this.measured(value ?? null, value instanceof StepTyped ? typeOf(value.type) : undefined, unit);
      if (className === 'IfcPropertySingleValue') yield [name, typed(args[2], args[3])];
      else if (className === 'IfcPropertyEnumeratedValue' || className === 'IfcPropertyListValue') {
        const values = list(args[2]).map((value) => typed(value, className === 'IfcPropertyListValue' ? args[3] : undefined));
        // Une seule valeur garde son type et son unité ; plusieurs deviennent un texte, chacune restant lisible à part.
        if (values.length === 1) yield [name, values[0]];
        else yield [name, values.length > 0 ? { value: plain(list(args[2])), items: values } : { value: null }];
      } else if (className === 'IfcPropertyBoundedValue') {
        for (const [label, position] of [['UpperBoundValue', 2], ['LowerBoundValue', 3], ['SetPointValue', 5]] as const) if (args[position] != null) yield [name + PATH_SEP + label, typed(args[position], args[4])];
      } else if (className === 'IfcPropertyTableValue') {
        for (const [label, position] of [['DefiningValues', 2], ['DefinedValues', 3]] as const) {
          const types = new Set(list(args[position]).map((value) => (value instanceof StepTyped ? typeOf(value.type) : undefined))), [type] = types;
          yield [name + PATH_SEP + label, { value: plain(args[position] ?? null), ...(types.size === 1 && type ? { type } : {}) }];
        }
      } else if (className === 'IfcPropertyReferenceValue') {
        const target = store.target(args[3]);
        yield [name, { value: target >= 0 ? store.name(target) || null : null }];
      } else if (className === 'IfcComplexProperty' || className === 'IfcPhysicalComplexQuantity') {
        if (depth < 8) yield* this.entriesOf(list(args[className === 'IfcComplexProperty' ? 3 : 2]), `${name}${PATH_SEP}properties${PATH_SEP}`, depth + 1);
      } else if (className.startsWith('IfcQuantity')) {
        yield [name, this.measured(args[3] ?? null, QUANTITIES[className], args[2])];
      }
    }
  }

  private *setEntries(row: number): Generator<Entry> {
    const { name } = this.store.classOf(row);
    const args = this.store.read(row);
    const fixed = FIXED_SETS[name];
    if (fixed) for (let i = 0; i < fixed.length; i++) {
      if (args[4 + i] != null) yield [fixed[i], { value: plain(args[4 + i]) }];
    } else yield* this.entriesOf(list(args[name === 'IfcElementQuantity' ? 5 : 4]));
  }

  /** Les jeux d'un élément : ceux de son type d'abord, que les siens complètent ou remplacent. */
  private setsOf(row: number): readonly number[] {
    const type = this.typeOf.get(row);
    const own = this.sets.get(row) ?? [];
    const inherited = type === undefined ? undefined : this.typeSets.get(type);
    return inherited ? [...inherited, ...own] : own;
  }

  // --- Structure ---

  /** Ce qui contient l'élément, directement ou par l'ouvrage dont il fait partie. */
  private containerOf(row: number): number | undefined {
    let current: number | undefined = row;
    for (let depth = 0; current !== undefined && depth < 32; depth++) {
      const direct = this.container.get(current);
      if (direct !== undefined) return direct;
      current = this.parent.get(current) ?? this.nest.get(current) ?? this.fills.get(current) ?? this.voids.get(current);
      // Un local (ou un élément rangé directement sous un niveau) a pour contenant l'objet spatial dont il est une partie.
      if (current !== undefined && this.store.classOf(current).kind === 'spatial') return current;
    }
    return undefined;
  }

  private spatialPath(row: number): Readonly<Record<string, string>> {
    const start = this.containerOf(row);
    if (start === undefined) return {};
    const known = this.spatialCache.get(start);
    if (known) return known;
    const path: Record<string, string> = {};
    let current: number | undefined = start;
    for (let depth = 0; current !== undefined && depth < 32; depth++) {
      const label = SPATIAL_LABELS[this.store.classOf(current).name];
      if (label && !(label in path)) path[label] = this.spatialName(current);
      current = this.parent.get(current);
    }
    this.spatialCache.set(start, path);
    return path;
  }

  private spatialName(row: number): string {
    const args = this.store.read(row);
    return text(args[2]) || text(args[7]) || text(args[0]);
  }

  /** Ce que l'élément, ou son type, a pour matériau. */
  private materialOf(row: number): number | undefined {
    const type = this.typeOf.get(row);
    return this.materials.get(row) ?? (type === undefined ? undefined : this.materials.get(type));
  }

  private materialsOf(row: number): string {
    const target = this.materialOf(row);
    if (target === undefined) return '';
    let names = this.materialCache.get(target);
    if (names === undefined) this.materialCache.set(target, (names = [...new Set(this.materialNames(target))].filter(Boolean).join(', ')));
    return names;
  }

  private materialNames(row: number, depth = 0): string[] {
    if (row < 0 || depth > 6) return [];
    const { store } = this;
    const args = store.read(row);
    const { name } = store.classOf(row);
    const follow = (value: StepValue | undefined) => this.materialNames(store.target(value), depth + 1);
    if (name === 'IfcMaterial') return [text(args[0])];
    if (name.endsWith('Usage') || name === 'IfcMaterialProfileSetUsageTapering' || name === 'IfcMaterialLayer' || name === 'IfcMaterialLayerWithOffsets') return follow(args[0]);
    if (name === 'IfcMaterialList' || name === 'IfcMaterialLayerSet') return list(args[0]).flatMap(follow);
    if (name === 'IfcMaterialProfileSet' || name === 'IfcMaterialConstituentSet') return list(args[2]).flatMap(follow);
    if (name.startsWith('IfcMaterialProfile') || name === 'IfcMaterialConstituent') return follow(args[2]);
    return [];
  }

  /** Tout ce qu'un IDS peut comparer à un matériau demandé : les noms et catégories des matériaux, couches, profils et constituants. */
  private materialValues(row: number): IfcValue[] | undefined {
    const target = this.materialOf(row);
    if (target === undefined) return undefined;
    let known = this.materialItems.get(target);
    if (!known) {
      const names = new Set<string>();
      const visit = (at: number, depth: number): void => {
        if (at < 0 || depth > 6) return;
        const { name } = this.store.classOf(at), args = this.store.read(at);
        for (const position of MATERIAL_TEXTS[name.replace(/WithOffsets$/, '')] ?? []) names.add(text(args[position]));
        for (const value of args) for (const ref of Array.isArray(value) ? value : [value]) if (ref instanceof StepRef) {
          const next = this.store.target(ref);
          if (next >= 0 && this.store.classOf(next).name.startsWith('IfcMaterial')) visit(next, depth + 1);
        }
      };
      visit(target, 0);
      names.delete('');
      this.materialItems.set(target, (known = [...names].map((value) => ({ value }))));
    }
    return known;
  }

  /** Les classifications de l'élément (ou de son type) : le système et le code. */
  private classificationsOf(row: number): [system: string, value: string][] {
    const type = this.typeOf.get(row);
    const targets = [...(this.classifications.get(row) ?? []), ...(type === undefined ? [] : this.classifications.get(type) ?? [])];
    return targets.map((target) => {
      let known = this.classificationCache.get(target);
      if (!known) this.classificationCache.set(target, (known = this.classification(target)));
      return known;
    });
  }

  private codesOf(row: number, system: string): IfcValue[] {
    return this.classificationsOf(row).flatMap(([name, value]) => (name === system ? [{ value }] : []));
  }

  private classification(row: number): [string, string] {
    const { store } = this;
    let system = '', value = '';
    for (let current = row, depth = 0; current >= 0 && depth < 32; depth++) {
      const args = store.read(current);
      if (store.classOf(current).name === 'IfcClassification') {
        system = text(args[3]);
        break;
      }
      // Référence : adresse, code, nom, puis ce dont elle est extraite.
      if (depth === 0) value = text(args[1]) || text(args[2]);
      current = store.target(args[3]);
    }
    return [system || 'système non précisé', value];
  }

  // --- Éléments ---

  /** Les propriétés hors jeux, dans l'ordre des métadonnées converties. */
  private attributes(row: number): Map<string, PropValue> {
    const { store } = this;
    const args = store.read(row);
    const { name: className, kind, predefined, predefinedSince4 } = store.classOf(row);
    const out = new Map<string, PropValue>([['Classe IFC', className]]);
    const set = (path: string, value: string) => {
      if (value) out.set(path, value);
    };
    set('Nom', text(args[2]));
    const type = this.typeOf.get(row);
    let kindName = '';
    if (type !== undefined) {
      const typeArgs = store.read(type), typeClass = store.classOf(type);
      set('Type', text(typeArgs[2]) || typeClass.name);
      kindName = enumeration(typeClass.predefined >= 0 ? typeArgs[typeClass.predefined] : null) || text(typeArgs[8]);
      if (kindName === 'NOTDEFINED') kindName = '';
    }
    kindName ||= enumeration(predefined >= 0 && !(predefinedSince4 && this.schema === 'IFC2X3') ? args[predefined] : null) || text(args[4]);
    if (kindName !== 'NOTDEFINED') set('Type prédéfini', kindName);
    set('Description', text(args[3]));
    set("Type d'objet", text(args[4]));
    if (kind === 'element') set('Repère', text(args[7]));
    const spatial = this.spatialPath(row);
    for (const label of SPATIAL_ORDER) if (spatial[label]) out.set(label, spatial[label]);
    set(MATERIALS, this.materialsOf(row));
    for (const [system, value] of this.classificationsOf(row)) out.set(CLASSIFICATION + PATH_SEP + system, value);
    return out;
  }

  identity(row: number): { key: string; label: string; className: string } {
    const args = this.store.read(row);
    const { name: className, kind } = this.store.classOf(row);
    const key = text(args[0]);
    return { key, className, label: text(args[2]) || `${className} ${(kind === 'element' && text(args[7])) || key}` };
  }

  properties(row: number): FlatProps {
    // Sans prototype : une propriété peut s'appeler « constructor ».
    const out = Object.create(null) as FlatProps;
    for (const [path, value] of this.attributes(row)) out[path] = value;
    for (const set of this.setsOf(row)) {
      const name = this.setName(set);
      for (const [sub, { value }] of this.setEntries(set)) out[name + PATH_SEP + sub] = value;
    }
    return out;
  }

  paths(): { path: string; count: number }[] {
    const names = new Names(), signatures = new Names();
    const members: number[][] = [];
    const signatureOf = new Map<number, number>();
    const counts: number[] = [], stamps: number[] = [];
    const signature = (set: number): number[] => {
      let id = signatureOf.get(set);
      if (id === undefined) {
        const name = this.setName(set);
        const ids: number[] = [];
        for (const sub of this.entryNames(set)) ids.push(names.id(name + PATH_SEP + sub));
        id = signatures.id(ids.join());
        members[id] ??= ids;
        signatureOf.set(set, id);
      }
      return members[id];
    };
    this.rows.forEach((row, i) => {
      const count = (id: number) => {
        if (stamps[id] === i) return;
        stamps[id] = i;
        counts[id] = (counts[id] ?? 0) + 1;
      };
      for (const path of this.attributes(row).keys()) count(names.id(path));
      for (const set of this.setsOf(row)) for (const id of signature(set)) count(id);
    });
    return names.list.map((path, id) => ({ path, count: counts[id] ?? 0 })).filter(({ count }) => count > 0);
  }

  /** Les noms des propriétés d'un jeu, sans décoder les valeurs quand le nom suffit. */
  private *entryNames(set: number): Generator<string> {
    const { store } = this;
    const { name: className } = store.classOf(set);
    if (FIXED_SETS[className]) {
      for (const [sub] of this.setEntries(set)) yield sub;
      return;
    }
    for (const ref of list(store.read(set)[className === 'IfcElementQuantity' ? 5 : 4])) {
      const row = store.target(ref);
      if (row < 0) continue;
      const { name } = store.classOf(row);
      if (name === 'IfcPropertySingleValue' || name.startsWith('IfcQuantity')) yield store.name(row);
      else for (const [sub] of this.entriesOf([ref])) yield sub;
    }
  }

  columns(paths: readonly string[]): IfcColumn[] {
    const out = paths.map((path): IfcColumn => ({ path, codes: new Uint32Array(this.rows.length), values: [] }));
    const dictionaries = paths.map(() => new Map<string, number>());
    const intern = (column: number, value: IfcValue): number => {
      const key = `${value.type ?? ''}|${value.kind ?? ''}|${value.si ?? ''}|${typeof value.value}|${String(value.value)}${value.items ? `|${JSON.stringify(value.items)}` : ''}`;
      let id = dictionaries[column].get(key);
      if (id === undefined) dictionaries[column].set(key, (id = out[column].values.push(value)));
      return id;
    };
    /** Ce qui est demandé dans un jeu, d'après son nom ; un nom de jeu peut contenir « / ». */
    const wantedIn = new Map<string, Map<string, number> | null>();
    const wanted = (name: string): Map<string, number> | null => {
      let subs = wantedIn.get(name);
      if (subs === undefined) {
        subs = new Map(paths.flatMap((path, column) => (path.startsWith(name + PATH_SEP) ? [[path.slice(name.length + PATH_SEP.length), column] as const] : [])));
        wantedIn.set(name, subs.size > 0 ? subs : (subs = null));
      }
      return subs;
    };
    const plainPaths = paths.some((path) => !path.includes(PATH_SEP) || path.startsWith(CLASSIFICATION + PATH_SEP));
    // Un jeu partagé (celui d'un type, souvent) n'est décodé qu'une fois.
    const shared = new Map<number, number[]>();
    this.rows.forEach((row, i) => {
      if (plainPaths) {
        const attributes = this.attributes(row);
        paths.forEach((path, column) => {
          const value = attributes.get(path);
          if (value === undefined) return;
          const items = path === MATERIALS ? this.materialValues(row) : path.startsWith(CLASSIFICATION + PATH_SEP) ? this.codesOf(row, path.slice(CLASSIFICATION.length + PATH_SEP.length)) : undefined;
          out[column].codes[i] = intern(column, items && items.length > 1 ? { value, items } : { value });
        });
      }
      for (const set of this.setsOf(row)) {
        const subs = wanted(this.setName(set));
        if (!subs) continue;
        const here = subs.get('');
        if (here !== undefined) out[here].codes[i] = intern(here, { value: true });
        let found = shared.get(set);
        if (!found) {
          found = [];
          for (const [sub, value] of this.setEntries(set)) {
            const column = subs.get(sub);
            if (column !== undefined) found.push(column, intern(column, value));
          }
          if (shared.size > 50_000) shared.clear();
          shared.set(set, found);
        }
        for (let k = 0; k < found.length; k += 2) out[found[k]].codes[i] = found[k + 1];
      }
    });
    return out;
  }

  // --- Fichier ---

  duplicates(): IfcDuplicate[] {
    const { store } = this;
    const { spatial, products, types, hidden } = this.others;
    const seen = new Map<string, number>(), doubled = new Map<string, number[]>();
    // Un local est à la fois un élément et un objet spatial.
    for (const row of new Set([...this.rows, ...spatial, ...products, ...types, ...hidden])) {
      const key = store.name(row);
      if (!key) continue;
      const before = seen.get(key);
      if (before === undefined) seen.set(key, row);
      else doubled.set(key, [...(doubled.get(key) ?? [before]), row]);
    }
    return [...doubled].map(([key, rows]) => ({ key, objects: rows.map((row) => `${store.classOf(row).name} · ${text(store.read(row)[2]) || 'sans nom'}`) }));
  }

  async finish(scanner: StepScanner, fetch: Fetch): Promise<IfcData> {
    const { store } = this;
    const elements = this.rows.map((row) => new ElementView(this, row));
    let spaces = 0, withoutLevel = 0, classified = 0;
    const systems = new Set<string>();
    this.rows.forEach((row) => {
      const space = store.classOf(row).name === 'IfcSpace';
      if (space) spaces++;
      else if (!this.spatialPath(row)['Niveau']) withoutLevel++;
      const classes = this.classificationsOf(row);
      if (classes.length > 0) classified++;
      for (const [system] of classes) systems.add(system);
    });
    const header = scanner.header.get('FILE_NAME') ?? [];
    return {
      schema: this.schema,
      application: this.application ?? (text(header[5]) || null),
      written: text(header[1]) || null,
      truncated: !scanner.ended,
      elements,
      levels: await this.levels(fetch),
      georeference: await this.georeference(fetch),
      classifications: [...systems],
      duplicates: this.duplicates(),
      counts: { elements: elements.length - spaces, spaces, others: this.others.products.length, withoutLevel, classified, statements: scanner.count },
      paths: () => this.paths(),
      columns: (paths) => this.columns(paths),
    };
  }

  /** L'origine de chaque placement, dans le repère du projet et l'unité du fichier. */
  private async origins(refs: readonly StepValue[], fetch: Fetch): Promise<(Point | null)[]> {
    const known = new Map<number, StepValue[]>();
    let wanted = refs.flatMap((ref) => (ref instanceof StepRef ? [ref.id] : []));
    // Placement → parent et axe → point et directions : quelques tours suffisent, 40 bornent un fichier qui boucle.
    for (let turn = 0; turn < 40 && wanted.length > 0; turn++) {
      const found = await fetch(wanted);
      const next = new Set<number>();
      for (const id of wanted) {
        const args = found.get(id) ?? [];
        known.set(id, args);
        for (const arg of args) if (arg instanceof StepRef && !known.has(arg.id)) next.add(arg.id);
      }
      wanted = [...next];
    }
    const numbers = (value: StepValue | undefined): number[] | null => {
      const args = value instanceof StepRef ? known.get(value.id) : undefined;
      const values = args?.map((arg) => list(arg)).find((items) => items.length > 0)?.map(number);
      return values && values.every((item) => item !== null) ? (values as number[]) : null;
    };
    const place = (point: Point, ref: StepValue | undefined, depth = 0): Point => {
      const args = ref instanceof StepRef ? known.get(ref.id) : undefined;
      if (!args || depth > 32) return point;
      const axis = args[1] instanceof StepRef ? known.get(args[1].id) : undefined;
      if (axis) {
        const origin = numbers(axis[0]) ?? [0, 0, 0];
        const [x, y, z] = basis(numbers(axis[1]), numbers(axis[2]));
        point = [0, 1, 2].map((i) => (origin[i] ?? 0) + x[i] * point[0] + y[i] * point[1] + z[i] * point[2]) as Point;
      }
      return place(point, args[0], depth + 1);
    };
    return refs.map((ref) => (ref instanceof StepRef && (known.get(ref.id)?.length ?? 0) > 0 ? place([0, 0, 0], ref) : null));
  }

  private async levels(fetch: Fetch): Promise<Level[]> {
    const { store, lengthScale } = this;
    const storeys = this.others.storeys.map((row) => ({ name: this.spatialName(row), args: store.read(row) }));
    const origins = await this.origins(storeys.map(({ args }) => args[5]), fetch);
    return storeys.flatMap(({ name, args }, i) => {
      const height = origins[i]?.[2] ?? number(args[9]);
      return height === null ? [] : [{ name, elevation: round(height * lengthScale, 6) }];
    }).sort((a, b) => a.elevation - b.elevation);
  }

  private async georeference(fetch: Fetch): Promise<IfcGeoreference | null> {
    const { store, lengthScale } = this;
    for (const row of this.others.sites) {
      const args = store.read(row);
      const latitude = degrees(args[9]), longitude = degrees(args[10]);
      if (latitude === null || longitude === null) continue;
      const [origin] = await this.origins([args[5]], fetch);
      let trueNorth: [number, number] = [0, 1], northGiven = false;
      for (const context of this.others.contexts) {
        const direction = store.read(context)[5];
        if (!(direction instanceof StepRef)) continue;
        const [x = 0, y = 0] = list((await fetch([direction.id])).get(direction.id)?.[0]).map((value) => number(value) ?? 0);
        const length = Math.hypot(x, y);
        if (length > 0) [trueNorth, northGiven] = [[round(x / length, 9), round(y / length, 9)], true];
        break;
      }
      const result: IfcGeoreference = {
        latitude: round(latitude, 9), longitude: round(longitude, 9), elevation: round((number(args[11]) ?? 0) * lengthScale, 6),
        origin: (origin ?? [0, 0, 0]).map((value) => round(value * lengthScale, 6)) as Point, trueNorth, northGiven, source: 'IfcSite',
      };
      const conversion = this.schema === 'IFC2X3' ? undefined : this.others.conversions[0];
      if (conversion !== undefined) {
        const map = store.read(conversion), crs = store.target(map[1]);
        result.projected = {
          crs: crs >= 0 ? store.name(crs) || null : null, eastings: number(map[2]) ?? 0, northings: number(map[3]) ?? 0, height: number(map[4]) ?? 0,
          xAxis: [number(map[5]) || 1, number(map[6]) ?? 0], scale: number(map[7]) || 1,
        };
      }
      return result;
    }
    return null;
  }
}

/** Le nom d'une énumération, vide si elle ne dit rien ou renvoie à un texte libre. */
function enumeration(value: StepValue | undefined): string {
  return value instanceof StepEnum && value.name !== 'USERDEFINED' ? value.name : '';
}

/** Les trois axes d'un placement, d'après sa verticale et sa direction de référence (celles du monde à défaut). */
function basis(axis: number[] | null, reference: number[] | null): [Point, Point, Point] {
  const unit = (v: number[]): Point => {
    const length = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / length, v[1] / length, v[2] / length];
  };
  const z: Point = axis && axis.length >= 3 && Math.hypot(...axis) > 0 ? unit(axis) : [0, 0, 1];
  const given = reference && Math.hypot(...reference) > 0 ? [reference[0], reference[1], reference[2] ?? 0] : [1, 0, 0];
  let along = given[0] * z[0] + given[1] * z[1] + given[2] * z[2];
  let x = [given[0] - along * z[0], given[1] - along * z[1], given[2] - along * z[2]];
  if (Math.hypot(...x) < 1e-9) {
    along = z[1];
    x = [-along * z[0], 1 - along * z[1], -along * z[2]];
  }
  const ux = unit(x);
  return [ux, [z[1] * ux[2] - z[2] * ux[1], z[2] * ux[0] - z[0] * ux[2], z[0] * ux[1] - z[1] * ux[0]], z];
}

/** Un élément : son identité tout de suite, ses propriétés quand on les demande. */
class ElementView implements IfcElement {
  readonly key: string;
  readonly label: string;
  readonly className: string;
  private readonly reader: Reader;
  private readonly row: number;
  constructor(reader: Reader, row: number) {
    this.reader = reader;
    this.row = row;
    ({ key: this.key, label: this.label, className: this.className } = reader.identity(row));
  }
  get properties(): FlatProps {
    return this.reader.properties(this.row);
  }
}

// --- Lecture ---------------------------------------------------------------------------------------------------------------------

/** Un dixième de gigaoctet s'écrit en Go, le reste en Mo. */
const size = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go` : `${Math.round(bytes / 1e6).toLocaleString('fr-FR')} Mo`);

/** Refuse, en clair, ce qui n'est pas un IFC au format STEP. */
function checkStart(head: Uint8Array): void {
  const start = new TextDecoder('windows-1252').decode(head.subarray(0, 512)).replace(/^ï»¿/, '').trimStart();
  if (/^(?:\/\*[\s\S]*?\*\/\s*)?ISO-10303-21/i.test(start)) return;
  if (head[0] === 0x50 && head[1] === 0x4b) throw new IfcReadError('Ce fichier est une archive (ifcZIP). Décompressez-la, puis choisissez le fichier .ifc qu’elle contient.');
  if (start.startsWith('<')) throw new IfcReadError('Ce fichier est un IFC en XML (ifcXML) ou une page web : seul le format .ifc courant est lu. Réexportez la maquette en « IFC ».');
  throw new IfcReadError('Ce fichier n’est pas un IFC : il devrait commencer par « ISO-10303-21 ».');
}

/** « IFC4X3_ADD2 » → « IFC4X3 » ; les autres schémas gardent leur nom. */
function schemaOf(scanner: StepScanner): string {
  const name = text(list(scanner.header.get('FILE_SCHEMA')?.[0])[0]).toUpperCase().trim();
  return /^IFC(?:2X3|4X3|4)(?=$|_)/.exec(name)?.[0] ?? name;
}

/**
 * Lit les données d'un IFC. Un `Blob` (donc un fichier choisi) est lu en flux ; un tableau d'octets l'est en place. `onProgress`
 * reçoit la part lue (0 à 1). `chunk` ne sert qu'aux essais : la taille des morceaux d'un tableau d'octets.
 */
export async function readIfcData(input: Uint8Array | Blob, onProgress?: (progress: number) => void, chunk = 1 << 22): Promise<IfcData> {
  const total = input instanceof Blob ? input.size : input.length;
  if (total > MAX_IFC_DATA_BYTES) throw new IfcReadError(`Ce fichier fait ${size(total)} : la lecture s’arrête à 1 Go. Exportez un lot ou un bâtiment à la fois.`);
  const slice = async (start: number, end: number): Promise<Uint8Array> => (input instanceof Blob ? new Uint8Array(await input.slice(start, end).arrayBuffer()) : input.subarray(start, end));
  checkStart(await slice(0, 4096));
  const store = new Store();
  const scanner = new StepScanner(store);
  for (let start = 0; start < total && !scanner.ended; start += chunk) {
    scanner.push(await slice(start, Math.min(total, start + chunk)));
    onProgress?.(Math.min(1, (start + chunk) / total));
  }
  const schema = schemaOf(scanner);
  if (!schema.startsWith('IFC')) throw new IfcReadError(`Ce fichier STEP n’est pas un IFC${schema ? ` (schéma « ${schema} »)` : ' : il ne dit pas son schéma'}.`);
  store.sort();

  const { blocks } = store;
  /** Les instructions demandées, relues dans le fichier. Au-delà de 400 blocs par tour, elles sont laissées de côté. */
  const fetch: Fetch = async (ids) => {
    const wanted = new Set(ids), out = new Map<number, StepValue[]>();
    const chosen = blocks.flatMap((block, i) => (ids.some((id) => id >= block.min && id <= block.max) ? [i] : [])).slice(0, 400);
    for (const i of chosen) {
      if (out.size === wanted.size) break;
      const local = new StepScanner({
        wants: (id) => wanted.has(id),
        keep: (id, buffer, start) => void out.set(id, parseArguments(buffer, start)),
      }, true);
      local.push(await slice(blocks[i].start, blocks[i + 1]?.start ?? total));
    }
    return out;
  };
  return new Reader(store, schema).finish(scanner, fetch);
}
