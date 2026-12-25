import { Box3, Sphere } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { PropertyStore, compareValues, unflattenProperties, ownValue, parseMetadata, type Metadata, type PropValue } from '../data/metadata.ts';
import { applyOverlays, buildStore, chooseMetadata, countMatches, metadataUse, modificationsFile, orphanNotice, userViewsOf } from '../data/sidecar.ts';
import { levelsToJson, type Level } from '../data/levels.ts';
import { isStoreyPath, storeyOrder } from '../data/storeys.ts';
import { SplitSet, applyTailChange, loadSplits, splitRefusalsOf, splitsOf, splitsToJson, type TailChange } from '../data/splits.ts';
import { zonesOf, zonesToJson, type Zone } from '../data/zones.ts';
import { clashesToJson, type ClashRecord, type ClashTest } from '../data/clashes.ts';
import { emptyBook, mergeBooks, observationsToJson, type ObservationBook } from '../data/observations.ts';
import { REVIT_ENGINE, documentsBySource, generatorOf, producerOf, type SourceOrigin } from '../data/federation.ts';
import type { ElementAppearance } from '../data/appearanceRules.ts';
import { addModelFiles } from './addModel.ts';
import { ClashPanel } from './ClashPanel.ts';
import { ComparePanel } from './ComparePanel.ts';
import { DeliveryPanel } from './DeliveryPanel.ts';
import { ModelsPanel } from './ModelsPanel.ts';
import { ObservationsPanel } from './ObservationsPanel.ts';
import { Sketch } from '../engine/sketch.ts';
import { Shell, type MenuCard, type ShellTool } from './Shell.ts';
import { applyTheme, pageHeader, type HeaderAction, type PageHeader } from './header.ts';
import { menu, type MenuEntry, type MenuItem } from './kit.ts';
import { currentModules, keepModule, onModulesChange } from './modules.ts';
import type { ModuleId } from '../platform/modules.ts';
import { QuantitiesPanel } from './QuantitiesPanel.ts';
import { ExportActions } from './ExportActions.ts';
import { RequirementsPanel } from './RequirementsPanel.ts';
import { SplitPanel } from './SplitPanel.ts';
import { ZonesPanel } from './ZonesPanel.ts';
import { applyUserView } from './userViews.ts';
import { evaluatePhases, mergeAppearance, phasesToJson, type PhaseEvaluation, type PhaseSelection, type Phases } from '../data/phases.ts';
import { cameraPose, flatCameraPose, hiddenByView, hiddenInEveryView, planSectionBox, sectionBoxLocal, viewsToJson, type SavedView } from '../data/savedViews.ts';
import { combineHidden, layerChanges } from '../data/viewLayer.ts';
import { writeGlb } from '../engine/writeGlb.ts';
import { parseGlb } from '../engine/glbFile.ts';
import { PropertyEdits } from '../data/PropertyEdits.ts';
import { evaluateAppearanceRules, validateAppearanceRules, type AppearanceRule } from '../data/appearanceRules.ts';
import { updateGlbMetadata } from '../engine/updateGlbMetadata.ts';
import { hexToRgb } from '../data/palette.ts';
import { ModelBuilder, buildModel, gltfSource } from '../engine/buildModel.ts';
import { ModelFileError, filesFromDrop, filesFromList, loadModelFiles, loadModelUrl, planDrop, type InputFile } from '../engine/loadModel.ts';
import { extensionOf, isIfcFile, isJsonFile, isModelFile, isRevitFile, isUsdFile, withoutExtension } from '../engine/fileKinds.ts';
import { Measure, type MeasureKind } from '../engine/Measure.ts';
import { IfcTooLargeError, convertIfc, packageUsd, preloadIfc } from '../ifc/convertIfc.ts';
import { rememberIfcUse, watchPreloadIntent } from '../ifc/preloadIntent.ts';
import { describeTimings } from '../ifc/timings.ts';
import { loadUsdData, loadUsdFile } from '../usd/loadUsd.ts';
import { REVIT_GROUPING, isMemoryFailure, readRevit, splitRevitName, type RevitRead } from '../revit/readRevit.ts';
import { describeRevitReport } from '../revit/revitReport.ts';
import type { ModelSource, RawInput } from '../engine/buildModel.ts';
import { Model } from '../engine/Model.ts';
import { Viewer } from '../engine/Viewer.ts';
import { AXES, PLANE_NAMES } from '../engine/Sections.ts';
import { STANDARD_VIEWS, VIEW_ORDER } from '../engine/views.ts';
import { button, download, h, stored } from './dom.ts';
import { integer, plural, s } from '../data/text.ts';
import { icon, iconButton, type IconName } from './icons.ts';
import { combineNotices, type Notice } from './notices.ts';
import { AssistantPanel } from './AssistantPanel.ts';
import { DimensionsCard } from './DimensionsCard.ts';
import { MEASURES } from './MeasureMenu.ts';
import { ApplePreview } from './ApplePreview.ts';
import { FilterPanel } from './FilterPanel.ts';
import { PropertiesPanel } from './PropertiesPanel.ts';
import { SectionPanel } from './SectionPanel.ts';
import { ViewsPanel } from './ViewsPanel.ts';
import { WalkPanel } from './WalkPanel.ts';
import { MapPanel } from './MapPanel.ts';
import { georeferenceToJson, type Georeference } from '../geo/georeference.ts';
import { studyCard } from '../site/studyLink.ts';
import { projectCard } from '../chantier/viewerLink.ts';
import { TreePanel } from './TreePanel.ts';
import { SchedulePanel } from './SchedulePanel.ts';
import { isScheduleDocument, parseSchedule, type Schedule } from '../data/schedule.ts';

/** Viewer state and local metadata events. */
type AppEvent = 'model' | 'selection' | 'visibility' | 'tool' | 'metadata' | 'history' | 'appearance' | 'grouping' | 'georeference' | 'phase' | 'view' | 'userViews' | 'zones' | 'observations' | 'map' | 'project';
type SelectionSource = 'view' | 'panel';
/** Outils du menu « Mesures » : les mesures par clics, et les cotes de la sélection. */
export type MeasureTool = MeasureKind | 'dimensions';
/** « section » : le prochain clic sur une surface y pose un plan de coupe. */
/** « sketch » : les clics posent les points d'une esquisse (lignes de coupe, zones), voir engine/sketch.ts. */
/** « pin » : le prochain clic pose une observation (voir ObservationsPanel). */
type Tool = 'select' | MeasureTool | 'section' | 'sketch' | 'pin';

/** Fenêtre étroite : les panneaux latéraux s'ouvrent par-dessus la vue 3D (même seuil que styles.css). */
const NARROW_LAYOUT = '(max-width: 960px)';

/** Le nom d'un outil de vue : le mot entier au large, une icône et un mot court dans une barre étroite. */
function viewLabel(control: HTMLButtonElement, label: string, short: string, name: IconName): void {
  control.replaceChildren(icon(name), h('span', { class: 'view-long', text: label }), h('span', { class: 'view-short', text: short }));
}
const SECTION_HINT = 'Cliquez une surface : un plan de coupe s’y pose, orienté comme elle, et retire ce qui est devant. Échap annule.';
const PIN_HINT = 'Cliquez sur la maquette, ou sur le plan ouvert : une observation s’y pose, avec la vue du moment. Échap annule.';
/** Format des fichiers 3D produits par la conversion d'un IFC, et viewer associé. */
type ModelFormat = 'glb' | 'usd';

/** Vrai pour les outils qui mesurent par clics dans la vue (les cotes, elles, sélectionnent). */
const isPointMeasure = (tool: Tool): tool is MeasureKind => tool === 'distance' || tool === 'area' || tool === 'volume';

/** Taille de fichier 3D au-delà de laquelle l'ouverture est refusée d'emblée. */
const MAX_MODEL_BYTES = 1500e6;

/** Vrai si l'erreur traduit un manque de mémoire du navigateur (même détection que pour la lecture Revit). */
const isOutOfMemory = (error: unknown): boolean =>
  isMemoryFailure(error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) });

const tooHeavyMessage = (name: string) =>
  `« ${name} » est trop lourd pour la mémoire dont dispose le navigateur. Fermez d’autres onglets et réessayez, ou ouvrez un modèle plus léger (découpé par bâtiment ou par lot, par exemple).`;

/** Exemples qui sont des fichiers sources (pas des GLB) : ils passent par le convertisseur IFC ou le lecteur Revit. */
const RAW_SAMPLES = new Map([['ifc', 'ifc-demo.ifc'], ['revit', 'revit-demo.rvt']]);

const NO_MATCH =
  'Aucun identifiant du fichier JSON ne correspond aux éléments du modèle. Vérifiez le champ « extras.id » ou le nom des nœuds.';

// Laisse le navigateur afficher le message d'attente avant un calcul long. Le délai de secours
// évite de rester bloqué quand l'onglet est en arrière-plan (les images y sont suspendues).
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    window.setTimeout(resolve, 120);
  });

const NO_LEVELS: readonly Level[] = [];

/** Chef d'orchestre : relie le moteur 3D, les données et les panneaux de l'interface. */
export class App {
  readonly viewer: Viewer;
  readonly measure: Measure;
  readonly sketch: Sketch;
  /** Les découpages du modèle ouvert et leurs pièces (voir data/splits.ts). */
  splits: SplitSet | null = null;
  /** Les zones dessinées (section `zones`), exportées dans les deux JSON. */
  zones: Zone[] = [];
  /** Le test de conflits et les conflits trouvés (sections `clashTests` et `clashes`), exportés dans les deux JSON. */
  clashes: { tests: ClashTest[]; records: ClashRecord[] } = { tests: [], records: [] };
  /** Les observations du suivi de chantier (section `observations`, exportée dans les deux JSON ; photos en mémoire, et dans le .bcf). */
  observations: ObservationBook = emptyBook();
  /** Des observations ont changé depuis le dernier .bcf exporté : leurs photos ne sont que dans la page. */
  observationsUnsaved = false;
  /**
   * Vues, zones, découpages, conflits ou observations ont changé depuis le dernier « Enregistrer mes modifications » ou « Toutes les propriétés » (groupe Exporter) (qui
   * les contiennent) : ils ne sont que dans la page.
   */
  sessionUnsaved = false;
  /** Un clic dans la vue, avant l'outil : vrai s'il est pris (repère d'observation, outil « pin »). */
  viewClick: ((event: PointerEvent) => boolean) | null = null;
  /** Change à chaque renumérotation des éléments (pièces, maquette ajoutée ou retirée) : un résultat calculé avant est périmé. */
  revision = 0;
  /** États passagers (comparaison) : couleur et opacité par élément, par-dessus les règles ; ni propriété ni export. */
  transient: ReadonlyMap<number, ElementAppearance> | null = null;
  model: Model | null = null;
  store = new PropertyStore(0);
  metadata: Metadata | null = null;
  /** Position de la maquette sur Terre : lue dans le fichier, ou saisie dans la carte. */
  georeference: Georeference | null = null;
  private mapPanel!: MapPanel;
  readonly selection = new Set<number>();
  selectionSource: SelectionSource = 'panel';
  /** Dernier élément ajouté à la sélection par un clic dans la vue 3D. */
  lastPicked: number | null = null;
  tool: Tool = 'select';

  private readonly listeners = new Map<AppEvent, Set<() => void>>();
  private readonly root: HTMLElement;
  private readonly viewport: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly busyEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private selectButton!: HTMLButtonElement;
  private readonly scratchBox = new Box3();
  private toastTimer = 0;
  private loadTicket = 0;
  /** Visibilité de chaque élément avant l'isolement en cours (1 = visible), ou null. */
  private isolation: Uint8Array | null = null;
  private isolateButton!: HTMLButtonElement;
  private maskButton!: HTMLButtonElement;
  private readonly measureHint = h('p', { class: 'measure-hint', attrs: { hidden: '', role: 'status' } });
  private viewBar!: HTMLElement;
  private twoDButton!: HTMLButtonElement;
  private downloads!: HTMLElement;
  /** Éléments masqués par le bouton « Masquer », que « Démasquer » fait revenir. */
  private readonly masked = new Set<number>();
  private metadataInput!: HTMLInputElement;
  private conversionEl!: HTMLElement;
  private conversionText!: HTMLElement;
  private conversionTitle!: HTMLElement;
  /**
   * Lecture d'un fichier Revit en cours : l'ouverture d'un autre modèle l'interrompt (`controller`), pour ne pas garder
   * deux lecteurs en mémoire. `candidates` : les JSON de métadonnées que `installModel` départagera à la fin ; un JSON
   * déposé seul pendant la lecture y est ajouté au lieu de l'interrompre.
   */
  private revitReading: { controller: AbortController; candidates: Metadata[] } | null = null;
  /** Nom de base de la dernière conversion d'IFC (les téléchargements s'appellent comme elle) et nom de l'IFC converti. */
  private conversion: { name: string; source: string } | null = null;
  /** Nombre d'éléments dont les propriétés diffèrent du fichier d'origine (barre d'état). */
  edits = 0;
  /** Dernière modification, pour que les panneaux ne refassent que ce qui en dépend. */
  lastEdit: { path: string } | null = null;
  /** Local metadata changes only; the model geometry is immutable. */
  propertyEdits: PropertyEdits | null = null;
  appearanceRules: AppearanceRule[] = [];
  groupingPaths: string[] = [];
  /** Phase et filtre de phase choisis (section `phases` des métadonnées), ou null : tout le modèle, sans filtre. */
  phaseSelection: PhaseSelection | null = null;
  /** Ce que la phase choisie fait de chaque élément (voir data/phases.ts). */
  phaseEvaluation: PhaseEvaluation | null = null;
  /** Vue enregistrée ouverte (section `views`), ou null : l'affichage normal. */
  activeView: SavedView | null = null;
  /** Les vues que l'utilisateur a enregistrées (« Mes vues »), exportées dans les deux JSON. */
  userViews: SavedView[] = [];
  /** Éléments que la vue enregistrée masque (éléments et catégories), ou null. */
  private viewHidden: Uint8Array | null = null;
  /** Éléments que toutes les vues enregistrées masquent : masqués à l'ouverture, comme dans Revit ; « Vue par défaut » y revient. */
  private openingHidden: Uint8Array | null = null;
  /** Éléments que la phase et la vue masquent en ce moment : de quoi les réafficher quand elles changent. */
  private layerHidden: Uint8Array | null = null;
  /** La caméra d'avant l'ouverture de la première vue enregistrée : « Vue par défaut » la rétablit. */
  private cameraBeforeViews: ReturnType<Viewer['capturePose']> | null = null;
  private keyIndex: Map<string, number> | null = null;
  /** L'ordre des étages, par propriété qui range par étage (voir `valueOrder`). */
  private readonly storeyOrders = new Map<string, (a: string, b: string) => number>();
  private readonly planning: SchedulePanel;
  /** Planning 4D panel as it was before each step that wrote dates and opened it (see `openPlanning`), by undo step. */
  private readonly planningBefore = new WeakMap<object, () => void>();
  get grouping(): readonly string[] { return this.groupingPaths; }
  private originalGlb: ArrayBuffer | Blob | null = null;
  private originalNodeKeys = new Map<number, string>();
  private jsonDownload!: HTMLButtonElement;
  private changesDownload!: HTMLButtonElement;
  format: ModelFormat = 'glb';
  private readonly formatButtons = new Map<ModelFormat, HTMLButtonElement>();
  private modelDownload!: HTMLButtonElement;
  private quickLookLink!: HTMLAnchorElement;
  private quickLookUrl: string | null = null;
  private quickLookRevision = 0;
  private quickLookPreparing = false;
  private readonly applePreview = new ApplePreview();
  /** Nombre d'éléments du modèle qui ont trouvé leur bloc dans le JSON. */
  fileName = '';
  /** D'où vient le modèle ouvert (ce qui l'a produit, ses métadonnées) : dit par la comparaison, repris par une maquette ajoutée. */
  sourceOrigin: SourceOrigin | null = null;
  /** Les fichiers choisis par l'utilisateur, par nom de maquette : le contrôle avant livraison en relit les données et en donne l'empreinte. */
  readonly sourceFiles = new Map<string, File>();
  /** Les métadonnées viennent d'un JSON complet ouvert avec le fichier : sans lui, le fichier seul ne les rend pas. */
  private metadataBeside = false;
  /** L'en-tête, ses boutons et son menu « Plus » : une installation avec serveur y ajoute les projets (platform/viewer.ts). */
  readonly header: PageHeader;
  readonly headerActions: readonly HeaderAction[];
  readonly headerMore: MenuEntry[];
  /**
   * Les fichiers venus d'un projet du serveur, ou qui viennent d'y être enregistrés, et le projet du suivi de chantier où vont leurs
   * observations ; `null` : aucun (chantier/viewerLink.ts). Par fichier et non par nom : un autre « A.ifc » n'est pas celui du projet.
   */
  private readonly projectOf = new WeakMap<File, string | null>();

  constructor(root: HTMLElement) {
    this.root = root;
    root.classList.add('app');

    // ---------------------------------------------------------------- vue 3D
    const canvasHost = h('div', { class: 'canvas-host' });
    const overlayRoot = h('div', { class: 'overlay-root' });
    this.viewer = new Viewer(canvasHost);
    this.measure = new Measure(this.viewer, overlayRoot);
    this.sketch = new Sketch(this.viewer, overlayRoot, canvasHost);
    this.measure.onNotice = (message) => this.toast(message);

    // ------------------------------------------------------------ barre d'outils
    const fileInput = h('input', {
      attrs: { type: 'file', multiple: '', accept: '.ifc,.rvt,.rfa,.rte,.rft,.glb,.gltf,.usdz,.usda,.usdc,.usd,.json,.bin,.png,.jpg,.jpeg,.webp', hidden: '' },
    });
    // Un .gltf vient souvent avec un .bin et un dossier de textures : on peut ouvrir le dossier entier.
    const folderInput = h('input', { attrs: { type: 'file', webkitdirectory: '', hidden: '' } });
    // Le JSON de métadonnées peut aussi être ajouté (ou remplacé) après coup, sur le modèle affiché.
    this.metadataInput = h('input', { attrs: { type: 'file', accept: '.json,application/json', hidden: '' } });
    for (const input of [fileInput, folderInput, this.metadataInput]) {
      input.addEventListener('change', () => {
        if (input.files?.length) void this.loadFiles(filesFromList(input.files));
        input.value = '';
      });
    }


    // Sélection, puis le menu qui réunit les mesures (distance, surface, volume, cotes).
    const selectTool = iconButton('select', 'Sélection', () => this.setTool('select'), 'Sélection — cliquer un élément pour afficher ses propriétés');
    this.selectButton = selectTool;
    const quantitiesPanel = new QuantitiesPanel(this), requirementsPanel = new RequirementsPanel(this), splitPanel = new SplitPanel(this), zonesPanel = new ZonesPanel(this);
    const deliveryPanel = new DeliveryPanel(this), modelsPanel = new ModelsPanel(this), comparePanel = new ComparePanel(this), clashPanel = new ClashPanel(this);
    const observationsPanel = new ObservationsPanel(this);
    const project = projectCard(this, () => { if (observationsPanel.el.hidden) observationsPanel.toggle(true); });
    const study = studyCard(this);

    // Le mode carte est un mode de la vue (pas un outil du panneau) : son état pressé suit `mapPanel.onChange`.
    const mapToggle = button('Carte', () => void this.mapPanel.toggle(), { title: 'Poser la maquette sur la carte (globe, plan ou photo aérienne)', attrs: { 'aria-pressed': 'false', 'data-module': 'carte' } });
    const sectionPanel = new SectionPanel(this);
    const viewsPanel = new ViewsPanel(this);
    // Mode visite : touche V ou bouton, carte d'aide dans la vue ; le double-clic ne replace que hors mesure.
    const walkPanel = new WalkPanel(this.viewer, (message) => this.toast(message), () => !isPointMeasure(this.tool) && this.tool !== 'section');
    // Vue 2D : projection orthographique et vues standard, affichées sous la barre.
    this.viewBar = h('div', { class: 'view-bar', attrs: { hidden: '', role: 'group', 'aria-label': 'Vues 2D' } },
      ...VIEW_ORDER.map((id) => button(STANDARD_VIEWS[id].label, () => this.viewer.viewFrom(id), { title: STANDARD_VIEWS[id].title })),
    );
    this.twoDButton = button('2D', () => this.setTwoD(!this.twoD), { title: 'Vue 2D : sans perspective, déplacement et zoom seulement, vues face, arrière, gauche, droite, haut, bas', attrs: { 'aria-pressed': 'false' } });

    this.isolateButton = button('Isoler', () => this.toggleIsolate(), { attrs: { 'aria-pressed': 'false' } });
    this.maskButton = button('Masquer', () => this.toggleMask(), { attrs: { 'aria-pressed': 'false' } });
    const deselect = iconButton('deselect', 'Désélectionner', () => this.select([], 'panel'), 'Vider la sélection (Échap)');
    const syncSelection = () => { deselect.disabled = this.selection.size === 0; };
    this.on('selection', syncSelection); syncSelection();
    const undo = iconButton('undo', 'Annuler', () => this.undoProperties(), 'Annuler la dernière modification de propriétés (⌘/Ctrl Z)');
    const redo = iconButton('redo', 'Rétablir', () => this.redoProperties(), 'Rétablir la modification de propriétés (⌘/Ctrl Maj Z)');
    const revert = iconButton('reset', 'Annuler les modifications', () => this.revertEdits(), 'Revenir aux propriétés des fichiers chargés');
    const history = h('div', { class: 'bar-group', attrs: { role: 'group', 'aria-label': 'Modifications des propriétés' } }, undo, redo, revert);
    const syncHistory = () => {
      undo.disabled = !this.propertyEdits?.canUndo; redo.disabled = !this.propertyEdits?.canRedo;
      revert.hidden = !this.propertyEdits?.canUndo;
    };
    this.on('history', syncHistory); this.on('model', syncHistory); syncHistory();
    const clearMeasures = iconButton('erase', 'Effacer toutes les mesures', () => this.measure.clear());
    clearMeasures.disabled = true;
    this.measure.onChange = () => { clearMeasures.disabled = this.measure.results.length === 0; };
    // Safari exige un lien rel="ar" avec un seul enfant img pour ouvrir Quick Look.
    // Le fichier reste local : l'URL blob n'envoie jamais la maquette à un serveur.
    this.quickLookLink = h('a', {
      class: 'quick-look',
      title: 'Quick Look sur iPhone et iPad ; aperçu natif dans Safari 27 ou ultérieur sur Mac',
      attrs: { href: '#', 'aria-label': 'Voir sur Apple', ...(this.applePreview.mode === 'quick-look' ? { rel: 'ar' } : { 'aria-haspopup': 'dialog' }) },
    }, h('img', { attrs: { src: `${import.meta.env.BASE_URL}quick-look.svg`, alt: '', width: '18', height: '18' } }));
    this.quickLookLink.addEventListener('click', (event) => {
      if (this.applePreview.mode === 'unavailable') {
        event.preventDefault();
        this.applePreview.show(null, this.fileName);
        return;
      }
      if (!this.quickLookUrl || this.quickLookPreparing) {
        event.preventDefault();
        if (!this.quickLookPreparing) void this.prepareQuickLook();
      } else if (this.applePreview.mode === 'model') {
        event.preventDefault();
        this.applePreview.show(this.quickLookUrl, this.fileName);
      }
    });
    // Téléchargements du modèle affiché (le titre du bouton GLB/USD est posé par `syncDownloads`).
    const exports = new ExportActions(this);
    this.modelDownload = button('Maquette 3D', () => void this.download('model'), { class: 'dock-row' });
    this.changesDownload = button('Enregistrer mes modifications', () => void this.download('changes'), { class: 'dock-row primary-row', title: 'Seulement ce que vous avez changé (JSON) : rouvert avec le fichier d’origine, il rétablit vos modifications, vues, découpages et observations' });
    this.jsonDownload = button('Toutes les propriétés', () => void this.download('json'), { class: 'dock-row', title: 'Toutes les propriétés de la maquette (JSON), modifications comprises' });
    for (const item of exports.buttons) item.classList.add('dock-row');
    // Les modifications de propriétés ne vivent que dans la page : on prévient avant de la quitter.
    window.addEventListener('beforeunload', (event) => {
      if (this.propertyEdits?.changed || this.sessionUnsaved || this.observationsUnsaved) event.preventDefault();
    });

    // Format d'export : GLB (glTF) ou USD. Le viewer lit les deux ; un IFC est converti dans
    // le format choisi, et c'est ce fichier qui est affiché et proposé au téléchargement. Ce n'est pas le format du
    // fichier ouvert (un fichier Revit n'est converti en rien) : d'où l'étiquette « Export ».
    const formats = h('div', { class: 'segmented', attrs: { role: 'group', 'aria-labelledby': 'export-format-label' } });
    for (const [format, label, hint] of [['glb', 'GLB', 'Exporter en glTF binaire (.glb) : compact, lu par tous les outils 3D. Un IFC est converti dans ce format.'], ['usd', 'USD', 'Exporter en OpenUSD (.usdz) : métadonnées embarquées dans chaque élément. Un IFC est converti dans ce format.']] as const) {
      const element = button(label, () => this.setFormat(format), { title: hint });
      this.formatButtons.set(format, element);
      formats.append(element);
    }
    if (stored.get('viewer-bim.format') === 'usd') this.format = 'usd';
    this.syncFormat();

    // Boutons de repli des panneaux latéraux, aux deux extrémités de la barre. Dans une fenêtre étroite (NARROW_LAYOUT, même
    // seuil que styles.css), les panneaux s'ouvrent par-dessus la vue 3D : ils se replient quand la fenêtre le devient, ouvrir l'un
    // replie l'autre, et l'état d'avant revient quand la fenêtre s'élargit.
    const narrow = window.matchMedia(NARROW_LAYOUT);
    const setPanel = new Map<'left' | 'right', (collapsed: boolean) => void>();
    const isCollapsed = (side: 'left' | 'right') => root.classList.contains(`${side}-collapsed`);
    const panelToggle = (side: 'left' | 'right', label: string) => {
      const set = (collapsed: boolean) => {
        root.classList.toggle(`${side}-collapsed`, collapsed);
        toggle.setAttribute('aria-pressed', String(!collapsed));
        toggle.title = `${collapsed ? 'Afficher' : 'Masquer'} ${label}`;
      };
      const toggle = button('', () => {
        const collapsed = !isCollapsed(side);
        set(collapsed);
        if (!collapsed && narrow.matches) setPanel.get(side === 'left' ? 'right' : 'left')?.(true);
      }, { class: `panel-toggle ${side}`, title: `Masquer ${label}`, attrs: { 'aria-pressed': 'true', 'aria-label': `Afficher ou masquer ${label}` } });
      setPanel.set(side, set);
      return toggle;
    };
    let beforeNarrow: { left: boolean; right: boolean } | null = null;
    const fitPanelsToWidth = () => {
      if (narrow.matches && !beforeNarrow) {
        beforeNarrow = { left: isCollapsed('left'), right: isCollapsed('right') };
        for (const set of setPanel.values()) set(true);
      } else if (!narrow.matches && beforeNarrow) {
        setPanel.get('left')?.(beforeNarrow.left);
        setPanel.get('right')?.(beforeNarrow.right);
        beforeNarrow = null;
      }
    };

    this.stats = h('footer', { class: 'cartouche', attrs: { 'aria-label': 'État de la maquette' } });
    const openButton = button('Ouvrir…', () => fileInput.click(), { class: 'primary', title: 'Ouvrir un .ifc, un fichier Revit (.rvt, .rfa, gabarits .rte et .rft), ou un .glb ou .gltf avec son .json de métadonnées' });
    watchPreloadIntent({ page: window, openControl: openButton, preload: preloadIfc, storage: stored });
    panelToggle('left', 'le panneau des outils');
    this.headerActions = [
      { label: 'Ouvrir…', button: openButton, primary: true },
      { label: 'Ajouter une maquette…', button: modelsPanel.addButton, module: 'maquettes' },
    ];
    this.headerMore = [
      { label: 'Ouvrir un dossier…', summary: 'Un .gltf avec son .bin et ses textures', run: () => folderInput.click() },
      { label: 'Joindre des métadonnées…', summary: 'Ajouter ou remplacer le .json de la maquette affichée', run: () => this.chooseMetadata() },
      { heading: 'Exemples' },
      { label: 'Petit bâtiment', summary: '220 éléments', run: () => void this.loadSample('demo') },
      { label: 'Tour', summary: '22 500 éléments', run: () => void this.loadSample('demo-large') },
      { label: 'Maquette IFC', summary: 'Convertie dans le navigateur', run: () => void this.loadSample('ifc') },
      { label: 'Maquette Revit', summary: 'Lue sans Revit', run: () => void this.loadSample('revit') },
    ];
    const topbar = this.header = pageHeader({
      current: 'maquette',
      actions: this.headerActions,
      more: this.headerMore,
      tools: [panelToggle('right', 'le panneau des propriétés')],
      onTheme: () => this.applyTheme(),
    });
    topbar.append(fileInput, folderInput, this.metadataInput);
    // Les outils de vue, en bas de la maquette : ce qui agit sur ce qu'on voit, à portée de main. Au large, des mots ; quand la
    // vue est étroite (téléphone, deux panneaux ouverts), une icône et un mot court, et le reste derrière « Plus » (styles.css).
    const separator = () => h('span', { class: 'view-tools-sep', attrs: { 'aria-hidden': 'true' } });
    const fit = button('Cadrer', () => this.fitSelection(), { title: 'Cadrer la vue sur la sélection, ou sur ce qui est affiché (F)' });
    const showAll = button('Tout afficher', () => this.showWholeModel(), { title: 'Réafficher tous les éléments et cadrer le modèle entier (A)' });
    for (const [control, name, short] of [[selectTool, 'select', 'Sélection'], [this.twoDButton, 'plan', '2D'], [fit, 'frame', 'Cadrer'], [this.maskButton, 'mask', 'Masquer'], [this.isolateButton, 'isolate', 'Isoler']] as const) viewLabel(control, control.textContent ?? '', short, name);
    /** Les commandes qui ne tiennent pas dans une barre étroite, lues sur leurs propres boutons. */
    const rest: [string, HTMLButtonElement][] = [['Désélectionner', deselect], ['Tout afficher', showAll], ['Visite', walkPanel.button], ['Carte', mapToggle], ['Annuler la modification', undo], ['Rétablir la modification', redo], ['Annuler toutes les modifications', revert], ['Effacer les mesures', clearMeasures]];
    const viewMore = menu({
      label: 'Plus d’outils de vue', look: 'icon', icon: 'more',
      items: () => rest.filter(([, control]) => !control.hidden && !(control === mapToggle && !currentModules().available.has('carte')) && !(control.disabled && control.closest('.bar-group')))
        .map(([label, control]): MenuItem => ({ label, disabled: control.disabled, run: () => control.click(), ...(control.hasAttribute('aria-pressed') ? { checked: control.getAttribute('aria-pressed') === 'true' } : {}) })),
    });
    viewMore.classList.add('view-more');
    for (const [, control] of rest) control.classList.add('view-fold');
    const viewTools = h('div', { class: 'view-tools', attrs: { role: 'toolbar', 'aria-label': 'Outils de vue' } },
      selectTool, deselect, separator(),
      this.twoDButton, walkPanel.button, mapToggle, separator(),
      fit, this.maskButton, this.isolateButton, showAll,
      separator(), history, clearMeasures, viewMore,
    );
    fitPanelsToWidth();
    narrow.addEventListener('change', fitPanelsToWidth);

    this.toastEl = h('div', { class: 'toast', attrs: { role: 'status', hidden: '' } });
    this.busyEl = h('div', { class: 'busy', attrs: { hidden: '' } });
    this.emptyEl = h('div', { class: 'empty' },
      h('div', { class: 'empty-card' },
        h('h1', { text: 'Déposez une maquette ici' }),
        h('p', { text: 'Le fichier est lu dans votre navigateur ; il n’est envoyé nulle part.' }),
        h('dl', { class: 'empty-formats' },
          h('dt', { text: 'IFC' }), h('dd', { text: '.ifc' }),
          h('dt', { text: 'Revit' }), h('dd', { text: '.rvt, .rfa, .rte, .rft (sans Revit)' }),
          h('dt', { text: 'glTF, USD' }), h('dd', { text: '.glb ou .usdz, avec son .json de propriétés ; .gltf, par son dossier' }),
        ),
        h('div', { class: 'empty-actions' },
          button('Choisir des fichiers…', () => fileInput.click(), { class: 'primary' }),
          button('Choisir un dossier…', () => folderInput.click()),
          button('Charger l’exemple', () => void this.loadSample('demo')),
        ),
        h('p', { class: 'empty-legal' },
          '© 2026 Zaid EL GAOUAL · licence de consultation seule · ',
          h('a', { text: 'Licences', attrs: { href: 'licences/index.html', target: '_blank', rel: 'noopener' } }),
        ),
      ),
    );
    const globeHost = h('div', { class: 'globe-host', attrs: { hidden: '' } });
    this.viewport = h('main', { class: 'viewport' }, globeHost, canvasHost, overlayRoot, this.emptyEl, this.toastEl, this.busyEl);
    this.mapPanel = new MapPanel(this, globeHost);
    this.mapPanel.onChange = () => {
      globeHost.hidden = !this.mapPanel.isOpen;
      // Le globe pilote une caméra en perspective : la vue 2D attend la fermeture de la carte.
      if (this.mapPanel.isOpen && this.twoD) this.setTwoD(false);
      this.twoDButton.disabled = this.mapPanel.isOpen;
      mapToggle.setAttribute('aria-pressed', String(this.mapPanel.isOpen));
      this.emit('map');
    };

    // Après la conversion d'un IFC ou la lecture d'un .rvt : rappel du résultat et téléchargement des deux fichiers.
    this.conversionText = h('p', { class: 'hint' });
    this.conversionTitle = h('h2', { class: 'card-title', text: 'IFC converti' });
    this.conversionEl = h('section', { class: 'card conversion-card', attrs: { hidden: '' } },
      h('div', { class: 'card-head' },
        this.conversionTitle,
        button('×', () => (this.conversionEl.hidden = true), { class: 'close-button', title: 'Fermer' }),
      ),
      this.conversionText,
      h('div', { class: 'conversion-actions', attrs: { 'data-module': 'export3d' } },
        button('Télécharger le fichier 3D', () => void this.download('model')),
        button('Télécharger le JSON', () => void this.download('json')),
      ),
    );
    const dimensionsCard = new DimensionsCard(this);
    this.viewport.append(this.viewBar, this.measureHint, walkPanel.el, viewTools);

    // -------------------------------------------------------------- panneaux
    const tree = new TreePanel(this);
    const filters = new FilterPanel(this);
    const assistant = new AssistantPanel(this);
    this.planning = new SchedulePanel(this);

    // Ce qu'on enregistre et ce qu'on exporte, en une liste : chaque ligne dit ce qu'elle produit.
    this.downloads = h('div', { class: 'dock-list export-list', attrs: { hidden: '' } },
      this.changesDownload,
      h('p', { class: 'dock-note', text: 'Vos changements seulement : propriétés, vues, découpages, zones, observations. À rouvrir avec le fichier d’origine.' }),
      this.jsonDownload,
      h('div', { class: 'export-format', title: 'Format de la maquette 3D exportée, et de la conversion d’un IFC ; ce n’est pas celui du fichier ouvert' },
        h('span', { class: 'field-label', text: 'Format de la maquette 3D', attrs: { id: 'export-format-label' } }), formats),
      this.modelDownload,
      exports.buttons[2],
      this.quickLookLink,
    );
    const exportEmpty = h('p', { class: 'dock-intro', text: 'Ouvrez une maquette pour l’enregistrer ou l’exporter.' });
    new MutationObserver(() => { exportEmpty.hidden = !this.downloads.hidden; }).observe(this.downloads, { attributes: true, attributeFilter: ['hidden'] });

    const card = (panel: MenuCard, module?: ModuleId, look?: Pick<ShellTool, 'icon' | 'short'>): ShellTool => ({
      ...look, module, label: panel.label, summary: panel.summary, el: panel.el,
      open: () => { if (panel.el.hidden) panel.toggle(true); },
      close: () => { if (!panel.el.hidden) panel.toggle(false); },
    });
    const pressButton = (label: string, summary: string, el: HTMLElement, control: HTMLButtonElement, module?: ModuleId, look?: Pick<ShellTool, 'icon' | 'short'>): ShellTool => ({
      ...look, module, label, summary, el,
      // Bouton grisé (impression et DXF en mode carte) : sa raison plutôt qu'un clic sans effet.
      open: () => { if (el.hidden) { if (control.disabled) this.toast(control.title, true); else control.click(); } },
      close: () => { if (!el.hidden) control.click(); },
    });
    const measures: ShellTool[] = MEASURES.map((measure) => ({
      label: measure.label, summary: measure.summary,
      ...(measure.id === 'dimensions' ? { el: dimensionsCard.el } : {}),
      // Choisir l'outil déjà actif le referme : retour à la sélection.
      open: () => this.setTool(this.tool === measure.id ? 'select' : measure.id),
      close: () => { if (this.tool === measure.id) this.setTool('select'); },
      active: () => this.tool === measure.id,
    }));
    const shell = new Shell([
      { id: 'explorer', module: 'consulter', label: 'Explorer', icon: 'tree', content: [tree.el] },
      { id: 'couleurs', module: 'couleurs', label: 'Couleurs', title: 'Couleurs et filtres', icon: 'palette', content: [filters.el] },
      // La carte est un mode de la vue, pas un outil : sa ligne l'ouvre ou le quitte, et ses réglages restent sous la liste et sous
      // l'outil ouvert (une section du groupe, dans le panneau : rien ne couvre la maquette). Ouvrir un outil ne quitte pas la carte.
      { id: 'vues', module: 'consulter', label: 'Vues', title: 'Vues et coupes', icon: 'eye', intro: 'Retrouver une vue, couper la maquette, la poser sur la carte.', tools: [
        pressButton('Vues', 'Les vôtres, celles du fichier et un plan par niveau', viewsPanel.el, viewsPanel.button),
        { label: 'Coupes', summary: 'Plans de coupe et boîte de coupe', el: sectionPanel.el, open: () => { if (sectionPanel.el.hidden) sectionPanel.toggle(); }, close: () => { if (!sectionPanel.el.hidden) sectionPanel.toggle(); } },
        { module: 'carte', icon: 'map', label: 'Carte', summary: 'Poser la maquette sur le globe, un plan ou une photo aérienne ; cliquer de nouveau pour quitter', open: () => void this.mapPanel.toggle(), active: () => this.mapOpen },
      ], footer: [this.mapPanel.el] },
      { id: 'mesurer', module: 'consulter', label: 'Mesurer', icon: 'distance', intro: 'Mesurer dans la vue, ou calculer les quantités qui manquent.', tools: [...measures, card(quantitiesPanel, 'quantites', { icon: 'sum', short: 'Quantités' })] },
      { id: 'controler', label: 'Contrôler', icon: 'check', intro: 'Vérifier un IFC avant de l’envoyer, réunir des maquettes, comparer deux versions, chercher les conflits.', tools: [card(deliveryPanel, 'livraison', { icon: 'check', short: 'Livraison' }), card(modelsPanel, 'maquettes', { icon: 'layers' }), card(comparePanel, 'comparaison', { icon: 'compare', short: 'Comparer' }), card(clashPanel, 'conflits', { icon: 'clash' }), card(requirementsPanel, 'exigences', { icon: 'list', short: 'Exigences' })] },
      { id: 'planifier', module: 'planning', label: 'Planifier', icon: 'calendar', intro: 'Préparer le phasage : découper, ranger par zones, dérouler le planning.', tools: [
        { label: 'Planning 4D', summary: 'Dérouler le chantier dans le temps, en bas de l’écran', open: () => this.planning.show() },
        card(splitPanel), card(zonesPanel),
      ] },
      { id: 'chantier', module: 'chantier', label: 'Chantier', icon: 'pin', intro: 'Noter ce qu’on constate sur la maquette et le suivre.', tools: [
        card(observationsPanel), card(project),
        { module: 'etude', icon: 'sun', short: 'Site', label: study.label, summary: study.summary, open: () => void study.toggle() },
      ] },
      { id: 'exporter', module: 'export3d', label: 'Exporter', icon: 'export', content: [exportEmpty, this.downloads], tools: [
        pressButton('Imprimer en PDF', 'La vue ou plusieurs vues, à l’échelle, avec cartouche', exports.cards[0], exports.buttons[0], 'impression', { icon: 'print', short: 'PDF' }),
        pressButton('Exporter en DXF', 'Les lignes de coupe, pour AutoCAD, BricsCAD ou Revit', exports.cards[1], exports.buttons[1], 'impression', { icon: 'plan', short: 'DXF' }),
      ] },
      { id: 'assistant', module: 'assistant', label: 'Assistant', icon: 'chat', content: [assistant.el] },
    ]);
    // Fenêtre étroite : le panneau et les propriétés s'ouvrent par-dessus la maquette, un seul à la fois.
    shell.onDockVisible = (visible) => {
      setPanel.get('left')?.(!visible);
      if (visible && narrow.matches) setPanel.get('right')?.(true);
    };
    this.on('tool', () => shell.refresh());
    // Le métier et l'entreprise disent ce que le rail montre ; un module fermé disparaît aussi du planning, en bas de l'écran.
    this.planning.el.dataset.module = 'planning';
    shell.onKeep = keepModule;
    const syncModules = () => {
      const modules = currentModules();
      shell.setModules(modules);
      if (!modules.available.has('carte') && this.mapOpen) void this.mapPanel.toggle();
    };
    onModulesChange(syncModules);
    syncModules();
    // La carte qui s'ouvre amène ses réglages devant (groupe « Vues ») ; sa ligne suit l'état du mode.
    let mapShown = false;
    this.on('map', () => {
      if (this.mapOpen && !mapShown) shell.open('vues');
      mapShown = this.mapOpen;
      shell.refresh();
    });
    // Fenêtre étroite ou repli par ailleurs : le rail suit l'état réel du panneau.
    new MutationObserver(() => shell.setVisible(!isCollapsed('left'), false)).observe(root, { attributes: true, attributeFilter: ['class'] });
    shell.setVisible(!isCollapsed('left'), false);

    const right = h('aside', { class: 'sidebar right' }, this.conversionEl, new PropertiesPanel(this).el);
    root.classList.add('shell');
    root.append(topbar, shell.rail, shell.dock, this.viewport, right, this.planning.el, this.stats);

    this.bindPointer();
    this.bindKeyboard();
    this.bindDrop();
    this.bindTheme();
    this.setTool('select');
    this.updateStats();
    this.on('visibility', () => this.updateStats());
    this.on('selection', () => this.updateStats());
    this.on('view', () => this.updateStats());
    this.viewer.onMotionEnd = () => this.updateStats();
    this.on('visibility', () => this.syncIsolateButton());
    this.on('selection', () => this.syncIsolateButton());
    this.on('model', () => this.syncIsolateButton());
    this.syncIsolateButton();
  }

  // ------------------------------------------------------------- événements

  on(event: AppEvent, listener: () => void): void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(listener);
  }

  private emit(event: AppEvent): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }

  // --------------------------------------------------------------- éléments

  elementLabel(index: number): string {
    return this.store.labelOf(index) || this.model?.names[index] || '';
  }

  /** Remplace la sélection, ou la complète si `additive` (un élément déjà sélectionné est alors retiré). */
  select(indices: Iterable<number>, source: SelectionSource, additive = false): void {
    const model = this.model;
    if (!model) return;
    const state = model.state;
    if (!additive) {
      for (const index of this.selection) state.setSelected(index, false);
      this.selection.clear();
    }
    const list = [...indices].filter((i) => Number.isInteger(i) && i >= 0 && i < model.count);
    const toggle = additive && list.length === 1 && this.selection.has(list[0]);
    for (const index of list) {
      if (toggle) this.selection.delete(index);
      else this.selection.add(index);
      state.setSelected(index, !toggle);
    }
    this.selectionSource = source;
    this.lastPicked = source === 'view' && list.length === 1 && !toggle ? list[0] : null;
    state.commit();
    this.viewer.invalidate();
    this.emit('selection');
  }

  setVisible(indices: Iterable<number>, visible: boolean): void {
    const model = this.model;
    if (!model) return;
    for (const index of indices) {
      model.state.setVisible(index, visible);
      // Un choix fait pendant un isolement est conservé quand on le quitte.
      if (this.isolation) this.isolation[index] = visible ? 1 : 0;
    }
    this.visibilityChanged();
  }

  /** Réaffiche tous les éléments (et met fin à un isolement). */
  showAll(): void {
    const model = this.model;
    if (!model) return;
    this.isolation = null;
    this.masked.clear();
    // « Tout afficher » montre aussi ce que la phase ou la vue enregistrée masquaient : leur filtre de visibilité est levé.
    this.layerHidden = null;
    for (let i = 0; i < model.count; i++) model.state.setVisible(i, true);
    this.visibilityChanged();
  }

  /**
   * Ce que fera le bouton « Masquer » : masquer la sélection tant qu'elle a des éléments visibles ;
   * sinon démasquer (la sélection si elle est masquée, à défaut tout ce que ce bouton a masqué).
   */
  get maskAction(): 'mask' | 'unmask' | 'none' {
    const state = this.model?.state;
    if (!state) return 'none';
    let hiddenInSelection = false;
    for (const index of this.selection) {
      if (state.isVisible(index)) return 'mask';
      hiddenInSelection = true;
    }
    return hiddenInSelection || this.masked.size > 0 ? 'unmask' : 'none';
  }

  /** Masque la sélection, ou fait revenir ce qui a été masqué : un seul bouton pour les deux. */
  toggleMask(): void {
    const state = this.model?.state;
    const action = this.maskAction;
    if (!state || action === 'none') return;
    if (action === 'mask') {
      const targets = [...this.selection].filter((index) => state.isVisible(index));
      for (const index of targets) this.masked.add(index);
      this.setVisible(targets, false);
    } else {
      const targets = this.selection.size > 0 ? [...this.selection] : [...this.masked];
      for (const index of targets) this.masked.delete(index);
      this.setVisible(targets, true);
    }
  }

  /** Vue d'ensemble : tout réafficher et cadrer le modèle entier. */
  showWholeModel(): void {
    if (!this.model) return;
    this.showAll();
    this.viewer.fit(this.model.box);
  }

  get isolated(): boolean {
    return this.isolation !== null;
  }

  /** Pendant un isolement, la visibilité d'avant (1 = visible) ; sinon null. */
  get isolationBase(): Uint8Array | null {
    return this.isolation;
  }

  /**
   * Isole la sélection (elle seule reste affichée), ou quitte l'isolement en cours en rétablissant
   * l'affichage d'avant : ce qui était masqué le redevient.
   */
  toggleIsolate(): void {
    const model = this.model;
    if (!model) return;
    const state = model.state;
    if (this.isolation) {
      const saved = this.isolation;
      this.isolation = null;
      for (let i = 0; i < model.count; i++) state.setVisible(i, i >= saved.length || saved[i] === 1);
      this.visibilityChanged();
    } else if (this.selection.size > 0) {
      this.isolate(this.selection);
    }
  }

  /** N'affiche que ces éléments ; « Ne plus isoler » rétablit l'affichage d'avant. */
  isolate(indices: Iterable<number>): void {
    const model = this.model;
    if (!model) return;
    const state = model.state;
    // Un isolement déjà en cours garde son point de départ : on ne mémorise pas une vue isolée.
    const saved = this.isolation ?? new Uint8Array(model.count);
    for (let i = 0; i < model.count; i++) {
      if (!this.isolation) saved[i] = state.isVisible(i) ? 1 : 0;
      state.setVisible(i, false);
    }
    for (const index of indices) state.setVisible(index, true);
    this.isolation = saved;
    this.visibilityChanged();
  }

  private syncIsolateButton(): void {
    const element = this.isolateButton;
    viewLabel(element, this.isolated ? 'Ne plus isoler' : 'Isoler', 'Isoler', 'isolate');
    element.setAttribute('aria-pressed', String(this.isolated));
    element.disabled = !this.model || (!this.isolated && this.selection.size === 0);
    element.title = this.isolated
      ? 'Revenir à l’affichage d’avant l’isolement (I)'
      : 'N’afficher que la sélection (I). Un second clic rétablit l’affichage.';

    const action = this.maskAction;
    viewLabel(this.maskButton, action === 'unmask' ? 'Démasquer' : 'Masquer', 'Masquer', 'mask');
    this.maskButton.setAttribute('aria-pressed', String(action === 'unmask'));
    this.maskButton.disabled = action === 'none';
    this.maskButton.title = action === 'unmask'
      ? 'Réafficher ce qui a été masqué (H)'
      : 'Masquer la sélection (H). Un second clic la réaffiche.';
  }

  private visibilityChanged(): void {
    // Un élément redevenu visible par un autre moyen (arbre, filtres) n'est plus « à démasquer ».
    const state = this.model?.state;
    if (state) for (const index of this.masked) if (state.isVisible(index)) this.masked.delete(index);
    this.model?.state.commit();
    this.viewer.invalidate();
    this.emit('visibility');
  }

  setAppearanceRules(rules: AppearanceRule[]): void {
    this.appearanceRules = validateAppearanceRules(rules);
    this.refreshAppearance(); this.emit('appearance');
  }
  private refreshAppearance(): void {
    const model = this.model;
    if (!model) return;
    for (let i = 0; i < model.count; i++) { model.state.clearColor(i); model.state.setOpacity(i, null); }
    // Les remplacements de la phase passent sous les règles : une règle d'apparence l'emporte, attribut par attribut.
    const rules = evaluateAppearanceRules(this.store, this.appearanceRules, { keys: model.keys, label: (index) => this.elementLabel(index) });
    const layers = this.phaseEvaluation ? mergeAppearance(this.phaseEvaluation.appearance, rules) : rules;
    for (const [i, appearance] of this.transient ? mergeAppearance(layers, this.transient) : layers) {
      if (appearance.color) model.state.setColor(i, ...hexToRgb(appearance.color));
      if (appearance.opacity !== undefined) model.state.setOpacity(i, appearance.opacity);
    }
    model.state.commit(); this.viewer.invalidate();
  }
  /** Pose (ou retire, null) l'état passager des éléments : il passe par-dessus les règles et la phase. */
  setTransient(layer: ReadonlyMap<number, ElementAppearance> | null): void {
    this.transient = layer;
    this.refreshAppearance();
  }
  setClashes(clashes: { tests: ClashTest[]; records: ClashRecord[] }): void {
    this.clashes = clashes;
    this.sessionUnsaved = true;
    this.syncDownloads();
  }
  /** `changed` faux : rien de neuf à enregistrer (un .bcf vient d'être lu). */
  setObservations(book: ObservationBook, changed = true): void {
    this.observations = book;
    if (changed) this.observationsUnsaved = this.sessionUnsaved = true;
    this.syncDownloads();
    this.emit('observations');
  }
  /** `undefined` : la maquette ouverte ne vient pas d'un projet du serveur. */
  get serverProject(): string | null | undefined {
    const file = this.sourceFiles.get(this.sourceName);
    return file && this.projectOf.get(file);
  }
  setServerProject(file: File, projectId: string | null): void {
    this.projectOf.set(file, projectId);
    this.emit('project');
  }
  /** Le compte ou les droits ont changé : ce qui en dépend se relit. */
  accountChanged(): void { this.emit('project'); }
  /** Le fichier ouvert tel que l'utilisateur l'a choisi (l'IFC, pas le GLB de sa conversion). */
  get sourceName(): string {
    return this.conversion?.source ?? this.fileName;
  }
  groupBy(paths: string[]): void {
    if (paths.some((path) => !this.store.paths.includes(path))) throw new Error('Une propriété de regroupement est introuvable.');
    this.groupingPaths = [...new Set(paths)]; this.emit('grouping');
  }

  // ----------------------------------------------------------- phases et vues

  /** Les phases du projet, si le fichier de métadonnées en décrit. */
  get phases(): Phases | undefined {
    return this.metadata?.phases;
  }

  /** Les vues enregistrées du fichier de métadonnées (celles de l'utilisateur sont dans `userViews`). */
  get savedViews(): readonly SavedView[] {
    return this.metadata?.views?.filter((view) => view.origin !== 'user') ?? [];
  }

  /** Les niveaux du modèle (section `levels`), du plus bas au plus haut. */
  get levels(): readonly Level[] {
    return this.metadata?.levels ?? NO_LEVELS;
  }

  /** Vrai pendant la lecture d'un fichier Revit : le modèle affiché est partiel. */
  get reading(): boolean {
    return this.revitReading !== null;
  }

  /** Vrai pendant le mode carte : le globe dessine sa propre copie de la maquette. */
  get mapOpen(): boolean {
    return this.mapPanel.isOpen;
  }

  setZones(zones: Zone[]): void {
    this.zones = zones;
    this.sessionUnsaved = true;
    this.syncDownloads();
    this.emit('zones');
  }

  /**
   * Le découpage a refait les pièces (fin de la liste des éléments, voir data/splits.ts) : propriétés, historique, sélection,
   * masquages et isolement suivent les nouveaux numéros (`change`) ; les panneaux se mettent à jour comme après une
   * modification de propriétés. Un découpage n'est pas une étape d'« Annuler » : « Retirer le découpage » est son inverse.
   */
  changeParts(change: TailChange, metadata: Metadata | null = this.metadata): void {
    const model = this.model;
    if (!model) return;
    // `metadata` : celles des éléments nouveaux (une maquette ajoutée a les siennes, voir data/federation.ts).
    applyTailChange(change, model, this.store, this.propertyEdits, metadata);
    this.revision++;
    this.sessionUnsaved = true;
    this.transient = null;
    const moved = (indices: Iterable<number>) => [...indices].flatMap((i) => (i < change.next.length && change.next[i] >= 0 ? [change.next[i]] : []));
    const selection = moved(this.selection), masked = moved(this.masked);
    this.selection.clear();
    this.masked.clear();
    for (const i of selection) {
      this.selection.add(i);
      model.state.setSelected(i, true);
    }
    for (const i of masked) this.masked.add(i);
    const remap = (mask: Uint8Array | null, fill = 0): Uint8Array | null => {
      if (!mask) return null;
      const out = new Uint8Array(model.count).fill(fill);
      change.previous.forEach((old, i) => { if (old >= 0 && old < mask.length) out[i] = mask[old]; });
      return out;
    };
    this.isolation = remap(this.isolation, 1);
    this.viewHidden = remap(this.viewHidden);
    this.openingHidden = remap(this.openingHidden);
    this.layerHidden = remap(this.layerHidden);
    this.keyIndex = null;
    this.viewer.modelGrown();
    this.afterPropertyEdit('*');
    this.emit('selection');
    this.emit('visibility');
  }

  setUserViews(views: SavedView[]): void {
    this.userViews = views;
    this.sessionUnsaved = true;
    this.syncDownloads();
    this.emit('userViews');
  }

  /**
   * Choisit la phase et le filtre de phase (null : tout le modèle, sans filtre). Les éléments que le filtre masque dans
   * cette phase sont masqués, ceux qu'il « remplace » (existant, démoli…) prennent la couleur de leur état, comme dans une
   * vue de Revit ; les règles d'apparence restent prioritaires.
   */
  setPhase(selection: PhaseSelection | null): void {
    this.applyPhase(selection);
    this.refreshLayers();
    this.emit('phase');
  }

  /** Calcule l'état de chaque élément dans la phase choisie, sans rien appliquer. */
  private applyPhase(selection: PhaseSelection | null): void {
    const phases = this.phases, model = this.model;
    this.phaseSelection = phases && model && selection && phases.order.includes(selection.phase) ? selection : null;
    this.phaseEvaluation = this.phaseSelection && phases && model
      ? evaluatePhases(phases, this.phaseSelection, model.count, (index, property) => ownValue(this.store.propsOf(index), property))
      : null;
  }

  /** Remet à jour ce que la phase et la vue masquent, et les couleurs de la phase. */
  private refreshLayers(): void {
    this.syncLayerVisibility();
    this.refreshAppearance();
  }

  /**
   * Masque ce que la phase et la vue enregistrée masquent, réaffiche ce qu'elles masquaient avant. Un élément qu'elles ne
   * touchent pas garde le choix de l'utilisateur (arbre, filtres, isolement) ; l'état est celui des éléments, pas une
   * couche à part : l'arbre, le cadrage et les clics le voient.
   */
  private syncLayerVisibility(): void {
    const model = this.model;
    if (!model) return;
    const next = combineHidden(model.count, this.phaseEvaluation?.hidden, this.viewHidden);
    const { hide, show } = layerChanges(model.count, this.layerHidden, next);
    this.layerHidden = next;
    if (hide.length > 0) this.setVisible(hide, false);
    if (show.length > 0) this.setVisible(show, true);
  }

  private indexOfKey(): Map<string, number> {
    const model = this.model;
    if (!this.keyIndex || this.keyIndex.size !== (model?.keys.length ?? 0)) this.keyIndex = new Map((model?.keys ?? []).map((key, index) => [key, index]));
    return this.keyIndex;
  }

  /**
   * Ouvre une vue enregistrée : la caméra (en glissant), la boîte de coupe, les éléments et catégories masqués, la phase et
   * son filtre. `null` : la vue par défaut, c'est-à-dire l'état de l'ouverture (ce que toutes les vues 3D enregistrées
   * masquent reste masqué, le reste est affiché), sans boîte de coupe ni phase, avec la caméra d'avant la première vue
   * ouverte.
   *
   * Un plan d'étage (`kind: 'plan'`) s'ouvre en vue 2D, vu de dessus, sans rotation : la caméra est parallèle (celle du
   * fichier), puis `setProjection('orthographic', false)` retire l'orbite (déplacement et zoom seulement, comme le bouton
   * « 2D »). La boîte de coupe est celle du plan (`planSectionBox`) : son recadrage en x et z, sa profondeur de vue et sa
   * hauteur de coupe en y. La rotation revient à la sortie du plan : toute autre vue passe par `Viewer.setCameraPose` ou
   * `restorePose`, qui rétablissent l'orbite (voir `Viewer.moveTo`).
   *
   * `animate` faux : la caméra est posée sans glisser (impression, vignettes : rien à attendre). `activeView` : la vue retenue
   * comme ouverte à la place de `view` (ce que l'utilisateur voyait, rétabli après une impression, garde le nom de sa vue).
   */
  openView(view: SavedView | null, options: { animate?: boolean; activeView?: SavedView | null } = {}): void {
    const model = this.model, { viewer } = this;
    const animate = options.animate ?? true;
    if (!model) return;
    if (view === null) {
      viewer.sections.setBox(null);
      viewer.sectionsChanged();
      this.viewHidden = this.openingHidden;
      this.applyPhase(null);
      this.refreshLayers();
      viewer.setMirrored(false);
      if (this.cameraBeforeViews) viewer.restorePose(this.cameraBeforeViews, animate);
      this.cameraBeforeViews = null;
      this.syncProjectionUi();
      this.activeView = null;
      this.emit('phase');
      this.emit('view');
      return;
    }
    if (!this.mapPanel.isOpen) this.cameraBeforeViews ??= viewer.capturePose();
    // Une vue de l'utilisateur est exactement ce qu'il voyait : on repart de tout affiché (sans isolement ni masquage).
    if (view.origin === 'user') this.showAll();
    // Plans d'étage et de plafond : leur boîte vient de leur plage. Coupes et façades : celle du fichier (`sectionBox`).
    const plan = view.kind === 'plan' || view.kind === 'ceiling';
    const offset = model.offset.toArray();
    // Boîte de coupe : celle de la vue, ou aucune. Un plan a la sienne (recadrage en x et z, plage de hauteur en y).
    const box = plan
      ? planSectionBox(view, offset, model.box.isEmpty() ? null : { min: model.box.min.toArray(), max: model.box.max.toArray() })
      : view.sectionBox ? sectionBoxLocal(view.sectionBox, offset) : null;
    viewer.sections.setBox(box);
    viewer.sectionsChanged();
    const hidden = hiddenByView(view, model.count, this.indexOfKey(), (index, property) => ownValue(this.store.propsOf(index), property));
    this.viewHidden = hidden.includes(1) ? hidden : null;
    this.applyPhase(view.phase ? { phase: view.phase, filter: view.phaseFilter } : null);
    this.refreshLayers();
    if (this.mapPanel.isOpen) {
      this.toast('Fermez la carte pour placer la caméra : le reste de la vue est appliqué.');
    } else {
      const sphere = model.box.getBoundingSphere(new Sphere());
      const { width, height } = viewer.size;
      const bounds = { center: sphere.center.toArray(), radius: sphere.radius };
      const aspect = width / Math.max(height, 1);
      if (view.kind !== '3d') {
        // Une vue 2D (plan, plan de plafond, coupe, façade) est toujours vue en projection parallèle (`flatCameraPose`).
        // `setCameraPose` laisse l'orbite en place (une vue parallèle 3D la garde) : la vue 2D la retire ensuite. La projection
        // est alors déjà parallèle, `setProjection` ne fait que fixer `enableRotate` à faux.
        // Un plan de plafond, regardé d'en dessous, est renversé gauche-droite : il se lit comme dans Revit, sur le plan d'étage.
        if (viewer.setCameraPose(flatCameraPose(view, offset, bounds, aspect), animate)) {
          viewer.setProjection('orthographic', false);
          viewer.setMirrored(view.kind === 'ceiling');
        }
      } else {
        viewer.setCameraPose(cameraPose(view.camera, offset, bounds, aspect), animate);
      }
      this.syncProjectionUi();
    }
    this.activeView = options.activeView === undefined ? view : options.activeView;
    if (view.origin === 'user') applyUserView(this, view);
    this.emit('phase');
    this.emit('view');
  }

  fitTo(indices: Iterable<number>): void {
    if (!this.model) return;
    const box = this.model.boxOf(indices, this.scratchBox);
    this.viewer.fit(box.isEmpty() ? this.model.box : box);
  }

  /** Cadre la sélection ; sans sélection, ce qui est affiché (le modèle entier si rien n'est masqué). */
  fitSelection(): void {
    const model = this.model;
    if (!model) return;
    if (this.selection.size > 0) {
      this.fitTo(this.selection);
      return;
    }
    const visible: number[] = [];
    for (let i = 0; i < model.count; i++) if (model.state.isVisible(i)) visible.push(i);
    this.fitTo(visible);
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.measure.setTool(isPointMeasure(tool) ? tool : null);
    this.selectButton.setAttribute('aria-pressed', String(tool === 'select'));
    if (tool !== 'sketch') this.sketch.stop();
    this.viewport.classList.toggle('measuring', isPointMeasure(tool) || tool === 'section' || tool === 'sketch' || tool === 'pin');
    this.measureHint.hidden = tool === 'select';
    this.measureHint.textContent = tool === 'section' ? SECTION_HINT : tool === 'sketch' ? this.sketch.hint : tool === 'pin' ? PIN_HINT : MEASURES.find((item) => item.id === tool)?.hint ?? '';
    this.emit('tool');
  }

  get activeTool(): Tool {
    return this.tool;
  }

  get twoD(): boolean {
    return this.viewer.projection === 'orthographic';
  }

  /** Vue 2D : projection orthographique, ouverte sur la vue de face. */
  setTwoD(on: boolean): void {
    if (on === this.twoD) return;
    this.viewer.setProjection(on ? 'orthographic' : 'perspective');
    this.syncProjectionUi();
    if (this.twoD) this.viewer.viewFrom('front');
    else this.viewer.invalidate();
  }

  /** Les boutons de la vue 2D suivent la projection de la caméra (une vue enregistrée peut la changer). */
  private syncProjectionUi(): void {
    const active = this.twoD;
    this.viewBar.hidden = !active;
    this.twoDButton.setAttribute('aria-pressed', String(active));
  }

  /**
   * Pose un plan de coupe sur la surface cliquée : orienté comme elle, il retire le côté de la
   * caméra (la façade cliquée disparaît, l'intérieur apparaît). Un plan libre est pris d'abord,
   * sinon celui dont les poignées sont affichées.
   */
  private placeSection(event: PointerEvent): void {
    const hit = this.viewer.pick(event.clientX, event.clientY);
    if (!hit) return;
    const { sections, sectionHandles } = this.viewer;
    const axis = AXES.find((slot) => !sections.enabled[slot]) ?? sectionHandles.axis ?? 0;
    // La normale d'un plan de coupe désigne le côté retiré ; celle du contact pointe vers la caméra.
    sections.setTransform(axis, hit.point, hit.normal.clone());
    sections.set(axis, { enabled: true });
    sections.names[axis] = PLANE_NAMES[axis];
    this.viewer.sectionsChanged();
    sectionHandles.select(axis);
    this.setTool('select');
  }

  // ------------------------------------------------------------- chargement

  /** Ce qu'on sait des fichiers ouverts, par nom : date de modification, et adresse de leur version quand ils viennent d'un projet. */
  readonly fileFacts = new Map<string, { modified?: number; reference?: string }>();
  /** À appeler avec chaque fichier ouvert ; une adresse déjà connue pour ce fichier (projet) est gardée si la date est la même. */
  noteFiles(inputs: readonly InputFile[], reference?: string): void {
    for (const { file } of inputs) {
      const known = this.fileFacts.get(file.name);
      this.fileFacts.set(file.name, { modified: file.lastModified || undefined, reference: reference ?? (known?.modified === file.lastModified ? known.reference : undefined) });
    }
  }

  async loadFiles(dropped: InputFile[]): Promise<void> {
    this.noteFiles(dropped);
    // Plusieurs maquettes déposées ensemble : la première s'ouvre, les autres s'y ajoutent par le chemin d'« Ajouter… » (`planDrop`).
    const plan = planDrop(dropped);
    const inputs = plan.models[0]?.inputs ?? dropped;
    // Dans un dossier, on prend le modèle et le JSON les plus proches de la racine.
    const depth = (input: InputFile) => input.path.split('/').length;
    const byDepth = (matches: InputFile[]) => matches.sort((a, b) => depth(a) - depth(b));
    const modelFiles = byDepth(inputs.filter((input) => isModelFile(input.file.name) || isUsdFile(input.file.name)));
    const modelFile = modelFiles[0] as InputFile | undefined;
    const jsonFiles = byDepth(inputs.filter((input) => isJsonFile(input.file.name)));
    // Un IFC ou un fichier Revit n'est lu que si aucun modèle 3D (glb, gltf, usd) n'est fourni ; à profondeur égale, l'IFC passe d'abord.
    const sourceFile = byDepth([
      ...inputs.filter((input) => isIfcFile(input.file.name)),
      ...inputs.filter((input) => isRevitFile(input.file.name)),
    ])[0] as InputFile | undefined;
    if (!modelFile && !sourceFile && jsonFiles.length === 0) {
      this.toast('Déposez un fichier .ifc, Revit (.rvt, .rfa, gabarits .rte et .rft), .glb ou .gltf, avec éventuellement un .json de métadonnées.', true);
      return;
    }
    if ((modelFile || sourceFile) && !this.confirmReplace()) return;
    let others = plan.models.slice(1);
    if (others.length > 0 && !window.confirm(`${plan.models.length} maquettes déposées : les ouvrir ensemble, dans la même scène ? « Annuler » n’ouvre que « ${plan.models[0].main.file.name} ».`)) {
      plan.skipped.push(...others.map((other) => `« ${other.main.file.name} » non ouvert.`));
      others = [];
    }
    // Un JSON seul (métadonnées ou planning) pendant la lecture d'un fichier Revit ne l'interrompt pas : pas de nouveau
    // chargement (il ferait abandonner la lecture, voir `beginLoad`) ; ses métadonnées rejoignent celles de la lecture.
    const reading = !modelFile && !sourceFile ? this.revitReading : null;
    const ticket = reading ? this.loadTicket : this.beginLoad('Lecture des fichiers…');
    try {
      const metadataFiles: { name: string; text: string }[] = [];
      const schedules: { name: string; schedule: Schedule }[] = [];
      let planningError = '';
      // Tout ce que ce chargement a à dire : montré d'un coup à la fin, le plus grave d'abord.
      const notices: Notice[] = plan.skipped.map((text) => ({ text, error: false }));
      // A planning JSON must never be interpreted as an object's metadata, even in a folder.
      for (const input of jsonFiles) {
        const text = await input.file.text();
        if (ticket !== this.loadTicket) return;
        let raw: unknown;
        try { raw = JSON.parse(text); } catch { metadataFiles.push({ name: input.file.name, text }); continue; }
        if (isScheduleDocument(raw)) {
          try { schedules.push({ name: input.file.name, schedule: parseSchedule(raw) }); }
          catch (error) { planningError ||= error instanceof Error ? error.message : String(error); }
        } else metadataFiles.push({ name: input.file.name, text });
      }
      // Un dossier peut contenir des .json sans rapport : on lit tous ceux qui ont la forme d'un
      // fichier de métadonnées, et on retiendra celui qui correspond le mieux au modèle.
      // Un JSON illisible n'empêche pas d'afficher le modèle.
      const readCandidates = () => {
        const candidates: Metadata[] = [];
        let metadataError = '';
        for (const candidate of metadataFiles) {
          try {
            candidates.push(this.readMetadata(candidate.text, candidate.name));
          } catch (error) {
            metadataError ||= `« ${candidate.name} » : ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        return { candidates, metadataError };
      };
      if (!modelFile && sourceFile && isRevitFile(sourceFile.file.name)) {
        const { candidates, metadataError } = readCandidates();
        await this.loadRevit(ticket, sourceFile.file, candidates, metadataError);
      } else if (!modelFile && sourceFile) {
        const { candidates, metadataError } = readCandidates();
        await this.loadIfc(ticket, sourceFile.file, candidates);
        if (metadataError) notices.push({ text: `JSON non pris en compte. ${metadataError}`, error: true });
        const hiddenSentence = ticket === this.loadTicket ? this.openingHiddenSentence(false) : '';
        if (hiddenSentence) notices.push({ text: hiddenSentence, error: false });
      } else if (modelFile) {
        const { candidates, metadataError } = readCandidates();
        // Au-delà de cette taille, le navigateur ne peut plus lire le fichier d'un seul bloc.
        const heavy = inputs.find((input) => input.file.size > MAX_MODEL_BYTES);
        if (heavy) {
          throw new Error(
            `« ${heavy.file.name} » (${integer.format(Math.round(heavy.file.size / 1e6))} Mo) est trop volumineux pour être ouvert dans le navigateur (limite : ${integer.format(MAX_MODEL_BYTES / 1e6)} Mo). Essayez un fichier plus léger, par exemple un modèle découpé par bâtiment ou par lot.`,
          );
        }
        const siblings = inputs.filter((input) => input !== modelFile);
        let loaded: { source: GLTF | ModelSource; missingTextures: string[]; warnings: string[] };
        if (isUsdFile(modelFile.file.name)) {
          const usd = await loadUsdFile(modelFile.file).catch((error: unknown) => {
            if (isOutOfMemory(error)) throw new Error(tooHeavyMessage(modelFile.file.name));
            throw new Error(`Impossible de lire « ${modelFile.file.name} » : ${error instanceof Error ? error.message : String(error)}`);
          });
          // Les métadonnées embarquées dans l'USD servent si aucun JSON ne correspond mieux.
          if (usd.metadata) {
            usd.metadata.source = `${modelFile.file.name} (embarquées)`;
            candidates.push(usd.metadata);
          }
          loaded = { source: usd.source, missingTextures: [], warnings: usd.warnings };
        } else {
          const { gltf, missingTextures, warnings } = await loadModelFiles(modelFile, siblings).catch((error: unknown) => {
            if (error instanceof ModelFileError) throw error;
            const detail = error instanceof Error ? error.message : String(error);
            if (isOutOfMemory(error)) throw new Error(tooHeavyMessage(modelFile.file.name));
            throw new Error(`Impossible de lire « ${modelFile.file.name} » : ce n’est pas un fichier glTF valide (${detail}).`);
          });
          loaded = { source: gltf, missingTextures, warnings };
        }
        const { missingTextures, warnings } = loaded;
        // Un JSON déposé seul avant le modèle reste en attente et s'applique au premier modèle chargé.
        if (candidates.length === 0 && !this.model && this.metadata) candidates.push(this.metadata);
        const installed = await this.installModel(ticket, loaded.source, null, candidates, modelFile.file.name, 'parser' in loaded.source ? producerOf('glb', generatorOf(loaded.source.parser.json)) : producerOf('usd'));
        if (!installed) return;
        this.sourceFiles.set(modelFile.file.name, modelFile.file);
        if (extensionOf(modelFile.file.name) === 'glb') this.originalGlb = modelFile.file;
        if (extensionOf(modelFile.file.name) === 'usdz') {
          this.setQuickLook(modelFile.file.slice(0, modelFile.file.size, 'model/vnd.usdz+zip'));
        }
        const metadata = this.metadata;
        if (!metadata && metadataError) notices.push({ text: `Modèle chargé sans métadonnées. ${metadataError}`, error: true });
        if (missingTextures.length > 0) {
          notices.push({ text: `Modèle affiché sans ${missingTextures.length > 1 ? 'ses textures' : 'sa texture'} (« ${missingTextures.join(' », « ')} ») : déposez le dossier complet pour ${missingTextures.length > 1 ? 'les' : 'la'} charger.`, error: true });
        }
        if (warnings.length > 0) notices.push({ text: warnings.join(' '), error: true });
        const hiddenSentence = this.openingHiddenSentence(false);
        if (hiddenSentence) notices.push({ text: hiddenSentence, error: false });
      } else if (metadataFiles.length && reading && this.revitReading === reading) {
        // La lecture a son propre JSON (celui du fichier) : ceux-ci sont départagés avec lui à la fin, par leurs identifiants.
        const { candidates, metadataError } = readCandidates();
        if (candidates.length === 0) {
          notices.push({ text: metadataError, error: true });
        } else {
          reading.candidates.push(...candidates);
          const names = candidates.map((candidate) => `« ${candidate.source ?? 'JSON'} »`).join(', ');
          notices.push({ text: `Métadonnées reçues (${names}) : elles seront appliquées quand la lecture du fichier Revit sera terminée.${metadataError ? ` ${metadataError}` : ''}`, error: metadataError !== '' });
        }
      } else if (metadataFiles.length) {
        const metadata = this.readMetadata(metadataFiles[0].text, metadataFiles[0].name);
        if (ticket !== this.loadTicket) return;
        if (!this.model) {
          this.metadata = metadata;
          notices.push({ text: 'Métadonnées chargées. Déposez maintenant le fichier .glb ou .gltf.', error: false });
        } else {
          const model = this.model;
          // Ses découpages d'abord, par le chemin de l'ouverture : ses modifications de pièces trouvent ensuite leurs pièces.
          const definitions = splitsOf(null, [metadata]);
          const splitNotes = splitRefusalsOf(null, [metadata]);
          if (definitions.length > 0 && (!this.splits || this.mapOpen)) splitNotes.push('Découpages non repris : fermez la carte, puis déposez de nouveau ce JSON.');
          else if (definitions.length > 0) {
            try {
              splitNotes.push(...await loadSplits(this.splits!, definitions, this.metadata, this.levels, (progress) => this.busy(`Découpage des éléments… ${Math.round(progress * 100)} %`), {
                source: (i) => ({ props: this.store.propsOf(i), label: this.elementLabel(i) }),
                onChange: (change) => this.changeParts(change),
              }));
            } catch (error) {
              splitNotes.push(`Découpages non repris : ${error instanceof Error ? error.message : String(error)}`);
            }
            if (ticket !== this.loadTicket || this.model !== model) return;
          }
          for (const text of splitNotes) notices.push({ text, error: true });
          // Ses zones (par nom) et ses conflits (ils remplacent ceux de la session, comme à l'ouverture).
          if (metadata.zones?.length) {
            this.setZones(zonesOf({ zones: this.zones }, [metadata]));
            notices.push({ text: `${plural(metadata.zones.length, 'zone')} reprise${s(metadata.zones.length)}.`, error: false });
          }
          if (metadata.clashTests || metadata.clashes) {
            this.setClashes({ tests: metadata.clashTests ?? [], records: metadata.clashes ?? [] });
            notices.push({ text: `Conflits repris : ${plural(metadata.clashes?.length ?? 0, 'conflit')}.`, error: false });
          }
          // Ce qui ne se reprend qu'à l'ouverture du modèle est nommé.
          const ignored = [metadata.georeference && 'géoréférence', metadata.phases && 'phases', metadata.levels?.length && 'niveaux', metadata.views?.some((view) => view.origin !== 'user') && 'vues du fichier'].filter((item): item is string => typeof item === 'string');
          if (ignored.length > 0) notices.push({ text: `Non repris sur un modèle ouvert (rouvrez-le avec ce JSON) : ${ignored.join(', ')}.`, error: false });
          // Ses vues de l'utilisateur rejoignent « Mes vues » (une vue de même identifiant est remplacée).
          const views = userViewsOf(null, [metadata]);
          const ids = new Set(views.map((view) => view.id));
          if (views.length > 0) {
            this.setUserViews([...this.userViews.filter((view) => view.id === undefined || !ids.has(view.id)), ...views]);
            notices.push({ text: `${plural(views.length, 'vue')} ajoutée${s(views.length)} à « Mes vues ».`, error: false });
          }
          // Ses observations rejoignent celles de la session (par GUID) ; leurs photos viennent du .bcf.
          if (metadata.observations) {
            const { book, added, updated } = mergeBooks(this.observations, metadata.observations);
            this.setObservations(book);
            notices.push({ text: `Observations : ${plural(added, 'ajoutée', 'ajoutées')}, ${plural(updated, 'mise à jour', 'mises à jour')}.`, error: false });
          }
          if (countMatches(metadata, this.model.keys) === 0) {
            // Un JSON qui ne correspond à aucun élément ne remplace pas les métadonnées en place.
            if (views.length === 0 && !metadata.observations && !definitions.length && !metadata.zones?.length && !metadata.clashTests && !metadata.clashes) notices.push({ text: NO_MATCH, error: true });
          } else {
            this.propertyEdits?.import(metadata, this.model.keys);
            const orphans = metadata.propertiesMode === 'replace' ? '' : orphanNotice(metadata, this.model.keys);
            if (orphans) notices.push({ text: orphans, error: true });
            this.emit('selection');
          }
        }
      }
      if (ticket !== this.loadTicket) return;
      // Les autres maquettes déposées s'ajoutent une à une à celle qui vient de s'ouvrir ; chacune dit ce qu'elle a donné.
      for (const other of others) {
        if (ticket !== this.loadTicket || !this.model) break;
        await addModelFiles(this, other.inputs, 'model', { report: (text, error) => notices.push({ text, error }) });
      }
      if (ticket !== this.loadTicket) return;
      if (schedules.length) {
        this.planning.loadSchedule(schedules[0].schedule, schedules[0].name);
        if (schedules.length > 1) notices.push({ text: `${schedules.length} plannings fournis : seul « ${schedules[0].name} » est chargé.`, error: false });
      }
      if (planningError) notices.push({ text: `Planning non chargé : ${planningError}`, error: true });
      const notice = combineNotices(notices);
      // Une simple information ne remplace pas une erreur déjà affichée (par exemple celle de l'association des métadonnées).
      if (notice && (notice.error || !this.errorShown())) this.toast(notice.text, notice.error);
    } catch (error) {
      const unopened = others.length > 0 ? ` Non ouvert${others.length > 1 ? 's' : ''} : ${others.map((other) => `« ${other.main.file.name} »`).join(', ')}.` : '';
      if (ticket === this.loadTicket) this.toast(`${error instanceof Error ? error.message : String(error)}${unopened}`, true);
    } finally {
      if (!reading) this.endLoad(ticket);
    }
  }

  /**
   * Convertit un IFC dans le navigateur (même script que pipeline/ifc_to_glb.py), puis charge le
   * GLB et les métadonnées obtenus comme s'ils avaient été déposés. `dropped` : les JSON déposés avec l'IFC.
   */
  private async loadIfc(ticket: number, file: File, dropped: Metadata[]): Promise<void> {
    const base = withoutExtension(file.name);
    const result = await convertIfc(file, (message) => {
      if (ticket === this.loadTicket) this.busy(message);
    }).catch((error: unknown) => {
      if (error instanceof IfcTooLargeError) throw error;
      // Une erreur Python arrive avec toute sa trace : seule la dernière ligne parle à l'utilisateur.
      const lines = (error instanceof Error ? error.message : String(error)).trim().split('\n');
      const detail = lines[lines.length - 1];
      if (/parse|header|schema|ISO-10303|token|syntax/i.test(detail)) {
        throw new Error(`« ${file.name} » n’est pas un fichier IFC lisible : il est peut-être incomplet, ou dans une version d’IFC non prise en charge (${detail}).`);
      }
      throw new Error(`Impossible de convertir « ${file.name} » : ${detail}`);
    });
    if (ticket !== this.loadTicket) return;
    if (!result.report.elements) throw new Error(`« ${file.name} » ne contient aucun élément avec une géométrie.`);

    const metadata = this.readMetadata(result.metadata, `${base}.json`);
    let source: GLTF | ModelSource;
    let produced: { model: Blob; extension: string };
    if (this.format === 'usd') {
      // Le paquet USDZ est écrit par le convertisseur, puis relu par le viewer : ce qui est
      // affiché est exactement le fichier que l'on télécharge.
      const usdz = await packageUsd(result.glb, result.metadata, (message) => {
        if (ticket === this.loadTicket) this.busy(message);
      });
      if (ticket !== this.loadTicket) return;
      source = (await loadUsdData(usdz)).source;
      produced = { model: new Blob([usdz], { type: 'model/vnd.usdz+zip' }), extension: 'usdz' };
    } else {
      const glb = new File([result.glb], `${base}.glb`, { type: 'model/gltf-binary' });
      source = (await loadModelFiles({ file: glb, path: glb.name }, [])).gltf;
      produced = { model: glb, extension: 'glb' };
    }
    if (!(await this.installModel(ticket, source, metadata, dropped, `${base}.${produced.extension}`, producerOf('ifc', generatorOf(parseGlb(result.glb).json))))) return;

    this.sourceFiles.set(file.name, file);
    this.originalGlb = result.glb;
    this.conversion = { name: base, source: file.name };
    this.modelDownload.textContent = `${produced.extension === 'usdz' ? 'USD' : 'GLB'} ↓`;
    const { elements, seconds, workers, linework, without_geometry: failedCount, failed, timings } = result.report;
    rememberIfcUse(stored);
    const lines = [
      `${plural(elements, 'élément')} ${elements < 2 ? 'converti' : 'convertis'} en ${seconds.toLocaleString('fr-FR')} s${workers > 1 ? ` avec ${workers} tâches parallèles` : ''}, ${elements < 2 ? 'relié à ses propriétés par son' : 'reliés à leurs propriétés par leur'} identifiant IFC.`,
    ];
    if (linework > 0) {
      lines.push(`${integer.format(linework)} ${linework > 1 ? 'objets sans volume (axes de trame, annotations) ont été laissés' : 'objet sans volume (axe de trame, annotation) a été laissé'} de côté : rien ne manque au bâtiment.`);
    }
    if (failedCount > 0) {
      // Les vrais échecs sont nommés, pour que l'on sache ce qui manque à l'écran.
      const shown = failed.slice(0, 5).map((item) => `${item.class} « ${item.name || item.id} »`).join(', ');
      const more = failedCount > 5 ? ` et ${integer.format(failedCount - 5)} autres` : '';
      lines.push(`Attention : ${integer.format(failedCount)} ${failedCount > 1 ? 'éléments n’ont pas pu être convertis et manquent' : 'élément n’a pas pu être converti et manque'} à l’affichage (${shown}${more}).`);
    }
    lines.push(describeTimings(timings));
    this.conversionTitle.textContent = 'IFC converti';
    this.conversionText.textContent = lines.join(' ');
    this.conversionText.classList.toggle('warning', failedCount > 0);
    this.conversionEl.hidden = false;
    this.syncDownloads();
    if (produced.extension === 'usdz') this.setQuickLook(produced.model);
  }

  /**
   * Lit un fichier Revit (.rvt, .rfa, .rte, .rft) dans le navigateur (lecteur WebAssembly du dossier revit/, dans un worker), et
   * affiche le modèle à mesure que la géométrie arrive : chaque morceau de la sortie du lecteur est cuit en lots dès
   * sa réception (`ModelBuilder`), sans GLB entre les deux, et la vue grandit ; la caméra se cadre sur le premier
   * morceau, puis sur le modèle entier à la fin. L'interface (arbre, fiches, métadonnées : le JSON du contrat n'est
   * complet qu'à la fin) n'est reliée au modèle qu'une fois la lecture terminée. Le fichier n'est envoyé à aucun serveur.
   * `candidates` : JSON déposés avec le fichier, ou pendant sa lecture, départagés avec les métadonnées du fichier lui-même ;
   * `metadataError` : ce qui a empêché de lire l'un d'eux (le fichier Revit s'affiche quand même, avec ses propres propriétés).
   */
  private async loadRevit(ticket: number, file: File, candidates: Metadata[], metadataError = ''): Promise<void> {
    const { base, extension } = splitRevitName(file.name);
    const reading = (this.revitReading = { controller: new AbortController(), candidates: [...candidates] });
    // Le modèle en construction, montré dans la vue dès son premier morceau ; jeté si la lecture échoue ou recommence.
    const loading: { builder: ModelBuilder | null } = { builder: null };
    let status = '';
    const discard = () => {
      const { builder } = loading;
      if (!builder) return;
      loading.builder = null;
      if (this.viewer.model === builder.model) this.viewer.setModel(null);
      builder.model.dispose();
      this.emptyEl.hidden = this.viewer.model !== null;
    };
    let result: RevitRead;
    try {
      result = await readRevit(file, (message) => {
        status = message;
        if (ticket === this.loadTicket) this.busy(message);
      }, reading.controller.signal, (raw, first) => {
        if (ticket !== this.loadTicket) return;
        // La relecture en mode prudent repart du début : ce qui en était affiché est à refaire.
        if (first) discard();
        let { builder } = loading;
        if (!builder) {
          builder = loading.builder = new ModelBuilder(this.viewer.selectColor);
          builder.append(raw);
          this.showLoadingModel(builder.model);
        } else {
          builder.append(raw);
          this.viewer.modelGrown();
        }
        const shown = builder.model.count;
        this.busy(`${status} ${plural(shown, 'élément')} ${shown < 2 ? 'affiché' : 'affichés'}.`);
      });
      if (ticket !== this.loadTicket) {
        discard();
        return;
      }
      const { report } = result;
      if (!report.elements || !report.triangles) {
        throw new Error([`« ${file.name} » ne contient aucun élément avec une géométrie à afficher.`, ...report.warnings].join(' '));
      }
      const metadata = this.readMetadata(result.metadata, `${base}.json`);
      // Le lecteur range ses éléments par leur catégorie Revit à l'ouverture (section `grouping`, voir docs/contrat-metadonnees.md).
      metadata.grouping ??= [...REVIT_GROUPING];
      // Le modèle construit pendant la lecture est installé tel quel, avec les libellés des fiches à la place des noms
      // provisoires de ses morceaux ; sans morceau (le lecteur a tout rendu d'un bloc), le modèle brut va tel quel à
      // buildModel. Les téléchargements réécrivent le modèle affiché (writeGlb). Un modèle seul, c'est que la lecture
      // qui a rendu le résultat (la relecture prudente, après une panique) n'a remis aucun morceau : ce qui est construit
      // vient de la lecture interrompue, et n'est pas le modèle.
      if (!Array.isArray(result.raw)) discard();
      const built = loading.builder?.model;
      if (built && result.names && result.names.length === built.names.length) {
        for (let i = 0; i < result.names.length; i++) built.names[i] = result.names[i] || built.keys[i];
      }
      const source = built ?? result.raw;
      // Le JSON du fichier, et ceux déposés avec lui ou pendant la lecture : `installModel` lit cette liste au moment
      // d'installer, donc un JSON qui arrive encore pendant qu'il prépare le modèle compte aussi.
      if (!(await this.installModel(ticket, source, metadata, reading.candidates, `${base}.${extension}`, producerOf('revit')))) {
        discard();
        return;
      }
    } catch (error) {
      discard();
      // Construire les morceaux peut épuiser la mémoire du fil principal (RangeError) : message pour l'utilisateur, comme à l'installation.
      if (isOutOfMemory(error)) throw new Error(tooHeavyMessage(file.name));
      throw error;
    } finally {
      if (this.revitReading === reading) this.revitReading = null;
    }
    this.sourceFiles.set(this.sourceName, file);
    const { report } = result;
    const { text, warning } = describeRevitReport(report);
    this.conversionTitle.textContent = 'Fichier Revit lu';
    // Ce que l'ouverture a masqué est dit à la suite du compte rendu ; la phrase n'est pas un avertissement.
    this.conversionText.textContent = [text, this.openingHiddenSentence(true)].filter(Boolean).join(' ');
    this.conversionText.classList.toggle('warning', warning);
    this.conversionEl.hidden = false;
    this.syncDownloads();
    // Comme pour un glTF : un JSON illisible n'empêche pas le modèle, mais l'utilisateur doit le savoir.
    if (metadataError) this.toast(`JSON non pris en compte, seules les propriétés du fichier Revit sont affichées. ${metadataError}`, true);
  }

  /** Les métadonnées courantes (fichier JSON, `extras` du modèle et modifications réunis), au format du contrat. */
  exportMetadata(): string {
    const model = this.model;
    if (!model) return '';
    const out = this.store.export(model.keys) as Record<string, unknown>;
    if (this.georeference) out.georeference = georeferenceToJson(this.georeference);
    // Phases et vues enregistrées : le fichier d'origine les donne, le JSON exporté les garde.
    if (this.metadata?.phases) out.phases = phasesToJson(this.metadata.phases);
    const views = [...this.savedViews, ...this.userViews];
    if (views.length > 0) out.views = viewsToJson(views);
    if (this.levels.length > 0) out.levels = levelsToJson(this.levels);
    if (this.metadata?.grouping) out.grouping = [...this.metadata.grouping];
    if (this.splits?.definitions.length) out.splits = splitsToJson(this.splits.definitions);
    if (this.zones.length > 0) out.zones = zonesToJson(this.zones);
    Object.assign(out, clashesToJson(this.clashes.tests, this.clashes.records));
    const observations = observationsToJson(this.observations);
    if (observations) out.observations = observations;
    return JSON.stringify(out);
  }

  setGeoreference(georeference: Georeference | null): void {
    this.georeference = georeference;
    this.emit('georeference');
  }

  private modificationsText(): string {
    const sections = { splits: splitsToJson(this.splits?.definitions ?? []), zones: zonesToJson(this.zones), ...clashesToJson(this.clashes.tests, this.clashes.records), observations: observationsToJson(this.observations) };
    return JSON.stringify(modificationsFile(this.propertyEdits!, this.model!.keys, this.sourceName, this.userViews, sections));
  }

  /**
   * Ce qu'il faut garder à côté de la maquette `name` pour la retrouver telle quelle : ses modifications, ou toutes ses métadonnées
   * quand elles viennent d'un JSON ouvert avec elle. Sans les observations, qui ont leur propre place (le suivi de chantier).
   * `null` : le fichier suffit.
   */
  changesBeside(name: string): string | null {
    const { model } = this;
    if (!model || !this.propertyEdits) return null;
    let document = JSON.parse(this.metadataBeside ? this.exportMetadata() : this.modificationsText()) as Record<string, unknown>;
    let first = true;
    if (model.sources.length > 1) {
      const own = documentsBySource(document, model).find(({ source }) => source.name === name);
      if (!own) return null;
      document = own.document;
      first = model.sources[0].name === name;
    }
    delete document.observations;
    const { version: _version, source: _source, elements, propertiesMode: _mode, readOnly: _locks, ...sections } = document;
    const empty = Object.keys(elements ?? {}).length === 0 && Object.keys(sections).length === 0;
    return empty && !(first && this.metadataBeside) ? null : JSON.stringify(document);
  }

  /** Ce qu'on vient d'enregistrer ailleurs n'est plus à enregistrer : la page peut se fermer sans avertir. */
  markSaved(): void {
    this.propertyEdits?.markSaved();
    this.sessionUnsaved = false;
    this.emit('history');
  }

  /**
   * Télécharge le fichier 3D issu de la conversion, ou les métadonnées. Le JSON reflète toujours
   * les modifications faites dans le viewer ; un paquet USD est reconstruit pour les contenir.
   */
  private async download(kind: 'model' | 'json' | 'changes' | 'quicklook'): Promise<void> {
    const model = this.model;
    if (!model) return;
    const revision = this.quickLookRevision;
    const conversion = this.conversion;
    const name = conversion?.name ?? this.fileName.replace(/\.[^.]+$/, '');
    let blob: Blob;
    let extension: string;
    if (kind === 'json' || kind === 'changes') {
      if (kind === 'changes' && !this.propertyEdits) return;
      const text = kind === 'json' ? this.exportMetadata() : this.modificationsText();
      extension = kind === 'json' ? 'json' : 'modifications.json';
      if (model.sources.length > 1) {
        // Plusieurs maquettes : un fichier par maquette, avec ses propres clés (voir data/federation.ts).
        for (const { source, document } of documentsBySource(JSON.parse(text) as Record<string, unknown>, model)) download(new Blob([JSON.stringify(document)], { type: 'application/json' }), `${withoutExtension(source.name)}.${extension}`);
        this.toast(`${model.sources.length} fichiers téléchargés, un par maquette.`);
        this.propertyEdits?.markSaved();
        this.sessionUnsaved = false;
        this.emit('history');
        return;
      }
      blob = new Blob([text], { type: 'application/json' });
      this.sessionUnsaved = false;
    } else {
      this.busy('Écriture des métadonnées du modèle…');
      try {
        await nextFrame();
        if (model !== this.model) return;
        const properties = new Map(model.keys.map((id, i) => [id, unflattenProperties(this.store.propsOf(i) ?? {})]));
        const labels = new Map(model.keys.flatMap((id, i) => { const label = this.store.labelOf(i); return label ? [[id, label] as const] : []; }));
        const metadata = this.exportMetadata();
        // Avec plusieurs maquettes, le fichier exporté est leur réunion : écrit depuis le modèle affiché.
        const source = model.sources.length > 1 ? null : this.originalGlb instanceof Blob ? await this.originalGlb.arrayBuffer() : this.originalGlb;
        // Avec des pièces, le fichier exporté est le modèle affiché : les pièces à la place de leurs originaux.
        const parts = this.splits?.hasParts === true;
        // Écrit depuis le modèle d'un fichier Revit, le GLB le dit (`generator`) : la comparaison sait qu'il vient du même lecteur.
        const generator = model.sources.length === 0 && this.sourceOrigin?.engine === REVIT_ENGINE ? REVIT_ENGINE : undefined;
        const glb = updateGlbMetadata(source && !parts ? source : writeGlb(model, generator, { skip: (i) => model.state.isReplaced(i) }), properties, this.store.readOnly, {
          nodeKeys: source && !parts && this.originalNodeKeys.size ? this.originalNodeKeys : undefined, labels,
        });
        if (parts) this.toast('Le fichier exporté contient les pièces à la place des éléments découpés.');
        if (model.sources.length > 1) this.toast(`Le fichier exporté réunit les ${model.sources.length} maquettes ; les JSON, eux, sont écrits un par maquette.`);
        if (this.format === 'usd' || kind === 'quicklook') {
          const usdz = await packageUsd(glb, metadata, (message) => this.busy(message));
          blob = new Blob([usdz], { type: 'model/vnd.usdz+zip' }); extension = 'usdz';
        } else {
          blob = new Blob([glb], { type: 'model/gltf-binary' }); extension = 'glb';
        }
      } catch (error) {
        this.toast(isOutOfMemory(error) ? 'Pas assez de mémoire pour exporter ce modèle.' : `Export impossible : ${error instanceof Error ? error.message : String(error)}`, true);
        return;
      } finally { this.busy(null); }
    }
    // setQuickLook advances its revision; remember whether this export was current first.
    const currentExport = model === this.model && revision === this.quickLookRevision;
    // Une conversion en cours ne doit pas créer un lien vers une ancienne version du modèle.
    if (currentExport && extension === 'usdz') {
      this.setQuickLook(blob);
    }
    if (kind === 'quicklook') {
      if (model === this.model && this.quickLookUrl) {
        if (this.applePreview.mode === 'model') this.applePreview.show(this.quickLookUrl, this.fileName);
        else {
          // Quick Look mobile demande une vraie activation utilisateur après la conversion asynchrone.
          this.toast('Le modèle est prêt. Cliquez de nouveau sur « Voir sur Apple » pour l’ouvrir.');
        }
      }
      return;
    }
    download(blob, `${name}.${extension}`);
    if (currentExport) { this.propertyEdits?.markSaved(); this.emit('history'); }
  }

  /** Le lien reste valide pendant toute la consultation native, jusqu'au prochain changement. */
  private setQuickLook(blob: Blob | null): void {
    this.applePreview.close();
    this.quickLookRevision++;
    if (this.quickLookUrl) URL.revokeObjectURL(this.quickLookUrl);
    this.quickLookUrl = blob ? URL.createObjectURL(blob) : null;
    this.quickLookLink.href = this.applePreview.mode === 'quick-look' ? (this.quickLookUrl ?? '#') : '#';
  }

  private async prepareQuickLook(): Promise<void> {
    this.quickLookPreparing = true;
    this.quickLookLink.setAttribute('aria-busy', 'true');
    try {
      await this.download('quicklook');
    } finally {
      this.quickLookPreparing = false;
      this.quickLookLink.removeAttribute('aria-busy');
    }
  }

  /** Le fichier 3D se télécharge dès qu'un modèle est affiché ; le JSON dès qu'il y a des métadonnées. */
  private syncDownloads(): void {
    const hasMetadata = this.store.matched > 0;
    this.modelDownload.hidden = this.model === null;
    this.modelDownload.textContent = `Maquette 3D (${this.format === 'usd' ? 'USD' : 'GLB'})`;
    this.modelDownload.title = 'Télécharger le modèle avec ses métadonnées actuelles';
    this.jsonDownload.hidden = !hasMetadata;
    const modified = this.propertyEdits?.modifiedCount ?? 0;
    this.changesDownload.textContent = modified > 0 ? `Enregistrer mes modifications (${integer.format(modified)})` : 'Enregistrer mes modifications';
    // Les vues de l'utilisateur sont aussi des modifications : elles s'enregistrent même sans propriété changée.
    this.changesDownload.disabled = modified === 0 && this.userViews.length === 0 && !this.splits?.definitions.length && this.zones.length === 0 && this.clashes.records.length === 0 && this.observations.topics.length === 0;
    this.downloads.hidden = this.model === null;
  }

  editProperty(indices: readonly number[], path: string, value: PropValue): boolean {
    return this.propertyEdits?.set(indices, path, value) ?? false;
  }
  deleteProperty(indices: readonly number[], path: string): boolean { return this.propertyEdits?.delete(indices, path) ?? false; }
  /** Several values in one undoable step (the assistant's writes). */
  editProperties(updates: readonly (readonly [number, string, PropValue])[]): boolean { return this.propertyEdits?.setMany(updates) ?? false; }
  /**
   * Opens the 4D planning from two date properties; returns its task count. `written`: the dates were just written as
   * the last undo step, and undoing that step (toolbar, ⌘Z or the assistant) puts the panel back as it was before.
   */
  openPlanning(startProperty: string, endProperty: string, written = false): number {
    const mapping = { startProperty, endProperty };
    const restore = this.planning.snapshot(mapping);
    const tasks = this.planning.fromMetadata(mapping);
    const step = written ? this.propertyEdits?.lastChange : null;
    if (step) this.planningBefore.set(step, restore);
    return tasks;
  }
  /** Back to the file's value of `path` for these elements (one undoable step). */
  revertProperty(indices: readonly number[], path: string): boolean { return this.propertyEdits?.revert(indices, path) ?? false; }
  undoProperties(): void {
    const step = this.propertyEdits?.lastChange;
    this.propertyEdits?.undo();
    if (step) this.planningBefore.get(step)?.();
    this.emit('selection');
  }
  redoProperties(): void { this.propertyEdits?.redo(); this.emit('selection'); }
  revertEdits(): void { this.propertyEdits?.revertAll(); this.emit('selection'); }
  private afterPropertyEdit(path: string): void {
    this.storeyOrders.clear();
    this.edits = this.propertyEdits?.modifiedCount ?? 0; this.lastEdit = { path };
    this.setQuickLook(null); this.syncDownloads(); this.updateStats();
    // Une phase de création modifiée change l'état de l'élément dans la phase choisie.
    if (this.phaseSelection) { this.applyPhase(this.phaseSelection); this.syncLayerVisibility(); this.emit('phase'); }
    this.refreshAppearance(); this.emit('metadata'); this.emit('history');
  }
  private confirmReplace(): boolean {
    return (!(this.propertyEdits?.changed || this.sessionUnsaved) || window.confirm('Des modifications (propriétés, vues, zones, découpages, conflits, observations) ne sont pas enregistrées. « Enregistrer mes modifications » les enregistre dans un JSON : rouvert avec le fichier, il les rétablit. Remplacer le modèle ?'))
      && (!this.observationsUnsaved || window.confirm('Des observations n’ont pas été exportées en .bcf : leurs photos ne sont que dans cette page. Remplacer le modèle ?'));
  }

  async loadSample(name: string): Promise<void> {
    const raw = RAW_SAMPLES.get(name);
    if (raw) {
      // Les exemples IFC et Revit passent par le vrai convertisseur ou lecteur, comme un fichier déposé.
      let blob: Blob;
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}samples/${raw}`);
        if (!response.ok) throw new Error(`erreur ${response.status}`);
        blob = await response.blob();
      } catch (error) {
        this.toast(`Impossible de charger l’exemple : ${error instanceof Error ? error.message : String(error)}.`, true);
        return;
      }
      await this.loadFiles([{ file: new File([blob], raw), path: raw }]);
      return;
    }
    if (!this.confirmReplace()) return;
    const ticket = this.beginLoad('Chargement de l’exemple…');
    try {
      const base = `${import.meta.env.BASE_URL}samples/${name}`;
      const [gltf, text, glb] = await Promise.all([loadModelUrl(`${base}.glb`), fetch(`${base}.json`).then((r) => r.text()), fetch(`${base}.glb`).then((r) => r.blob())]);
      if (await this.installModel(ticket, gltf, null, [this.readMetadata(text, `${name}.json`)], `${name}.glb`, producerOf('glb', generatorOf(gltf.parser.json)))) {
        this.originalGlb = glb;
        this.announceOpeningHidden();
      }
    } catch (error) {
      if (ticket === this.loadTicket) this.toast(error instanceof Error ? error.message : String(error), true);
    } finally {
      this.endLoad(ticket);
    }
  }

  /**
   * Chaque chargement reçoit un numéro. Si l'utilisateur en lance un autre avant la fin, le plus
   * ancien est abandonné : son résultat ne remplace pas le modèle le plus récent.
   */
  private beginLoad(message: string): number {
    this.revitReading?.controller.abort();
    this.busy(message);
    this.toastEl.hidden = true; // un message d'erreur précédent ne doit pas survivre à un nouvel essai
    return ++this.loadTicket;
  }

  private endLoad(ticket: number): void {
    if (ticket === this.loadTicket) this.busy(null);
  }

  /** Ouvre le sélecteur de fichier pour ajouter un JSON de métadonnées au modèle affiché. */
  chooseMetadata(): void {
    this.metadataInput.click();
  }

  readMetadata(text: string, name: string): Metadata {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`« ${name} » n’est pas un fichier JSON valide.`);
    }
    const metadata = parseMetadata(json);
    metadata.source = name;
    return metadata;
  }

  /** Choisit le format des téléchargements et de la conversion d'un IFC ; le choix est retenu d'une visite à l'autre. */
  setFormat(format: ModelFormat): void {
    this.format = format;
    stored.set('viewer-bim.format', format);
    this.syncFormat();
    this.syncDownloads();
  }

  private syncFormat(): void {
    for (const [format, element] of this.formatButtons) element.setAttribute('aria-pressed', String(format === this.format));
  }

  /**
   * Remet l'application dans l'état « aucun modèle » (sélection, isolement, règles, phase, vue, métadonnées…) et rend
   * le modèle qu'elle affichait, à libérer par l'appelant. Les panneaux ne sont pas prévenus : l'appelant le fait
   * une fois le nouvel état en place.
   */
  private detachModel(): Model | null {
    const previous = this.model;
    this.measure.clear();
    this.selection.clear();
    this.isolation = null;
    this.masked.clear();
    this.conversion = null;
    this.conversionEl.hidden = true;
    this.model = null;
    this.originalGlb = null;
    this.originalNodeKeys = new Map();
    this.appearanceRules = [];
    this.groupingPaths = [];
    this.phaseSelection = null;
    this.phaseEvaluation = null;
    this.activeView = null;
    this.userViews = [];
    this.splits = null;
    this.zones = [];
    this.clashes = { tests: [], records: [] };
    this.observations = emptyBook();
    this.observationsUnsaved = false;
    this.sessionUnsaved = false;
    this.transient = null;
    this.revision++;
    this.viewHidden = null;
    this.openingHidden = null;
    this.layerHidden = null;
    this.cameraBeforeViews = null;
    this.keyIndex = null;
    this.metadata = null;
    this.georeference = null;
    this.fileName = '';
    this.sourceOrigin = null;
    this.sourceFiles.clear();
    return previous;
  }

  /**
   * Un modèle en cours de lecture (Revit, par morceaux) prend la place du précédent dans la vue dès son premier
   * morceau. L'interface, elle, attend la fin de la lecture : d'ici là, elle est dans l'état « aucun modèle » (rien
   * à sélectionner ni à filtrer, pas de fiche ; la carte n'a pas de maquette), et la vue seule grandit.
   */
  private showLoadingModel(model: Model): void {
    const previous = this.detachModel();
    this.viewer.setModel(model);
    this.emptyEl.hidden = true;
    if (!previous) return;
    previous.dispose();
    this.store = new PropertyStore(0);
    this.propertyEdits = null;
    this.edits = 0;
    this.setQuickLook(null);
    this.syncDownloads();
    this.updateStats();
    this.emit('model');
    this.emit('selection');
    this.emit('visibility');
  }

  /**
   * Installe un modèle : construit d'une scène ou d'un modèle brut, ou déjà construit (lecture Revit par morceaux).
   * `own` : les métadonnées que le fichier donne lui-même (Revit, IFC converti) ; `dropped` : les JSON déposés avec lui.
   * Renvoie faux si le chargement a été abandonné au profit d'un plus récent.
   */
  private async installModel(ticket: number, gltf: GLTF | ModelSource | RawInput | Model, own: Metadata | null, dropped: readonly Metadata[], name: string, producer: Omit<SourceOrigin, 'metadata'>): Promise<boolean> {
    if (ticket !== this.loadTicket) return false;
    const embeddedReadOnly = 'parser' in gltf ? gltf.parser.json.extras?.readOnly : undefined;
    let model: Model;
    const nodeKeys = new Map<number, string>();
    if (gltf instanceof Model) {
      model = gltf;
    } else {
      this.busy('Optimisation de la géométrie…');
      await nextFrame();
      if (ticket !== this.loadTicket) return false;
      try {
        // Un modèle brut (Revit) n'a ni nœuds glTF ni scène : il va tel quel à buildModel.
        const source: ModelSource | RawInput = 'parser' in gltf ? { ...gltfSource(gltf), onElement: (object, key) => {
          const node = gltf.parser.associations.get(object)?.nodes;
          if (node !== undefined) nodeKeys.set(node, key);
        } } : gltf;
        model = buildModel(source, this.viewer.selectColor);
      } catch (error) {
        // Un modèle très lourd peut épuiser la mémoire pendant la fusion de sa géométrie.
        if (isOutOfMemory(error)) throw new Error(tooHeavyMessage(name));
        throw error;
      }
    }

    // La base (le JSON complet qui correspond le mieux) et les JSON de modifications à appliquer par-dessus.
    const { metadata, overlays } = chooseMetadata(own, dropped, model.keys);
    // Les pièces des découpages enregistrés d'abord : leurs propriétés se lisent ensuite comme celles de tout élément.
    const splits = new SplitSet(model, this.viewer.selectColor);
    const definitions = splitsOf(metadata, overlays);
    const splitNotes = splitRefusalsOf(metadata, overlays);
    if (definitions.length > 0) {
      try {
        splitNotes.push(...await loadSplits(splits, definitions, metadata, metadata?.levels ?? [], (progress) => this.busy(`Découpage des éléments… ${Math.round(progress * 100)} %`)));
      } catch (error) {
        splitNotes.push(`Découpages non appliqués : ${error instanceof Error ? error.message : String(error)}`);
      }
      if (ticket !== this.loadTicket) return false;
    }
    const previous = this.detachModel();
    this.model = model;
    this.splits = splits;
    this.zones = zonesOf(metadata, overlays);
    const withClashes = [metadata, ...overlays].reverse().find((item) => item?.clashTests || item?.clashes);
    this.clashes = { tests: withClashes?.clashTests ?? [], records: withClashes?.clashes ?? [] };
    this.observations = [metadata, ...overlays].reverse().find((item) => item?.observations)?.observations ?? emptyBook();
    this.originalNodeKeys = nodeKeys;
    this.metadata = metadata;
    this.userViews = userViewsOf(metadata, overlays);
    this.georeference = metadata?.georeference ?? null;
    this.fileName = name;
    this.sourceOrigin = { ...producer, metadata: metadataUse(own, metadata, overlays) };
    this.metadataBeside = metadata !== null && metadata !== own;
    // Le modèle lu par morceaux est déjà dans la vue : le remettre cadre la caméra sur le modèle entier.
    this.viewer.setModel(model);
    if (previous && previous !== model) previous.dispose();

    this.emptyEl.hidden = true;
    this.rebuildStore();
    if (Array.isArray(embeddedReadOnly)) this.store.readOnly = [...new Set([...this.store.readOnly, ...embeddedReadOnly.filter((p): p is string => typeof p === 'string')])];
    const orphans = this.propertyEdits ? applyOverlays(this.propertyEdits, overlays, model.keys) : [];
    // À l'ouverture, ce que toutes les vues enregistrées masquent l'est aussi ici (Revit ne le montre dans aucune vue 3D) :
    // la couche des vues s'en charge, l'arbre, le cadrage, les clics et la carte le voient. `'visibility'` est émis plus bas.
    this.openingHidden = hiddenInEveryView(this.savedViews, model.count, this.indexOfKey(), (index, property) => ownValue(this.store.propsOf(index), property));
    if (this.openingHidden) {
      this.viewHidden = this.openingHidden;
      this.refreshLayers();
    }
    this.emit('selection');
    this.emit('visibility');
    this.reportMatching([...orphans, ...splitNotes]);
    return true;
  }

  /** Associe à chaque élément ses propriétés : les `extras` du nœud glTF, complétés par le JSON. */
  private rebuildStore(): void {
    const model = this.model;
    if (!model) return;
    this.setQuickLook(null);
    const store = buildStore(model.keys, model.extras, this.metadata);
    store.orderOf = (path) => this.valueOrder(path);
    this.storeyOrders.clear();
    this.store = store;
    this.propertyEdits = new PropertyEdits(store, (path) => this.afterPropertyEdit(path));
    this.edits = 0;
    this.syncDownloads();
    for (let i = 0; i < model.count; i++) model.state.clearColor(i);
    model.state.commit();
    this.viewer.invalidate();
    this.updateStats();
    this.emit('model');
  }

  /** L'ordre des valeurs de cette propriété dans les listes : les étages du plus bas au plus haut, le reste par ordre naturel. */
  private valueOrder(path: string): (a: string, b: string) => number {
    const { model, store } = this;
    if (!model || !isStoreyPath(path)) return compareValues;
    let order = this.storeyOrders.get(path);
    if (!order) {
      const bottoms = new Map<string, number[]>();
      for (let i = 0; i < model.count; i++) {
        const label = store.displayValue(i, path), bottom = model.boxes[i * 6 + 1];
        let list = bottoms.get(label);
        if (!list) bottoms.set(label, (list = []));
        if (Number.isFinite(bottom)) list.push(bottom);
      }
      // Le pied médian des éléments de l'étage : une gaine qui traverse le bâtiment ne le déplace pas.
      order = storeyOrder(bottoms.keys(), this.levels, (label) => {
        const list = bottoms.get(label)?.sort((a, b) => a - b) ?? [];
        return list.length > 0 ? list[list.length >> 1] + model.offset.y : null;
      }) ?? compareValues;
      this.storeyOrders.set(path, order);
    }
    return order;
  }

  /** Le nombre d'éléments que l'ouverture a masqués (voir `openingHidden`). */
  private openingHiddenCount(): number {
    let count = 0;
    for (const flag of this.openingHidden ?? []) count += flag;
    return count;
  }

  /**
   * La phrase qui dit ce que l'ouverture a masqué (vide s'il n'y a rien) : « Tout afficher » le montre. `revit` : les vues
   * sont celles du fichier Revit lui-même ; sinon, celles de son JSON.
   */
  private openingHiddenSentence(revit: boolean): string {
    const count = this.openingHiddenCount();
    if (count === 0) return '';
    const views = revit ? 'les vues 3D du fichier Revit' : 'les vues enregistrées du fichier';
    return `${plural(count, 'élément')} ${count < 2 ? 'masqué' : 'masqués'} à l’ouverture, comme dans ${views} : « Tout afficher » ${count < 2 ? 'le montre' : 'les montre'}.`;
  }

  /** Dit ce que l'ouverture a masqué dans un message, sans remplacer un message d'erreur déjà affiché (hors Revit : voir `loadRevit`). */
  private announceOpeningHidden(): void {
    const sentence = this.openingHiddenSentence(false);
    if (sentence && !this.errorShown()) this.toast(sentence);
  }

  private errorShown(): boolean {
    return !this.toastEl.hidden && this.toastEl.classList.contains('error');
  }

  /** `orphans` : ce que les JSON de modifications n'ont pas trouvé dans le modèle (voir `orphanNotice`). */
  private reportMatching(orphans: readonly string[]): void {
    const model = this.model;
    const metadata = this.metadata;
    if (!model) return;
    const notices: Notice[] = orphans.map((text) => ({ text, error: true }));
    const matched = metadata ? countMatches(metadata, model.keys) : -1;
    if (matched === 0) notices.push({ text: NO_MATCH, error: true });
    else if (matched > 0 && matched < model.count) notices.push({ text: `Métadonnées associées à ${plural(matched, 'élément')} sur ${integer.format(model.count)}.`, error: false });
    const notice = combineNotices(notices);
    if (notice) this.toast(notice.text, notice.error);
  }

  // -------------------------------------------------------------- interface

  toast(message: string, isError = false): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.toggle('error', isError);
    this.toastEl.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastEl.hidden = true), isError ? 9000 : 5000);
  }

  /** Le message d'attente ; `cancel` y ajoute un bouton « Arrêter ». */
  busy(message: string | null, cancel?: () => void): void {
    this.busyEl.hidden = message === null;
    if (message !== null) this.busyEl.replaceChildren(message, ...(cancel ? [' ', button('Arrêter', cancel)] : []));
  }

  /** Le cartouche, en bas : la maquette ouverte, comme dans le cartouche d'un plan. */
  private updateStats(): void {
    const model = this.model;
    const cell = (label: string, value: string, kind = '') => h('div', { class: `cartouche-cell ${kind}`.trim() }, h('span', { class: 'cartouche-label', text: label }), h('span', { class: 'cartouche-value', text: value }));
    if (!model) {
      this.stats.replaceChildren(cell('Maquette', 'Aucune maquette ouverte', 'wide'));
      return;
    }
    let hidden = 0;
    for (let i = 0; i < model.count; i++) if (!model.state.isVisible(i)) hidden++;
    const cells = [
      cell('Fichier', this.fileName, 'wide'),
      cell('Éléments', integer.format(model.count)),
      cell('Triangles', integer.format(model.triangleCount)),
      cell('Propriétés', this.metadata ? `${integer.format(this.store.matched)} sur ${integer.format(model.count)} éléments (${this.metadata.source ?? 'JSON'})` : 'Sans fichier de propriétés'),
    ];
    if (this.selection.size > 0) cells.push(cell('Sélection', integer.format(this.selection.size)));
    if (this.activeView) cells.push(cell('Vue', this.activeView.name));
    if (hidden > 0) cells.push(cell('Masqués', integer.format(hidden)));
    if (this.edits > 0) cells.push(cell('Non enregistré', plural(this.edits, 'élément modifié', 'éléments modifiés'), 'signal'));
    // Fluidité mesurée pendant le dernier mouvement de caméra : utile pour comparer des machines.
    const { frameTime, motionScale } = this.viewer.adaptive;
    if (frameTime > 0) cells.push(cell('Fluidité', `${Math.round(1000 / frameTime)} img/s${motionScale < 1 ? `, ${Math.round(motionScale * 100)} % en mouvement` : ''}`, 'end'));
    this.stats.replaceChildren(...cells);
  }

  private bindPointer(): void {
    // Les gestes sont écoutés sur la zone de vue : en mode carte, c'est le canvas du globe (dessous)
    // qui les reçoit, et ils remontent ici. Les cartes flottantes et leurs boutons sont ignorés.
    const canvas = this.viewport;
    const onCanvas = (event: Event) => event.target instanceof HTMLCanvasElement;
    let down: { x: number; y: number; button: number } | null = null;
    let hoverX = 0;
    let hoverY = 0;
    let hoverQueued = false;

    // Avec deux doigts (zoom ou déplacement tactile), aucun des deux contacts n'est un clic.
    const active = new Set<number>();
    const release = (event: PointerEvent) => active.delete(event.pointerId);
    canvas.addEventListener('pointerdown', (event) => {
      if (!onCanvas(event)) return;
      active.add(event.pointerId);
      down = active.size === 1 ? { x: event.clientX, y: event.clientY, button: event.button } : null;
    });
    canvas.addEventListener('pointercancel', (event) => {
      release(event);
      down = null;
    });
    canvas.addEventListener('lostpointercapture', release);
    canvas.addEventListener('pointerup', (event) => {
      release(event);
      if (!down) return;
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      const wasLeft = down.button === 0;
      down = null;
      // Un clic qui a déplacé la caméra n'est pas une sélection.
      if (moved > 4 || !wasLeft) return;
      this.handleClick(event);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!onCanvas(event) || !isPointMeasure(this.tool) || event.buttons !== 0) return;
      hoverX = event.clientX;
      hoverY = event.clientY;
      if (hoverQueued) return;
      hoverQueued = true;
      requestAnimationFrame(() => {
        hoverQueued = false;
        this.measure.move(hoverX, hoverY);
      });
    });
    canvas.addEventListener('pointerleave', () => this.measure.leave());
    canvas.addEventListener('dblclick', (event) => {
      if (!onCanvas(event) || isPointMeasure(this.tool) || this.tool === 'sketch' || this.viewer.handlesBusy) return;
      const hit = this.viewer.pick(event.clientX, event.clientY);
      if (hit) this.fitTo([hit.element]);
    });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  private handleClick(event: PointerEvent): void {
    if (!this.model || this.viewer.handlesBusy || this.viewClick?.(event)) return;
    if (this.tool === 'sketch') {
      this.sketch.click(event.clientX, event.clientY, event.shiftKey);
    } else if (this.tool === 'section') {
      this.placeSection(event);
    } else if (!isPointMeasure(this.tool)) {
      // Sélection, et outil Cotes : un clic choisit l'élément, Ctrl/Cmd/Maj l'ajoute.
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      const hit = this.viewer.pick(event.clientX, event.clientY);
      if (hit) this.select([hit.element], 'view', additive);
      else if (!additive) this.select([], 'view');
    } else {
      const hit = this.measure.click(event.clientX, event.clientY);
      if (hit && this.tool === 'volume') this.select([hit.element], 'view');
    }
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (event) => {
      const target = event.target as HTMLElement | null;
      // Native dialogs own Escape and their controls; shortcuts must not affect the model behind them.
      if (target?.closest('dialog[open]')) return;
      // Les raccourcis ne se taisent que pendant une saisie de texte ; un curseur ou une case à
      // cocher qui a gardé le focus ne doit pas les bloquer.
      const typing =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement && !/^(checkbox|radio|range|color|button|file)$/.test(target.type)) ||
        target?.isContentEditable === true;
      if (typing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault(); if (event.shiftKey) this.redoProperties(); else this.undoProperties(); return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      switch (event.key.toLowerCase()) {
        case 'escape':
          if (this.measure.hasPending) this.measure.cancelPending();
          else if (this.tool !== 'select') this.setTool('select');
          else this.select([], 'panel');
          break;
        case 'f':
          this.fitSelection();
          break;
        case 'h':
          this.toggleMask();
          break;
        case 'i':
          this.toggleIsolate();
          break;
        case 'a':
          this.showWholeModel();
          break;
        default:
          return;
      }
      event.preventDefault();
    });
  }

  private bindDrop(): void {
    let depth = 0;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      depth++;
      this.root.classList.add('dragging');
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) this.root.classList.remove('dragging');
    });
    window.addEventListener('dragover', (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
    window.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      this.root.classList.remove('dragging');
      if (!event.dataTransfer) return;
      void filesFromDrop(event.dataTransfer).then(
        (files) => {
          if (files.length > 0) void this.loadFiles(files);
        },
        () => this.toast('Impossible de lire les fichiers déposés.', true),
      );
    });
  }

  /** Les couleurs de la vue 3D (fond, coupes) reprises du thème affiché. */
  private applyTheme(): void {
    const style = getComputedStyle(document.documentElement);
    this.viewer.setBackground(style.getPropertyValue('--viewport').trim() || '#e8ebed');
    this.viewer.setCapColor(style.getPropertyValue('--cap').trim() || '#39424f');
  }

  private bindTheme(): void {
    applyTheme();
    this.applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.applyTheme());
  }
}
