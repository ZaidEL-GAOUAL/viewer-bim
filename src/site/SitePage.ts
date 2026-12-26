// La page « Étude de site » : un écran d'accueil (« Où est votre projet ? » : une adresse, la carte du monde, les études
// gardées), puis cinq étapes toujours visibles en tête du panneau (Lieu, Terrain, Voisinage, Volumes, Analyses), faites dans
// l'ordre mais libres d'être revues. Le panneau ne montre que l'étape ouverte, avec une seule action principale à son pied ;
// la fiche de ce qu'on choisit dans la vue vient à droite ; les gestes de vue sont en bas de la 3D. C'est la disposition de la
// page Maquette (styles/shell.css). Le sol est drapé d'un fond de carte dès le lieu choisi ; voisins et relief se chargent seuls.
// L'étude est gardée dans le navigateur (IndexedDB) à chaque changement et s'enregistre en fichier JSON
// (docs/contrat-etude.md) ; une maquette BIM (Revit, IFC, glb…) peut être posée sur le site. Une proposition s'exporte
// en GLB + JSON pour le viewer, géoréférencée.

import { pageHeader, type HeaderDocument, type PageHeader } from '../ui/header.ts';
import { Vector3 } from 'three';
import { fold as plain, integer, oneDecimal } from '../data/text.ts';
import { Sketch } from '../engine/sketch.ts';
import { runSliced } from '../engine/sliced.ts';
import { OSM, checkTemplate, customSatellite, customSource, lonLatToTile, photoFor, saveCustomSatellite, tileUrl, type ImagerySource } from '../geo/imageryTiles.ts';
import { button, download, h } from '../ui/dom.ts';
import { createGuide, explain, type Guide } from '../ui/guide.ts';
import { tipsIn } from '../ui/toolTips.ts';
import { helpButton, iconButton, labelButton } from '../ui/icons.ts';
import { checkbox, confirm, dialog, emptyState, field, menu, notice, progress, select, setBusy, tabs, type MenuEntry, type Progress } from '../ui/kit.ts';
import { panelGrip } from '../ui/panelSize.ts';
import type { SamplePoint } from './analysis.ts';
import { groundAt, heightCounts, loadContext, toEnu, toGeo, type LoadedContext } from './context.ts';
import { proposalGlb, proposalMetadata } from './exportGlb.ts';
import { GEOCODER_CREDIT, MIN_QUERY_LENGTH, reversePlace, searchPlaces, type Place } from './geocode.ts';
import { bar, centroid, rectangle, toScene, translate, volumeMesh } from './massing.ts';
import { figureRows, polygonArea, proposalFigures, toTsv } from './metrics.ts';
import { PARCEL_CREDIT, fetchParcel } from './parcel.ts';
import { placementFor, type ModelSnapshot } from './placedModel.ts';
import { ASSUMED_CSS, NEIGHBOUR_CSS, SiteScene } from './SiteScene.ts';
import { siteChapters } from './siteTour.ts';
import { STEP_LINES } from './stepTips.ts';
import { STEPS, isDone, missingFor, nextStep, warningFor, type NeighbourStatus, type StepId, type StepState } from './steps.ts';
import { StudyStore, openStudyStore, type StudySummary } from './store.ts';
import { MAX_FLOORS, MAX_FLOOR_HEIGHT, MAX_MODELS, MAX_OUTLINE_POINTS, MAX_PROPOSALS, MAX_VOLUMES, MIN_FLOOR_HEIGHT, newId, newProposal, newStudy, parseStudy, safeColor, studyToJson, type ModelRole, type PlacedModel, type Proposal, type Study, type Volume, type XY } from './study.ts';
import { daySunPath, defaultUtcOffset, localTime, presetDays, sunPosition, sunVector } from './sun.ts';
import { zoneCity, zoneFor, zoneOffset } from './timeZones.ts';
import { askName, block, choice, choices, facts, fill, fold, heading, legendLine, note, numberInput, para, row, shapeButton, stepper, swatch, viewTool, type StepMark } from './ui.ts';
import { WorldMap } from './WorldMap.ts';

type DrawMode = 'limit' | 'parcel' | 'rectangle' | 'polygon' | 'bar';
type Selection = { kind: 'volume'; id: string } | { kind: 'neighbour'; index: number } | { kind: 'model'; id: string } | null;
type AnalysisKind = 'sun-ground' | 'sun-facade' | 'vsc';
export type AnalysisTab = 'ombres' | 'soleil' | 'chiffres';
type Background = 'photo' | 'plan' | 'none';
/** Ce que le panneau montre : son titre, son contenu, et à son pied la suite. */
interface Page { title: string; body: (HTMLElement | null | false)[]; foot?: (HTMLElement | null | false)[] }

interface AnalysisResult {
  kind: AnalysisKind;
  key: string;
  values: Float32Array;
  /** Positions affichées (décollées de leur surface) et taille des points (m). */
  display: Float32Array;
  size: number;
  label: string;
  /** Durée du jour (heures de soleil) : le haut de l'échelle. */
  dayLength: number;
}

const SQUARE_FEET = 10.763910416709722;
const DEFAULT_RADIUS = 300;
const RADII = [150, 300, 450, 600];
const SUN_STEP_MINUTES = 10;
/** Points au plus par analyse : borne le nombre de rayons (≈ 6 000 × 432 pour la composante de ciel). */
const MAX_POINTS = 6000;
const SUN_GRADIENT = ['#253494', '#2c7fb8', '#41b6c4', '#a1dab4', '#ffffcc'];
const MODEL_ACCEPT = '.rvt,.rfa,.rte,.rft,.ifc,.glb,.gltf,.bin,.json,.usdz,.usda,.usdc,.usd,.png,.jpg,.jpeg,.webp';
const PLAY_SECONDS = 10;
/** Les seuils de shell.css : une feuille à la fois, puis la feuille sous la vue. */
const NARROW_LAYOUT = '(max-width: 1080px)', PHONE_LAYOUT = '(max-width: 720px)';

const VSC_BINS: { min: number; color: string; label: string }[] = [
  { min: 27, color: '#1a9850', label: '27 % et plus' },
  { min: 15, color: '#fee08b', label: '15 à 27 %' },
  { min: 5, color: '#fc8d59', label: '5 à 15 %' },
  { min: -Infinity, color: '#d73027', label: 'moins de 5 %' },
];
const ANALYSES: { kind: AnalysisKind; name: string; intro: string }[] = [
  { kind: 'sun-ground', name: 'Heures de soleil au sol', intro: 'Sur tout le terrain, le jour choisi' },
  { kind: 'sun-facade', name: 'Heures de soleil en façade', intro: 'Sur vos volumes, étage par étage, le jour choisi' },
  { kind: 'vsc', name: 'Ciel visible en façade', intro: 'La part du ciel vue de chaque étage (VSC), quel que soit le jour' },
];
const ANALYSIS_NAMES = Object.fromEntries(ANALYSES.map((a) => [a.kind, a.name])) as Record<AnalysisKind, string>;
const USE_LIMITS = 'Résultats indicatifs, pour comparer des options en début de projet : ce n’est pas une étude réglementaire.';

/** Le tracé en cours : son titre dans le panneau, et la consigne posée sur la vue. */
const DRAWING: Record<DrawMode, { title: string; hint: string }> = {
  limit: { title: 'Tracer le terrain', hint: 'Cliquez les coins du terrain, puis le premier pour fermer' },
  parcel: { title: 'Choisir la parcelle', hint: 'Cliquez une parcelle : sa limite est lue au cadastre' },
  rectangle: { title: 'Dessiner un rectangle', hint: 'Cliquez un coin, puis le coin opposé' },
  polygon: { title: 'Dessiner un polygone', hint: 'Cliquez les sommets, puis le premier pour fermer' },
  bar: { title: 'Dessiner une barre', hint: 'Cliquez le début de la barre, puis sa fin' },
};

const today = () => new Date().toLocaleDateString('fr-FR');
const dayText = (day: string) => day.split('-').reverse().join('/');
const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** « UTC+5:30 », « UTC−3 ». */
function offsetText(offset: number): string {
  const minutes = Math.round(Math.abs(offset) * 60);
  return `UTC${offset >= 0 ? '+' : '−'}${Math.floor(minutes / 60)}${minutes % 60 ? `:${String(minutes % 60).padStart(2, '0')}` : ''}`;
}
const slug = (text: string) => plain(text).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'etude';
/** « 14 h », « 9 h 05 ». */
const clockText = (minutes: number) => `${Math.floor(minutes / 60)} h${Math.round(minutes % 60) ? ` ${String(Math.round(minutes % 60)).padStart(2, '0')}` : ''}`;
const round1 = (value: number) => Math.round(value * 10) / 10;
const metres = (value: number) => `${oneDecimal.format(value)} m`;
/** Les milliers séparés, à l'écran seulement : le tableau copié garde des nombres qu'un tableur sait lire. */
const grouped = (cell: string) => cell === '—' ? 'inconnu' : cell.replace(/^\d{4,}/, (digits) => integer.format(Number(digits)));
const plural = (count: number, one: string, many: string) => `${integer.format(count)} ${count > 1 ? many : one}`;
const fourDecimals = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const coordinates = (latitude: number, longitude: number) =>
  `${fourDecimals.format(Math.abs(latitude))}° ${latitude >= 0 ? 'N' : 'S'}, ${fourDecimals.format(Math.abs(longitude))}° ${longitude >= 0 ? 'E' : 'O'}`;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Couleur d'une échelle (couleurs CSS « #rrggbb » mélangées en sRGB), rendue en linéaire pour three.js. */
function colorRamp(stops: readonly string[], t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1), i = Math.min(Math.max(0, stops.length - 2), Math.floor(x)), f = x - i;
  const parse = (css: string) => [1, 3, 5].map((at) => parseInt(css.slice(at, at + 2), 16) / 255);
  const [a, b] = [parse(stops[i]), parse(stops[Math.min(stops.length - 1, i + 1)])];
  return a.map((v, k) => {
    const c = v + (b[k] - v) * f;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
}

const perimeter = (footprint: readonly XY[]): number => footprint.reduce((sum, [x, y], i) => {
  const [nx, ny] = footprint[(i + 1) % footprint.length];
  return sum + Math.hypot(nx - x, ny - y);
}, 0);

/** Vrai si cette tuile se charge : de quoi savoir si le service de cartes répond. */
const reachable = (url: string): Promise<boolean> => new Promise((resolve) => {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.onload = () => resolve(true);
  image.onerror = () => resolve(false);
  image.src = url;
});

export class SitePage {
  private study: Study | null = null;
  private step: StepId = 'lieu';
  private tab: AnalysisTab = 'ombres';
  private proposalId = '';
  private selection: Selection = null;
  private mode: DrawMode | null = null;
  /** Augmente à chaque changement du voisinage (chargement, hauteur corrigée, voisin supprimé) : les analyses en dépendent. */
  private contextRevision = 0;
  private store = new StudyStore(null);
  private storeChecked = false;
  private recent: StudySummary[] = [];
  private saveTimer = 0;
  private saveState: 'saved' | 'pending' | 'failed' = 'saved';
  /** Des changements que seul un fichier garderait (magasin indisponible ou plein). */
  private unsavedFile = false;
  /** L'étude d'exemple de la visite, tant que rien n'y est changé : elle n'est pas gardée. */
  private example: Study | null = null;
  /** Le fond est retiré le temps de l'exemple : une autre étude retrouve le sien. */
  private bare = false;
  /** `failed` : le service ne répond pas (les coordonnées s'ouvrent, elles marchent sans lui). */
  private readonly search = { busy: false, status: '', error: false, failed: false, query: '', results: [] as Place[] };
  private neighbourStatus: NeighbourStatus = 'none';
  private neighbourMessage = '';
  private radius = DEFAULT_RADIUS;
  /** La lecture du voisinage en cours, et l'étude (identifiant) pour laquelle elle se fait. */
  private loading: { studyId: string; controller: AbortController } | null = null;
  private readonly snapshots = new Map<string, ModelSnapshot>();
  /** L'avancement du voisinage, mis à jour sans refaire le panneau. */
  private readonly loadingBar: Progress = progress({ label: 'Lecture des voisins', onCancel: () => this.loading?.controller.abort() });
  /** Une maquette reçue du viewer sans géoréférence : posée dès que le lieu est choisi. */
  private pendingModel: ModelSnapshot | null = null;
  /** Le fond voulu ; « photo » devient le plan là où aucune photo n'existe. */
  private background: Background = 'photo';
  /** Le fond de carte ne se charge pas (service injoignable) : la vue le dit. */
  private backgroundFailed = false;
  /** La photo mondiale branchée par l'utilisateur (sa clé), relue quand il la change. */
  private custom: ImagerySource | null = customSatellite();
  /** Le résultat de recherche montré sur la carte, en attente de confirmation. */
  private proposed: Place | null = null;
  /** Un repère attend sa confirmation sur la carte : l'action principale est là-bas. */
  private pinned = false;
  /** La carte du monde est montrée par-dessus la scène (écran d'accueil, ou « Choisir sur la carte »). */
  private mapOpen = true;
  private mapFailed = false;
  /** Premier point d'un rectangle ou d'une barre en cours de tracé (pour les cotes affichées). */
  private drawStart: XY | null = null;
  private playFrame = 0;
  private readonly cache = new Map<string, AnalysisResult>();
  private shown: AnalysisResult | null = null;
  private running: { kind: AnalysisKind; controller: AbortController; bar: Progress } | null = null;
  private analysisNote = '';
  private drag: { apply: (de: number, dn: number) => void; start: XY; height: number; moved: boolean; x: number; y: number } | null = null;
  private day = presetDays(new Date().getFullYear())[3].day;
  private minutes = 14 * 60;
  private shadows = true;
  private threshold = { sun: 2, vsc: 27 };
  private barWidth = 12;
  /** Les voisins sont dessinés avec les hauteurs supposées teintées (étape « Voisinage »). */
  private checking = false;
  /** Téléphone : le panneau replié sur la suite des étapes, la vue prend la place. */
  private folded = false;

  private readonly root: HTMLElement;
  private readonly scene: SiteScene;
  private readonly sketch: Sketch;
  private readonly worldMap = new WorldMap();
  private readonly viewport: HTMLElement;
  private readonly narrow = window.matchMedia(NARROW_LAYOUT);
  private readonly phone = window.matchMedia(PHONE_LAYOUT);

  private readonly guide: Guide;
  private readonly stepsEl = h('nav', { class: 'site-steps', attrs: { 'aria-label': 'Étapes de l’étude' } });
  private readonly titleEl = h('h2', { class: 'dock-title', attrs: { tabindex: '-1' } });
  private readonly help = helpButton(() => this.explainStep());
  private readonly foldButton = iconButton('chevron', 'Réduire le panneau', () => { this.folded = !this.folded; this.layout(); });
  private page = h('div', { class: 'dock-page' });
  /** L'étape et l'onglet affichés : s'ils changent, la page arrive depuis son début. */
  private pageKey = '';
  private readonly pageBox = h('div', { class: 'dock-body' }, this.page);
  private readonly footEl = h('div', { class: 'site-foot' });
  private readonly sheetTitle = h('h2', { class: 'dock-title' });
  private readonly sheetEl = h('div', { class: 'properties-body site-sheet' });
  private readonly sheetFoot = h('div', { class: 'site-foot site-sheet-foot' });

  private readonly measureEl = h('div', { class: 'measure-label live site-measure', attrs: { hidden: '' } });
  private readonly readoutEl = h('div', { class: 'site-readout', attrs: { hidden: '' } });
  private readonly proposalsEl = h('div', { class: 'site-proposals', attrs: { hidden: '' } });
  private readonly hintEl = h('div', { class: 'view-hint', attrs: { hidden: '', role: 'status' } });
  private readonly notesEl = h('div', { class: 'view-notes', attrs: { hidden: '' } });
  private readonly flat = viewTool(button('', () => this.toggleFlat(), { title: 'Vue 2D : le plan, vu de dessus, nord en haut' }), 'plan', 'Vue 2D');
  private readonly tools: HTMLElement;
  private readonly creditsEl = h('div', { class: 'site-credits' });
  /** Sur la carte grise : le service ne répond pas, et ce qu'on peut faire sans lui. */
  private readonly mapProblem: HTMLElement;
  private readonly toastEl = h('div', { class: 'toast', attrs: { role: 'status', hidden: '' } });
  private readonly busyEl = h('div', { class: 'busy', attrs: { hidden: '', role: 'status' } });
  private toastTimer = 0;
  readonly header: PageHeader;
  private headerKey = '';
  private readonly searchInput = h('input', { attrs: { type: 'search', placeholder: '12 rue des Tilleuls, Dijon', autocomplete: 'off', enterkeyhint: 'search' } });
  private actionsOpened: boolean | null = null;
  private readonly studyFileInput = h('input', { attrs: { type: 'file', accept: '.json,application/json', hidden: '' } });
  private readonly modelInput = h('input', { attrs: { type: 'file', accept: MODEL_ACCEPT, multiple: '', hidden: '' } });
  private modelRole: ModelRole = 'context';
  private readonly dayBox = h('div', { class: 'site-block' });
  private readonly sunBox = h('div', { class: 'site-block' });
  private readonly timeLabel = h('label', { class: 'field-label', attrs: { for: 'site-heure' } });
  private readonly timeInput = h('input', { attrs: { id: 'site-heure', type: 'range', min: '0', max: '1430', step: '10' } });
  private readonly sunReadout = h('p', { class: 'dock-note' });
  private readonly playButton = labelButton('sun', 'Dérouler la journée', () => this.togglePlay(), { title: 'Fait avancer l’heure, du lever au coucher du soleil' });

  constructor(root: HTMLElement) {
    this.root = root;
    this.studyFileInput.addEventListener('change', () => {
      const file = this.studyFileInput.files?.[0];
      this.studyFileInput.value = '';
      if (file) void this.openFile(file);
    });
    this.modelInput.addEventListener('change', () => {
      const files = [...(this.modelInput.files ?? [])];
      this.modelInput.value = '';
      if (files.length > 0) void this.addModelFiles(files, this.modelRole);
    });
    this.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') void this.runSearch();
    });
    this.header = pageHeader({ current: 'etude', guide: () => () => this.guide.open(), onTheme: () => this.themed() });
    this.header.append(this.studyFileInput, this.modelInput);

    this.foldButton.classList.add('site-fold');
    const left = h('aside', { class: 'sidebar left dock', attrs: { 'aria-label': 'Étapes de l’étude' } }, panelGrip('left'), this.stepsEl,
      h('header', { class: 'dock-head' }, this.titleEl, this.help, this.foldButton), this.pageBox, this.footEl);
    const right = h('aside', { class: 'sidebar right', attrs: { 'aria-label': 'Élément choisi' } }, panelGrip('right'),
      h('header', { class: 'dock-head' }, this.sheetTitle, iconButton('close', 'Fermer', () => this.select(null), 'Fermer la fiche (Échap)')), this.sheetEl, this.sheetFoot);

    const canvasHost = h('div', { class: 'canvas-host' });
    const overlayRoot = h('div', { class: 'overlay-root' });
    const background = menu({ label: 'Fond de carte', title: 'Ce qui habille le sol : une photo, un plan, ou rien', icon: 'layers', bare: true, items: () => this.backgroundItems() });
    this.tools = h('div', { class: 'view-tools', attrs: { role: 'toolbar', 'aria-label': 'Outils de vue' } }, this.flat, background,
      viewTool(button('', () => this.recenter(), { title: 'Recentrer la vue sur le terrain' }), 'frame', 'Recentrer'));
    viewTool(background.trigger, 'layers', 'Fond');
    const retry = button('Réessayer', () => { this.mapFailed = false; this.renderView(); this.worldMap.retry(); });
    this.mapProblem = h('div', { class: 'site-map-problem', attrs: { hidden: '' } },
      emptyState({ icon: 'map', title: 'La carte ne s’affiche pas', text: 'Le service de cartes ne répond pas. Vous pouvez quand même entrer les coordonnées du terrain.', actions: [retry] }));
    this.viewport = h('main', { class: 'viewport' }, canvasHost, overlayRoot, this.measureEl, this.readoutEl, this.creditsEl, this.worldMap.el, this.mapProblem,
      h('div', { class: 'view-top' }, this.proposalsEl, this.hintEl, this.toastEl), this.notesEl, this.tools, this.busyEl);
    root.className = 'app shell site-app';
    root.append(this.header, left, this.viewport, right);
    this.guide = createGuide({
      id: 'etude', host: this.viewport,
      // Sans étude ouverte, la visite se fait sur l'exemple.
      prepare: async () => {
        if (!this.study) await this.openExample();
        else if (this.mode) this.setMode(null);
      },
      chapters: () => siteChapters({
        panel: left, sheet: right, root, viewport: this.viewport, header: this.header, steps: this.stepsEl, help: this.help, background: background.trigger, flat: this.flat,
        goTo: (step) => { if (this.step !== step || this.folded || this.mapOpen) this.goTo(step); },
        showTab: (tab) => { if (this.tab !== tab) { this.tab = tab; this.renderPanel(); this.renderNotes(); } },
        ready: (step) => this.study !== null && missingFor(step, this.stepState) === null,
        french: () => this.study?.site.country === 'fr',
        hasVolume: () => this.study !== null && this.proposal.volumes.length > 0,
        pickVolume: (on) => {
          const [first] = this.study ? this.proposal.volumes : [];
          if (on && first) this.select({ kind: 'volume', id: first.id });
          else if (!on && this.selection) this.select(null);
        },
      }),
    });

    this.scene = new SiteScene(canvasHost);
    this.scene.controls.addEventListener('change', () => this.flat.setAttribute('aria-pressed', String(this.scene.isTopView)));
    this.sketch = new Sketch(this.scene, overlayRoot, this.viewport);
    this.sketch.onChange = () => {
      this.onSketchLine();
      if (this.mode) this.renderHint();
    };
    this.sketch.onPolygon = (points) => this.onSketchPolygon(points.map((p): XY => [p.x, -p.z]));
    this.worldMap.onPick = (latitude, longitude, label) => void this.pickOnMap(latitude, longitude, label);
    this.worldMap.onPin = (pinned) => {
      if (pinned === this.pinned) return;
      this.pinned = pinned;
      this.renderPanel();
      this.renderView();
    };
    this.worldMap.onReach = (ok) => {
      if (ok !== this.mapFailed) return;
      this.mapFailed = !ok;
      this.renderPanel();
      this.renderView();
    };
    this.worldMap.setPhoto(this.custom);
    this.bindPointer();
    document.addEventListener('keydown', (event) => this.onKey(event));
    for (const query of [this.narrow, this.phone]) query.addEventListener('change', () => this.layout());
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.themed());
    window.addEventListener('beforeunload', (event) => {
      if (this.study && this.unsavedFile) event.preventDefault();
    });
    // Onglet caché ou fermé : l'enregistrement en attente part tout de suite.
    // Revenu au premier plan : la vue se redessine (le navigateur suspend le dessin d'un onglet caché).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.saveState === 'pending' && this.study) void this.persist(this.study);
      else this.scene.invalidate();
    });
    this.buildSun();
    this.worldMap.show(20, 10, 2, false);
    this.render();
    void this.start();
  }

  /** Ouvre le magasin du navigateur, liste les études, reprend une maquette envoyée par le viewer. */
  private async start(): Promise<void> {
    this.store = await openStudyStore();
    this.storeChecked = true;
    this.recent = await this.store.list();
    const handoff = await this.store.takeHandoff();
    if (handoff) await this.receiveModel(handoff);
    else if (new URLSearchParams(location.search).has('maquette')) this.toast('Aucune maquette reçue. Renvoyez-la depuis la page Maquette.', true);
    this.render();
    this.guide.resume();
  }

  /** Le thème change : la vue relit ses couleurs et se redessine. */
  private themed(): void {
    this.scene.applyTheme();
    if (!this.study) return;
    this.scene.setGround(this.study);
    this.applyImagery();
    this.refresh();
  }

  // ------------------------------------------------------------------ état
  private get proposal(): Proposal {
    const study = this.study!;
    return study.proposals.find((p) => p.id === this.proposalId) ?? study.proposals[0];
  }

  private get selectedVolume(): Volume | null {
    const selection = this.selection;
    return selection?.kind === 'volume' && this.study ? this.proposal.volumes.find((v) => v.id === selection.id) ?? null : null;
  }

  private get selectedModel(): PlacedModel | null {
    const selection = this.selection;
    return selection?.kind === 'model' && this.study ? this.study.models.find((m) => m.id === selection.id) ?? null : null;
  }

  private get stepState(): StepState {
    const study = this.study;
    return { placed: study !== null, limit: (study?.site.limit.length ?? 0) >= 3, neighbours: this.neighbourStatus, volumes: study ? this.proposal.volumes.length : 0 };
  }

  /** Décalage horaire du site ce jour-là : celui de son fuseau (heure d'été comprise), sinon le décalage noté. */
  private offsetFor(day: string): number {
    const site = this.study?.site;
    if (!site) return 0;
    return (site.timeZone ? zoneOffset(site.timeZone, localTime(day, 12 * 60, site.utcOffset)) : null) ?? site.utcOffset;
  }

  toast(message: string, error = false): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.toggle('error', error);
    this.toastEl.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { this.toastEl.hidden = true; }, error ? 9000 : 6000);
  }

  private busy(message: string | null): void {
    this.busyEl.hidden = message === null;
    if (message !== null) this.busyEl.textContent = message;
  }

  private areaText(m2: number): string {
    return this.study?.settings.units === 'ft2' ? `${integer.format(Math.round(m2 * SQUARE_FEET))} ft²` : `${integer.format(Math.round(m2))} m²`;
  }

  // ------------------------------------------------------------ garder l’étude
  /** Après tout changement de l'étude : elle sera gardée dans le navigateur dans un instant. */
  private changed(): void {
    this.unsavedFile = true;
    this.example = null;
    if (!this.store.available) {
      this.renderSaveState();
      return;
    }
    this.saveState = 'pending';
    this.renderSaveState();
    window.clearTimeout(this.saveTimer);
    // L'étude de ce moment-là : partie entre-temps (retour à l'accueil), elle est gardée quand même.
    const study = this.study;
    if (study) this.saveTimer = window.setTimeout(() => void this.persist(study), 600);
  }

  /** Garde l'étude dans ce navigateur (la courante par défaut). */
  private async persist(study: Study | null = this.study): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (!study || study === this.example || !this.store.available) return;
    const ok = await this.store.save(study);
    if (this.study !== study) return;
    this.saveState = ok ? 'saved' : 'failed';
    if (ok) this.unsavedFile = false;
    this.renderSaveState();
  }

  private renderSaveState(): void {
    const study = this.study;
    const example = study !== null && study === this.example;
    const lost = Boolean(study) && !example && (!this.store.available || this.saveState === 'failed');
    const opened: HeaderDocument | null = study ? {
      name: study.name,
      note: example ? 'Exemple, pas gardé' : lost ? 'Pas gardée ici' : this.saveState === 'pending' ? 'Enregistrement…' : 'Gardée dans ce navigateur',
      signal: lost,
    } : null;
    // L'en-tête n'est refait que s'il change : le clavier garde sa place.
    const key = JSON.stringify(opened);
    if (key !== this.headerKey) {
      this.headerKey = key;
      this.header.setDocument(opened);
    }
    this.renderNotes();
  }

  /** Rien n'est gardé ici et l'étude a changé : seul un fichier la sauverait. */
  private get unsaved(): boolean {
    return this.study !== null && this.unsavedFile && (!this.store.available || this.saveState === 'failed');
  }

  private leave(action: string): Promise<boolean> {
    if (!this.unsaved) return Promise.resolve(true);
    return confirm({ title: 'Quitter sans enregistrer ?', text: 'Ce navigateur n’a pas pu garder l’étude : ses changements seront perdus.', action, danger: true });
  }

  private saveFile(): void {
    const study = this.study;
    if (!study) return;
    download(new Blob([studyToJson(study)], { type: 'application/json' }), `${slug(study.name)}.etude.json`);
    if (!this.store.available || this.saveState === 'failed') this.unsavedFile = false;
    this.renderSaveState();
    this.toast(`Étude enregistrée dans « ${slug(study.name)}.etude.json ».${study.models.length > 0 ? ' Les maquettes posées n’y sont pas : seule leur position y est.' : ''}`);
  }

  private async openFile(file: File): Promise<void> {
    if (!(await this.leave('Ouvrir l’autre étude'))) return;
    let study: Study;
    try {
      study = parseStudy(JSON.parse(await file.text()));
    } catch (error) {
      this.toast(`Étude illisible : ${errorText(error)}`, true);
      return;
    }
    await this.persist();
    // Le fichier d'une étude déjà gardée ici n'écrase pas cette version (peut-être plus récente) : il s'ouvre en copie.
    const opened = await this.store.fromFile(study);
    await this.load(opened);
    // Un fichier ouvert rejoint la liste des études gardées.
    if (this.store.available) await this.persist();
    if (opened !== study) this.toast(`« ${study.name} » est déjà gardée ici et reste telle quelle : le fichier est ouvert à part, en « ${opened.name} ».`);
  }

  /** L'étude de la visite guidée. Son quartier est inventé : une photo du vrai lieu dessous le contredirait. */
  private async openExample(): Promise<void> {
    const { exampleStudy } = await import('./exampleStudy.ts');
    if (this.study) return;
    const study = this.example = exampleStudy();
    this.background = 'none';
    this.bare = true;
    await this.load(study);
  }

  private async openStored(id: string): Promise<void> {
    try {
      const study = await this.store.open(id);
      if (!study) throw new Error('elle n’est plus dans ce navigateur');
      await this.load(study);
    } catch (error) {
      this.toast(`Étude impossible à rouvrir : ${errorText(error)}`, true);
    }
  }

  private async removeStored(summary: StudySummary): Promise<void> {
    if (!(await confirm({ title: `Retirer « ${summary.name} » ?`, text: 'L’étude quitte ce navigateur. Un fichier déjà enregistré n’est pas touché.', action: 'Retirer l’étude', danger: true }))) return;
    await this.store.remove(summary.id);
    this.recent = await this.store.list();
    this.render();
  }

  /** Retour à l'écran d'accueil (l'étude en cours est déjà gardée). */
  private async goHome(): Promise<void> {
    if (!(await this.leave('Revenir à l’accueil'))) return;
    await this.persist();
    this.stopPlaying();
    this.running?.controller.abort();
    // Une lecture du voisinage en cours continue : son résultat est gardé avec l'étude (voir loadNeighbourhood).
    this.setMode(null);
    for (const id of this.snapshots.keys()) this.scene.removeModel(id);
    this.snapshots.clear();
    const origin = this.study?.site.origin;
    if (origin) this.worldMap.show(origin.latitude, origin.longitude, 12, false);
    this.study = null;
    this.selection = null;
    this.step = 'lieu';
    this.neighbourStatus = 'none';
    this.mapOpen = true;
    this.proposed = null;
    this.clearSearch();
    this.recent = await this.store.list();
    this.render();
  }

  private clearSearch(): void {
    Object.assign(this.search, { results: [], status: '', error: false, failed: false });
    this.searchInput.value = '';
  }

  // ------------------------------------------------------------------ étude
  private async load(study: Study): Promise<void> {
    this.running?.controller.abort();
    this.stopPlaying();
    for (const id of this.snapshots.keys()) this.scene.removeModel(id);
    this.snapshots.clear();
    this.study = study;
    if (study !== this.example && this.bare) {
      this.example = null;
      this.bare = false;
      this.background = 'photo';
    }
    this.proposalId = study.proposals[0].id;
    this.selection = null;
    this.cache.clear();
    this.shown = null;
    this.analysisNote = '';
    this.folded = false;
    this.contextRevision++;
    this.unsavedFile = false;
    this.saveState = 'saved';
    // La lecture de son voisinage peut être encore en cours (l'étude a été quittée puis rouverte) : on la suit.
    const reading = this.loading?.studyId === study.id;
    this.neighbourStatus = reading ? 'loading' : study.context.fetchedAt ? 'loaded' : 'none';
    if (!reading) this.neighbourMessage = '';
    this.loadingBar.set({ value: null, detail: this.neighbourMessage });
    this.mapOpen = false;
    this.proposed = null;
    this.setMode(null);
    this.scene.setGround(study);
    this.applyImagery();
    this.scene.setAnalysis(null, null, 1);
    if (study.site.limit.length >= 3 || this.proposal.volumes.length > 0) this.scene.frame(Math.max(150, study.context.radius || DEFAULT_RADIUS) * 0.8);
    else this.scene.topView(180);
    this.step = nextStep(this.stepState);
    this.refresh();
    // Un voisinage jamais lu (lieu tout juste choisi, ou lecture interrompue) se charge seul ; un voisinage déjà lu
    // n'est jamais relu à l'ouverture.
    if (!study.context.fetchedAt && !reading) void this.loadNeighbourhood(DEFAULT_RADIUS, true);
    // La géométrie des maquettes posées est dans ce navigateur, pas dans le fichier.
    for (const placed of study.models) {
      const snapshot = await this.store.model(placed.id);
      if (this.study !== study) return;
      if (!snapshot) continue;
      this.snapshots.set(placed.id, snapshot);
      this.scene.addModel(snapshot);
    }
    this.refresh();
  }

  /** Pose le site sur un lieu : origine, nom, pays, fuseau ; le voisinage d'un ancien lieu est effacé. */
  private placeAt(study: Study, place: Place): void {
    const { site } = study;
    site.origin = { ...site.origin, latitude: place.latitude, longitude: place.longitude, altitude: 0 };
    site.place = place.label;
    if (place.country) site.country = place.country;
    else delete site.country;
    const zone = zoneFor(place.country, place.latitude, place.longitude);
    const offset = zone ? zoneOffset(zone, new Date()) : null;
    if (zone && offset !== null) {
      site.timeZone = zone;
      site.utcOffset = offset;
    } else {
      delete site.timeZone;
      site.utcOffset = defaultUtcOffset(place.longitude);
    }
    study.context = { ...study.context, buildings: [], terrain: null, credits: [], radius: 0, fetchedAt: null };
  }

  /** Un lieu choisi (recherche, carte, coordonnées) : une nouvelle étude, ou l'étude en cours déplacée. */
  private async choosePlace(place: Place): Promise<void> {
    if (this.study) return this.movePlace(place);
    this.clearSearch();
    await this.persist();
    const study = newStudy();
    study.name = place.name;
    this.placeAt(study, place);
    await this.load(study);
    this.step = 'terrain';
    const pending = this.pendingModel;
    this.pendingModel = null;
    if (pending) this.placeSnapshot(pending, 'proposal');
    this.changed();
    this.render();
  }

  private async movePlace(place: Place): Promise<void> {
    const study = this.study!;
    const drawn = study.site.limit.length >= 3 || study.proposals.some((p) => p.volumes.length > 0);
    if (drawn && !(await confirm({ title: `Déplacer le projet à « ${place.name} » ?`, text: 'Le terrain et les volumes gardent leur forme et suivent le projet. Les voisins sont relus.', action: 'Déplacer le projet' }))) return;
    if (this.study !== study) return;
    this.clearSearch();
    this.loading?.controller.abort();
    this.placeAt(study, place);
    this.contextRevision++;
    this.selection = null;
    this.mapOpen = false;
    this.neighbourStatus = 'none';
    this.scene.setGround(study);
    this.applyImagery();
    this.scene.topView(180);
    this.changed();
    this.refresh();
    void this.loadNeighbourhood(DEFAULT_RADIUS, true);
  }

  private async runSearch(): Promise<void> {
    const text = this.searchInput.value.trim();
    const { search } = this;
    if (search.busy) return;
    if (text.length < MIN_QUERY_LENGTH) {
      Object.assign(search, { status: 'Tapez au moins trois caractères.', error: true, failed: false, results: [] });
      this.renderPanel();
      this.searchInput.focus();
      return;
    }
    // La même recherche, déjà faite : pas de nouvelle demande au service.
    if (text === search.query && search.results.length > 0) return;
    Object.assign(search, { busy: true, status: '', error: false, failed: false, results: [], query: text });
    this.renderPanel();
    try {
      const results = await searchPlaces(text);
      Object.assign(search, { results, status: results.length > 1 ? 'Choisissez le bon lieu.' : results.length === 1 ? 'Confirmez le lieu sur la carte.' : `Aucun lieu trouvé pour « ${text} ». Essayez une autre orthographe, ou une ville proche.`, error: results.length === 0 });
      if (results.length === 1) this.showOnMap(results[0]);
    } catch {
      Object.assign(search, { query: '', status: 'La recherche ne répond pas. Réessayez, ou entrez des coordonnées.', error: true, failed: true });
    } finally {
      search.busy = false;
      this.renderPanel();
    }
  }

  /** Un résultat de recherche, montré sur la carte avec son repère à confirmer. */
  private showOnMap(place: Place): void {
    this.proposed = place;
    this.mapOpen = true;
    this.render();
    const origin = this.study?.site.origin;
    if (origin) this.worldMap.show(origin.latitude, origin.longitude, 16, true);
    this.worldMap.goTo(place.latitude, place.longitude, place.name);
  }

  /**
   * Le lieu confirmé sur la carte. `label` : celui d'un résultat de recherche (repère non déplacé), dont le nom et le pays
   * sont repris ; sinon le nom du lieu est demandé au service (une demande).
   */
  private async pickOnMap(latitude: number, longitude: number, label: string | null): Promise<void> {
    const found = label !== null ? this.proposed : null;
    this.proposed = null;
    if (found) return this.choosePlace({ ...found, latitude, longitude });
    const fallback: Place = { label: coordinates(latitude, longitude), name: `Site ${coordinates(latitude, longitude)}`, latitude, longitude, country: null };
    this.busy('Recherche du nom du lieu…');
    let place = fallback;
    try {
      place = (await reversePlace(latitude, longitude, { signal: AbortSignal.timeout(8000) })) ?? fallback;
    } catch {
      // Sans nom : le lieu reste celui du clic, le fuseau est déduit de la longitude.
    } finally {
      this.busy(null);
    }
    await this.choosePlace(place);
  }

  /** Une maquette envoyée par le viewer : posée par sa géoréférence, ou en attente du lieu. */
  private async receiveModel(snapshot: ModelSnapshot): Promise<void> {
    const g = snapshot.georeference;
    if (!g) {
      this.pendingModel = snapshot;
      return;
    }
    this.pendingModel = snapshot;
    let place: Place = { label: coordinates(g.latitude, g.longitude), name: snapshot.name, latitude: g.latitude, longitude: g.longitude, country: null };
    this.busy('Maquette reçue : recherche du lieu…');
    try {
      const found = await reversePlace(g.latitude, g.longitude, { signal: AbortSignal.timeout(8000) });
      if (found) place = { ...found, name: snapshot.name };
    } catch {
      // Le nom du lieu n'est qu'un confort : l'étude part des coordonnées.
    } finally {
      this.busy(null);
    }
    await this.choosePlace(place);
  }

  /** Tout redessiner (changement d'étude, de proposition, de sélection). */
  private refresh(): void {
    const study = this.study;
    if (study) {
      this.checking = this.step === 'voisinage';
      this.scene.setNeighbours(study, this.selection?.kind === 'neighbour' ? this.selection.index : null, this.checking);
      this.scene.setVolumes(study, this.proposal, this.selection?.kind === 'volume' ? this.selection.id : null);
      this.drawLimit();
      this.placeModels();
      this.updateSun();
    }
    this.render();
  }

  /** La limite, claire sur une photo ou un sol sombre, à l'encre sur un plan ou un sol clair. */
  private drawLimit(): void {
    const source = this.backgroundFailed ? null : this.backgroundSource;
    this.scene.setLimit(this.study!, source ? source.kind === 'photo' : getComputedStyle(this.root).colorScheme.includes('dark'));
  }

  /** Le menu du document. Refait seulement quand une étude s'ouvre ou se ferme : le refaire ferme le menu ouvert (changer de thème). */
  private renderActions(): void {
    const opened = this.study !== null;
    if (this.actionsOpened === opened) return;
    this.actionsOpened = opened;
    this.header.setActions([
      ...(this.study ? [
        { label: 'Renommer l’étude…', place: 'menu' as const, run: () => this.renameStudy() },
        { label: 'Enregistrer l’étude', place: 'menu' as const, run: () => this.saveFile() },
        { label: 'Exporter la proposition', place: 'menu' as const, run: () => this.exportProposal() },
        { label: 'Mes études', place: 'menu' as const, run: () => void this.goHome() },
      ] : []),
      { label: 'Ouvrir un fichier d’étude…', place: 'menu' as const, run: () => this.studyFileInput.click() },
    ]);
  }

  private render(): void {
    this.renderActions();
    this.renderSaveState();
    this.renderPanel();
    this.renderSheet();
    this.renderView();
    this.layout();
    // Une étude commencée, ou d'anciennes études : ce n'est plus une première visite.
    this.guide.offer(this.storeChecked && !this.study && this.recent.length === 0);
  }

  private renameStudy(): void {
    const study = this.study;
    if (study) askName('Renommer l’étude', 'Nom de l’étude', study.name, (name) => { study.name = name; this.changed(); });
  }

  /** Un ou deux panneaux, selon la place : fenêtre étroite, la fiche prend celle des étapes ; téléphone, un tracé prend toute la vue. */
  private layout(): void {
    const sheet = this.selection !== null && !this.mapOpen;
    const away = this.phone.matches && (this.mode === 'bar' ? this.drawStart !== null : this.mode !== null || (this.study !== null && this.mapOpen));
    this.root.classList.toggle('left-collapsed', (this.narrow.matches && sheet) || away);
    this.root.classList.toggle('right-collapsed', !sheet);
    this.root.classList.toggle('site-folded', this.folded);
    this.foldButton.title = this.folded ? 'Ouvrir le panneau' : 'Réduire le panneau';
    this.foldButton.setAttribute('aria-label', this.foldButton.title);
    this.foldButton.setAttribute('aria-expanded', String(!this.folded));
  }

  // ----------------------------------------------------------------- panneau

  /** Le panneau de gauche : la suite des étapes, puis la page de l'étape ouverte. */
  private renderPanel(): void {
    // Un champ en cours de saisie (coordonnées, adresse de tuiles…) n'est pas effacé par un rendu venu d'ailleurs (un chargement
    // qui se termine) : le panneau se refait quand on le quitte.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active !== this.searchInput && active !== this.timeInput && active.type !== 'checkbox' && this.page.contains(active)) {
      active.addEventListener('blur', () => this.renderPanel(), { once: true });
      return;
    }
    const state = this.stepState;
    const mark = (step: StepId): StepMark => (step === 'voisinage' && state.neighbours === 'loading' ? 'busy' : step === 'voisinage' && state.neighbours === 'failed' ? 'failed' : isDone(step, state) ? 'done' : 'todo');
    const held = active instanceof HTMLElement && this.pageBox.parentElement!.contains(active) ? active : null;
    const heldName = held ? held.getAttribute('aria-label') ?? held.textContent : '';

    fill(this.stepsEl, stepper(this.step, this.study ? Object.fromEntries(STEPS.map(({ id }) => [id, mark(id)])) as Record<StepId, StepMark> : null, (step) => this.goTo(step)));
    const { title, body, foot = [] } = this.pageOf();
    this.titleEl.textContent = title;
    const key = `${this.study?.id ?? ''} ${this.step} ${this.mode ?? ''}`;
    if (key !== this.pageKey) {
      const next = h('div', { class: 'dock-page' });
      this.page.replaceWith(next);
      this.page = next;
      this.pageKey = key;
    }
    const open = new Set([...this.page.querySelectorAll('details[open] > summary')].map((summary) => summary.textContent));
    fill(this.page, ...body);
    for (const summary of this.page.querySelectorAll('details > summary')) if (open.has(summary.textContent)) (summary.parentElement as HTMLDetailsElement).open = true;
    fill(this.footEl, ...foot);
    this.footEl.hidden = this.footEl.childElementCount === 0;

    // Le clavier garde sa place : le même bouton s'il est encore là, sinon le titre de la page.
    if (!held || document.activeElement === held) return;
    const same = held.isConnected ? held : [...this.pageBox.parentElement!.querySelectorAll<HTMLElement>('button, summary, input, select')].find((el) => (el.getAttribute('aria-label') ?? el.textContent) === heldName);
    (same ?? this.titleEl).focus({ preventScroll: true });
  }

  private pageOf(): Page {
    if (!this.study) return this.startPage();
    if (this.mode) return this.drawingPage(this.mode);
    const { heading: title } = STEPS.find((step) => step.id === this.step)!;
    const missing = missingFor(this.step, this.stepState);
    if (missing) {
      const at = STEPS.findIndex((step) => step.id === missing.goTo);
      return { title, body: [para(missing.message)], foot: [button(`Aller à l’étape ${at + 1} : ${STEPS[at].title.toLowerCase()}`, () => this.goTo(missing.goTo), { class: 'primary wide' })] };
    }
    switch (this.step) {
      case 'lieu': return this.placePage(title);
      case 'terrain': return this.groundPage(title);
      case 'voisinage': return this.neighbourPage(title);
      case 'volumes': return this.volumePage(title);
      case 'analyses': return this.analysisPage(title);
    }
  }

  private goTo(step: StepId): void {
    if (this.mode) this.setMode(null);
    // « Arrêter » n'existe que dans l'onglet des ombres : ailleurs, la journée ne continue pas toute seule.
    this.stopPlaying();
    this.step = step;
    this.folded = false;
    if (step !== 'lieu') this.mapOpen = false;
    if (this.study && this.checking !== (step === 'voisinage')) this.refresh();
    else this.render();
  }

  /** Le « ? » : ce que l'étape où l'on est a de moins évident. */
  private explainStep(): void {
    this.folded = false;
    this.layout();
    explain(tipsIn(this.pageBox.parentElement!, STEP_LINES[this.study ? this.step : 'depart'], 'right', this.root));
  }

  private next(step: StepId, label: string): HTMLElement {
    return button(label, () => this.goTo(step), { class: 'primary wide' });
  }

  // ----------------------------------------------------------------- accueil

  /** Le champ de recherche et ses résultats (accueil et étape « Lieu »). */
  private searchBlock(primary: boolean): HTMLElement {
    const { search } = this;
    const go = button(search.busy ? 'Recherche' : 'Chercher', () => void this.runSearch(), { class: `wide${primary ? ' primary' : ''}` });
    if (search.busy) setBusy(go, true);
    const address = field({ label: 'Adresse du projet', control: this.searchInput });
    if (search.error) address.setError(search.status);
    return block(address, go,
      search.status && !search.error ? note(search.status) : null,
      search.results.length > 0 ? choices(search.results.map((place) => choice(place.name, place.label, () => this.showOnMap(place), { title: `Voir « ${place.name} » sur la carte` }))) : null);
  }

  private startPage(): Page {
    const list = this.recent.map((summary) => h('div', { class: 'site-recent' },
      choice(summary.name, `${new Date(summary.updatedAt).toLocaleDateString('fr-FR')}, ${summary.place}`, () => void this.openStored(summary.id), { title: `Rouvrir « ${summary.name} » : ${summary.place}` }),
      iconButton('trash', `Retirer « ${summary.name} »`, () => void this.removeStored(summary), 'Retirer de ce navigateur')));
    const byHand = fold('Entrer des coordonnées', ...this.coordinateFields(null, (latitude, longitude) => void this.pickOnMap(latitude, longitude, null)));
    if (this.search.failed || this.mapFailed) byHand.open = true;
    return {
      title: 'Où est votre projet ?',
      body: [
        this.pendingModel ? notice({ tone: 'info', text: `La maquette « ${this.pendingModel.name} » se posera au lieu choisi.` }) : null,
        // Un repère attend sur la carte : l'action principale est la sienne.
        this.searchBlock(!this.pinned),
        this.mapFailed ? null : note('Ou cliquez votre terrain sur la carte.'),
        byHand,
        this.storeChecked ? block(heading('Vos études'),
          list.length > 0 ? choices(list) : null,
          this.store.available ? list.length === 0 ? note('Les études que vous commencez se retrouvent ici, dans ce navigateur.') : null
            : note('Ce navigateur ne garde rien : enregistrez chaque étude dans un fichier.'),
          button('Ouvrir un fichier d’étude…', () => this.studyFileInput.click(), { class: 'site-start-open' })) : null,
        note(GEOCODER_CREDIT),
      ],
    };
  }

  // ------------------------------------------------------------ 1. lieu

  /** Latitude et longitude (et l'altitude d'une étude en cours), et le bouton qui les applique. */
  private coordinateFields(origin: { latitude: number; longitude: number; altitude: number } | null, apply: (latitude: number, longitude: number, altitude: number) => void): HTMLElement[] {
    const input = (label: string, value: number | undefined, min?: number, max?: number) => field({ label, type: 'number', value: value === undefined ? '' : String(value), attrs: { step: 'any', ...(min === undefined ? {} : { min: String(min), max: String(max) }) } });
    const latitude = input('Latitude', origin?.latitude, -90, 90), longitude = input('Longitude', origin?.longitude, -180, 180);
    const altitude = origin ? input('Altitude (m)', origin.altitude) : null;
    const read = (from: typeof latitude, limit: number, message: string): number => {
      const text = from.control.value.trim(), value = text ? Number(text.replace(',', '.')) : NaN;
      if (Number.isFinite(value) && Math.abs(value) <= limit) return value;
      from.setError(message);
      return NaN;
    };
    const run = () => {
      const lat = read(latitude, 90, 'Entre −90 et 90.'), lon = read(longitude, 180, 'Entre −180 et 180.');
      const alt = altitude ? read(altitude, 1e6, 'En mètres.') : 0;
      if (![lat, lon, alt].some(Number.isNaN)) apply(lat, lon, alt);
    };
    const go = button(origin ? 'Appliquer' : 'Placer le projet ici', run);
    for (const { control } of [latitude, longitude, ...(altitude ? [altitude] : [])]) control.addEventListener('keydown', (event) => { if (event.key === 'Enter') run(); });
    return [h('div', { class: 'site-pair' }, latitude, longitude), ...(altitude ? [altitude] : []), row(go)];
  }

  /** L'altitude seule : le sol local et le pied des voisins se recalent. Un autre point : le projet déménage. */
  private async applyCoordinates(latitude: number, longitude: number, altitude: number): Promise<void> {
    const study = this.study!, { origin } = study.site;
    if (latitude === origin.latitude && longitude === origin.longitude) {
      origin.altitude = altitude;
      this.contextRevision++;
      this.scene.setGround(study);
      this.applyImagery();
      this.changed();
      this.refresh();
      return;
    }
    let place: Place = { label: coordinates(latitude, longitude), name: study.name, latitude, longitude, country: null };
    this.busy('Recherche du nom du lieu…');
    try {
      const found = await reversePlace(latitude, longitude, { signal: AbortSignal.timeout(8000) });
      if (found) place = { ...found, name: study.name };
    } catch {
      // Sans nom de lieu : le fuseau sera déduit de la longitude.
    } finally {
      this.busy(null);
    }
    if (this.study === study) await this.movePlace(place);
  }

  private placePage(title: string): Page {
    const { site } = this.study!;
    const offset = this.offsetFor(this.day);
    const move = fold('Changer de lieu', this.searchBlock(false), button('Choisir sur la carte', () => {
      this.mapOpen = true;
      this.render();
      this.worldMap.show(site.origin.latitude, site.origin.longitude, 16, true);
    }, { class: 'wide' }), note(GEOCODER_CREDIT));
    if (this.mapOpen || this.search.status) move.open = true;
    const exact = fold('Coordonnées et altitude', ...this.coordinateFields(site.origin, (latitude, longitude, altitude) => void this.applyCoordinates(latitude, longitude, altitude)));
    if (this.search.failed) exact.open = true;
    return {
      title,
      body: [
        h('div', { class: 'site-place' }, h('strong', { text: site.place ?? coordinates(site.origin.latitude, site.origin.longitude) }),
          note(`${coordinates(site.origin.latitude, site.origin.longitude)}, altitude ${metres(site.origin.altitude)}`)),
        h('div', { class: 'site-folds' }, move, exact,
          fold('Heure du site',
            note(site.timeZone ? `Heure de ${zoneCity(site.timeZone)}, trouvée d’après le lieu.` : 'À corriger si l’heure légale est différente.'),
            field({
              label: 'Décalage avec l’heure universelle (h)', hint: `${offsetText(offset)} le ${dayText(this.day)}, heure d’été comprise.`,
              control: numberInput(Math.round(offset * 4) / 4, (value) => {
                delete site.timeZone;
                site.utcOffset = value;
                this.changed();
                this.updateSun();
                this.checkAnalysis();
                this.renderPanel();
              }, { min: -12, max: 14, step: 0.25 }),
            }))),
      ],
      foot: [this.next('terrain', 'Continuer : le terrain')],
    };
  }

  // ---------------------------------------------------------- 2. terrain

  private groundPage(title: string): Page {
    const study = this.study!;
    const { limit, country } = study.site;
    const parcel = (wide: boolean) => (country === 'fr' ? button('Prendre la parcelle du cadastre', () => this.setMode('parcel'), { class: wide ? 'wide' : '', title: 'Cliquez une parcelle : sa limite est lue au cadastre' }) : null);
    if (limit.length < 3) {
      return {
        title,
        body: [para('Tracez le contour de votre terrain dans la vue. Sa surface sert à tous les calculs.')],
        foot: [button('Tracer le terrain', () => this.setMode('limit'), { class: 'primary wide' }), parcel(true)],
      };
    }
    return {
      title,
      body: [
        facts(['Surface', this.areaText(polygonArea(limit))], ['Périmètre', `${integer.format(Math.round(perimeter(limit)))} m`]),
        row(button('Retracer', () => this.setMode('limit')), button('Effacer', () => {
          study.site.limit = [];
          this.changed();
          this.refresh();
          this.checkAnalysis();
        }), parcel(false)),
      ],
      foot: [this.next('voisinage', 'Continuer : les voisins')],
    };
  }

  /** Pendant un tracé, le panneau n'est plus qu'un pense-bête : la consigne est posée sur la vue. */
  private drawingPage(mode: DrawMode): Page {
    const key = (name: string, text: string) => [h('dt', {}, h('kbd', { text: name })), h('dd', { text })];
    const outline = mode === 'limit' || mode === 'polygon';
    return {
      title: DRAWING[mode].title,
      body: [
        mode === 'bar' ? field({ label: 'Largeur de la barre (m)', control: numberInput(this.barWidth, (value) => { this.barWidth = value; }, { min: 1, max: 200, step: 0.5 }) }) : null,
        h('dl', { class: 'site-keys' },
          ...(outline ? [...key('Entrée', 'fermer le contour'), ...key('Retour arrière', 'enlever le dernier point')] : []),
          ...(mode === 'parcel' ? [] : key('Maj', 'tracer droit')),
          ...key('Échap', 'annuler')),
        mode === 'parcel' ? note(PARCEL_CREDIT) : null,
      ],
    };
  }

  // -------------------------------------------------------- 3. voisinage

  private neighbourPage(title: string): Page {
    const study = this.study!;
    const { context } = study;
    const status = this.neighbourStatus, loaded = context.fetchedAt !== null;
    const counts = heightCounts(context.buildings);
    const known = context.buildings.length - counts.assumed;
    const highest = context.buildings.reduce((max, building) => Math.max(max, building.height), 0);
    if (loaded && RADII.includes(context.radius) && status === 'loaded') this.radius = context.radius;
    const radius = select({ options: RADII.map((r) => ({ value: String(r), label: `${r} m` })), value: String(this.radius), onChange: (value) => { this.radius = Number(value); } });
    const settings = fold('Rayon et sources',
      field({ label: 'Rayon autour du projet', control: radius }),
      loaded && status !== 'loading' ? row(button('Relire les voisins', () => void this.loadNeighbourhood(this.radius, false))) : null,
      loaded ? note(context.terrain ? `Relief : une altitude tous les ${context.terrain.step} m.` : 'Relief : aucun, le sol est plat.') : null,
      context.credits.length > 0 ? note(context.credits.join(' ; ')) : null);
    const missing = button('Continuer sans les voisins', () => this.goTo('volumes'), { class: 'wide quiet' });
    return {
      title,
      body: [
        status === 'loading' ? this.loadingBar : null,
        status === 'failed' ? notice({
          tone: 'neutral', title: 'Les voisins n’ont pas pu être lus', text: 'Le service de cartes ne répond pas. Vous pouvez continuer : il ne manquera que leurs ombres.',
          body: [h('details', { class: 'site-why' }, h('summary', { text: 'Voir le détail' }), h('p', { text: this.neighbourMessage }))],
        }) : null,
        status === 'none' && !loaded ? para('Les bâtiments autour du terrain, pour leurs ombres. Rien n’est encore lu.') : null,
        loaded && status !== 'loading' ? facts(['Bâtiments', integer.format(context.buildings.length)], ...(highest > 0 ? [['Le plus haut', metres(highest)] as [string, string]] : [])) : null,
        loaded && context.buildings.length > 0 ? block(
          legendLine(NEIGHBOUR_CSS, 'Hauteur connue', integer.format(known)),
          counts.assumed > 0 ? legendLine(ASSUMED_CSS, 'Hauteur supposée', integer.format(counts.assumed)) : null,
          note('Cliquez un bâtiment dans la vue pour corriger sa hauteur : son ombre en dépend.')) : null,
        this.modelsBlock('context'),
        h('div', { class: 'site-folds' }, settings),
      ],
      foot: status === 'loading' || loaded
        ? [this.next('volumes', 'Continuer : les volumes')]
        : [button(status === 'failed' ? 'Réessayer' : 'Lire les voisins', () => void this.loadNeighbourhood(this.radius, false), { class: 'primary wide' }), missing],
    };
  }

  /**
   * Lit le voisinage de l'étude ouverte. La lecture survit à un retour à l'accueil : son résultat va à l'étude du même
   * identifiant si elle est rouverte entre-temps, sinon à celle gardée dans ce navigateur (rien n'est relu pour rien).
   */
  private async loadNeighbourhood(radius: number, auto: boolean): Promise<void> {
    const study = this.study;
    if (!study) return;
    if (!auto && study.context.fetchedAt && study.context.buildings.length > 0 && !(await confirm({ title: 'Relire les voisins ?', text: 'Les bâtiments sont remplacés, et vos corrections de hauteur perdues.', action: 'Relire les voisins' }))) return;
    if (this.study !== study) return;
    this.loading?.controller.abort();
    const job = { studyId: study.id, controller: new AbortController() };
    const { signal } = job.controller;
    this.loading = job;
    this.neighbourStatus = 'loading';
    this.neighbourMessage = `Dans un rayon de ${radius} m`;
    this.loadingBar.set({ value: null, detail: this.neighbourMessage });
    this.renderPanel();
    this.renderNotes();
    const shown = () => this.loading === job && this.study?.id === job.studyId;
    try {
      const loaded = await loadContext({ ...study.site.origin }, Math.min(600, Math.max(100, radius)), {
        signal,
        onProgress: (message) => {
          if (this.loading !== job) return;
          this.neighbourMessage = message;
          if (shown()) this.loadingBar.set({ detail: message });
        },
      });
      // Arrêtée alors que la lecture finissait (tuiles du relief déjà là) : traitée comme un arrêt, jamais laissée « en cours ».
      if (signal.aborted) throw signal.reason;
      this.loading = null;
      const current = this.study?.id === job.studyId ? this.study : null;
      if (current) this.applyContext(current, loaded);
      else await this.keepContext(job.studyId, loaded);
    } catch (error) {
      if (this.loading === job) this.loading = null;
      const current = this.study;
      // Remplacée par une autre lecture, ou pour une étude qui n'est plus ouverte : rien à montrer.
      if (!current || current.id !== job.studyId || (signal.aborted && this.loading)) return;
      this.neighbourStatus = current.context.fetchedAt ? 'loaded' : signal.aborted ? 'none' : 'failed';
      this.neighbourMessage = signal.aborted ? '' : errorText(error);
      if (current.context.fetchedAt && !signal.aborted) this.toast('Les voisins n’ont pas pu être relus : ceux d’avant restent.', true);
      this.renderPanel();
      this.renderNotes();
    }
  }

  /** Le voisinage lu, posé dans l'étude ouverte : vue, chiffres, analyses et panneau suivent. */
  private applyContext(study: Study, { context, altitude, notes }: LoadedContext): void {
    study.context = context;
    if (altitude !== null) study.site.origin.altitude = altitude;
    // L'altitude de l'origine vient d'être lue : une maquette posée par sa géoréférence se recale en hauteur.
    for (const model of study.models) {
      const snapshot = this.snapshots.get(model.id);
      if (model.georeferenced && snapshot) Object.assign(model, placementFor(snapshot, study).placement);
    }
    this.contextRevision++;
    this.neighbourStatus = 'loaded';
    this.neighbourMessage = '';
    if (this.selection?.kind === 'neighbour') this.selection = null;
    this.scene.setGround(study);
    this.applyImagery();
    this.changed();
    this.refresh();
    this.checkAnalysis();
    if (notes.length > 0) this.toast(notes.join(' '), true);
  }

  /** Le voisinage d'une étude quittée pendant sa lecture : écrit dans l'étude gardée, pour sa prochaine ouverture. */
  private async keepContext(studyId: string, { context, altitude }: LoadedContext): Promise<void> {
    const stored = await this.store.open(studyId).catch(() => null);
    if (!stored) return;
    stored.context = context;
    if (altitude !== null) stored.site.origin.altitude = altitude;
    await this.store.save(stored);
    // Rouverte pendant l'écriture : elle reprend le voisinage tout juste lu.
    if (this.study?.id === studyId && this.study.context.fetchedAt !== context.fetchedAt) this.applyContext(this.study, { context, altitude, notes: [] });
  }

  private neighboursChanged(): void {
    const study = this.study!;
    this.contextRevision++;
    this.changed();
    this.scene.setNeighbours(study, this.selection?.kind === 'neighbour' ? this.selection.index : null, this.checking);
    this.renderPanel();
    this.renderSheet();
    this.layout();
    this.checkAnalysis();
  }

  // --------------------------------------------------------- maquettes

  private modelsBlock(role: ModelRole): HTMLElement {
    const study = this.study!;
    const models = study.models.filter((m) => m.role === role && (role === 'context' || m.proposal === this.proposal.id));
    const rows = models.map((model) => choice(model.name,
      this.snapshots.has(model.id) ? model.georeferenced ? 'Placée par ses coordonnées' : 'Placée à la main' : 'Absente de ce navigateur : à ajouter de nouveau',
      () => this.select({ kind: 'model', id: model.id }), { pressed: this.selection?.kind === 'model' && this.selection.id === model.id }));
    return block(heading(role === 'context' ? 'Maquettes autour du projet' : 'Maquettes du projet'), rows.length > 0 ? choices(rows) : null,
      row(button('Ajouter une maquette…', () => {
        if (study.models.length >= MAX_MODELS) return this.toast(`Au plus ${MAX_MODELS} maquettes par étude.`, true);
        this.modelRole = role;
        this.modelInput.click();
      }, { title: 'Revit (.rvt), IFC, glb ou gltf avec son .json, usdz' })));
  }

  async addModelFiles(files: File[], role: ModelRole): Promise<void> {
    const study = this.study;
    if (!study) return;
    this.busy('Lecture de la maquette…');
    try {
      const { readModelFiles } = await import('./bringModel.ts');
      const used = study.models.reduce((sum, m) => sum + (this.snapshots.has(m.id) ? m.triangles : 0), 0);
      const snapshot = await readModelFiles(files, (message) => this.busy(message), used);
      if (this.study !== study) return;
      this.placeSnapshot(snapshot, role);
    } catch (error) {
      // Le lecteur IFC se télécharge à la demande : hors ligne, le navigateur répond en anglais.
      const offline = /fetch|dynamically imported|network/i.test(errorText(error));
      this.toast(offline ? 'Maquette non ajoutée : le lecteur ne se charge pas. Vérifiez la connexion, puis réessayez.' : `Maquette non ajoutée : ${errorText(error)}`, true);
    } finally {
      this.busy(null);
    }
  }

  private placeSnapshot(snapshot: ModelSnapshot, role: ModelRole): void {
    const study = this.study!;
    const { placement, georeferenced, distance } = placementFor(snapshot, study);
    const entry: PlacedModel = { id: snapshot.id, name: snapshot.name, role, ...placement, georeferenced, triangles: snapshot.triangles };
    if (role === 'proposal') entry.proposal = this.proposal.id;
    study.models.push(entry);
    this.snapshots.set(snapshot.id, snapshot);
    this.scene.addModel(snapshot);
    this.selection = { kind: 'model', id: snapshot.id };
    this.changed();
    this.refresh();
    this.checkAnalysis();
    void this.store.saveModel(study.id, snapshot).then((ok) => {
      if (!ok && this.store.available) this.toast(`« ${snapshot.name} » n’a pas pu être gardée ici, faute de place : il faudra l’ajouter de nouveau à la prochaine ouverture.`, true);
    });
    const far = !georeferenced && snapshot.georeference !== null;
    this.toast(georeferenced
      ? `« ${snapshot.name} » est placée par ses coordonnées, à ${integer.format(Math.round(distance))} m du point du projet.`
      : `« ${snapshot.name} » est au centre du terrain${far ? ` : ses coordonnées la mettraient à ${oneDecimal.format(distance / 1000)} km` : ', faute de coordonnées'}. Glissez-la à sa place.`);
  }

  private removeModel(model: PlacedModel): void {
    const study = this.study!;
    study.models = study.models.filter((m) => m !== model);
    this.scene.removeModel(model.id);
    this.snapshots.delete(model.id);
    void this.store.removeModel(model.id);
    this.selection = null;
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  private placeModels(): void {
    const study = this.study!;
    const current = this.proposal.id;
    this.scene.placeModels(study.models.map((m) => ({ id: m.id, placement: m, visible: m.role === 'context' || (m.proposal ?? current) === current })),
      this.selection?.kind === 'model' ? this.selection.id : null);
  }

  // --------------------------------------------------------- 4. volumes

  private get tallest(): number {
    const { volumes, id } = this.proposal;
    const models = this.study!.models.filter((model) => model.role === 'proposal' && model.proposal === id).map((model) => this.snapshots.get(model.id)?.box);
    return Math.max(0, ...volumes.map((volume) => volume.floors * volume.floorHeight), ...models.map((box) => (box ? box[4] - box[1] : 0)));
  }

  private volumePage(title: string): Page {
    const study = this.study!;
    const { volumes } = this.proposal;
    const uses = new Map(study.settings.uses.map((use) => [use.id, use]));
    const shapes: Record<'rectangle' | 'polygon' | 'bar', HTMLElement> = {
      rectangle: shapeButton('rectangle', 'Rectangle', 'Deux clics : deux coins opposés', () => this.setMode('rectangle')),
      polygon: shapeButton('polygon', 'Polygone', 'Un clic par sommet, puis le premier pour fermer', () => this.setMode('polygon')),
      bar: shapeButton('bar', 'Barre', 'Deux clics : les deux bouts de la barre', () => this.setMode('bar')),
    };
    if (volumes.length === 0) {
      return {
        title,
        body: [
          para('Dessinez vos bâtiments sur le terrain. Les surfaces se calculent au fur et à mesure.'),
          block(heading('Autres formes'), h('div', { class: 'site-shapes' }, shapes.polygon, shapes.bar)),
          this.modelsBlock('proposal'),
        ],
        foot: [button('Dessiner un rectangle', () => this.setMode('rectangle'), { class: 'primary wide' })],
      };
    }
    const f = proposalFigures(study.site.limit, volumes, study.settings);
    return {
      title,
      body: [
        facts(['Plancher', this.areaText(f.gfa)], ['Emprise', Number.isFinite(f.coverage) ? `${oneDecimal.format(f.coverage * 100)} %` : this.areaText(f.footprint)],
          ['Hauteur', metres(this.tallest)], ['Logements', integer.format(f.dwellings)]),
        block(heading('Volumes'), choices(volumes.map((volume) => {
          const use = uses.get(volume.use);
          return choice(volume.name, `${use?.name ?? volume.use}, ${plural(volume.floors, 'niveau', 'niveaux')}, ${this.areaText(polygonArea(volume.footprint) * volume.floors)}`,
            () => this.select({ kind: 'volume', id: volume.id }), { pressed: this.selection?.kind === 'volume' && this.selection.id === volume.id, color: use?.color ?? '#9b7fd1' });
        }))),
        block(heading('Ajouter un volume'), h('div', { class: 'site-shapes' }, shapes.rectangle, shapes.polygon, shapes.bar)),
        this.modelsBlock('proposal'),
      ],
      foot: [this.next('analyses', 'Continuer : les analyses')],
    };
  }

  /** Faux, et dit pourquoi, si la proposition a déjà ses `MAX_VOLUMES` volumes. */
  private roomForVolume(): boolean {
    if (this.proposal.volumes.length < MAX_VOLUMES) return true;
    this.toast(`Au plus ${MAX_VOLUMES} volumes par proposition.`, true);
    return false;
  }

  private addVolume(footprint: XY[]): void {
    if (!this.roomForVolume()) return;
    if (polygonArea(footprint) < 0.5) {
      this.toast('Volume trop petit : tracez plus grand.', true);
      return;
    }
    const study = this.study!;
    const n = this.proposal.volumes.length + 1;
    const volume: Volume = { id: newId(), name: `Volume ${n}`, footprint, baseLevel: round1(groundAt(study, ...centroid(footprint))), floors: 4, floorHeight: 3, use: study.settings.uses[0]?.id ?? 'autre' };
    this.proposal.volumes.push(volume);
    this.selection = { kind: 'volume', id: volume.id };
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  private duplicateVolume(volume: Volume): void {
    if (!this.roomForVolume()) return;
    const copy: Volume = { ...structuredClone(volume), id: newId(), name: `${volume.name} (copie)`, footprint: translate(volume.footprint, 5, -5) };
    this.proposal.volumes.push(copy);
    this.selection = { kind: 'volume', id: copy.id };
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  private deleteVolume(volume: Volume): void {
    this.proposal.volumes = this.proposal.volumes.filter((v) => v !== volume);
    this.selection = null;
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  private select(selection: Selection): void {
    this.selection = selection;
    this.refresh();
  }

  /** Après une modification d'un champ de la fiche : la vue, les chiffres et les listes suivent ; la fiche reste. */
  private edited(): void {
    this.changed();
    this.scene.setVolumes(this.study!, this.proposal, this.selection?.kind === 'volume' ? this.selection.id : null);
    this.placeModels();
    this.renderPanel();
    this.checkAnalysis();
  }

  // ------------------------------------------------------------- fiche

  /** La fiche de ce qui est choisi (volume, voisin, maquette), à droite de la vue. */
  private renderSheet(): void {
    const { study, selection } = this;
    if (!study || !selection) return;
    const page = selection.kind === 'volume' ? this.volumeSheet(study) : selection.kind === 'neighbour' ? this.neighbourSheet(study, selection.index) : this.modelSheet(study);
    // Ce qui était choisi n'existe plus : la fiche s'en va.
    if (!page) {
      this.selection = null;
      return;
    }
    this.sheetTitle.textContent = page.title;
    fill(this.sheetEl, ...page.body);
    fill(this.sheetFoot, ...(page.foot ?? []));
  }

  private volumeSheet(study: Study): Page | null {
    const volume = this.selectedVolume;
    if (!volume) return null;
    const uses = study.settings.uses.map((use) => ({ value: use.id, label: use.name }));
    const name = h('input', { attrs: { type: 'text', value: volume.name } });
    name.addEventListener('change', () => {
      volume.name = name.value.trim() || 'Volume';
      this.sheetTitle.textContent = volume.name;
      this.edited();
    });
    const area = polygonArea(volume.footprint);
    // Les chiffres suivent les champs sans refaire la fiche : le curseur reste dans le champ suivant.
    const sums = h('div');
    const sum = () => sums.replaceChildren(facts(['Plancher', this.areaText(area * volume.floors)], ['Hauteur', metres(volume.floors * volume.floorHeight)]));
    sum();
    return {
      title: volume.name,
      body: [
        sums,
        h('div', { class: 'site-pair' },
          field({ label: 'Niveaux', control: numberInput(volume.floors, (value) => { volume.floors = value; this.edited(); sum(); }, { min: 1, max: MAX_FLOORS, step: 1, integer: true }) }),
          field({ label: 'Hauteur d’étage (m)', control: numberInput(volume.floorHeight, (value) => { volume.floorHeight = value; this.edited(); sum(); }, { min: MIN_FLOOR_HEIGHT, max: MAX_FLOOR_HEIGHT, step: 0.1 }) })),
        field({ label: 'Usage', control: select({ options: uses, value: volume.use, onChange: (value) => { volume.use = value; this.edited(); } }) }),
        field({
          label: 'Rez-de-chaussée',
          control: select({
            empty: 'Même usage', options: uses, value: volume.floorUses?.[0] ?? '',
            onChange: (value) => {
              if (value) volume.floorUses = [value, ...(volume.floorUses?.slice(1) ?? [])];
              else if (volume.floorUses) {
                volume.floorUses[0] = '';
                if (!volume.floorUses.some(Boolean)) delete volume.floorUses;
              }
              this.edited();
            },
          }),
        }),
        field({ label: 'Nom', control: name }),
        h('div', { class: 'site-folds' }, fold('Hauteur du sol',
          field({ label: 'Niveau bas (m)', control: numberInput(volume.baseLevel, (value) => { volume.baseLevel = value; this.edited(); }, { min: -500, max: 2000, step: 0.1 }) }),
          row(button('Poser au sol', () => {
            volume.baseLevel = round1(groundAt(study, ...centroid(volume.footprint)));
            this.edited();
            this.renderSheet();
          }, { title: 'Niveau bas = sol sous le centre du volume' })))),
        note('Pour le déplacer, glissez-le dans la vue.'),
      ],
      foot: [button('Dupliquer', () => this.duplicateVolume(volume)), button('Supprimer', () => this.deleteVolume(volume), { class: 'danger', title: 'Supprimer ce volume (Suppr)' })],
    };
  }

  private neighbourSheet(study: Study, index: number): Page | null {
    const building = study.context.buildings[index];
    if (!building) return null;
    const source = building.edited ? 'Corrigée par vous.' : { measured: 'Mesurée.', tagged: 'Notée dans OpenStreetMap.', assumed: 'Supposée : personne ne l’a notée.' }[building.heightSource];
    return {
      title: 'Bâtiment voisin',
      body: [field({
        label: 'Hauteur (m)', hint: source,
        control: numberInput(building.height, (value) => {
          building.height = value;
          building.edited = true;
          this.neighboursChanged();
        }, { min: 0.5, max: 1000, step: 0.5 }),
      })],
      foot: [button('Retirer ce bâtiment', () => {
        study.context.buildings.splice(index, 1);
        this.selection = null;
        this.neighboursChanged();
      }, { class: 'danger', title: 'S’il a été démoli, ou s’il gêne : il ne fait plus d’ombre' })],
    };
  }

  private modelSheet(study: Study): Page | null {
    const model = this.selectedModel;
    if (!model) return null;
    const snapshot = this.snapshots.get(model.id);
    const place = () => {
      if (!snapshot) return;
      Object.assign(model, placementFor(snapshot, study).placement);
      model.georeferenced = true;
      this.edited();
      this.renderSheet();
    };
    return {
      title: model.name,
      body: [
        snapshot ? null : notice({ tone: 'neutral', text: 'Cette maquette n’est pas dans ce navigateur. Retirez-la, puis ajoutez-la de nouveau.' }),
        field({
          label: 'Compte comme',
          control: select({
            options: [{ value: 'context', label: 'Un voisin, dans toutes les propositions' }, { value: 'proposal', label: `Le projet, dans « ${this.proposal.name} »` }],
            value: model.role === 'proposal' && model.proposal === this.proposal.id ? 'proposal' : 'context',
            onChange: (value) => {
              model.role = value === 'proposal' ? 'proposal' : 'context';
              if (model.role === 'proposal') model.proposal = this.proposal.id;
              else delete model.proposal;
              this.edited();
              this.renderSheet();
            },
          }),
        }),
        h('div', { class: 'site-pair' },
          field({ label: 'Rotation (°)', control: numberInput(round1(model.rotation), (value) => { model.rotation = value; this.edited(); }, { min: -360, max: 360, step: 1 }) }),
          field({ label: 'Hauteur (m)', control: numberInput(round1(model.up), (value) => { model.up = value; this.edited(); }, { min: -500, max: 2000, step: 0.1 }) })),
        snapshot?.georeference && !model.georeferenced ? row(button('Remettre à ses coordonnées', place)) : null,
        note(`${model.georeferenced ? 'Placée par ses coordonnées. ' : ''}Pour la déplacer, glissez-la dans la vue. Elle fait de l’ombre, mais ses surfaces ne comptent pas dans les chiffres.`),
      ],
      foot: [button('Retirer la maquette', () => this.removeModel(model), { class: 'danger' })],
    };
  }

  // ---------------------------------------------------------------- esquisse

  private setMode(mode: DrawMode | null): void {
    this.mode = mode;
    this.drawStart = null;
    this.measureEl.hidden = true;
    this.viewport.classList.toggle('measuring', mode !== null);
    if (!mode || mode === 'parcel') this.sketch.stop();
    if (mode && this.selection) {
      this.selection = null;
      this.refresh();
    }
    if (mode && mode !== 'parcel') {
      const limit = this.study?.site.limit ?? [];
      this.sketch.shapes = limit.length >= 3 && mode !== 'limit' ? [{ points: limit.map(([e, n]) => new Vector3(...toScene(e, n, 0))), label: 'Limite' }] : [];
      this.sketch.start(mode === 'rectangle' || mode === 'bar' ? 'lines' : 'polygon', 0);
      // Entrée ferme le contour, Retour arrière retire le dernier point (Échap est géré par la page : il annule).
      this.sketch.keyboard = true;
    }
    // Tracer une limite se fait mieux vu du dessus, sur l'imagerie.
    if ((mode === 'limit' || mode === 'parcel') && this.scene.controls.getPolarAngle() > 0.35) this.scene.topView(180);
    if (!this.study) return;
    this.renderPanel();
    this.renderView();
    this.layout();
  }

  /** Ce qu'il faut cliquer maintenant, selon ce qui est déjà tracé. */
  private hintText(mode: DrawMode): string {
    const points = this.sketch.polygon.length;
    if (points > 0) return points < 3 ? 'Cliquez le point suivant' : 'Cliquez le premier point pour fermer';
    if (this.drawStart) return mode === 'bar' ? 'Cliquez la fin de la barre' : 'Cliquez le coin opposé';
    return DRAWING[mode].hint;
  }

  /** La consigne du moment, sur la vue, avec de quoi revenir en arrière sans clavier. */
  private renderHint(): void {
    const choosing = this.study !== null && this.mapOpen;
    this.hintEl.hidden = !choosing && !this.mode;
    if (choosing) {
      fill(this.hintEl, h('span', { text: 'Cliquez votre terrain sur la carte' }), button('Revenir à l’étude', () => {
        this.mapOpen = false;
        this.clearSearch();
        this.render();
      }));
    } else if (this.mode) {
      const points = this.sketch.polygon.length;
      fill(this.hintEl, h('span', { text: this.hintText(this.mode) }),
        points > 0 ? button('Enlever le point', () => { this.sketch.undo(); }) : null,
        points >= 3 ? button('Fermer', () => { this.sketch.key('Enter'); }, { title: 'Fermer le contour (Entrée)' }) : null,
        button('Annuler', () => this.setMode(null), { title: 'Annuler le tracé (Échap)' }));
    }
  }

  private onSketchLine(): void {
    const line = this.sketch.lines.pop();
    if (!line) return;
    this.sketch.lines.length = 0;
    const [a, b] = line.map((p): XY => [p.x, -p.z]);
    const mode = this.mode;
    this.setMode(null);
    if (mode === 'rectangle') this.addVolume(rectangle(a, b));
    else if (mode === 'bar') this.addVolume(bar(a, b, this.barWidth));
  }

  private onSketchPolygon(points: XY[]): void {
    const mode = this.mode;
    this.setMode(null);
    if (points.length > MAX_OUTLINE_POINTS) {
      this.toast(`Au plus ${MAX_OUTLINE_POINTS} points par contour.`, true);
      return;
    }
    if (mode === 'limit') this.setLimit(points);
    else if (mode === 'polygon') this.addVolume(points);
  }

  private setLimit(points: XY[], credit?: string): void {
    const study = this.study!;
    study.site.limit = points;
    if (credit && !study.context.credits.includes(credit)) study.context.credits.push(credit);
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  private async pickParcel(clientX: number, clientY: number): Promise<void> {
    const study = this.study!;
    const point = this.scene.planePoint(clientX, clientY, 0);
    if (!point) return;
    const [lon, lat] = toGeo(study.site.origin, point[0], point[1]);
    this.busy('Lecture de la parcelle au cadastre…');
    try {
      const parcel = await fetchParcel(lon, lat, { signal: AbortSignal.timeout(10000) });
      if (this.study !== study) return;
      if (!parcel) {
        this.toast('Aucune parcelle ici (voirie, ou hors de France) : cliquez à l’intérieur d’une parcelle, ou tracez la limite.', true);
        return;
      }
      this.setMode(null);
      this.setLimit(parcel.ring.map(([x, y]) => toEnu(study.site.origin, x, y)), `${parcel.label} · ${PARCEL_CREDIT}`);
    } catch (error) {
      this.toast(`Cadastre indisponible : ${errorText(error)}. Tracez la limite à la main.`, true);
    } finally {
      this.busy(null);
    }
  }

  /** Les cotes du tracé en cours, à côté du curseur : côté et surface, ou largeur × profondeur. */
  private showMeasure(clientX: number, clientY: number): void {
    const mode = this.mode;
    const cursor = mode && mode !== 'parcel' ? this.scene.planePoint(clientX, clientY, 0) : null;
    let text = '';
    if (cursor && (mode === 'limit' || mode === 'polygon')) {
      const points = this.sketch.polygon.map((p): XY => [p.x, -p.z]);
      const last = points[points.length - 1];
      if (last) text = `Côté ${oneDecimal.format(Math.hypot(cursor[0] - last[0], cursor[1] - last[1]))} m`;
      if (points.length >= 2) text += `, surface ${this.areaText(polygonArea([...points, cursor]))}`;
    } else if (cursor && this.drawStart && mode === 'rectangle') {
      const [w, d] = [Math.abs(cursor[0] - this.drawStart[0]), Math.abs(cursor[1] - this.drawStart[1])];
      text = `${oneDecimal.format(w)} × ${oneDecimal.format(d)} m, ${this.areaText(w * d)}`;
    } else if (cursor && this.drawStart && mode === 'bar') {
      const length = Math.hypot(cursor[0] - this.drawStart[0], cursor[1] - this.drawStart[1]);
      text = `Longueur ${oneDecimal.format(length)} m × ${oneDecimal.format(this.barWidth)} m, ${this.areaText(length * this.barWidth)}`;
    }
    this.measureEl.hidden = !text;
    if (!text) return;
    const rect = this.viewport.getBoundingClientRect();
    this.measureEl.textContent = text;
    this.follow(this.measureEl, clientX - rect.left, clientY - rect.top);
  }

  /** Une étiquette à côté du curseur, à droite s'il y a la place, jamais coupée par le bord de la vue. */
  private follow(label: HTMLElement, x: number, y: number): void {
    const { clientWidth: width } = this.viewport, { offsetWidth, offsetHeight } = label;
    const left = x + 16 + offsetWidth > width - 8 ? x - 16 - offsetWidth : x + 16;
    label.style.left = `${Math.max(8, Math.min(left, width - 8 - offsetWidth))}px`;
    label.style.top = `${Math.max(8, y - offsetHeight - 12)}px`;
  }

  private onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.closest('dialog, .menu-list'))) return;
    if (event.key === 'Escape') {
      if (this.mode) {
        this.setMode(null);
      } else if (this.study && this.mapOpen) {
        this.mapOpen = false;
        this.render();
      }
      else if (this.selection) this.select(null);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && !this.mode && this.selectedVolume) {
      event.preventDefault();
      this.deleteVolume(this.selectedVolume);
    }
  }

  // ------------------------------------------------------------- pointeur
  private bindPointer(): void {
    let down: { x: number; y: number } | null = null;
    let queued = false;
    const canvas = this.scene.renderer.domElement;
    // Phase de capture : décider avant les contrôles d'orbite si le geste déplace un volume ou une maquette.
    this.viewport.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target !== canvas || !this.study) return;
      down = { x: event.clientX, y: event.clientY };
      if (this.mode) return;
      const volume = this.selectedVolume, model = this.selectedModel;
      let height: number, apply: (de: number, dn: number) => void;
      if (volume) {
        const hit = this.scene.pickVolume(event.clientX, event.clientY);
        if (hit?.id !== volume.id) return;
        const original = volume.footprint;
        height = hit.point.y;
        apply = (de, dn) => { volume.footprint = translate(original, de, dn); };
      } else if (model) {
        const hit = this.scene.pickModel(event.clientX, event.clientY);
        if (hit?.id !== model.id) return;
        const [east, north] = [model.east, model.north];
        height = hit.point.y;
        apply = (de, dn) => { model.east = east + de; model.north = north + dn; model.georeferenced = false; };
      } else return;
      const start = this.scene.planePoint(event.clientX, event.clientY, height);
      if (!start) return;
      this.scene.controls.enabled = false;
      this.drag = { apply, start, height, moved: false, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    }, { capture: true });
    this.viewport.addEventListener('pointermove', (event) => {
      const drag = this.drag;
      if (drag) {
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
        const point = this.scene.planePoint(event.clientX, event.clientY, drag.height);
        if (!point) return;
        drag.moved = true;
        drag.apply(point[0] - drag.start[0], point[1] - drag.start[1]);
        if (!queued) {
          queued = true;
          requestAnimationFrame(() => {
            queued = false;
            if (!this.study) return;
            this.scene.setVolumes(this.study, this.proposal, this.selection?.kind === 'volume' ? this.selection.id : null);
            this.placeModels();
          });
        }
        return;
      }
      if (event.buttons === 0 && this.mode && event.target === canvas) this.showMeasure(event.clientX, event.clientY);
      else if (event.buttons === 0 && this.shown) this.hover(event.clientX, event.clientY);
    });
    this.viewport.addEventListener('pointerup', (event) => {
      const drag = this.drag;
      if (drag) {
        this.drag = null;
        this.scene.controls.enabled = true;
        if (drag.moved) {
          down = null;
          this.edited();
          this.renderSheet();
          return;
        }
      }
      const start = down;
      down = null;
      if (!start || event.target !== canvas || !this.study || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
      if (this.mode === 'parcel') return void this.pickParcel(event.clientX, event.clientY);
      if (this.mode) {
        if ((this.mode === 'rectangle' || this.mode === 'bar') && !this.drawStart) this.drawStart = this.scene.planePoint(event.clientX, event.clientY, 0);
        this.sketch.click(event.clientX, event.clientY, event.shiftKey);
        this.renderHint();
        this.layout();
        return;
      }
      const hit = this.scene.pickAt(event.clientX, event.clientY);
      this.select(!hit ? null : hit.kind === 'neighbour' ? { kind: 'neighbour', index: hit.index } : { kind: hit.kind, id: hit.id });
    });
    this.viewport.addEventListener('pointerleave', () => {
      this.readoutEl.hidden = true;
      this.measureEl.hidden = true;
    });
  }

  private hover(clientX: number, clientY: number): void {
    const shown = this.shown;
    const index = shown ? this.scene.pickAnalysis(clientX, clientY, shown.size) : null;
    if (!shown || index === null) {
      this.readoutEl.hidden = true;
      return;
    }
    const value = shown.values[index];
    const rect = this.viewport.getBoundingClientRect();
    this.readoutEl.textContent = shown.kind === 'vsc' ? `${oneDecimal.format(value)} %` : `${oneDecimal.format(value)} h`;
    this.readoutEl.hidden = false;
    this.follow(this.readoutEl, clientX - rect.left, clientY - rect.top);
  }

  // ------------------------------------------------------------ propositions

  /** Les propositions, au-dessus de la vue : passer de l'une à l'autre se fait d'un clic, le reste est dans le menu. */
  private renderProposals(): void {
    const study = this.study;
    this.proposalsEl.hidden = !study || this.mapOpen || this.mode !== null || (this.step !== 'volumes' && this.step !== 'analyses') || missingFor(this.step, this.stepState)?.goTo === 'terrain';
    if (!study || this.proposalsEl.hidden) return;
    const current = this.proposal;
    const strip = h('div', { class: 'segmented', attrs: { role: 'group', 'aria-label': 'Propositions' } }, ...study.proposals.map((proposal) =>
      button(proposal.name, () => { if (proposal.id !== this.proposalId) this.showProposal(proposal.id); }, { title: proposal.name, attrs: { 'aria-pressed': String(proposal === current) } })));
    const actions = menu({
      label: 'Gérer les propositions', look: 'icon', items: () => [
        { label: 'Nouvelle proposition', icon: 'plus', run: () => this.addProposal(newProposal(`Proposition ${study.proposals.length + 1}`)) },
        // Beaucoup de propositions ne tiennent pas dans la bande : toutes sont ici.
        ...(study.proposals.length > 3 ? [{ heading: 'Voir' }, ...study.proposals.map((proposal) => ({ label: proposal.name, checked: proposal === current, run: () => this.showProposal(proposal.id) }))] : []),
        { heading: `« ${current.name} »` },
        { label: 'Dupliquer', icon: 'copy', summary: 'Pour en essayer une variante', run: () => this.duplicateProposal(current) },
        { label: 'Renommer…', icon: 'edit', run: () => askName('Renommer la proposition', 'Nom de la proposition', current.name, (name) => { current.name = name; this.changed(); this.render(); }) },
        ...(study.proposals.length > 1 ? [{ label: 'Supprimer…', icon: 'trash' as const, danger: true, run: () => void this.deleteProposal(current) }] : []),
      ],
    });
    const at = this.proposalsEl.querySelector('.segmented')?.scrollLeft ?? 0;
    fill(this.proposalsEl, strip, actions);
    strip.scrollLeft = at;
    const pressed = strip.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (pressed && (pressed.offsetLeft < strip.scrollLeft || pressed.offsetLeft + pressed.offsetWidth > strip.scrollLeft + strip.clientWidth)) strip.scrollLeft = pressed.offsetLeft - 8;
  }

  private showProposal(id: string): void {
    const kind = this.shown?.kind;
    this.proposalId = id;
    this.selection = null;
    this.shown = null;
    this.analysisNote = '';
    this.scene.setAnalysis(null, null, 1);
    // Même analyse, gardée pour l'autre proposition si rien n'a changé depuis : on passe de l'une à l'autre pour comparer.
    const cached = kind ? this.cache.get(`${this.proposalId}|${kind}`) : undefined;
    if (kind && cached?.key === this.analysisKey(kind)) this.show(cached);
    else if (kind) this.analysisNote = `« ${ANALYSIS_NAMES[kind]} » reste à calculer pour cette proposition.`;
    this.refresh();
  }

  private duplicateProposal(proposal: Proposal): void {
    const copy = structuredClone(proposal);
    copy.id = newId();
    copy.name = `${proposal.name} (copie)`;
    for (const volume of copy.volumes) volume.id = newId();
    this.addProposal(copy);
  }

  private async deleteProposal(proposal: Proposal): Promise<void> {
    const study = this.study!;
    if (!(await confirm({ title: `Supprimer « ${proposal.name} » ?`, text: 'Ses volumes sont supprimés avec elle.', action: 'Supprimer la proposition', danger: true }))) return;
    if (this.study !== study || study.proposals.length < 2) return;
    study.proposals = study.proposals.filter((p) => p !== proposal);
    this.proposalId = study.proposals[0].id;
    this.selection = null;
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  private addProposal(proposal: Proposal): void {
    const study = this.study!;
    if (study.proposals.length >= MAX_PROPOSALS) {
      this.toast(`Au plus ${MAX_PROPOSALS} propositions par étude.`, true);
      return;
    }
    study.proposals.push(proposal);
    this.proposalId = proposal.id;
    this.selection = null;
    // Une proposition vide se dessine : retour aux volumes.
    if (proposal.volumes.length === 0) this.step = 'volumes';
    this.changed();
    this.refresh();
    this.checkAnalysis();
  }

  // ----------------------------------------------------------------- chiffres

  private copy(rows: string[][]): void {
    navigator.clipboard.writeText(toTsv(rows)).then(() => this.toast('Tableau copié : collez-le dans un tableur.'), () => this.toast('Le navigateur refuse la copie.', true));
  }

  /** Le tableau des propositions, une colonne chacune, et les réglages du calcul. */
  private figuresTab(): HTMLElement[] {
    const study = this.study!;
    const { settings } = study;
    const rows = figureRows(study, study.proposals);
    const again = () => { this.changed(); this.refresh(); };
    const uses = settings.uses.map((use) => {
      const name = h('input', { attrs: { type: 'text', value: use.name, 'aria-label': 'Nom de l’usage' } });
      name.addEventListener('change', () => { use.name = name.value.trim() || use.name; again(); });
      const color = h('input', { attrs: { type: 'color', value: use.color, 'aria-label': `Couleur de « ${use.name} »` } });
      color.addEventListener('change', () => { use.color = safeColor(color.value, use.color); again(); });
      return h('div', { class: 'site-use-row' }, color, name, checkbox({ label: 'logements', checked: use.housing, onChange: (checked) => { use.housing = checked; again(); } }));
    });
    return [
      h('div', { class: 'site-table' }, h('table', { class: 'compare-table' },
        h('thead', {}, h('tr', {}, ...rows[0].map((cell, i) => h('th', { title: i === 0 ? '' : cell, attrs: { scope: 'col' } }, h('span', { text: i === 0 ? '' : cell }))))),
        h('tbody', {}, ...rows.slice(1).map((line) => h('tr', {}, h('th', { text: line[0], attrs: { scope: 'row' } }), ...line.slice(1).map((cell) => h('td', { text: grouped(cell) }))))))),
      row(labelButton('copy', 'Copier le tableau', () => this.copy(rows), { title: 'À coller dans un tableur' })),
      h('div', { class: 'site-folds' }, fold('Réglages du calcul',
        field({ label: 'Unité', control: select({ options: [{ value: 'm2', label: 'Mètres carrés' }, { value: 'ft2', label: 'Pieds carrés' }], value: settings.units, onChange: (value) => { settings.units = value === 'ft2' ? 'ft2' : 'm2'; again(); } }) }),
        h('div', { class: 'site-pair' },
          field({ label: 'Logement (m²)', control: numberInput(settings.dwellingSize, (value) => { settings.dwellingSize = value; again(); }, { min: 10, max: 500, step: 1 }) }),
          field({ label: 'Rendement (%)', control: numberInput(Math.round(settings.efficiency * 100), (value) => { settings.efficiency = value / 100; again(); }, { min: 10, max: 100, step: 1 }) })),
        note('Logements = plancher des usages cochés × rendement ÷ surface d’un logement.'),
        heading('Usages'), h('div', { class: 'site-uses' }, ...uses),
        row(button('Ajouter un usage', () => {
          settings.uses.push({ id: newId(), name: `Usage ${settings.uses.length + 1}`, color: '#7f8c8d', housing: false });
          again();
        })))),
    ];
  }

  // -------------------------------------------------------------- 5. analyses

  private analysisPage(title: string): Page {
    const warning = warningFor('analyses', this.stepState);
    const content: Record<AnalysisTab, () => (HTMLElement | null)[]> = { ombres: () => this.shadowTab(), soleil: () => this.sunTab(), chiffres: () => this.figuresTab() };
    const panel = (id: AnalysisTab) => () => h('div', { class: 'site-tab' }, ...content[id]());
    return {
      title,
      body: [
        tabs({
          label: 'Analyses', current: this.tab,
          tabs: [{ id: 'ombres', label: 'Ombres', panel: panel('ombres') }, { id: 'soleil', label: 'Soleil et ciel', panel: panel('soleil') }, { id: 'chiffres', label: 'Chiffres', panel: panel('chiffres') }],
          onChange: (id) => {
            this.stopPlaying();
            this.tab = id as AnalysisTab;
            // Le jour sert aux deux premiers onglets : la page se refait pour qu'il suive.
            this.renderPanel();
            this.renderNotes();
          },
        }),
        warning && this.tab !== 'chiffres' ? notice({ tone: 'neutral', text: warning, actions: this.neighbourStatus === 'loading' ? [] : [button('Voir les voisins', () => this.goTo('voisinage'), { class: 'small' })] }) : null,
      ],
      foot: [button('Enregistrer l’étude', () => this.saveFile(), { class: 'primary wide', title: 'Écrit l’étude dans un fichier, pour la garder ailleurs ou la partager' })],
    };
  }

  private shadowTab(): (HTMLElement | null)[] {
    const highest = this.study!.context.buildings.reduce((max, building) => Math.max(max, building.height), 0);
    return [this.dayBox, this.sunBox, facts(...(highest > 0 ? [['Voisin le plus haut', metres(highest)] as [string, string]] : []), ['Votre projet', metres(this.tallest)])];
  }

  private sunTab(): (HTMLElement | null)[] {
    return [
      this.dayBox,
      block(heading('Choisissez un calcul'), choices(ANALYSES.map(({ kind, name, intro }) => {
        const line = choice(name, intro, () => void this.runAnalysis(kind), { pressed: this.shown?.kind === kind || this.running?.kind === kind });
        line.disabled = this.running !== null && this.running.kind !== kind;
        return line;
      }))),
      this.running ? this.running.bar : null,
      this.analysisNote ? notice({ tone: 'neutral', text: this.analysisNote }) : null,
      this.shownBlock(),
      note(USE_LIMITS),
    ];
  }

  // -------------------------------------------------------------------- soleil

  private buildSun(): void {
    const days = presetDays(new Date().getFullYear());
    const other = 'autre';
    const date = h('input', { attrs: { type: 'date', value: this.day, 'aria-label': 'Date' } });
    const setDay = (day: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
      this.day = day;
      this.updateSun();
      this.checkAnalysis();
    };
    date.hidden = true;
    date.addEventListener('change', () => setDay(date.value));
    const day = select({
      options: [...days.map((preset) => ({ value: preset.day, label: `${preset.label}, ${longDay(preset.day)}` })), { value: other, label: 'Un autre jour…' }], value: this.day,
      onChange: (value) => {
        date.hidden = value !== other;
        if (value !== other) return setDay(value);
        date.value = this.day;
        date.focus();
      },
    });
    this.dayBox.append(field({ label: 'Jour', control: day }), date);
    this.timeInput.value = String(this.minutes);
    this.timeInput.addEventListener('input', () => { this.stopPlaying(); this.minutes = Number(this.timeInput.value); this.updateSun(); });
    this.sunBox.append(h('div', { class: 'field' }, this.timeLabel, this.timeInput, this.sunReadout), row(this.playButton),
      checkbox({ label: 'Montrer les ombres', look: 'switch', checked: this.shadows, onChange: (checked) => { this.shadows = checked; this.updateSun(); } }));
  }

  private togglePlay(): void {
    if (this.playFrame) return this.stopPlaying();
    const study = this.study;
    if (!study) return;
    const path = daySunPath(this.day, study.site.origin.latitude, study.site.origin.longitude, this.offsetFor(this.day), SUN_STEP_MINUTES);
    if (path.length === 0) {
      this.toast('Le soleil ne se lève pas ce jour-là à cette latitude.', true);
      return;
    }
    const from = Math.max(0, path[0].minutes - SUN_STEP_MINUTES / 2), to = Math.min(1430, path[path.length - 1].minutes + SUN_STEP_MINUTES / 2);
    const started = performance.now();
    this.playButton.lastChild!.textContent = 'Arrêter';
    const frame = (now: number) => {
      const t = Math.min(1, (now - started) / (PLAY_SECONDS * 1000));
      this.minutes = Math.round((from + (to - from) * t) / 5) * 5;
      this.timeInput.value = String(this.minutes);
      this.updateSun();
      if (t < 1) this.playFrame = requestAnimationFrame(frame);
      else this.stopPlaying();
    };
    this.playFrame = requestAnimationFrame(frame);
  }

  private stopPlaying(): void {
    if (this.playFrame) cancelAnimationFrame(this.playFrame);
    this.playFrame = 0;
    this.playButton.lastChild!.textContent = 'Dérouler la journée';
  }

  private updateSun(): void {
    const study = this.study;
    if (!study) return;
    const { origin, timeZone } = study.site;
    const offset = this.offsetFor(this.day);
    const position = sunPosition(localTime(this.day, this.minutes, offset), origin.latitude, origin.longitude);
    const up = position.elevation > 0;
    this.scene.setSun(up ? toScene(...sunVector(position)) : null, this.shadows);
    this.timeLabel.textContent = `Heure : ${clockText(this.minutes)}`;
    this.timeInput.setAttribute('aria-valuetext', clockText(this.minutes));
    this.sunReadout.textContent = `${up ? `Soleil à ${integer.format(Math.round(position.elevation))}° de haut, azimut ${integer.format(Math.round(position.azimuth))}°` : 'Le soleil est couché'}. ${timeZone ? `Heure de ${zoneCity(timeZone)}` : `Heure du site, ${offsetText(offset)}`}.`;
  }

  // ------------------------------------------------------------------ analyses

  /** Ce dont dépend une analyse : si la clé change, le résultat affiché n'est plus valable. */
  private analysisKey(kind: AnalysisKind): string {
    const study = this.study!;
    const { site } = study;
    const models = study.models.map((m) => [m.id, m.east, m.north, m.up, m.rotation, m.role, m.proposal]);
    return JSON.stringify([kind, kind === 'vsc' ? '' : this.day, kind === 'vsc' ? 0 : this.offsetFor(this.day), site.origin.latitude, site.origin.longitude, kind === 'sun-ground' ? site.limit : 0, this.proposal.volumes, models, this.contextRevision]);
  }

  private checkAnalysis(): void {
    const shown = this.shown;
    if (!shown || !this.study || shown.key === this.analysisKey(shown.kind)) return;
    this.clearAnalysis('Le projet, les voisins ou le jour ont changé : relancez le calcul.');
  }

  private clearAnalysis(why = ''): void {
    this.shown = null;
    this.scene.setAnalysis(null, null, 1);
    this.readoutEl.hidden = true;
    this.analysisNote = why;
    if (this.step === 'analyses') this.renderPanel();
    this.renderNotes();
  }

  private shownBlock(): HTMLElement | null {
    const shown = this.shown;
    if (!shown) return null;
    const isSun = shown.kind !== 'vsc';
    const legend = h('div', { class: 'site-legend' });
    if (!isSun) {
      legend.append(...VSC_BINS.map((bin) => h('span', { class: 'site-bin' }, swatch(bin.color), bin.label)));
    } else {
      const gradient = h('div', { class: 'site-gradient' });
      gradient.style.background = `linear-gradient(to right, ${SUN_GRADIENT.join(', ')})`;
      legend.append(gradient, h('div', { class: 'site-scale' }, h('span', { text: '0 h' }), h('span', { text: `${oneDecimal.format(shown.dayLength)} h, toute la journée` })));
    }
    const share = h('p', { class: 'site-text' });
    const updateShare = () => {
      const limit = isSun ? this.threshold.sun : this.threshold.vsc;
      let above = 0;
      for (const value of shown.values) if (value >= limit - 1e-6) above++;
      fill(share, h('strong', { text: `${oneDecimal.format((100 * above) / Math.max(1, shown.values.length))} %` }), isSun ? ` des points ont au moins ${oneDecimal.format(limit)} h de soleil.` : ` des points voient au moins ${oneDecimal.format(limit)} % du ciel.`);
    };
    const threshold = numberInput(isSun ? this.threshold.sun : this.threshold.vsc, (value) => {
      if (isSun) this.threshold.sun = value;
      else this.threshold.vsc = value;
      updateShare();
    }, { min: 0, max: isSun ? 24 : 40, step: isSun ? 0.5 : 1 });
    updateShare();
    return h('div', { class: 'site-block site-result' }, legend, share,
      field({ label: isSun ? 'Seuil (h)' : 'Seuil (%)', control: threshold }),
      note('Passez sur un point de la vue pour lire sa valeur.'),
      row(button('Effacer le résultat', () => this.clearAnalysis())),
      fold('Méthode', note(shown.label)));
  }

  private async runAnalysis(kind: AnalysisKind): Promise<void> {
    const study = this.study!, proposal = this.proposal;
    this.analysisNote = '';
    const key = this.analysisKey(kind), cacheKey = `${proposal.id}|${kind}`;
    const cached = this.cache.get(cacheKey);
    if (cached?.key === key) return this.show(cached);
    if (kind !== 'sun-ground' && proposal.volumes.length === 0) {
      this.analysisNote = 'Dessinez d’abord un volume : ce calcul porte sur ses façades.';
      return this.renderPanel();
    }
    // Zone au sol : la limite, sinon l'emprise des volumes élargie de 30 m.
    let area: XY[] = study.site.limit;
    if (kind === 'sun-ground' && area.length < 3) {
      const all = proposal.volumes.flatMap((v) => v.footprint);
      if (all.length === 0) {
        this.analysisNote = 'Tracez la limite du terrain ou un volume : la grille au sol les couvre.';
        return this.renderPanel();
      }
      const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
      area = rectangle([Math.min(...xs) - 30, Math.min(...ys) - 30], [Math.max(...xs) + 30, Math.max(...ys) + 30]);
    }
    this.running?.controller.abort();
    const controller = new AbortController();
    const bar = progress({ label: ANALYSIS_NAMES[kind], detail: 'Préparation…', onCancel: () => controller.abort() });
    this.running = { kind, controller, bar };
    if (this.shown) this.clearAnalysis();
    this.renderPanel();
    try {
      // Le lancer de rayons (et three-mesh-bvh) n'est chargé qu'à la première analyse.
      const analysis = await import('./analysis.ts');
      const parts = proposal.volumes.map((v) => volumeMesh(v).positions);
      const neighbours = this.scene.neighbourTriangles();
      if (neighbours) parts.push(neighbours);
      parts.push(...this.scene.modelTriangles());
      const occluder = analysis.buildOccluder(parts);
      let points: SamplePoint[], size: number, method: string;
      if (kind === 'sun-ground') {
        const step = Math.max(1, Math.ceil(2 * Math.sqrt(polygonArea(area) / MAX_POINTS)) / 2);
        const obstacles = [...proposal.volumes.map((v) => v.footprint), ...study.context.buildings.map((b) => b.footprint)];
        points = analysis.groundPoints(area, step, obstacles, (e, n) => groundAt(study, e, n));
        size = step;
        method = `grille au sol de ${oneDecimal.format(step)} m${study.site.limit.length >= 3 ? ' dans la limite' : ' autour des volumes'}`;
      } else {
        const perimeterFloors = proposal.volumes.reduce((sum, v) => sum + v.floors * perimeter(v.footprint), 0);
        const spacing = Math.max(2, perimeterFloors / MAX_POINTS);
        points = analysis.facadePoints(proposal.volumes, spacing);
        size = Math.min(1.5, spacing * 0.6);
        method = `points de façade tous les ${oneDecimal.format(spacing)} m, à mi-hauteur de chaque niveau`;
      }
      const offset = this.offsetFor(this.day);
      const path = daySunPath(this.day, study.site.origin.latitude, study.site.origin.longitude, offset, SUN_STEP_MINUTES);
      const dayLength = path.reduce((sum, sample) => sum + sample.hours, 0);
      const job = kind === 'vsc' ? analysis.skyComponentJob(points, occluder) : analysis.sunHoursJob(points, occluder, path);
      const values = await runSliced(job, (done) => { bar.set({ value: done, detail: 'Calcul…' }); }, controller.signal);
      const display = new Float32Array(points.length * 3);
      points.forEach(({ position, normal }, i) => {
        // Décollés de leur surface pour rester visibles : 0,3 m au-dessus du sol, 0,6 m devant une façade.
        const lift = normal ? normal.map((v) => v * 0.6) : [0, 0.3, 0];
        display.set([position[0] + lift[0], position[1] + lift[1], position[2] + lift[2]], i * 3);
      });
      const models = study.models.length > 0 ? `, les maquettes posées` : '';
      const obstacles = `obstacles : volumes de la proposition${models} et ${integer.format(study.context.buildings.length)} voisins ; le relief ne fait pas obstacle`;
      const label = kind === 'vsc'
        ? `Composante de ciel (VSC) : part du ciel couvert normalisé CIE vue par une façade verticale (39,6 % sans obstacle), ${analysis.SKY_RAYS} directions par point ; ${method} ; ${obstacles}. Repères 27 / 15 / 5 %. Calculé le ${today()}.`
        : `Heures de soleil direct le ${dayText(this.day)} (heure du site ${offsetText(offset)}) : course du Soleil tous les ${SUN_STEP_MINUTES} min (formules NOAA), ${method} ; ${obstacles}${kind === 'sun-facade' ? ' ; une façade ne compte le Soleil que devant elle' : ''}. Calculé le ${today()}.`;
      const result: AnalysisResult = { kind, key, values, display, size, label, dayLength };
      this.cache.set(cacheKey, result);
      this.running = null;
      // L'étude a pu changer pendant le calcul : le résultat n'est montré que s'il est encore valable.
      if (this.study === study && this.proposal === proposal && this.analysisKey(kind) === key) this.show(result);
      else {
        this.analysisNote = 'L’étude a changé pendant le calcul : relancez-le.';
        this.renderPanel();
      }
    } catch (error) {
      if (this.running?.controller === controller) this.running = null;
      this.analysisNote = controller.signal.aborted ? 'Calcul arrêté.' : `Calcul impossible : ${errorText(error)}`;
      this.renderPanel();
    }
  }

  private show(result: AnalysisResult): void {
    const colors = new Float32Array(result.values.length * 3);
    result.values.forEach((value, i) => {
      if (result.kind === 'vsc') {
        const bin = VSC_BINS.find((b) => value >= b.min)!;
        colors.set(colorRamp([bin.color], 0), i * 3);
      } else {
        colors.set(colorRamp(SUN_GRADIENT, result.dayLength > 0 ? value / result.dayLength : 0), i * 3);
      }
    });
    this.shown = result;
    this.scene.setAnalysis(result.display, colors, result.size);
    this.renderPanel();
    this.renderNotes();
    // Sur un petit écran, le résultat arrive sous la liste des calculs.
    this.root.querySelector('.site-result')?.scrollIntoView({ block: 'nearest' });
  }

  // --------------------------------------------------- vue, sources, export

  /** Tout ce qui flotte sur la vue, et la carte du monde quand on choisit un lieu. */
  private renderView(): void {
    const map = this.mapOpen || !this.study;
    this.worldMap.el.hidden = !map;
    // Un repère posé malgré tout (un résultat de recherche) : c'est lui qu'il faut voir.
    this.mapProblem.hidden = !map || !this.mapFailed || this.pinned;
    this.tools.hidden = map;
    this.flat.setAttribute('aria-pressed', String(this.scene.isTopView));
    this.renderHint();
    this.renderProposals();
    this.renderCredits();
    this.renderNotes();
  }

  /** Ce qui manque ou change dans la vue en ce moment, dit en clair, avec le geste qui y répond. */
  private renderNotes(): void {
    const notes: [text: string, action: string, run: () => void][] = [];
    if (this.study && !this.mapOpen && !this.mode) {
      if (this.unsaved) notes.push(['Étude non gardée', 'Enregistrer', () => this.saveFile()]);
      if (this.step !== 'voisinage') {
        if (this.neighbourStatus === 'loading') notes.push(['Lecture des voisins…', 'Voir', () => this.goTo('voisinage')]);
        else if (this.neighbourStatus === 'failed' && this.step !== 'analyses') notes.push(['Voisins non lus', 'Voir', () => this.goTo('voisinage')]);
      }
      if (this.backgroundFailed && this.background !== 'none') notes.push(['Fond de carte indisponible', 'Retirer le fond', () => this.setBackground('none')]);
      if (this.shown && !(this.step === 'analyses' && this.tab === 'soleil')) notes.push([ANALYSIS_NAMES[this.shown.kind], 'Effacer', () => this.clearAnalysis()]);
    }
    // Refaites seulement si elles changent : pas de clignotement à chaque enregistrement.
    const key = notes.map(([text]) => text).join('|');
    if (this.notesEl.dataset.key === key) return;
    this.notesEl.dataset.key = key;
    this.notesEl.hidden = notes.length === 0;
    fill(this.notesEl, ...notes.map(([text, action, run]) => h('div', { class: 'view-note' }, h('span', { text }), button(action, run))));
  }

  /** La photo du lieu : celle du service national du pays, sinon la photo mondiale de l'utilisateur ; null s'il n'y en a pas. */
  private get photo(): ImagerySource | null {
    return photoFor(this.study?.site.country, this.custom);
  }

  /** Le fond posé sur le sol : la photo si elle est voulue et existe ici, sinon le plan ; null : sans fond. */
  private get backgroundSource(): ImagerySource | null {
    return this.background === 'none' ? null : this.background === 'photo' ? this.photo ?? OSM : OSM;
  }

  /** Le fond de carte choisi, drapé sur le sol de l'étude. */
  private applyImagery(): void {
    const study = this.study;
    if (!study) return;
    const source = this.backgroundSource;
    // Demandée avant les autres : la réponse vient tout de suite, pas après une centaine d'échecs.
    if (source) void this.checkBackground(study, source);
    else this.backgroundFailed = false;
    this.scene.setImagery(study, source);
  }

  /** Le service du fond répond-il ? Une tuile au milieu du terrain le dit ; la photo qui manque est remplacée par le plan (SiteScene). */
  private async checkBackground(study: Study, source: ImagerySource): Promise<void> {
    const { latitude, longitude } = study.site.origin;
    const tile = (from: ImagerySource) => {
      const z = Math.min(from.maxZoom, 17), [x, y] = lonLatToTile(longitude, latitude, z).map(Math.floor);
      return reachable(tileUrl(from, z, x, y));
    };
    const ok = (await tile(source)) || (source !== OSM && await tile(OSM));
    if (this.study !== study || this.backgroundSource !== source || this.backgroundFailed === !ok) return;
    this.backgroundFailed = !ok;
    this.drawLimit();
    this.renderNotes();
  }

  private setBackground(background: Background): void {
    this.background = background;
    this.bare = false;
    this.backgroundFailed = false;
    this.applyImagery();
    this.drawLimit();
    this.renderCredits();
    this.renderNotes();
  }

  private backgroundItems(): MenuEntry[] {
    const { photo } = this;
    const current = this.background === 'photo' && !photo ? 'plan' : this.background;
    return [
      { label: 'Photo satellite', disabled: !photo, summary: photo ? undefined : 'Aucune photo libre ici', checked: current === 'photo', run: () => this.setBackground('photo') },
      { label: 'Plan', checked: current === 'plan', run: () => this.setBackground('plan') },
      { label: 'Sans fond', checked: current === 'none', run: () => this.setBackground('none') },
      { label: 'Ma photo satellite…', summary: 'Brancher celle d’un fournisseur', run: () => this.customDialog() },
    ];
  }

  /** La photo mondiale de l'utilisateur : son adresse de tuiles et le crédit à afficher. */
  private customDialog(): void {
    const { custom } = this;
    const template = field({ label: 'Adresse de tuiles', type: 'url', value: custom?.template ?? '', placeholder: 'https://…/{z}/{y}/{x}?token=…' });
    const credit = field({ label: 'Crédit à afficher', value: custom?.credit ?? '', placeholder: 'Esri, Maxar, Earthstar Geographics' });
    dialog({
      title: 'Ma photo satellite', text: 'Pour voir une photo partout dans le monde, branchez celle d’un fournisseur.',
      body: [template, credit, fold('En obtenir une gratuitement',
        note('Créez un compte ArcGIS Location Platform (2 millions de tuiles par mois offertes), puis une clé d’API limitée à l’adresse de ce site. Collez ensuite cette adresse, avec votre clé, et le crédit « Esri, Maxar, Earthstar Geographics » :'),
        h('code', { class: 'site-code', text: 'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=VOTRE_CLÉ' })),
      note('La clé reste dans ce navigateur, mais elle part avec chaque tuile : limitez-la à l’adresse du site.')],
      actions: [
        ...(custom ? [{ label: 'Retirer ma photo', danger: true, run: () => { saveCustomSatellite(null); this.setCustom(customSatellite()); } }] : [{ label: 'Annuler' }]),
        {
          label: 'Utiliser cette photo', primary: true,
          run: () => {
            const checked = checkTemplate(template.control.value), text = credit.control.value.trim();
            if ('error' in checked) template.setError(checked.error);
            if (!text) credit.setError('Écrivez le crédit que votre fournisseur demande.');
            if ('error' in checked || !text) return false;
            if (!saveCustomSatellite({ template: checked.template, credit: text })) this.toast('Ce navigateur ne garde rien : la photo ne vaut que jusqu’à la fermeture de la page.', true);
            this.setCustom(customSatellite() ?? customSource(checked.template, text));
          },
        },
      ],
    });
  }

  /** Nouvelle photo mondiale de l'utilisateur (ou plus aucune) : la carte, le sol et les crédits suivent. */
  private setCustom(source: ImagerySource | null): void {
    this.custom = source;
    this.worldMap.setPhoto(source);
    if (source) this.background = 'photo';
    this.applyImagery();
    if (this.study) this.drawLimit();
    this.render();
  }

  /** Le terrain et de quoi le voir en entier : sa limite, sinon le point du projet. */
  private get reach(): { center: XY; size: number } {
    const limit = this.study?.site.limit ?? [];
    const center: XY = limit.length >= 3 ? centroid(limit) : [0, 0];
    return { center, size: limit.length >= 3 ? Math.max(50, ...limit.map(([e, n]) => Math.hypot(e - center[0], n - center[1]))) : 130 };
  }

  /** Recentre la vue sur le terrain, à plat ou en 3D comme avant. */
  private recenter(): void {
    const { center, size } = this.reach;
    if (this.scene.isTopView) this.scene.topView(1.4 * size, center);
    else this.scene.frame(2.2 * size, center);
  }

  private toggleFlat(): void {
    const { center, size } = this.reach;
    if (this.scene.isTopView) this.scene.frame(2.2 * size, center);
    else this.scene.topView(1.4 * size, center);
  }

  private renderCredits(): void {
    const study = this.study;
    this.creditsEl.hidden = !study || this.mapOpen;
    if (!study) return;
    const source = this.backgroundSource;
    fill(this.creditsEl,
      source ? h('a', { text: `Fond : ${source.credit}`, attrs: { href: source.creditUrl, target: '_blank', rel: 'noopener' } }) : null,
      ...study.context.credits.map((credit) => h('span', { text: credit })));
    this.creditsEl.hidden = this.creditsEl.childElementCount === 0;
    // Sur une seule ligne dans la vue ; le texte entier au survol, et dans l'étape « Voisinage ».
    this.creditsEl.title = [source ? `Fond : ${source.credit}` : '', ...study.context.credits].filter(Boolean).join('\n');
  }

  private exportProposal(): void {
    const study = this.study;
    if (!study) return;
    const proposal = this.proposal;
    if (proposal.volumes.length === 0) {
      this.toast('Cette proposition n’a aucun volume à exporter : dessinez-en un, à l’étape 4.', true);
      return;
    }
    const name = `${slug(study.name)}-${slug(proposal.name)}`;
    download(new Blob([proposalGlb(study, proposal)], { type: 'model/gltf-binary' }), `${name}.glb`);
    download(new Blob([JSON.stringify(proposalMetadata(study, proposal), null, 1)], { type: 'application/json' }), `${name}.json`);
    this.toast('Deux fichiers enregistrés. Ouvrez-les ensemble sur la page Maquette : la proposition s’y place sur la carte.');
  }
}
