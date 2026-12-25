import { Box3 } from 'three';
import { COMPARE_COLORS, LOOSE_TOLERANCE, STRICT_TOLERANCE, compareCsv, compareJob, compareReport, elementSignature, geometryText, pairElements, statusLayer, type CompareResult, type CompareSide, type ComparedPair, type ShapeTolerance } from '../data/compare.ts';
import { enginesDiffer, framesApart, framesNotice, originLine, sourceBox, sourceIndexOf, sourceKey } from '../data/federation.ts';
import { formatValue } from '../data/metadata.ts';
import { integer } from '../data/text.ts';
import { filesFromList } from '../engine/loadModel.ts';
import { runSliced } from '../engine/sliced.ts';
import { addModelFiles, federationBlocked, removeLastModel } from './addModel.ts';
import type { App } from './App.ts';
import { button, clear, download, h } from './dom.ts';
import { labelButton } from './icons.ts';
import { field, menu } from './kit.ts';
import { MODEL_ACCEPT } from './ModelsPanel.ts';

/** Éléments montrés par statut ; les exports les contiennent tous. */
const MAX_ROWS = 200;

interface Shown {
  result: CompareResult;
  current: CompareSide;
  reference: CompareSide;
  /** `App.revision` du calcul : une renumérotation le rend périmé. */
  revision: number;
  notes: string[];
  /** L'origine de chaque maquette et la tolérance : en tête du résultat et des exports. */
  header: string[];
}

const TOLERANCES: Record<string, { tolerance: ShapeTolerance; text: string }> = {
  strict: { tolerance: STRICT_TOLERANCE, text: 'Stricte (0,1 % du volume, 1 mm)' },
  loose: { tolerance: LOOSE_TOLERANCE, text: 'Large (1 % du volume, 2 mm)' },
};

/** La phrase dite quand les deux versions n'ont pas été converties par le même moteur. */
const ENGINES_DIFFER = 'Ces deux fichiers n’ont pas été convertis par le même moteur : de petits écarts de maillage et de jeux de propriétés viennent de la conversion, pas de la maquette.';

/**
 * Carte « Comparaison » : « Comparer avec… » charge l'autre version comme maquette de référence (voir data/federation.ts)
 * et la compare à la maquette ouverte (data/compare.ts) : ajoutés en vert, supprimés en rouge translucide (dessinés depuis
 * la référence), modifiés en orange, inchangés estompés. C'est un état passager de l'affichage, pas une propriété. Arbre par
 * statut, tableau avant / après de l'élément choisi, rapport CSV et JSON. Choisir l'autre version lance la comparaison ; ses réglages
 * sont dans un volet. Désactivée en mode carte.
 */
export class ComparePanel {
  readonly label = 'Comparaison';
  readonly summary = 'Comparer avec une autre version : ajouts, suppressions, modifications';
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly input = h('input', { attrs: { type: 'file', multiple: '', accept: MODEL_ACCEPT, hidden: '' } });
  private readonly ignore = h('input', { attrs: { type: 'text', placeholder: 'Révision ; Date*' } });
  private readonly category = h('input', { attrs: { type: 'text', list: 'compare-paths' } });
  private readonly tolerance = h('select', {}, ...Object.entries(TOLERANCES).map(([value, { text }]) => h('option', { text, attrs: { value } })));
  /** Vrai quand l'utilisateur a choisi la tolérance : la comparaison ne la règle plus d'après les moteurs. */
  private toleranceChosen = false;
  private readonly paths = h('datalist', { attrs: { id: 'compare-paths' } });
  private readonly status = h('p', { class: 'hint', attrs: { role: 'status' } });
  private readonly results = h('div', { class: 'requirement-results' });
  private readonly detail = h('div');
  private readonly choose: HTMLButtonElement;
  private readonly settings: HTMLElement;
  private readonly origins = h('p', { class: 'hint' });
  private readonly run: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private controller: AbortController | null = null;
  private shown: Shown | null = null;

  constructor(app: App) {
    this.app = app;
    this.input.addEventListener('change', () => {
      const files = this.input.files?.length ? filesFromList(this.input.files) : [];
      this.input.value = '';
      if (files.length) void this.loadReference(files);
    });
    this.tolerance.addEventListener('change', () => (this.toleranceChosen = true));
    this.choose = labelButton('compare', 'Choisir l’autre version…', () => this.chooseReference(), { class: 'wide', title: 'IFC, Revit, GLB ou USDZ, avec son .json s’il y en a un' });
    this.run = button('Relancer la comparaison', () => void this.compare());
    this.stop = button('Arrêter', () => this.controller?.abort(), { attrs: { hidden: '' } });
    this.settings = h('div', { class: 'tool-block' },
      field({ label: 'Propriétés à ignorer', control: this.ignore, hint: 'Séparées par « ; ». « Date* » : toutes celles qui commencent par Date.' }),
      field({ label: 'Catégorie', control: this.category, hint: 'Retrouve un élément dont l’identifiant a changé : même catégorie, même nom, même forme.' }), this.paths,
      field({ label: 'Tolérance sur la forme', control: this.tolerance }),
      this.run, this.origins);
    this.el = h('section', { class: 'card tool-card', attrs: { hidden: '', 'aria-label': this.label } },
      this.input, this.status, this.stop, this.results, this.detail, h('details', {}, h('summary', { text: 'Réglages' }), this.settings));
    app.on('model', () => this.reset());
    app.on('metadata', () => {
      if (this.shown && this.shown.revision !== app.revision) {
        this.shown = null;
        this.render('La maquette a changé : relancez la comparaison.');
      }
    });
    app.on('selection', () => this.renderDetail());
  }

  toggle(open = this.el.hidden): boolean {
    this.el.hidden = !open;
    if (open) {
      if (!this.category.value) this.category.value = this.app.grouping[0] ?? '';
      clear(this.paths);
      for (const path of this.app.store.paths) this.paths.append(h('option', { attrs: { value: path } }));
      this.render();
    }
    return open;
  }

  private reset(): void {
    this.controller?.abort();
    this.shown = null;
    this.render();
  }

  private get referenceIndex(): number {
    return this.app.model?.sources.findIndex((source) => source.role === 'reference') ?? -1;
  }

  private chooseReference(): void {
    const blocked = federationBlocked(this.app);
    if (blocked) this.app.toast(blocked, true);
    else this.input.click();
  }

  /** Charge l'autre version comme référence (une seule à la fois : la précédente, si elle est la dernière, est retirée). */
  private async loadReference(files: ReturnType<typeof filesFromList>): Promise<void> {
    const { app } = this;
    const model = app.model;
    const existing = this.referenceIndex;
    if (model && existing >= 0) {
      if (existing !== model.sources.length - 1) {
        app.toast('Une version de référence est déjà chargée : retirez d’abord les maquettes ajoutées après elle, dans « Maquettes ».', true);
        return;
      }
      app.setTransient(null);
      removeLastModel(app);
    }
    this.toleranceChosen = false;
    if (await addModelFiles(app, files, 'reference')) await this.compare();
    else this.render();
  }

  /** Les deux côtés : la maquette ouverte (ses éléments du fichier, sans les pièces) et la référence. */
  private sides(): { current: CompareSide; reference: CompareSide } | string {
    const { app } = this;
    const model = app.model;
    if (!model) return 'Ouvrez d’abord une maquette.';
    const index = this.referenceIndex;
    if (index < 0) return 'Choisissez d’abord l’autre version.';
    const offset = model.offset.toArray();
    const category = this.category.value.trim();
    const current: number[] = [], reference: number[] = [];
    for (let i = 0; i < model.count; i++) {
      if (model.parents[i] >= 0) continue;
      (sourceIndexOf(model, i) === index ? reference : current).push(i);
    }
    const side = (elements: number[]): CompareSide => ({
      elements,
      key: (i) => sourceKey(model.keys[i], model.sources[sourceIndexOf(model, i)]),
      label: (i) => app.elementLabel(i),
      props: (i) => app.store.propsOf(i),
      category: category ? (i) => app.store.displayValue(i, category) : undefined,
      signature: (i) => elementSignature(model, i, offset),
      cost: (i) => model.ranges[i].reduce((sum, range) => sum + range.count / 3, 0),
      approximate: (i) => model.boxOnly.has(i),
    });
    return { current: side(current), reference: side(reference) };
  }

  private async compare(): Promise<void> {
    const { app } = this;
    const model = app.model;
    const blocked = app.mapOpen ? 'Fermez la carte pour comparer : le globe dessine sa propre copie de la maquette.' : '';
    const sides = blocked || this.sides();
    if (typeof sides === 'string') {
      this.render(sides);
      return;
    }
    const revision = app.revision;
    const controller = (this.controller = new AbortController());
    this.stop.hidden = false;
    this.run.disabled = true;
    // Deux moteurs de conversion : tolérance large (sauf choix de l'utilisateur), écarts des chemins verrouillés à part.
    const reference = model!.sources[this.referenceIndex];
    const opened = model!.sources.filter((source) => source !== reference);
    const differ = opened.some((source) => enginesDiffer(source.origin, reference.origin));
    if (!this.toleranceChosen) this.tolerance.value = differ ? 'loose' : 'strict';
    const { tolerance, text } = TOLERANCES[this.tolerance.value];
    const header = [...opened.map((source) => `Ouverte : ${originLine(source)}`), `Référence : ${originLine(reference)}`, `Tolérance : ${text}.`];
    try {
      const ignore = this.ignore.value.split(/[;,]/).map((part) => part.trim()).filter(Boolean);
      const options = { ignore, tolerance, conversionPaths: differ ? app.store.readOnly : undefined };
      const result = await runSliced(compareJob(sides.current, sides.reference, options), (progress) => (this.status.textContent = `Comparaison… ${Math.round(progress * 100)} %`), controller.signal);
      if (model !== app.model || revision !== app.revision || !model) return;
      const layer = statusLayer(result);
      // Les pièces d'un original découpé portent son statut : l'original, remplacé, n'est pas dessiné.
      for (let i = 0; i < model.count; i++) {
        const look = model.parents[i] >= 0 ? layer.get(model.parents[i]) : undefined;
        if (look) layer.set(i, look);
      }
      app.setTransient(layer);
      const notes: string[] = [];
      if (differ) notes.push(ENGINES_DIFFER);
      const count = sides.current.elements.length || 1;
      const byKey = sides.current.elements.length - result.added.length - result.renamedIds.length - result.duplicates.current.length;
      if (byKey < count * 0.9) notes.push(`${integer.format(Math.round((byKey / count) * 100))} % des éléments ont gardé leur identifiant, ${integer.format(Math.round((result.renamedIds.length / count) * 100))} % ont été reconnus à leur nom et à leur forme.`);
      if (result.unpairedShare > 0.5) notes.push(`${integer.format(Math.round(result.unpairedShare * 100))} % des éléments n’ont pas retrouvé leur identifiant : le fichier a sans doute été recréé. Vérifiez les éléments reconnus à leur nom et à leur forme.`);
      const others = new Box3();
      for (const source of model.sources) if (source !== reference) others.union(sourceBox(model, source));
      const frames = reference ? framesNotice(framesApart(others, sourceBox(model, reference)), reference.name) : '';
      if (frames) notes.push(frames);
      this.shown = { result, ...sides, revision: app.revision, notes, header };
      this.render();
    } catch (error) {
      this.render(controller.signal.aborted ? 'Comparaison arrêtée.' : `Comparaison impossible : ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.controller = null;
      this.stop.hidden = true;
      this.run.disabled = false;
    }
  }

  private clearColors(): void {
    this.app.setTransient(null);
    this.shown = null;
    this.render('La maquette a repris ses couleurs. L’autre version reste ouverte : retirez-la depuis « Maquettes ».');
  }

  private render(message = ''): void {
    if (this.el.hidden) return;
    const { app } = this;
    clear(this.results);
    const reference = app.model?.sources[this.referenceIndex];
    this.status.textContent = message || federationBlocked(app) || (reference ? `Comparée à « ${reference.name} »` : 'Choisissez une autre version du même fichier, l’ancienne par exemple : ce qui a été ajouté, supprimé ou modifié depuis prend une couleur.');
    // Une fois l'autre version ouverte, en changer est un réglage.
    this.choose.classList.toggle('primary', !reference);
    this.choose.classList.toggle('wide', !reference);
    if (reference) this.settings.prepend(this.choose);
    else this.status.before(this.choose);
    this.settings.parentElement!.hidden = !reference;
    this.origins.textContent = this.shown?.header.join(' ') ?? '';
    this.run.disabled = this.controller !== null || app.mapOpen;
    const shown = this.shown;
    if (!shown) return;
    const { result, current, reference: before } = shown;
    const modified = [...new Set([...result.modified.properties, ...result.modified.geometry, ...result.modified.moved])];
    // Libellé, couleur, éléments, et compté dans la ligne de résumé même à zéro.
    const groups: [string, string, number[], boolean][] = [
      ['Ajoutés', COMPARE_COLORS.added, result.added, true],
      ['Supprimés', COMPARE_COLORS.removed, result.removed, true],
      ['Modifiés', COMPARE_COLORS.modified, modified.map((pair) => pair.current), true],
      ['Identifiant changé, sans doute les mêmes', COMPARE_COLORS.renamed, result.renamedIds.map((pair) => pair.current), true],
      ['Même forme, maillage différent', COMPARE_COLORS.unchanged, result.remeshed.map((pair) => pair.current), false],
      ['Forme approchée, non comparés', COMPARE_COLORS.unchanged, result.approximate.map((pair) => pair.current), false],
      ['Inchangés', COMPARE_COLORS.unchanged, result.unchanged.map((pair) => pair.current), true],
      ['Écarts dus à la conversion', COMPARE_COLORS.unchanged, result.conversion.map((pair) => pair.current), false],
      ['Identifiants en double, non comparés', COMPARE_COLORS.unchanged, [...result.duplicates.current, ...result.duplicates.reference], false],
    ];
    if (modified.length) this.results.append(h('p', { class: 'hint', text: `Parmi les modifiés : ${integer.format(result.modified.properties.length)} de propriétés, ${integer.format(result.modified.moved.length)} de place, ${integer.format(result.modified.geometry.length)} de forme.` }));
    for (const note of shown.notes) this.results.append(h('p', { class: 'hint warning', text: note }));
    const lists = h('div', { class: 'compare-lists' });
    const swatch = (color: string) => h('span', { class: 'compare-swatch', attrs: { style: `background:${color}` } });
    for (const [label, color, list, always] of groups) {
      if (list.length === 0) {
        if (always) lists.append(h('p', { class: 'compare-line' }, swatch(color), h('span', { text: label }), h('span', { class: 'count', text: '0' })));
        continue;
      }
      const rows = h('ol', { class: 'dimensions-list' });
      const removed = new Set([...result.removed, ...result.duplicates.reference]);
      for (const element of list.slice(0, MAX_ROWS)) {
        const side = removed.has(element) ? before : current;
        const row = h('button', { class: 'dimensions-row', attrs: { type: 'button' } },
          h('span', { class: 'dimensions-name', text: side.label(element) }), side.category ? h('span', { class: 'dimensions-values', text: side.category(element) }) : null);
        row.addEventListener('click', () => { app.select([element], 'panel'); app.fitTo([element]); });
        rows.append(h('li', {}, row));
      }
      lists.append(h('details', {},
        h('summary', {}, swatch(color), h('span', { text: label }), h('span', { class: 'count', text: integer.format(list.length) })),
        rows, list.length > MAX_ROWS ? h('p', { class: 'hint', text: `… et ${integer.format(list.length - MAX_ROWS)} autres, dans les exports.` }) : null,
        button(`Choisir ${list.length > 1 ? `ces ${integer.format(list.length)} éléments` : 'cet élément'}`, () => app.select(list, 'panel'), { class: 'small' })));
    }
    const save = (text: string, type: string, name: string) => download(new Blob([text], { type }), name);
    this.results.append(lists,
      h('div', { class: 'tool-row' },
        menu({ label: 'Exporter', icon: 'export', items: [
          { label: 'Tableau (CSV)', summary: 'Pour Excel ou un tableur', run: () => save(`\ufeff${compareCsv(result, current, before, shown.header)}`, 'text/csv', 'comparaison.csv') },
          { label: 'Données (JSON)', summary: 'Pour un autre logiciel', run: () => save(JSON.stringify(compareReport(result, current, before, shown.header), null, 2), 'application/json', 'comparaison.json') },
        ] }),
        button('Retirer les couleurs', () => this.clearColors(), { class: 'quiet' })));
    this.renderDetail();
  }

  /** Avant / après de l'élément sélectionné. */
  private renderDetail(): void {
    clear(this.detail);
    const shown = this.shown;
    if (!shown || this.el.hidden || this.app.selection.size !== 1) return;
    const [element] = this.app.selection;
    const { result, current, reference } = shown;
    const pairs = [...result.modified.properties, ...result.modified.geometry, ...result.modified.moved, ...result.unchanged, ...result.remeshed, ...result.approximate, ...result.renamedIds];
    const pair: ComparedPair | undefined = pairs.find((item) => pairElements(item, 'current').includes(element) || pairElements(item, 'reference').includes(element));
    let text = '';
    if (result.added.includes(element)) text = 'Ajouté dans cette version.';
    else if (result.removed.includes(element)) text = 'Supprimé dans cette version (dessiné depuis la référence).';
    else if (result.duplicates.current.includes(element) || result.duplicates.reference.includes(element)) text = 'Son identifiant est porté par un autre élément de la même maquette : il n’est pas comparé.';
    else if (!pair) return;
    const table = h('table', { class: 'compare-table' }, h('tr', {}, h('th', { text: 'Propriété' }), h('th', { text: 'Avant' }), h('th', { text: 'Après' })));
    const row = (path: string, change: ComparedPair['changes'][number]) => table.append(h('tr', {}, h('td', { text: path }), h('td', { text: change.before === undefined ? '(absente)' : formatValue(change.before) }), h('td', { text: change.after === undefined ? '(absente)' : formatValue(change.after) })));
    if (pair) {
      if (result.renamedIds.includes(pair)) text = `Identifiant changé : « ${reference.key(pair.reference)} » avant, « ${current.key(pair.current)} » après (probablement le même élément).`;
      if (pair.pieces) text = `Découpé en ${integer.format(pair.pieces.elements.length)} pièces : comparé comme son original.`;
      for (const change of pair.changes) row(change.path, change);
      for (const change of pair.conversion) row(`${change.path} (écart de conversion)`, change);
      table.append(h('tr', {}, h('td', { text: 'Géométrie' }), h('td', { text: '' }), h('td', { text: geometryText(pair) || 'identique' })));
    }
    this.detail.append(h('div', { class: 'tool-block' }, h('h3', { class: 'block-title', text: this.app.elementLabel(element) }), text && h('p', { class: 'hint', text }), pair && table));
  }
}
