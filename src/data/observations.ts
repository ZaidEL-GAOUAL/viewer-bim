// Observations du suivi de chantier (voir docs/contrat-observations.md). Une observation est un sujet BCF (data/bcf.ts) :
// type, statut, lot (étiquette), phase (« Stage »), entreprise (« AssignedTo »), échéance, priorité, titre, description,
// commentaires (l'historique), points de vue et photos (documents). S'y ajoute ce que le BCF n'a pas, gardé à côté dans la
// section `observations` du JSON et jamais écrit dans le .bcf : un numéro, les éléments désignés par maquette et clé, le
// repère sur un plan, le point 3D, l'emplacement (niveau, local, zone) et l'origine (conflit, propriété requise).
// Coordonnées : celles du modèle d'origine, Z vers le haut, en mètres. Pur : rien ici ne touche à la vue.

import { defined, newGuid, type BcfCamera, type BcfClippingPlane, type BcfLine, type BcfComment, type BcfComponent, type BcfDocument, type BcfExtensions, type BcfFile, type BcfTopic, type BcfViewpoint } from './bcf.ts';
import { clashTopic, type ClashRecord, type ElementRef } from './clashes.ts';
import type { ElementAppearance } from './appearanceRules.ts';
import { isRecord } from './json.ts';
import { formatValue, ownValue, type FlatProps } from './metadata.ts';
import { yUpToZUp, zUpToYUp, type Vec3 } from './modelFrame.ts';
import { categoryColor } from './palette.ts';
import type { SavedPlane, SavedView, SavedViewCamera, SectionBoxSpec } from './savedViews.ts';
import { csvCell, fold } from './text.ts';
import { boxFaces } from './sectionBox.ts';

/** Le repère posé sur un plan : la vue (son identifiant, à défaut son nom) et le point, repère du modèle, Z vers le haut. */
export interface PlanPin {
  plan: string;
  x: number;
  y: number;
}

/** Le repère posé sur un plan du suivi de chantier (fichier PDF ou image du projet) : x, y en fractions de sa largeur et de sa hauteur, depuis le coin haut gauche. */
export interface DrawingPin {
  plan: string;
  x: number;
  y: number;
}

export interface ObservationLocation {
  level?: string;
  room?: string;
  zone?: string;
}

export interface Observation extends BcfTopic {
  /** Numéro lisible (« N° 12 »), unique dans le projet. */
  number: number;
  /** Les éléments, par maquette (nom de son fichier) et clé dans ce fichier. */
  elements: ElementRef[];
  pin?: PlanPin;
  drawingPin?: DrawingPin;
  /** Le point désigné, repère du modèle, Z vers le haut : il retrouve l'observation si l'élément disparaît. */
  point?: Vec3;
  location: ObservationLocation;
  /** Ce qui l'a créée (`clash:…`, `requirement:…`) : la même source n'en crée pas deux. */
  origin?: string;
}

export interface ObservationLists {
  kinds: string[];
  statuses: string[];
  /** Les statuts qui terminent une observation (plus en retard). */
  done: string[];
  trades: string[];
  /** De la plus urgente à la moins urgente. */
  priorities: string[];
  phases: string[];
  companies: string[];
  /** Statut → statuts permis ensuite. Un statut absent de la table peut aller vers tous les autres. */
  transitions: Record<string, string[]>;
}

/** Les propriétés des éléments que l'utilisateur désigne comme niveau, local et zone. */
export interface ObservationSettings {
  level?: string;
  room?: string;
  zone?: string;
}

export interface ObservationBook {
  settings: ObservationSettings;
  lists: ObservationLists;
  topics: Observation[];
}

export function defaultLists(): ObservationLists {
  return {
    kinds: ['Réserve', 'Défaut', 'Sécurité', 'Tâche'],
    statuses: ['Ouverte', 'En cours', 'Résolue', 'Contestée', 'Clôturée'],
    done: ['Résolue', 'Clôturée'],
    trades: ['Gros œuvre', 'Plâtrerie', 'Menuiserie', 'Plomberie', 'Électricité', 'CVC', 'Peinture', 'Revêtements de sol', 'Serrurerie'],
    priorities: ['Critique', 'Haute', 'Normale', 'Basse'],
    phases: ['Visite', 'OPR', 'Levée de réserves', 'GPA'],
    companies: [],
    transitions: {
      Ouverte: ['En cours', 'Résolue', 'Contestée', 'Clôturée'],
      'En cours': ['Ouverte', 'Résolue', 'Contestée'],
      Résolue: ['Clôturée', 'Ouverte', 'Contestée'],
      Contestée: ['Ouverte', 'En cours', 'Clôturée'],
      Clôturée: ['Ouverte'],
    },
  };
}

export const emptyBook = (): ObservationBook => ({ settings: {}, lists: defaultLists(), topics: [] });

/** Les maquettes d'une observation, en une ligne : « maquette.rvt du 12/12/2026 ». Vide si on ne les connaît pas. */
export const seenOn = (topic: Pick<BcfTopic, 'files'>): string => (topic.files ?? []).map((file) => (file.date ? `${file.filename} du ${frenchDate(file.date)}` : file.filename)).join(', ');

/** Date et heure ISO 8601 à la seconde, en UTC (`xs:dateTime` du BCF). */
export const isoDate = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** « 2026-11-30T00:00:00Z » → « 30/11/2026 » (sans passer par le fuseau du navigateur). */
export const frenchDate = (iso: string | undefined): string => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');

export const nextNumber = (topics: readonly Observation[]): number => topics.reduce((max, topic) => Math.max(max, topic.number), 0) + 1;

export function newObservation(init: Partial<Observation>, author: string, now: Date, lists: ObservationLists, number: number): Observation {
  return {
    guid: newGuid(), type: lists.kinds[0] ?? 'Réserve', status: lists.statuses[0] ?? 'Ouverte', title: '', labels: [],
    creationDate: isoDate(now), creationAuthor: author, referenceLinks: [], relatedTopics: [], documents: [], comments: [], viewpoints: [],
    number, elements: [], location: {}, ...init,
  };
}

/** La même observation, modifiée par `author` à `now`. */
export const touched = (topic: Observation, changes: Partial<Observation>, author: string, now: Date): Observation => ({ ...topic, ...changes, modifiedDate: isoDate(now), modifiedAuthor: author });

export function addComment(topic: Observation, text: string, author: string, now: Date): Observation {
  const comment: BcfComment = { guid: newGuid(), date: isoDate(now), author, text };
  return touched(topic, { comments: [...topic.comments, comment] }, author, now);
}

/** Les statuts vers lesquels `from` peut passer. */
export function allowedStatuses(lists: ObservationLists, from: string): string[] {
  const next = lists.statuses.includes(from) && Object.hasOwn(lists.transitions, from) ? lists.transitions[from] : undefined;
  return lists.statuses.filter((status) => status !== from && (!next || next.includes(status)));
}

/** Change le statut si la transition est permise, et l'écrit dans l'historique (un commentaire). */
export function changeStatus(topic: Observation, to: string, lists: ObservationLists, author: string, now: Date): Observation {
  if (to === topic.status) return topic;
  if (!allowedStatuses(lists, topic.status).includes(to)) throw new Error(`Passage de « ${topic.status} » à « ${to} » non permis.`);
  return { ...addComment(topic, `Statut : ${topic.status} → ${to}`, author, now), status: to };
}

/** L'emplacement d'un élément, lu dans les propriétés désignées (vides : rien). */
export function locate(props: FlatProps | undefined, settings: ObservationSettings): ObservationLocation {
  const read = (path: string | undefined) => {
    const value = path ? ownValue(props, path) : undefined;
    return value === undefined || value === null || value === '' ? undefined : formatValue(value);
  };
  return defined({ level: read(settings.level), room: read(settings.room), zone: read(settings.zone) });
}

/** Les observations dont un élément n'existe plus (fichier réexporté, élément supprimé). */
export const orphans = (topics: readonly Observation[], exists: (ref: ElementRef) => boolean): Observation[] =>
  topics.filter((topic) => topic.elements.some((ref) => !exists(ref)));

// ------------------------------------------------------------------ liste : filtres, tri, groupes

export interface ObservationFilter {
  statuses?: readonly string[];
  company?: string;
  trade?: string;
  level?: string;
  phase?: string;
  kind?: string;
  /** Échéance passée et observation pas terminée. */
  overdue?: boolean;
  /** Échéance au plus tard ce jour (AAAA-MM-JJ). */
  dueBefore?: string;
  text?: string;
}

const day = (iso: string | undefined) => iso?.slice(0, 10) ?? '';

export function isOverdue(topic: Observation, lists: ObservationLists, today: string): boolean {
  return topic.dueDate !== undefined && day(topic.dueDate) < today && !lists.done.includes(topic.status);
}

/** `today` : AAAA-MM-JJ. */
export function filterObservations(topics: readonly Observation[], filter: ObservationFilter, lists: ObservationLists, today: string): Observation[] {
  const query = filter.text ? fold(filter.text) : '';
  return topics.filter((topic) =>
    (!filter.statuses?.length || filter.statuses.includes(topic.status))
    && (!filter.company || topic.assignedTo === filter.company)
    && (!filter.trade || topic.labels.includes(filter.trade))
    && (!filter.level || topic.location.level === filter.level)
    && (!filter.phase || topic.stage === filter.phase)
    && (!filter.kind || topic.type === filter.kind)
    && (!filter.overdue || isOverdue(topic, lists, today))
    && (!filter.dueBefore || (topic.dueDate !== undefined && day(topic.dueDate) <= filter.dueBefore))
    && (!query || fold([topic.number, topic.title, topic.description, topic.assignedTo, ...topic.labels, topic.location.level, topic.location.room, topic.location.zone, ...topic.comments.map((c) => c.text)].filter(Boolean).join(' ')).includes(query)));
}

export type SortKey = 'number' | 'due' | 'status' | 'priority' | 'created' | 'modified' | 'title' | 'company' | 'level';
export const SORT_LABELS: Readonly<Record<SortKey, string>> = { number: 'Numéro', due: 'Échéance', status: 'Statut', priority: 'Priorité', created: 'Création', modified: 'Modification', title: 'Titre', company: 'Entreprise', level: 'Niveau' };

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

/** Trié (une copie) ; à égalité, par numéro. Les valeurs absentes vont à la fin. */
export function sortObservations(topics: readonly Observation[], key: SortKey, lists: ObservationLists): Observation[] {
  const rank = (list: readonly string[], value: string | undefined) => (value !== undefined && list.includes(value) ? list.indexOf(value) : list.length);
  const text = (topic: Observation): string | undefined => ({ due: day(topic.dueDate) || undefined, created: topic.creationDate, modified: topic.modifiedDate ?? topic.creationDate, title: topic.title, company: topic.assignedTo, level: topic.location.level } as Partial<Record<SortKey, string>>)[key];
  const compare = (a: Observation, b: Observation): number => {
    if (key === 'number') return 0;
    if (key === 'status') return rank(lists.statuses, a.status) - rank(lists.statuses, b.status);
    if (key === 'priority') return rank(lists.priorities, a.priority) - rank(lists.priorities, b.priority);
    const x = text(a), y = text(b);
    return x === y ? 0 : x === undefined || x === '' ? 1 : y === undefined || y === '' ? -1 : collator.compare(x, y);
  };
  return [...topics].sort((a, b) => compare(a, b) || a.number - b.number);
}

export type GroupKey = 'none' | 'company' | 'trade' | 'level' | 'status' | 'kind' | 'phase';
export const GROUP_LABELS: Readonly<Record<GroupKey, string>> = { none: 'Sans regroupement', company: 'Entreprise', trade: 'Lot', level: 'Niveau', status: 'Statut', kind: 'Type', phase: 'Phase' };
const NONE: Readonly<Record<GroupKey, string>> = { none: 'Toutes', company: '(sans entreprise)', trade: '(sans lot)', level: '(sans niveau)', status: '(sans statut)', kind: '(sans type)', phase: '(sans phase)' };

export function groupValue(topic: Observation, key: GroupKey): string {
  const value = { none: '', company: topic.assignedTo, trade: topic.labels[0], level: topic.location.level, status: topic.status, kind: topic.type, phase: topic.stage }[key];
  return value || NONE[key];
}

/** Groupes dans l'ordre de `order` s'il est donné, sinon alphabétique ; « (sans …) » en dernier. L'ordre des observations est gardé. */
export function groupObservations(topics: readonly Observation[], key: GroupKey, order: readonly string[] = []): { label: string; topics: Observation[] }[] {
  const groups = new Map<string, Observation[]>();
  for (const topic of topics) {
    const label = groupValue(topic, key);
    const list = groups.get(label);
    if (list) list.push(topic);
    else groups.set(label, [topic]);
  }
  const rank = (label: string) => (label === NONE[key] ? Infinity : order.includes(label) ? order.indexOf(label) : order.length);
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || collator.compare(a, b)).map(([label, list]) => ({ label, topics: list }));
}

// ------------------------------------------------------------------ couleurs par statut

const STATUS_COLORS: Readonly<Record<string, string>> = { Ouverte: '#dc2626', 'En cours': '#f59e0b', Résolue: '#2563eb', Contestée: '#9333ea', Clôturée: '#16a34a' };

// Un statut vient d'un fichier : jamais lu comme un membre d'Object (« constructor »…).
export const statusColor = (status: string, lists: ObservationLists): string => (Object.hasOwn(STATUS_COLORS, status) ? STATUS_COLORS[status] : categoryColor(Math.max(0, lists.statuses.indexOf(status)), status));

/** L'état passager « couleur par statut » : chaque élément prend la couleur de son observation la moins avancée. */
export function statusLayer(topics: readonly Observation[], resolve: (ref: ElementRef) => number | undefined, lists: ObservationLists): Map<number, ElementAppearance> {
  const best = new Map<number, { rank: number; status: string }>();
  for (const topic of topics) {
    const rank = lists.statuses.includes(topic.status) ? lists.statuses.indexOf(topic.status) : lists.statuses.length;
    for (const ref of topic.elements) {
      const element = resolve(ref);
      if (element === undefined) continue;
      const current = best.get(element);
      if (!current || rank < current.rank) best.set(element, { rank, status: topic.status });
    }
  }
  return new Map([...best].map(([element, { status }]) => [element, { color: statusColor(status, lists) }]));
}

// ------------------------------------------------------------------ BCF

const IFC_GUID = /^[0-9A-Za-z_$]{22}$/;

/**
 * Ce que le BCF a besoin de savoir d'un élément pour le désigner dans un autre outil : le type de sa maquette et, pour une
 * maquette Revit, ses propriétés non modifiables (`readOnly`, ce que le lecteur déclare) : elles portent son identité dans son
 * fichier. Aucun nom de propriété n'est connu ici : un entier est l'ElementId, un texte de 22 caractères le GlobalId.
 */
export interface ElementIdentity {
  /** `revit`, `ifc`, `glb` ou `usd`. */
  kind?: string;
  props?: FlatProps;
  readOnly?: readonly string[];
}

/** Le contexte d'un export BCF : il vient de la session ouverte ; sans lui, les éléments sont désignés par leur seule clé. */
export interface BcfExportContext {
  identify?: (ref: ElementRef) => ElementIdentity | undefined;
  /** La boîte de ces éléments, repère du modèle, Z vers le haut : elle règle la distance de la vue visée. */
  frame?: (refs: readonly ElementRef[]) => { min: Vec3; max: Vec3 } | undefined;
  /** Vrai si un obstacle sépare ce point de vue (premier) du point visé (second) : la caméra ne se met pas dans un mur. */
  blocked?: (from: Vec3, to: Vec3) => boolean;
}

/** Les éléments d'un point de vue sont surlignés de cette couleur (ARGB, sans « # »). */
export const HIGHLIGHT = 'FFFF3B30';
/** Longueur d'un trait de la croix qui marque le point, en mètres. */
const CROSS = 0.3;
const PART = /^(.+)~\d+$/;

/** La clé de l'élément d'origine : une pièce `<clé>~n` n'a pas d'identité à elle. */
export function baseKey(key: string): string {
  let base = key;
  for (let match = PART.exec(base); match; match = PART.exec(base)) base = match[1];
  return base;
}

function declaredIds(element: ElementIdentity): { guid?: string; id?: string } {
  const found: { guid?: string; id?: string } = {};
  for (const path of element.readOnly ?? []) {
    if (path.endsWith('*')) continue;
    const value = ownValue(element.props, path);
    if (found.id === undefined && typeof value === 'number' && Number.isInteger(value) && value > 0) found.id = String(value);
    else if (found.guid === undefined && typeof value === 'string' && IFC_GUID.test(value)) found.guid = value;
  }
  return found;
}

/**
 * Un élément pour le BCF : par GlobalId IFC, avec l'identifiant de l'outil auteur quand on le connaît (Revit : `AuthoringToolId`
 * = ElementId, `OriginatingSystem` = « Revit »), sinon par l'identifiant seul. Une pièce prend l'identité de son original.
 */
export function componentOf(key: string, element?: ElementIdentity): BcfComponent {
  const base = baseKey(key);
  const revit = /^rvt-(\d+)$/.exec(base);
  const found = element?.kind === 'revit' ? declaredIds(element) : {};
  if (revit) return defined({ ifcGuid: found.guid, originatingSystem: 'Revit', authoringToolId: revit[1] });
  if (IFC_GUID.test(base)) return element?.kind === 'revit' ? defined({ ifcGuid: base, originatingSystem: 'Revit', authoringToolId: found.id }) : { ifcGuid: base };
  return defined({ authoringToolId: base, originatingSystem: element?.kind });
}

/** L'inverse de `componentOf` ; null pour un composant vide. Un nombre n'est un ElementId Revit que si le système le dit (ou `revit`). */
export function keyOfComponent(component: BcfComponent, revit = false): string | null {
  if (component.ifcGuid) return component.ifcGuid;
  const id = component.authoringToolId;
  if (!id) return null;
  return /^\d+$/.test(id) && (revit || /revit/i.test(component.originatingSystem ?? '')) ? `rvt-${id}` : id;
}

/** Les clés possibles d'un composant, la plus sûre d'abord : le GlobalId, puis `rvt-<ElementId>` si un Revit donne les deux. */
function candidateKeys(component: BcfComponent, revit: boolean): string[] {
  const id = component.authoringToolId;
  const second = component.ifcGuid && id && /^\d+$/.test(id) && (revit || /revit/i.test(component.originatingSystem ?? '')) ? [`rvt-${id}`] : [];
  const first = keyOfComponent(component, revit);
  return first ? [first, ...second] : [];
}

/** La croix qui marque un point : trois traits de 30 cm centrés sur lui, le long de X, Y et Z. */
export function crossAt(point: Vec3): BcfLine[] {
  return [0, 1, 2].map((axis) => {
    const start = [...point] as Vec3, end = [...point] as Vec3;
    start[axis] = Math.round((start[axis] - CROSS / 2) * 1e6) / 1e6;
    end[axis] = Math.round((end[axis] + CROSS / 2) * 1e6) / 1e6;
    return { start, end };
  });
}

/**
 * Le point d'une croix (`crossAt`), au millimètre : trois traits courts (1 m au plus) qui se croisent en leur milieu. Rien
 * pour d'autres traits : les annotations d'un autre outil (« redlines ») ne déplacent pas le repère.
 */
export function crossCentre(lines: readonly BcfLine[] | undefined): Vec3 | undefined {
  if (lines?.length !== 3) return undefined;
  const middles = lines.map((line) => [0, 1, 2].map((axis) => (line.start[axis] + line.end[axis]) / 2));
  const short = lines.every((line) => Math.hypot(line.end[0] - line.start[0], line.end[1] - line.start[1], line.end[2] - line.start[2]) <= 1);
  const crossing = middles.every((middle) => Math.hypot(middle[0] - middles[0][0], middle[1] - middles[0][1], middle[2] - middles[0][2]) <= 0.001);
  return short && crossing ? middles[0].map((value) => Math.round(value * 1000) / 1000 + 0) as Vec3 : undefined;
}

/** Vrai si la vue regarde déjà ce point : à moins de 8° de son axe (perspective), ou à moins d'un dixième de sa hauteur (parallèle). */
export function isAimed(camera: NonNullable<BcfViewpoint['camera']>, point: Vec3): boolean {
  const to = [point[0] - camera.viewPoint[0], point[1] - camera.viewPoint[1], point[2] - camera.viewPoint[2]];
  const axis = unit(camera.direction), length = Math.hypot(to[0], to[1], to[2]);
  if (!axis || length < 1e-9) return false;
  const along = dot(axis, to);
  if (along <= 0) return false;
  return camera.kind === 'perspective' ? along / length > Math.cos((8 * Math.PI) / 180) : Math.sqrt(Math.max(0, length * length - along * along)) < (camera.viewToWorldScale ?? 10) / 10;
}

/** Un GUID dérivé de celui du sujet (ses chiffres décalés) : l'export répété du même sujet redonne le même point de vue visé. */
function aimedGuid(guid: string): string {
  const digits = guid.replace(/-/g, '');
  const rotated = digits.slice(13) + digits.slice(0, 13);
  return `${rotated.slice(0, 8)}-${rotated.slice(8, 12)}-${rotated.slice(12, 16)}-${rotated.slice(16, 20)}-${rotated.slice(20)}`.toLowerCase();
}

/**
 * Le sujet BCF d'une observation : ses champs propres retirés. Ses éléments sont dans la sélection et la couleur du premier point de vue ;
 * son point est marqué d'une croix, et regardé par un point de vue en tête quand la vue de l'utilisateur ne l'est pas déjà. Le point et
 * le repère sur plan vont dans `viewer-bim.json`, à nous.
 */
export function toBcfTopic(observation: Observation, context: BcfExportContext = {}): BcfTopic {
  const { number: _number, elements, pin, drawingPin, point, location: _location, origin: _origin, ...topic } = observation;
  void [_number, _location, _origin];
  const seen = new Set<string>();
  const components = elements.flatMap((ref) => {
    const component = componentOf(ref.key, context.identify?.({ ...ref, key: baseKey(ref.key) }));
    const id = JSON.stringify(component);
    return seen.has(id) ? [] : (seen.add(id), [component]);
  });
  const withElements = (viewpoint: BcfViewpoint): BcfViewpoint => defined({ ...viewpoint, selection: components, coloring: components.length > 0 ? [{ color: HIGHLIGHT, components }] : undefined });
  const viewerBim = pin || point || drawingPin ? defined({ point, pin, drawingPin }) : undefined;
  const [first, ...rest] = topic.viewpoints;
  if (!point) return defined({ ...topic, viewerBim, viewpoints: first ? [withElements(first), ...rest] : components.length > 0 ? [withElements({ guid: newGuid(), clippingPlanes: [], selection: [] })] : [] });
  const lines = crossAt(point);
  if (first?.camera && isAimed(first.camera, point)) return { ...topic, viewerBim, viewpoints: [{ ...withElements(first), lines }, ...rest] };
  const box = context.frame?.(elements);
  const radius = box ? Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2 : 0;
  const lead = withElements({ guid: aimedGuid(topic.guid), camera: aimAt(point, box ? Math.min(80, Math.max(4, radius * 2.5)) : 6, context.blocked), clippingPlanes: [], selection: [], lines });
  return { ...topic, viewerBim, viewpoints: [lead, ...(first ? [withElements(first)] : []), ...rest] };
}

/**
 * Une observation lue d'un sujet BCF. Ses éléments sont ceux de la sélection, sinon de la couleur, sinon des exceptions de visibilité : le
 * premier groupe dont un élément se retrouve (`resolves`) ; sans maquette, cherchés dans toutes. Son point : `viewer-bim.json`, sinon le
 * centre de la croix ; le reste (boîte des éléments, regard de la caméra) dépend de la maquette ouverte et se décide à l'ouverture.
 * `revit` : la maquette ouverte est un `.rvt` (un nombre seul est alors un ElementId).
 */
export function fromBcfTopic(topic: BcfTopic, number: number, options: { revit?: boolean; resolves?: (key: string) => boolean } = {}): Observation {
  const picks: ((viewpoint: BcfViewpoint) => BcfComponent[])[] = [(viewpoint) => viewpoint.selection, (viewpoint) => viewpoint.coloring?.flatMap((item) => item.components) ?? [], (viewpoint) => viewpoint.exceptions ?? []];
  const groups = picks.map((pick) => [...new Set(topic.viewpoints.flatMap((viewpoint) => pick(viewpoint).flatMap((component) => { const keys = candidateKeys(component, !!options.revit); return (options.resolves ? keys.find(options.resolves) ?? keys[0] : keys[0]) ?? []; })))]).filter((keys) => keys.length > 0);
  const keys = groups.find((group) => (options.resolves ? group.some(options.resolves) : true)) ?? groups[0] ?? [];
  const { viewerBim, ...rest } = topic;
  const extra = isRecord(viewerBim) ? viewerBim : {};
  const point = vec3(extra.point) ?? topic.viewpoints.reduce<Vec3 | undefined>((found, viewpoint) => found ?? crossCentre(viewpoint.lines), undefined);
  return defined({
    ...rest, number, elements: keys.map((key) => ({ key })), location: {}, point, pin: planPin(extra.pin), drawingPin: planPin(extra.drawingPin),
    viewpoints: topic.viewpoints.map(({ coloring: _coloring, exceptions: _exceptions, lines: _lines, ...viewpoint }) => ({ ...viewpoint, selection: [] })),
  });
}

/** Les listes du projet, telles que le BCF les décrit (extensions.xml). */
export function extensionsOf(book: ObservationBook): BcfExtensions {
  const { lists } = book;
  const users = [...new Set([...lists.companies, ...book.topics.flatMap((topic) => [topic.creationAuthor, ...topic.comments.map((comment) => comment.author)])].filter(Boolean))];
  return { topicTypes: [...lists.kinds], topicStatuses: [...lists.statuses], priorities: [...lists.priorities], topicLabels: [...lists.trades], users, stages: [...lists.phases] };
}

// ------------------------------------------------------------------ points de vue

const clean = (v: readonly number[]): Vec3 => [v[0] + 0, v[1] + 0, v[2] + 0];
const zUp = (v: readonly number[]): Vec3 => clean(yUpToZUp(v));
const yUp = (v: readonly number[]): Vec3 => clean(zUpToYUp(v));
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: readonly number[]): Vec3 | null => {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-12 ? [v[0] / length, v[1] / length, v[2] / length] : null;
};

/**
 * Le point de vue BCF d'une vue (repère du modèle, Y vers le haut → Z vers le haut). Les plans de coupe libres d'abord, puis
 * la boîte de coupe en six plans (normales vers l'extérieur, la partie retirée). `aspect` : largeur / hauteur de la vue.
 */
export function viewpointOfView(view: { camera: SavedViewCamera; sections?: readonly SavedPlane[]; sectionBox?: SectionBoxSpec }, aspect: number, guid: string): BcfViewpoint {
  const { camera } = view;
  const base = { viewPoint: zUp(camera.position), direction: zUp(camera.direction), up: zUp(camera.up) };
  const planes: BcfClippingPlane[] = (view.sections ?? []).filter((plane) => plane.enabled).map((plane) => ({ location: zUp(plane.point), direction: zUp(plane.normal) }));
  if (view.sectionBox) for (const face of boxFaces(view.sectionBox)) planes.push({ location: zUp(face.centre), direction: zUp(face.normal) });
  return {
    guid,
    camera: camera.projection === 'perspective'
      ? { kind: 'perspective', ...base, fieldOfView: camera.fov ?? 45, aspectRatio: aspect }
      : { kind: 'orthogonal', ...base, viewToWorldScale: camera.size?.[1] ?? 10, aspectRatio: camera.size ? camera.size[0] / camera.size[1] : aspect },
    clippingPlanes: planes,
    selection: [],
  };
}

/**
 * Six plans qui forment une boîte tournée autour de la verticale (trois paires opposées, une horizontale) : la boîte de coupe
 * du viewer, repère du modèle (Y vers le haut) ; sinon null.
 */
export function boxOfPlanes(planes: readonly BcfClippingPlane[]): SectionBoxSpec | null {
  if (planes.length !== 6) return null;
  const faces = planes.map((plane) => ({ point: yUp(plane.location), normal: unit(yUp(plane.direction)) }));
  if (faces.some((face) => !face.normal)) return null;
  const normals = faces.map((face) => face.normal!);
  const used = new Set<number>();
  const pairs: Vec3[] = [];
  for (let i = 0; i < 6; i++) {
    if (used.has(i)) continue;
    const j = normals.findIndex((normal, k) => k > i && !used.has(k) && dot(normal, normals[i]) < -0.9999);
    if (j < 0) return null;
    used.add(i).add(j);
    pairs.push(normals[i]);
  }
  const horizontal = pairs.filter((normal) => Math.abs(normal[1]) < 1e-6);
  if (horizontal.length !== 2 || !pairs.some((normal) => Math.abs(normal[1]) > 0.9999) || Math.abs(dot(horizontal[0], horizontal[1])) > 1e-6) return null;
  // L'axe x de la boîte (cos, 0, −sin) : la normale horizontale dont l'angle est dans ]−45°, 45°].
  const angleOf = (normal: Vec3) => (Math.atan2(-normal[2], normal[0]) * 180) / Math.PI;
  const rotation = horizontal.flatMap((normal) => [normal, clean([-normal[0], -normal[1], -normal[2]])]).map(angleOf).find((angle) => angle > -45 + 1e-9 && angle <= 45 + 1e-9)!;
  const radians = (rotation * Math.PI) / 180, c = Math.cos(radians), s = Math.sin(radians);
  const axes: Vec3[] = [[c, 0, -s], [0, 1, 0], [s, 0, c]];
  const along: number[] = [], half: number[] = [];
  for (const axis of axes) {
    const plus = faces.find((face) => dot(face.normal!, axis) > 0.9999), minus = faces.find((face) => dot(face.normal!, axis) < -0.9999);
    if (!plus || !minus) return null;
    const high = dot(plus.point, axis), low = dot(minus.point, axis);
    if (!(high > low)) return null;
    along.push((high + low) / 2);
    half.push((high - low) / 2);
  }
  const centre = [0, 1, 2].map((i) => axes[0][i] * along[0] + axes[1][i] * along[1] + axes[2][i] * along[2]);
  return { min: clean(centre.map((value, i) => value - half[i])), max: clean(centre.map((value, i) => value + half[i])), rotation };
}

/** La vue (repère du modèle, Y vers le haut) d'un point de vue BCF, à ouvrir comme une vue de l'utilisateur ; null sans caméra. */
export function viewOfViewpoint(viewpoint: BcfViewpoint, name: string): SavedView | null {
  const camera = viewpoint.camera;
  if (!camera) return null;
  const direction = unit(yUp(camera.direction)), up = unit(yUp(camera.up));
  if (!direction || !up) return null;
  const savedCamera: SavedViewCamera = camera.kind === 'perspective'
    ? defined({ position: yUp(camera.viewPoint), direction, up, projection: 'perspective' as const, fov: camera.fieldOfView })
    : { position: yUp(camera.viewPoint), direction, up, projection: 'orthographic', size: [(camera.viewToWorldScale ?? 10) * (camera.aspectRatio ?? 1), camera.viewToWorldScale ?? 10] };
  const planes = viewpoint.clippingPlanes;
  const box = planes.length >= 6 ? boxOfPlanes(planes.slice(-6)) : null;
  const free = (box ? planes.slice(0, -6) : planes).map((plane): SavedPlane => ({ point: yUp(plane.location), normal: unit(yUp(plane.direction)) ?? [0, 1, 0], enabled: true }));
  return defined({ name, kind: '3d' as const, origin: 'user' as const, camera: savedCamera, sections: free, sectionBox: box ?? undefined });
}

/**
 * Une caméra en perspective qui regarde `point` (Z vers le haut) d'en haut, de biais, à `distance` mètres. `blocked` : un obstacle
 * entre la caméra et le point écarte la place ; on essaie les autres côtés, puis plus près.
 */
export function aimAt(point: Vec3, distance = 6, blocked?: (from: Vec3, to: Vec3) => boolean): BcfViewpoint['camera'] {
  let viewPoint: Vec3 = [point[0] - distance * 0.6, point[1] - distance * 0.6, point[2] + distance * 0.5];
  if (blocked) {
    const places = [1, 0.5, 0.25].flatMap((scale) => [0, 90, 270, 180, 45, 315, 135, 225].map((turn): Vec3 => {
      const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
      return [point[0] - distance * scale * (0.6 * c - 0.6 * s), point[1] - distance * scale * (0.6 * s + 0.6 * c), point[2] + distance * scale * 0.5];
    }));
    viewPoint = places.find((place) => !blocked(place, point)) ?? viewPoint;
  }
  const direction = unit([point[0] - viewPoint[0], point[1] - viewPoint[1], point[2] - viewPoint[2]])!;
  const up = unit([-direction[2] * direction[0], -direction[2] * direction[1], 1 - direction[2] * direction[2]])!;
  return { kind: 'perspective', viewPoint, direction, up, fieldOfView: 60, aspectRatio: 1.5 };
}

// ------------------------------------------------------------------ ponts : conflits et propriétés requises

const refText = (ref: ElementRef) => `${ref.model ?? ''}/${ref.key}`;

/** Une observation pour un conflit : ses deux éléments, son point (Z vers le haut), une vue qui le regarde. */
export function observationFromClash(record: ClashRecord, label: (ref: ElementRef) => string, author: string, now: Date, lists: ObservationLists): Observation {
  const topic = clashTopic(record, label);
  const point = zUp(topic.point);
  return newObservation({
    title: topic.title, type: 'Conflit', description: [topic.description, topic.comment].filter(Boolean).join('\n'),
    elements: [record.a, record.b], point, origin: `clash:${[record.a, record.b].map(refText).sort().join(' × ')}`,
    viewpoints: [{ guid: newGuid(), camera: aimAt(point), clippingPlanes: [], selection: [] }],
  }, author, now, lists, 0);
}

/** Une observation pour les propriétés requises qui manquent à un élément ; `point` : le centre de l'élément (Z vers le haut). */
export function observationFromFailures(ref: ElementRef, label: string, lines: readonly string[], point: Vec3 | undefined, author: string, now: Date, lists: ObservationLists): Observation {
  return newObservation(defined({
    title: `${label} : propriété${lines.length > 1 ? 's' : ''} requise${lines.length > 1 ? 's' : ''}`, type: 'Défaut', description: lines.join('\n'),
    elements: [ref], point, origin: `requirement:${refText(ref)}`,
    viewpoints: point ? [{ guid: newGuid(), camera: aimAt(point), clippingPlanes: [], selection: [] }] : [],
  }), author, now, lists, 0);
}

/** Ajoute les valeurs que ces observations utilisent aux listes du projet. */
export function extendLists(lists: ObservationLists, topics: readonly Observation[]): ObservationLists {
  const add = (list: readonly string[], values: (string | undefined)[]) => [...new Set([...list, ...values.filter((value): value is string => !!value)])];
  return {
    ...lists,
    kinds: add(lists.kinds, topics.map((topic) => topic.type)), statuses: add(lists.statuses, topics.map((topic) => topic.status)),
    trades: add(lists.trades, topics.flatMap((topic) => topic.labels)), priorities: add(lists.priorities, topics.map((topic) => topic.priority)),
    phases: add(lists.phases, topics.map((topic) => topic.stage)), companies: add(lists.companies, topics.map((topic) => topic.assignedTo)),
  };
}

/** Ajoute des observations (numérotées à la suite) ; une observation dont l'origine existe déjà n'est pas ajoutée. */
export function addObservations(book: ObservationBook, list: readonly Observation[]): { book: ObservationBook; added: number } {
  const origins = new Set(book.topics.flatMap((topic) => (topic.origin ? [topic.origin] : [])));
  let number = nextNumber(book.topics);
  const fresh = list.filter((topic) => !topic.origin || !origins.has(topic.origin)).map((topic) => ({ ...topic, number: number++ }));
  const topics = [...book.topics, ...fresh];
  return { book: { ...book, topics, lists: extendLists(book.lists, fresh) }, added: fresh.length };
}

// ------------------------------------------------------------------ fusion (import d'un .bcf, JSON déposé)

const time = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0);

function unionBy<T extends { guid: string }>(base: readonly T[], other: readonly T[], fill: (mine: T, theirs: T) => T = (mine) => mine): T[] {
  const byGuid = new Map(other.map((item) => [item.guid.toLowerCase(), item]));
  const seen = new Set(base.map((item) => item.guid.toLowerCase()));
  return [...base.map((item) => { const twin = byGuid.get(item.guid.toLowerCase()); return twin ? fill(item, twin) : item; }), ...other.filter((item) => !seen.has(item.guid.toLowerCase()))];
}

/**
 * Une même observation venue de deux côtés : la plus récemment modifiée l'emporte champ par champ ; commentaires, points de
 * vue et documents sont réunis par GUID (photos et images reprises de l'autre côté s'il le faut) ; les éléments gardent leur
 * maquette, et le repère, le point et l'emplacement viennent du côté qui les a.
 */
export function mergeTopic(mine: Observation, theirs: Observation): Observation {
  const newer = time(theirs.modifiedDate ?? theirs.creationDate) >= time(mine.modifiedDate ?? mine.creationDate);
  const [base, other] = newer ? [theirs, mine] : [mine, theirs];
  return defined({
    ...base,
    number: mine.number,
    comments: unionBy(base.comments, other.comments).sort((a, b) => time(a.date) - time(b.date)),
    viewpoints: unionBy(base.viewpoints, other.viewpoints, (item, twin) => defined({ ...item, snapshot: item.snapshot ?? twin.snapshot })),
    documents: unionBy<BcfDocument>(base.documents, other.documents, (item, twin) => defined({ ...item, data: item.data ?? twin.data })),
    elements: [mine, theirs].find((topic) => topic.elements.some((ref) => ref.model !== undefined))?.elements ?? base.elements,
    pin: base.pin ?? other.pin,
    drawingPin: base.drawingPin ?? other.drawingPin,
    point: base.point ?? other.point,
    location: { ...other.location, ...base.location },
    origin: base.origin ?? other.origin,
    files: mine.files ?? theirs.files,
  });
}

/** Réunit deux carnets par GUID de sujet : un sujet nouveau est ajouté (numéro gardé s'il est libre), un sujet connu est fusionné. */
export function mergeBooks(current: ObservationBook, incoming: ObservationBook): { book: ObservationBook; added: number; updated: number } {
  const topics = [...current.topics];
  const index = new Map(topics.map((topic, i) => [topic.guid.toLowerCase(), i]));
  const numbers = new Set(topics.map((topic) => topic.number));
  let added = 0, updated = 0;
  for (const topic of incoming.topics) {
    const at = index.get(topic.guid.toLowerCase());
    if (at !== undefined) {
      topics[at] = mergeTopic(topics[at], topic);
      updated++;
      continue;
    }
    const number = topic.number > 0 && !numbers.has(topic.number) ? topic.number : nextNumber(topics);
    numbers.add(number);
    index.set(topic.guid.toLowerCase(), topics.length);
    topics.push({ ...topic, number });
    added++;
  }
  const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];
  const { lists } = current, other = incoming.lists;
  const merged: ObservationLists = {
    kinds: union(lists.kinds, other.kinds), statuses: union(lists.statuses, other.statuses), done: union(lists.done, other.done), trades: union(lists.trades, other.trades),
    priorities: union(lists.priorities, other.priorities), phases: union(lists.phases, other.phases), companies: union(lists.companies, other.companies),
    transitions: { ...other.transitions, ...lists.transitions },
  };
  return { book: { settings: { ...incoming.settings, ...defined(current.settings) }, lists: extendLists(merged, topics), topics }, added, updated };
}

// ------------------------------------------------------------------ section `observations` du JSON

/** La section du contrat : réglages, listes, observations sans photos ni images (elles sont dans le .bcf). Vide : rien. */
export function observationsToJson(book: ObservationBook): Record<string, unknown> | undefined {
  const settings = defined(book.settings);
  if (book.topics.length === 0 && Object.keys(settings).length === 0 && JSON.stringify(book.lists) === JSON.stringify(defaultLists())) return undefined;
  return {
    settings,
    lists: structuredClone(book.lists),
    topics: book.topics.map((topic) => ({
      ...topic,
      viewpoints: topic.viewpoints.map(({ snapshot: _snapshot, ...viewpoint }) => viewpoint),
      documents: topic.documents.map(({ data: _data, ...document }) => document),
    })),
  };
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const vec3 = (value: unknown): Vec3 | undefined => (Array.isArray(value) && value.length === 3 && value.every(finite) ? [value[0], value[1], value[2]] : undefined);
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const planPin = (value: unknown): PlanPin | undefined => (isRecord(value) && typeof value.plan === 'string' && finite(value.x) && finite(value.y) ? { plan: value.plan, x: value.x, y: value.y } : undefined);

function parseViewpoint(raw: Record<string, unknown>): BcfViewpoint | null {
  if (typeof raw.guid !== 'string') return null;
  const camera = isRecord(raw.camera) ? raw.camera : undefined;
  const viewPoint = vec3(camera?.viewPoint), direction = vec3(camera?.direction), up = vec3(camera?.up);
  return defined({
    guid: raw.guid,
    camera: camera && viewPoint && direction && up && (camera.kind === 'perspective' || camera.kind === 'orthogonal') ? defined({
      kind: camera.kind as BcfCamera['kind'], viewPoint, direction, up,
      fieldOfView: finite(camera.fieldOfView) ? camera.fieldOfView : undefined, viewToWorldScale: finite(camera.viewToWorldScale) ? camera.viewToWorldScale : undefined, aspectRatio: finite(camera.aspectRatio) ? camera.aspectRatio : undefined,
    }) : undefined,
    clippingPlanes: records(raw.clippingPlanes).flatMap((plane) => { const location = vec3(plane.location), dir = vec3(plane.direction); return location && dir ? [{ location, direction: dir }] : []; }),
    selection: records(raw.selection).map((component) => defined({ ifcGuid: str(component.ifcGuid), originatingSystem: str(component.originatingSystem), authoringToolId: str(component.authoringToolId) })),
  });
}

const bcfFiles = (value: unknown): BcfFile[] | undefined => {
  const files = records(value).flatMap((file) => (typeof file.filename === 'string' && file.filename ? [defined({ filename: file.filename, date: str(file.date), reference: str(file.reference) })] : []));
  return files.length > 0 ? files : undefined;
};

function parseTopic(raw: Record<string, unknown>, index: number): Observation | null {
  if (typeof raw.guid !== 'string' || typeof raw.title !== 'string' || typeof raw.creationDate !== 'string') return null;
  const location = isRecord(raw.location) ? defined({ level: str(raw.location.level), room: str(raw.location.room), zone: str(raw.location.zone) }) : {};
  return defined({
    guid: raw.guid, type: str(raw.type) ?? '', status: str(raw.status) ?? '', title: raw.title, priority: str(raw.priority), labels: strings(raw.labels),
    creationDate: raw.creationDate, creationAuthor: str(raw.creationAuthor) ?? '', modifiedDate: str(raw.modifiedDate), modifiedAuthor: str(raw.modifiedAuthor),
    dueDate: str(raw.dueDate), assignedTo: str(raw.assignedTo), stage: str(raw.stage), description: str(raw.description),
    referenceLinks: strings(raw.referenceLinks), relatedTopics: strings(raw.relatedTopics),
    documents: records(raw.documents).flatMap((document) => (typeof document.guid === 'string' && typeof document.filename === 'string'
      ? [defined({ guid: document.guid, documentGuid: str(document.documentGuid), filename: document.filename, description: str(document.description), url: str(document.url) })] : [])),
    comments: records(raw.comments).flatMap((comment) => (typeof comment.guid === 'string' && typeof comment.date === 'string'
      ? [defined({ guid: comment.guid, date: comment.date, author: str(comment.author) ?? '', text: str(comment.text) ?? '', viewpoint: str(comment.viewpoint), modifiedDate: str(comment.modifiedDate), modifiedAuthor: str(comment.modifiedAuthor) })] : [])),
    viewpoints: records(raw.viewpoints).flatMap((viewpoint) => parseViewpoint(viewpoint) ?? []),
    number: finite(raw.number) && raw.number > 0 ? raw.number : index + 1,
    elements: records(raw.elements).flatMap((ref) => (typeof ref.key === 'string' && ref.key ? [defined({ key: ref.key, model: str(ref.model) })] : [])),
    pin: planPin(raw.pin), drawingPin: planPin(raw.drawingPin), point: vec3(raw.point), location, origin: str(raw.origin), files: bcfFiles(raw.files),
  });
}

/** Lit la section `observations` ; une section illisible donne `undefined`, une observation illisible est écartée. */
export function parseObservations(raw: unknown): ObservationBook | undefined {
  if (!isRecord(raw)) return undefined;
  const defaults = defaultLists();
  const given = isRecord(raw.lists) ? raw.lists : {};
  const list = (name: Exclude<keyof ObservationLists, 'transitions'>) => (Array.isArray(given[name]) ? strings(given[name]) : defaults[name]);
  const transitions = isRecord(given.transitions)
    ? Object.fromEntries(Object.entries(given.transitions).filter(([, next]) => Array.isArray(next)).map(([status, next]) => [status, strings(next)]))
    : defaults.transitions;
  const settings = isRecord(raw.settings) ? defined({ level: str(raw.settings.level), room: str(raw.settings.room), zone: str(raw.settings.zone) }) : {};
  return {
    settings,
    lists: { kinds: list('kinds'), statuses: list('statuses'), done: list('done'), trades: list('trades'), priorities: list('priorities'), phases: list('phases'), companies: list('companies'), transitions },
    topics: records(raw.topics).flatMap((topic, i) => parseTopic(topic, i) ?? []),
  };
}

// ------------------------------------------------------------------ CSV

/** La liste en CSV (« ; », pour un tableur réglé en français) : une ligne par observation. */
export function observationsCsv(topics: readonly Observation[]): string {
  const header = ['N°', 'Titre', 'Type', 'Statut', 'Entreprise', 'Lot', 'Phase', 'Priorité', 'Échéance', 'Niveau', 'Local', 'Zone', 'Créée le', 'Auteur', 'Description', 'Maquette', 'Identifiant'];
  const rows = topics.map((topic) => [
    topic.number, topic.title, topic.type, topic.status, topic.assignedTo ?? '', topic.labels.join(', '), topic.stage ?? '', topic.priority ?? '',
    frenchDate(topic.dueDate), topic.location.level ?? '', topic.location.room ?? '', topic.location.zone ?? '', frenchDate(topic.creationDate), topic.creationAuthor, topic.description ?? '', seenOn(topic), topic.guid,
  ]);
  return [header, ...rows].map((row) => row.map((cell) => csvCell(cell)).join(';')).join('\r\n');
}
