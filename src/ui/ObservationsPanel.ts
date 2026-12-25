import { defined, imageSize, newGuid, readBcf, writeBcf, type BcfDocument } from '../data/bcf.ts';
import { levelPlans } from '../data/levels.ts';
import { toModelPoint, toViewerPoint, yUpToZUp, zUpToYUp, type Vec3 } from '../data/modelFrame.ts';
import {
  GROUP_LABELS, SORT_LABELS, addComment, allowedStatuses, changeStatus, extendLists, extensionsOf, filterObservations, frenchDate, fromBcfTopic, groupObservations,
  isAimed, isOverdue, locate, mergeBooks, newObservation, nextNumber, observationsCsv, orphans, sortObservations, seenOn, statusColor, statusLayer, toBcfTopic, touched, viewOfViewpoint,
  viewpointOfView, type GroupKey, type Observation, type ObservationBook, type ObservationFilter, type ObservationLists, type SortKey,
} from '../data/observations.ts';
import type { ElementRef } from '../data/clashes.ts';
import type { SavedView } from '../data/savedViews.ts';
import { sortedStoreys } from '../data/storeys.ts';
import { integer, plural } from '../data/text.ts';
import { capturePng } from '../engine/capture.ts';
import { withoutExtension } from '../engine/fileKinds.ts';
import { Pins } from '../engine/pins.ts';
import type { App } from './App.ts';
import { button, clear, download, h, stored } from './dom.ts';
import { icon, iconButton, labelButton } from './icons.ts';
import { checkbox, confirm, dialog, emptyState, field, menu } from './kit.ts';
import { aimedCamera, bcfContext, elementRef, elementsPoint, isRevitSession, lookPoint, openFiles, refResolver } from './elementRefs.ts';
import { observationsPdf } from './observationReport.ts';
import { markerOf, snapshotFrom } from './observationSnapshot.ts';
import { reducePhoto, withPin } from './photo.ts';
import { captureView } from './userViews.ts';

const AUTHOR_KEY = 'viewer-bim.observations.author';
/** Le nom que l'utilisateur a tapé une fois, gardé dans ce navigateur : il signe observations et commentaires. */
export const authorName = (): string => stored.get(AUTHOR_KEY)?.trim() ?? '';
/** Lignes montrées par groupe ; le CSV, le rapport et le .bcf les ont toutes. */
const MAX_ROWS = 300;
const TODO = '#todo';
const localDay = () => new Date().toLocaleDateString('sv-SE');
const mm = (v: readonly number[]): Vec3 => v.map((x) => Math.round(x * 1000) / 1000 + 0) as Vec3;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Une liste qui garde la valeur de l'observation, même absente des listes du projet. */
function choice(values: readonly string[], value: string, empty?: string): HTMLSelectElement {
  const options = [...new Set([...values, ...(value ? [value] : [])])];
  const select = h('select', {}, ...(empty !== undefined ? [h('option', { text: empty, attrs: { value: '' } })] : []), ...options.map((option) => h('option', { text: option, attrs: { value: option } })));
  select.value = value;
  return select;
}

/**
 * Carte « Observations » : le suivi de chantier dans le viewer, pour une personne, en fichiers. Une
 * observation se crée depuis la sélection ou d'un clic sur la maquette ou sur un plan ouvert : la vue, la coupe et une image
 * sont gardées avec elle. Photos (réduites à 1 500 px), commentaires signés, statut aux transitions permises. La liste, filtrée,
 * triée, groupée, ou la fiche d'une observation, jamais les deux ; un clic ouvre la vue et sélectionne l'élément. Repères dans la vue, couleurs par statut (état passager).
 * Enregistrement : section `observations` des JSON (sans photos) et fichier .bcf (avec) ; rapport PDF et CSV.
 */
export class ObservationsPanel {
  readonly label = 'Observations';
  readonly summary = 'Suivi de chantier : constats, photos, rapport';
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly pins: Pins;
  private pinTopics: Observation[] = [];
  /** L'observation ouverte dans la fiche (son GUID). */
  private current: string | null = null;
  private layer: ReadonlyMap<number, unknown> | null = null;
  private urls: string[] = [];
  private lastPhase = '';
  /** Une modification venue de la fiche : la fiche n'est pas redessinée (le curseur reste où il est). */
  private quiet = false;
  private readonly note = h('p', { class: 'hint', attrs: { role: 'status' } });
  private readonly counts = h('p', { class: 'hint' });
  /** Le nom et le nombre de choix faits dans « Filtrer et trier ». */
  private readonly filterName = h('span', { text: 'Filtrer et trier' });
  private readonly filterCount = h('span', { class: 'count' });
  private readonly add: HTMLButtonElement;
  /** Tout ce qui n'a de sens qu'avec des observations. */
  private readonly listTools: HTMLElement;
  private readonly home: HTMLElement;
  private readonly exportMenu = menu({ label: 'Exporter', icon: 'export', items: [
    { label: 'Rapport PDF', summary: 'Un tableau, puis une fiche par observation', run: () => void this.report() },
    { label: 'Tableau (CSV)', summary: 'Pour Excel ou un tableur', run: () => this.csv() },
    { label: 'Fichier BCF', summary: 'Tout, avec les photos, pour Revit ou un autre outil', run: () => void this.exportBcf() },
  ] });
  private readonly list = h('div', { class: 'observation-list' });
  private readonly editor = h('div', { class: 'observation-editor', attrs: { hidden: '' } });
  private readonly author = h('input', { attrs: { type: 'text', autocomplete: 'name' } });
  private readonly colour = checkbox({ label: 'Colorer la maquette par statut', look: 'switch', onChange: (on) => this.setColouring(on) });
  private readonly filters = {
    status: h('select'), company: h('select'), trade: h('select'), level: h('select'),
    due: h('select', {}, h('option', { text: 'Toutes', attrs: { value: '' } }), h('option', { text: 'En retard', attrs: { value: 'overdue' } }), h('option', { text: 'Au plus tard le…', attrs: { value: 'before' } })),
    before: h('input', { attrs: { type: 'date', 'aria-label': 'Échéance au plus tard le', hidden: '' } }),
    text: h('input', { attrs: { type: 'search', 'aria-label': 'Chercher une observation', placeholder: 'Chercher une observation' } }),
    sort: h('select', {}, ...Object.entries(SORT_LABELS).map(([value, text]) => h('option', { text, attrs: { value } }))),
    group: h('select', {}, ...Object.entries(GROUP_LABELS).map(([value, text]) => h('option', { text: value === 'none' ? 'Aucun' : text, attrs: { value } }))),
  };
  private readonly settings = {
    level: h('input', { attrs: { type: 'text', list: 'observation-paths' } }),
    room: h('input', { attrs: { type: 'text', list: 'observation-paths' } }),
    zone: h('input', { attrs: { type: 'text', list: 'observation-paths' } }),
    lists: Object.fromEntries((['kinds', 'statuses', 'done', 'trades', 'priorities', 'phases', 'companies'] as const).map((name) => [name, h('textarea', { class: 'tool-text', attrs: { rows: '3', spellcheck: 'false' } })])) as Record<Exclude<keyof ObservationLists, 'transitions'>, HTMLTextAreaElement>,
  };
  private readonly paths = h('datalist', { attrs: { id: 'observation-paths' } });
  private readonly companies = h('datalist', { attrs: { id: 'observation-companies' } });

  constructor(app: App) {
    this.app = app;
    this.pins = new Pins(app.viewer.overlay);
    this.author.value = authorName();
    this.author.addEventListener('change', () => stored.set(AUTHOR_KEY, this.author.value.trim()));
    const bcfInput = h('input', { attrs: { type: 'file', accept: '.bcf,.bcfzip', hidden: '' } });
    bcfInput.addEventListener('change', () => {
      const file = bcfInput.files?.[0];
      bcfInput.value = '';
      if (file) void this.importBcf(file);
    });
    for (const control of Object.values(this.filters)) control.addEventListener(control instanceof HTMLInputElement && control.type === 'search' ? 'input' : 'change', () => this.refresh(false));
    const labels: Record<string, string> = { kinds: 'Types', statuses: 'Statuts', done: 'Statuts terminés', trades: 'Lots', priorities: 'Priorités', phases: 'Phases', companies: 'Entreprises' };
    this.add = labelButton('plus', 'Noter une observation', () => this.start(), { class: 'primary wide' });
    this.listTools = h('div', { class: 'observation-tools' },
      this.filters.text,
      h('details', {}, h('summary', {}, this.filterName, this.filterCount), h('div', { class: 'field-grid' },
        field({ label: 'Statut', control: this.filters.status }), field({ label: 'Entreprise', control: this.filters.company }),
        field({ label: 'Lot', control: this.filters.trade }), field({ label: 'Niveau', control: this.filters.level }),
        h('div', {}, field({ label: 'Échéance', control: this.filters.due }), this.filters.before), field({ label: 'Trier par', control: this.filters.sort }),
        field({ label: 'Regrouper par', control: this.filters.group }))),
      this.counts);
    this.home = h('div', { class: 'observation-home' },
      this.add, this.note, this.listTools, this.list, this.colour,
      h('div', { class: 'tool-row' },
        this.exportMenu,
        button('Ouvrir un BCF…', () => bcfInput.click(), { title: 'Ajouter les observations d’un fichier .bcf ; une observation déjà là est mise à jour' }), bcfInput),
      h('details', {},
        h('summary', { text: 'Réglages' }),
        h('div', { class: 'tool-block' },
          field({ label: 'Votre nom', control: this.author, hint: 'Il signe vos observations et vos commentaires.' }),
          h('p', { class: 'hint', text: 'Propriétés des éléments qui disent où se trouve une observation :' }),
          field({ label: 'Niveau', control: this.settings.level }), field({ label: 'Local', control: this.settings.room }), field({ label: 'Zone', control: this.settings.zone }), this.paths,
          h('p', { class: 'hint', text: 'Les listes à choisir, une valeur par ligne :' }),
          ...Object.entries(this.settings.lists).map(([name, area]) => field({ label: labels[name], control: area })),
          button('Appliquer', () => this.applySettings(), { title: 'Garder les réglages et recalculer l’emplacement des observations' }))));
    this.el = h('section', { class: 'card tool-card observations-card', attrs: { hidden: '', 'aria-label': this.label } }, this.home, this.editor, this.companies);
    app.viewClick = (event) => this.click(event);
    app.on('observations', () => this.refresh(!this.quiet));
    app.on('model', () => {
      this.current = null;
      this.setColouring(false);
      this.syncSettings();
      this.refresh();
    });
    app.on('map', () => this.refresh(false));
    for (const event of ['selection', 'tool'] as const) app.on(event, () => { if (!this.el.hidden) this.syncAdd(); });
  }

  toggle(open = this.el.hidden): boolean {
    this.el.hidden = !open;
    if (!open) {
      if (this.layer) this.setColouring(false);
      if (this.app.tool === 'pin') this.app.setTool('select');
    } else this.syncSettings();
    this.refresh();
    return open;
  }

  // ------------------------------------------------------------- état

  private get book(): ObservationBook {
    return this.app.observations;
  }

  private cache: { model: unknown; revision: number; resolve: (ref: ElementRef) => number | undefined } | null = null;
  /** Le numéro d'élément d'une référence ; refait seulement quand les éléments changent (modèle, pièces, maquettes). */
  private resolve(ref: ElementRef): number | undefined {
    const { app } = this;
    if (!this.cache || this.cache.model !== app.model || this.cache.revision !== app.revision) this.cache = { model: app.model, revision: app.revision, resolve: refResolver(app) };
    return this.cache.resolve(ref);
  }

  /** Le nom qui signe : demandé une fois, puis gardé. Vide si la personne renonce. */
  private requireAuthor(): Promise<string> | string {
    const known = this.author.value.trim();
    if (known) return known;
    return new Promise((resolve) => {
      let name = '';
      const input = field({ label: 'Votre nom', attrs: { autocomplete: 'name' } });
      dialog({
        title: 'Qui note ?', text: 'Votre nom signe vos observations et vos commentaires. Il reste dans ce navigateur.', size: 's', body: [input],
        actions: [{ label: 'Annuler' }, { label: 'Continuer', primary: true, run: () => {
          name = input.control.value.trim();
          if (name) return true;
          input.setError('Écrivez votre nom.');
          input.control.focus();
          return false;
        } }],
        onClose: () => {
          if (name) {
            this.author.value = name;
            stored.set(AUTHOR_KEY, name);
          }
          resolve(name);
        },
      });
    });
  }

  /** Le bouton dit où ira l'observation : sur les éléments choisis, ou là où l'on cliquera. */
  private syncAdd(): void {
    const placing = this.app.tool === 'pin', count = this.app.selection.size;
    this.add.firstChild!.replaceWith(icon(placing ? 'close' : 'plus'));
    this.add.lastChild!.textContent = placing ? 'Annuler' : count > 0 ? `Noter sur ${count > 1 ? `${integer.format(count)} éléments` : 'l’élément choisi'}` : 'Noter une observation';
    this.add.classList.toggle('primary', !placing);
    this.add.disabled = !this.app.model;
  }

  private start(): void {
    const { app } = this;
    if (app.tool === 'pin') app.setTool('select');
    else if (app.selection.size > 0) void this.fromSelection();
    else app.setTool('pin');
  }

  /** Remplace une observation ; `quiet` : la fiche n'est pas redessinée. */
  private commit(topic: Observation, quiet = false): void {
    const book = this.book;
    this.quiet = quiet;
    try {
      this.app.setObservations({ ...book, lists: extendLists(book.lists, [topic]), topics: book.topics.map((item) => (item.guid === topic.guid ? topic : item)) });
    } finally {
      this.quiet = false;
    }
  }

  private async update(guid: string, change: (topic: Observation, author: string, now: Date) => Observation, quiet = false): Promise<void> {
    const known = this.author.value.trim(), author = known || await this.requireAuthor();
    const topic = this.book.topics.find((item) => item.guid === guid);
    if (!topic || !author) return;
    try {
      this.commit(change(topic, author, new Date()), quiet);
    } catch (error) {
      this.app.toast(errorText(error), true);
      this.refresh();
    }
  }

  private filtered(): Observation[] {
    const { lists } = this.book;
    const f = this.filters;
    const filter: ObservationFilter = {
      statuses: f.status.value === TODO ? lists.statuses.filter((status) => !lists.done.includes(status)) : f.status.value ? [f.status.value] : undefined,
      company: f.company.value || undefined, trade: f.trade.value || undefined, level: f.level.value || undefined,
      overdue: f.due.value === 'overdue', dueBefore: f.due.value === 'before' && f.before.value ? f.before.value : undefined, text: f.text.value.trim() || undefined,
    };
    return sortObservations(filterObservations(this.book.topics, filter, lists, localDay()), f.sort.value as SortKey, lists);
  }

  private planViews(): SavedView[] {
    const { app } = this;
    return [...app.savedViews, ...app.userViews, ...levelPlans(app.levels, app.savedViews)].filter((view) => view.kind === 'plan');
  }

  // ------------------------------------------------------------- création

  /** Du bouton de la sélection : le panneau s'ouvre, l'observation se note sur les éléments choisis. */
  noteSelection(): void {
    if (this.el.hidden) this.toggle(true);
    void this.fromSelection();
  }

  private async fromSelection(): Promise<void> {
    if (!this.app.model) return;
    if (this.app.selection.size === 0) return;
    await this.create([...this.app.selection]);
  }

  /** Un clic dans la vue : la pose d'une observation (outil « pin »), ou un repère qui ouvre la sienne. */
  private click(event: PointerEvent): boolean {
    const { app } = this;
    if (app.tool === 'pin') {
      app.setTool('select');
      if (app.mapOpen) {
        app.toast('Fermez la carte pour poser une observation par clic : le globe dessine sa propre copie de la maquette.');
        return true;
      }
      const hit = app.viewer.pick(event.clientX, event.clientY);
      if (!hit) {
        app.toast('Aucun élément sous le pointeur : cliquez sur la maquette.');
        return true;
      }
      const rect = app.viewer.renderer.domElement.getBoundingClientRect();
      void this.create([hit.element], { point: hit.point.toArray(), x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
      return true;
    }
    if (this.el.hidden || app.mapOpen || app.tool !== 'select') return false;
    const index = this.pins.nearest(app.viewer, event.clientX, event.clientY);
    if (index < 0) return false;
    this.open(this.pinTopics[index]);
    return true;
  }

  /** L'image de la vue (au plus 1 500 px de côté, fond blanc), avec le repère du clic s'il y en a un. */
  private async snapshot(marker?: { x: number; y: number }): Promise<Blob | undefined> {
    const { app } = this;
    if (app.mapOpen) return undefined;
    const { width, height } = app.viewer.size;
    const scale = Math.min(1, 1500 / Math.max(width, height));
    try {
      const image = await capturePng(app.viewer, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { background: '#ffffff' });
      return marker ? await withPin(image, marker.x, marker.y, '#dc2626') : image;
    } catch {
      return undefined;
    }
  }

  private async create(elements: number[], at?: { point: number[]; x: number; y: number }): Promise<void> {
    const { app } = this;
    const model = app.model;
    const author = model ? await this.requireAuthor() : '';
    if (!model || !author || model !== app.model) return;
    const point = at ? mm(yUpToZUp(toModelPoint(at.point, model.offset.toArray()))) : elementsPoint(app, elements);
    const plan = app.activeView?.kind === 'plan' ? app.activeView : null;
    const { width, height } = app.viewer.size;
    const viewpoint = viewpointOfView(captureView(app, 'observation'), width / Math.max(height, 1), newGuid());
    if (app.mapOpen) app.toast('Mode carte : l’image de la vue n’est pas disponible, l’observation est créée sans image.');
    // Le repère de l'image : le clic ; sans clic, le centre des éléments projeté dans la vue.
    const marker = at ?? (point ? markerOf(app, app.viewer.camera, point) ?? undefined : undefined);
    const snapshot = await this.snapshot(marker);
    // Un second point de vue regarde le point (c'est lui qu'ouvrent les autres outils), avec sa propre image.
    let viewpoints = [snapshot ? { ...viewpoint, snapshot } : viewpoint];
    if (point && !(viewpoint.camera && isAimed(viewpoint.camera, point))) {
      const camera = aimedCamera(app, point, elements);
      const aimedSnapshot = await snapshotFrom(app, camera, point);
      viewpoints = [defined({ guid: newGuid(), camera, clippingPlanes: viewpoint.clippingPlanes, selection: [], snapshot: aimedSnapshot }), ...viewpoints];
    }
    if (model !== app.model) return;
    const book = this.book;
    const observation = newObservation(defined({
      elements: elements.map((element) => elementRef(app, element)), point,
      pin: plan && point ? { plan: plan.id ?? plan.name, x: point[0], y: point[1] } : undefined,
      location: locate(app.store.propsOf(elements[0]), book.settings), stage: this.lastPhase || undefined, files: openFiles(app),
      viewpoints,
    }), author, new Date(), book.lists, nextNumber(book.topics));
    this.current = observation.guid;
    app.setObservations({ ...book, topics: [...book.topics, observation] });
    if (this.el.hidden) this.toggle(true);
    this.editor.querySelector('input')?.focus();
  }

  /** Ouvre la vue de l'observation (son plan, sinon son point de vue) et sélectionne ses éléments. */
  private open(topic: Observation): void {
    const { app } = this;
    if (!app.model) return;
    const plan = topic.pin ? this.planViews().find((view) => (view.id ?? view.name) === topic.pin!.plan) : undefined;
    const view = plan ?? (topic.viewpoints[0] ? viewOfViewpoint(topic.viewpoints[0], `Observation ${topic.number}`) : null);
    if (view) app.openView(view);
    const resolve = (ref: ElementRef) => this.resolve(ref);
    const elements = topic.elements.flatMap((ref) => resolve(ref) ?? []);
    app.select(elements, 'panel');
    if (!view && elements.length > 0) app.fitTo(elements);
    this.current = topic.guid;
    this.refresh();
  }

  // ------------------------------------------------------------- fichiers

  private get baseName(): string {
    return withoutExtension(this.app.fileName || 'maquette');
  }

  private async importBcf(file: File): Promise<void> {
    const { app } = this;
    app.busy('Lecture du .bcf…');
    try {
      const read = await readBcf(file);
      const resolve = (ref: ElementRef) => this.resolve(ref);
      const revit = isRevitSession(app);
      const known = new Set(this.book.topics.map((topic) => topic.guid.toLowerCase()));
      const topics: Observation[] = [];
      for (const topic of read.topics) {
        const observation = fromBcfTopic(topic, 0, { revit, resolves: (key) => resolve({ key }) !== undefined });
        // Une image trop grande pour le BCF 3.0 (fichier d'un autre outil) est réduite une fois pour toutes.
        for (const viewpoint of observation.viewpoints) {
          const size = viewpoint.snapshot ? imageSize(new Uint8Array(await viewpoint.snapshot.arrayBuffer())) : null;
          if (viewpoint.snapshot && size && Math.max(size.width, size.height) > 1500) viewpoint.snapshot = await reducePhoto(viewpoint.snapshot);
        }
        const elements = observation.elements.flatMap((ref) => resolve(ref) ?? []);
        // Le point : celui du fichier (viewer-bim.json, croix), sinon le centre des éléments, sinon où la caméra regarde ; sinon aucun.
        // Une observation déjà connue garde son point : seul celui du fichier est proposé à la fusion.
        const point = observation.point ?? (known.has(observation.guid.toLowerCase()) ? undefined : elementsPoint(app, elements) ?? lookPoint(app, observation.viewpoints.find((viewpoint) => viewpoint.camera)?.camera));
        topics.push(defined({ ...observation, point, location: elements.length > 0 ? locate(app.store.propsOf(elements[0]), this.book.settings) : observation.location }));
      }
      const ext = read.extensions;
      const { book, added, updated } = mergeBooks(this.book, { settings: {}, topics, lists: { kinds: ext.topicTypes, statuses: ext.topicStatuses, done: [], trades: ext.topicLabels, priorities: ext.priorities, phases: ext.stages, companies: [], transitions: {} } });
      app.setObservations(book, false);
      app.toast([`BCF ${read.version} : ${plural(added, 'observation ajoutée', 'observations ajoutées')}, ${plural(updated, 'mise à jour', 'mises à jour')}.`, ...read.notes].join(' '), read.notes.length > 0);
    } catch (error) {
      app.toast(`Fichier BCF illisible : ${errorText(error)}`, true);
    } finally {
      app.busy(null);
    }
  }

  private async exportBcf(): Promise<void> {
    const { app } = this;
    const book = this.book;
    if (book.topics.length === 0) {
      app.toast('Aucune observation à exporter.');
      return;
    }
    const missing = book.topics.reduce((sum, topic) => sum + topic.documents.filter((document) => !document.data && document.url === undefined).length, 0);
    app.busy('Écriture du .bcf…');
    try {
      const context = bcfContext(app);
      download(await writeBcf(book.topics.map((topic) => toBcfTopic(topic, context)), extensionsOf(book)), `${this.baseName} - observations.bcf`);
      app.observationsUnsaved = false;
      if (missing > 0) app.toast(`${plural(missing, 'photo')} absente${missing > 1 ? 's' : ''} de cette session (restée${missing > 1 ? 's' : ''} dans un autre .bcf) : non écrite${missing > 1 ? 's' : ''}.`, true);
    } catch (error) {
      app.toast(`Export BCF impossible : ${errorText(error)}`, true);
    } finally {
      app.busy(null);
    }
  }

  private async report(): Promise<void> {
    const { app } = this;
    app.busy('Rapport…');
    try {
      download(await observationsPdf(this.filtered(), this.book.lists, { title: this.baseName, author: this.author.value.trim() }, (text) => app.busy(text)), `${this.baseName} - observations.pdf`);
    } catch (error) {
      app.toast(`Rapport impossible : ${errorText(error)}`, true);
    } finally {
      app.busy(null);
    }
  }

  private csv(): void {
    download(new Blob(['﻿', observationsCsv(this.filtered())], { type: 'text/csv' }), `${this.baseName} - observations.csv`);
  }

  // ------------------------------------------------------------- réglages

  private syncSettings(): void {
    const { settings, lists } = this.book;
    this.settings.level.value = settings.level ?? '';
    this.settings.room.value = settings.room ?? '';
    this.settings.zone.value = settings.zone ?? '';
    for (const [name, area] of Object.entries(this.settings.lists)) area.value = lists[name as keyof typeof this.settings.lists].join('\n');
    clear(this.paths);
    for (const path of this.app.store.paths) this.paths.append(h('option', { attrs: { value: path } }));
  }

  private applySettings(): void {
    const { app } = this;
    const book = this.book;
    const lines = (area: HTMLTextAreaElement) => [...new Set(area.value.split('\n').map((line) => line.trim()).filter(Boolean))];
    const lists: ObservationLists = { ...book.lists };
    for (const [name, area] of Object.entries(this.settings.lists)) lists[name as keyof typeof this.settings.lists] = lines(area);
    if (lists.statuses.length === 0) lists.statuses = book.lists.statuses;
    const settings = defined({ level: this.settings.level.value.trim() || undefined, room: this.settings.room.value.trim() || undefined, zone: this.settings.zone.value.trim() || undefined });
    const resolve = (ref: ElementRef) => this.resolve(ref);
    const topics = book.topics.map((topic) => {
      const element = topic.elements.map(resolve).find((index) => index !== undefined);
      return element === undefined ? topic : { ...topic, location: { ...topic.location, ...locate(app.store.propsOf(element), settings) } };
    });
    app.setObservations({ settings, lists, topics });
    app.toast('Réglages appliqués, emplacements recalculés.');
  }

  // ------------------------------------------------------------- affichage

  private setColouring(on: boolean): void {
    const { app } = this;
    if (on && app.model) {
      this.layer = statusLayer(this.filtered(), (ref: ElementRef) => this.resolve(ref), this.book.lists);
      app.setTransient(this.layer as ReturnType<typeof statusLayer>);
    } else {
      if (this.layer && app.transient === this.layer) app.setTransient(null);
      this.layer = null;
    }
    this.colour.control.checked = this.layer !== null;
  }

  private syncFilters(): void {
    const { lists, topics } = this.book;
    const fill = (select: HTMLSelectElement, all: string, values: readonly string[], extra: [string, string][] = []) => {
      const value = select.value;
      clear(select);
      select.append(h('option', { text: all, attrs: { value: '' } }), ...extra.map(([v, text]) => h('option', { text, attrs: { value: v } })), ...[...new Set(values)].map((v) => h('option', { text: v, attrs: { value: v } })));
      select.value = [...select.options].some((option) => option.value === value) ? value : '';
    };
    fill(this.filters.status, 'Tous', lists.statuses, [[TODO, 'Non terminées']]);
    fill(this.filters.company, 'Toutes', [...lists.companies, ...topics.flatMap((t) => (t.assignedTo ? [t.assignedTo] : []))]);
    fill(this.filters.trade, 'Tous', lists.trades);
    fill(this.filters.level, 'Tous', sortedStoreys(topics.flatMap((t) => (t.location.level ? [t.location.level] : [])), this.app.levels));
    this.filters.before.hidden = this.filters.due.value !== 'before';
    const active = [this.filters.status, this.filters.company, this.filters.trade, this.filters.level, this.filters.due].filter((control) => control.value !== '').length;
    this.filterCount.textContent = active > 0 ? plural(active, 'filtre') : '';
    clear(this.companies);
    for (const company of lists.companies) this.companies.append(h('option', { attrs: { value: company } }));
  }

  private syncPins(list: readonly Observation[]): void {
    const { app } = this;
    const model = app.model;
    const show = !this.el.hidden && model !== null && !app.mapOpen;
    this.pinTopics = show ? list.filter((topic) => topic.point) : [];
    if (model && show) {
      const offset = model.offset.toArray();
      this.pins.set(this.pinTopics.map((topic) => ({ position: toViewerPoint(zUpToYUp(topic.point!), offset), color: statusColor(topic.status, this.book.lists) })));
    }
    this.pins.object.visible = show && this.pinTopics.length > 0;
    app.viewer.invalidate();
  }

  /** Remet à jour liste, repères, couleurs ; `editor` : la fiche aussi. */
  private refresh(editor = true): void {
    const { app } = this;
    const list = this.el.hidden ? [] : this.filtered();
    this.syncPins(list);
    if (this.layer) this.setColouring(true);
    if (this.el.hidden) return;
    this.syncFilters();
    this.syncAdd();
    this.note.textContent = app.mapOpen ? 'La carte est ouverte : fermez-la pour voir les repères et noter au clic.' : '';
    this.note.hidden = !this.note.textContent;
    const none = this.book.topics.length === 0;
    this.listTools.hidden = this.colour.hidden = this.exportMenu.hidden = none;
    this.renderCounts(list);
    this.renderList(list);
    if (editor) this.renderEditor();
  }

  private renderCounts(list: readonly Observation[]): void {
    const { topics, lists } = this.book;
    const open = topics.filter((topic) => !lists.done.includes(topic.status));
    const late = topics.filter((topic) => isOverdue(topic, lists, localDay())).length;
    const byCompany = groupObservations(open, 'company', lists.companies).map((group) => `${group.label} ${integer.format(group.topics.length)}`);
    const resolve = this.app.model ? (ref: ElementRef) => this.resolve(ref) : null;
    const lost = resolve ? orphans(topics, (ref) => resolve(ref) !== undefined).length : 0;
    this.counts.textContent = [
      `${list.length !== topics.length ? `${integer.format(list.length)} sur ${plural(topics.length, 'observation')}` : plural(topics.length, 'observation')}`,
      `${integer.format(open.length)} non terminée${open.length > 1 ? 's' : ''}`, late > 0 ? `${integer.format(late)} en retard` : '',
      lost > 0 ? `${plural(lost, 'élément introuvable', 'éléments introuvables')}` : '',
    ].filter(Boolean).join(', ');
    this.counts.title = byCompany.length > 0 ? `Non terminées par entreprise : ${byCompany.join(', ')}` : '';
  }

  private renderList(list: readonly Observation[]): void {
    clear(this.list);
    const { lists } = this.book;
    if (this.book.topics.length === 0) {
      this.list.append(emptyState({ icon: 'pin', title: 'Rien à reprendre pour l’instant', text: 'Une observation garde la vue, la coupe et une image. Choisissez un élément ou cliquez sur la maquette.' }));
      return;
    }
    if (list.length === 0) this.list.append(h('p', { class: 'hint', text: 'Aucune observation ne répond à ces filtres.' }));
    const key = this.filters.group.value as GroupKey;
    const order: Partial<Record<GroupKey, readonly string[]>> = { status: lists.statuses, company: lists.companies, phase: lists.phases, kind: lists.kinds, trade: lists.trades };
    const groups = groupObservations(list, key, order[key]);
    const resolve = this.app.model ? (ref: ElementRef) => this.resolve(ref) : null;
    for (const group of groups) {
      const rows = h('div');
      for (const topic of group.topics.slice(0, MAX_ROWS)) {
        const lost = resolve !== null && topic.elements.some((ref) => resolve(ref) === undefined);
        const late = isOverdue(topic, lists, localDay());
        const details = [`N° ${topic.number}`, topic.status, topic.assignedTo, topic.dueDate && !late ? `pour le ${frenchDate(topic.dueDate)}` : '', lost ? 'élément introuvable' : '', !topic.point && !topic.pin ? 'sans position' : ''].filter(Boolean).join(', ');
        const row = h('button', { class: 'dimensions-row', attrs: { type: 'button', ...(topic.guid === this.current ? { 'aria-current': 'true' } : {}) } },
          h('span', { class: 'dimensions-name' }, h('span', { class: 'compare-swatch', attrs: { style: `background:${statusColor(topic.status, lists)}` } }), topic.title || 'Sans titre'),
          h('span', { class: 'dimensions-values' }, details, late ? h('strong', { class: 'late', text: `, en retard depuis le ${frenchDate(topic.dueDate!)}` }) : null));
        row.addEventListener('click', () => this.open(topic));
        rows.append(row);
      }
      this.list.append(key === 'none' ? rows : h('details', { attrs: groups.length <= 3 ? { open: '' } : {} }, h('summary', {}, h('span', { text: group.label }), h('span', { class: 'count', text: integer.format(group.topics.length) })), rows));
      if (group.topics.length > MAX_ROWS) this.list.append(h('p', { class: 'hint', text: `… et ${integer.format(group.topics.length - MAX_ROWS)} autres : filtrez, ou exportez la liste.` }));
    }
  }

  private renderEditor(): void {
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
    clear(this.editor);
    const topic = this.book.topics.find((item) => item.guid === this.current);
    this.editor.hidden = !topic;
    this.home.hidden = !!topic;
    if (!topic) return;
    const { lists } = this.book;
    const guid = topic.guid;
    const edit = (control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, change: (value: string) => Partial<Observation>) =>
      control.addEventListener('change', () => void this.update(guid, (t, author, now) => touched(t, change(control.value.trim()), author, now), true));
    const title = h('input', { attrs: { type: 'text', placeholder: 'Ce qui est à reprendre' } });
    title.value = topic.title;
    edit(title, (value) => ({ title: value }));
    const kind = choice(lists.kinds, topic.type);
    edit(kind, (value) => ({ type: value }));
    const status = choice([topic.status, ...allowedStatuses(lists, topic.status)], topic.status);
    status.addEventListener('change', () => void this.update(guid, (t, author, now) => changeStatus(t, status.value, lists, author, now)));
    const company = h('input', { attrs: { type: 'text', list: 'observation-companies' } });
    company.value = topic.assignedTo ?? '';
    edit(company, (value) => ({ assignedTo: value || undefined }));
    const trade = choice(lists.trades, topic.labels[0] ?? '', 'Aucun');
    edit(trade, (value) => ({ labels: value ? [value] : [] }));
    const phase = choice(lists.phases, topic.stage ?? '', 'Aucune');
    phase.addEventListener('change', () => { this.lastPhase = phase.value; });
    edit(phase, (value) => ({ stage: value || undefined }));
    const priority = choice(lists.priorities, topic.priority ?? '', 'Aucune');
    edit(priority, (value) => ({ priority: value || undefined }));
    const due = h('input', { attrs: { type: 'date' } });
    due.value = topic.dueDate?.slice(0, 10) ?? '';
    edit(due, (value) => ({ dueDate: value ? `${value}T00:00:00Z` : undefined }));
    const description = h('textarea', { class: 'tool-text observation-description', attrs: { rows: '3' } });
    description.value = topic.description ?? '';
    edit(description, (value) => ({ description: value || undefined }));

    const resolve = (ref: ElementRef) => this.resolve(ref);
    const lost = topic.elements.filter((ref) => resolve(ref) === undefined).length;
    const where = [topic.location.level && `Niveau ${topic.location.level}`, topic.location.room && `Local ${topic.location.room}`, topic.location.zone && `Zone ${topic.location.zone}`, topic.pin && `plan « ${topic.pin.plan} »`].filter(Boolean).join(', ');

    const photoInput = h('input', { attrs: { type: 'file', accept: 'image/*', capture: 'environment', multiple: '', hidden: '' } });
    photoInput.addEventListener('change', () => {
      const files = [...(photoInput.files ?? [])];
      photoInput.value = '';
      if (files.length > 0) void this.addPhotos(guid, files);
    });
    const image = (blob: Blob, alt: string) => {
      const url = URL.createObjectURL(blob);
      this.urls.push(url);
      const img = h('img', { class: 'observation-image', attrs: { src: url, alt, title: 'Ouvrir l’image' } });
      img.addEventListener('click', () => window.open(url, '_blank', 'noopener'));
      return img;
    };
    const photos = h('div', { class: 'observation-photos' });
    const snapshot = topic.viewpoints.find((viewpoint) => viewpoint.snapshot)?.snapshot;
    if (snapshot) photos.append(image(snapshot, 'Vue de l’observation'));
    for (const document of topic.documents) {
      const remove = iconButton('close', `Retirer ${document.filename}`, async () => {
        if (await confirm({ title: 'Retirer cette photo ?', text: document.filename, action: 'Retirer', danger: true })) void this.update(guid, (t, author, now) => touched(t, { documents: t.documents.filter((d) => d.guid !== document.guid) }, author, now));
      });
      photos.append(h('span', { class: 'observation-photo' }, document.data && document.data.type.startsWith('image/') ? image(document.data, document.filename) : h('span', { class: 'hint', text: `${document.filename}${document.data || document.url ? '' : ' (dans le .bcf)'}` }), remove));
    }
    const comment = h('textarea', { class: 'tool-text', attrs: { rows: '2' } });
    const comments = h('ol', { class: 'observation-comments' }, ...topic.comments.map((item) => h('li', {},
      h('span', { class: 'dimensions-values', text: `${new Date(item.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, ${item.author}` }), h('span', { text: item.text }))));

    const back = () => { this.current = null; this.refresh(); };
    this.editor.append(
      h('div', { class: 'observation-head' }, labelButton('back', 'Toutes les observations', back, { class: 'quiet' }),
        menu({ label: 'Actions sur cette observation', title: 'Actions', look: 'icon', items: [{ label: 'Supprimer l’observation…', danger: true, run: async () => {
          if (!await confirm({ title: `Supprimer l’observation n° ${topic.number} ?`, text: 'Ses photos et ses commentaires partent avec elle.', action: 'Supprimer', danger: true })) return;
          this.current = null;
          this.app.setObservations({ ...this.book, topics: this.book.topics.filter((t) => t.guid !== guid) });
        } }] })),
      h('h3', { class: 'block-title', text: `Observation n° ${topic.number}` }),
      field({ label: 'Titre', control: title }),
      h('div', { class: 'field-grid' },
        field({ label: 'Statut', control: status }), field({ label: 'Échéance', control: due }),
        field({ label: 'Entreprise', control: company }), field({ label: 'Lot', control: trade }),
        field({ label: 'Type', control: kind }), field({ label: 'Priorité', control: priority }),
        field({ label: 'Phase', control: phase })),
      field({ label: 'Description', control: description }),
      h('div', { class: 'tool-block' },
        h('div', { class: 'observation-where' }, h('p', { class: lost > 0 ? 'hint warning' : 'hint', text: [where || 'Emplacement inconnu : les réglages disent quelles propriétés le donnent.', topic.files?.length ? `Notée sur ${seenOn(topic)}.` : '', lost > 0 ? `${plural(lost, 'élément introuvable')} dans la maquette ouverte.` : ''].filter(Boolean).join(' ') }),
          labelButton('eye', 'Voir sur la maquette', () => this.open(topic))),
        photos,
        labelButton('camera', 'Ajouter des photos', () => photoInput.click(), { title: 'Depuis le disque ou l’appareil photo' }), photoInput),
      h('div', { class: 'tool-block' },
        comments,
        field({ label: 'Commentaire', control: comment }),
        button('Ajouter le commentaire', () => {
          const text = comment.value.trim();
          if (text) void this.update(guid, (t, author, now) => addComment(t, text, author, now));
        })),
    );
  }

  /** Les photos, réduites une à une (une seule pleine taille en mémoire), puis ajoutées d'un coup. */
  private async addPhotos(guid: string, files: readonly File[]): Promise<void> {
    const { app } = this;
    if (!await this.requireAuthor()) return;
    const documents: BcfDocument[] = [];
    try {
      for (const [i, file] of files.entries()) {
        app.busy(`Réduction des photos… ${i + 1} sur ${files.length}`);
        documents.push({ guid: newGuid(), filename: `${withoutExtension(file.name) || 'photo'}.jpg`, data: await reducePhoto(file) });
      }
    } catch (error) {
      app.toast(`Photo illisible : ${errorText(error)}`, true);
    } finally {
      app.busy(null);
    }
    if (documents.length > 0) void this.update(guid, (t, author, now) => touched(t, { documents: [...t.documents, ...documents] }, author, now));
  }
}
