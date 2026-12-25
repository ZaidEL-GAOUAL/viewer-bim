import type { ElementAppearance } from '../data/appearanceRules.ts';
import { checkDeliveryJob, exportSide, neededPaths, storeSide, type DeliveryFinding, type DeliveryResult, type DeliverySide, type GeneralCheck } from '../data/delivery.ts';
import { CHECK_LEVELS, QUESTIONS, STATUS_LABELS, deliveryLayer, deliveryQuestions, deliverySheets, deliverySummary, groupCount, notApplied, oncePerElement, parseTitledList, type DeliveryFacts, type DeliveryQuestion, type FindingGroup } from '../data/deliveryGroups.ts';
import { sourceIndexOf, sourceKey } from '../data/federation.ts';
import { PATH_SEP } from '../data/metadata.ts';
import { addObservations, locate, observationFromFailures } from '../data/observations.ts';
import starter from '../data/presets/controles-livraison.json' with { type: 'json' };
import ifcPreset from '../data/presets/quantites-ifc.json' with { type: 'json' };
import { mergePairs, pairsToJson, parseMappingFile, parsePairs, type NamePair } from '../data/propertyNames.ts';
import { parseIds, type RequirementRule } from '../data/requirements.ts';
import { sha256Of } from '../data/sha256.ts';
import { integer, megabytes, plural } from '../data/text.ts';
import { XLSX_TYPE, writeXlsx } from '../data/xlsx.ts';
import { capturePng } from '../engine/capture.ts';
import { withoutExtension } from '../engine/fileKinds.ts';
import { runSliced } from '../engine/sliced.ts';
import { IFC_CLASSES } from '../ifc/classes.ts';
import { CLASSIFICATION } from '../ifc/ifcData.ts';
import { IfcDataFile } from '../ifc/ifcDataClient.ts';
import { kindOf } from './addModel.ts';
import type { App } from './App.ts';
import { APP_VERSION, deliveryPdf } from './deliveryReport.ts';
import { button, clear, download, h, stored } from './dom.ts';
import { elementRef, elementsPoint, openFiles } from './elementRefs.ts';
import { fileCard, type FileCard } from './fileCard.ts';
import { icon, iconButton, labelButton } from './icons.ts';
import { badge, checkbox, confirm, dialog, field, menu } from './kit.ts';
import { authorName } from './ObservationsPanel.ts';

/** Lignes montrées par groupe ; le fichier Excel les a toutes. */
const MAX_ROWS = 100;
const LIST_KEY = 'viewer-bim.livraison.liste', PAIRS_KEY = 'viewer-bim.livraison.correspondances';
const STARTER = starter.lines.join('\n');
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** La date qu'un IFC dit de lui-même, telle qu'elle est écrite, sans la changer de fuseau : « 2026-12-20T10:00:00 » → « 20/12/2026 10:00 ». */
const dateOf = (iso: string): string => iso.replace(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}).*$/, '$3/$2/$1 $4');

/** Une maquette de la scène : son rang dans `Model.sources` (0 quand il n'y en a qu'une). */
interface Subject { index: number; name: string; ifc: boolean; reference: boolean }

interface Shown {
  result: DeliveryResult;
  questions: DeliveryQuestion[];
  subject: Subject | null;
  data: IfcDataFile | null;
  /** `App.revision` du contrôle : les éléments sont désignés par leur numéro. */
  revision: number;
  /** Le numéro, dans la vue, d'un élément de l'IFC : seulement quand cet IFC est affiché. */
  inView: Map<number, number>;
  /** Le numéro, dans la vue, de l'élément de la maquette qui a le même identifiant qu'un élément de l'IFC. */
  twins: Map<number, number>;
  requirements: string;
  rules: RequirementRule[];
  /** Règles de l'IDS qui n'ont pas pu être lues. */
  skipped: number;
  notes: string[];
}

/**
 * Carte « Contrôle avant livraison » : la maquette ouverte et l'IFC qui en sort, comparés sur les valeurs demandées (un IDS, une
 * liste tapée, ou la liste de départ). Le résultat est rangé par question : ce qui manque dans la maquette, ce qui n'est pas arrivé
 * dans l'IFC, ce qui n'a pas pu être vérifié, et l'état général de l'IFC. L'IFC est lu par `ifc/ifcDataWorker.ts`, sans sa
 * géométrie : jusqu'à 1 Go, et sans l'afficher. Rien ne quitte l'appareil.
 */
export class DeliveryPanel {
  readonly label = 'Contrôle avant livraison';
  readonly summary = 'Ce qui manque dans la maquette, ce qui s’est perdu à l’export IFC, et un rapport à joindre';
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly source = h('select', { attrs: { 'aria-label': 'Maquette à contrôler' } });
  private readonly sourceCard = fileCard({ label: 'Maquette', empty: 'Aucune maquette Revit ouverte : l’IFC sera contrôlé seul' }, this.source);
  private readonly ifcCard: FileCard;
  private readonly chooseIfc: HTMLButtonElement;
  private readonly askedCard: FileCard;
  private readonly list = h('textarea', { class: 'tool-text', attrs: { rows: '14', spellcheck: 'false' } });
  private readonly pairList = h('ul', { class: 'delivery-pairs' });
  private readonly paths = h('datalist', { attrs: { id: 'delivery-paths' } });
  private readonly status = h('p', { class: 'hint', attrs: { role: 'status' } });
  private readonly results = h('div', { class: 'requirement-results' });
  private readonly run: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private chosen: File | null = null;
  private data: IfcDataFile | null = null;
  private ids: { name: string; rules: RequirementRule[]; unsupported: string[]; skipped: number } | null = null;
  private pairs: NamePair[] = [];
  private controller: AbortController | null = null;
  private shown: Shown | null = null;
  private coloured = true;

  constructor(app: App) {
    this.app = app;
    this.list.value = stored.get(LIST_KEY) ?? STARTER;
    try {
      this.pairs = parsePairs(stored.get(PAIRS_KEY) ?? '{"pairs":[]}');
    } catch {
      // Correspondances illisibles : on repart sans.
    }
    const picker = (accept: string, use: (file: File) => void) => {
      const input = h('input', { attrs: { type: 'file', accept, hidden: '' } });
      input.addEventListener('change', () => {
        const [file] = input.files ?? [];
        input.value = '';
        if (file) use(file);
      });
      return input;
    };
    const ifcInput = picker('.ifc', (file) => {
      this.chosen = file;
      this.outdated();
      this.syncFiles();
    });
    const idsInput = picker('.ids,.xml', (file) => void this.openIds(file));
    const pairsInput = picker('.json,.txt', (file) => void this.importPairs(file));
    this.source.addEventListener('change', () => this.outdated());
    this.list.addEventListener('input', () => this.keepList());
    this.chooseIfc = button('Choisir…', () => ifcInput.click(), { class: 'quiet', title: 'Le fichier .ifc que vous allez envoyer, jusqu’à 1 Go' });
    this.ifcCard = fileCard({ label: 'IFC à envoyer' }, this.chooseIfc);
    this.askedCard = fileCard({ label: 'Valeurs demandées' }, menu({ label: 'Changer', look: 'quiet', bare: true, items: () => [
      { label: 'Ouvrir un fichier IDS…', summary: 'Le cahier des charges du projet', run: () => idsInput.click() },
      { label: this.ids ? 'Utiliser la liste plutôt que l’IDS' : 'Modifier la liste…', summary: this.ids ? undefined : 'Une règle par ligne', run: () => {
        if (!this.ids) return this.editList();
        this.ids = null;
        this.outdated();
        this.syncFiles();
      } },
    ] }));
    this.run = labelButton('check', 'Contrôler', () => void this.check(), { class: 'primary wide' });
    this.stop = button('Arrêter', () => this.controller?.abort(), { attrs: { hidden: '' } });
    this.el = h('section', { class: 'card tool-card delivery-card', attrs: { hidden: '', 'aria-label': this.label } },
      h('div', { class: 'file-cards' }, this.sourceCard, this.ifcCard, this.askedCard),
      this.results, this.status, this.run, this.stop,
      h('details', {}, h('summary', { text: 'Noms différents entre Revit et l’IFC' }), h('div', { class: 'tool-block' },
        h('p', { class: 'hint', text: 'Où lire dans la maquette une propriété de l’IFC qui y porte un autre nom. Le fichier de correspondance de l’export Revit (.txt) se lit aussi.' }),
        this.pairList, h('div', { class: 'tool-row' }, button('Importer…', () => pairsInput.click()), button('Enregistrer', () => download(new Blob([pairsToJson(this.pairs)], { type: 'application/json' }), 'correspondances-ifc.json'), { title: 'Un fichier à partager avec vos collègues' })))),
      this.paths, ifcInput, idsInput, pairsInput,
    );
    this.keepList();
    this.showPairs();
    app.on('model', () => {
      this.controller?.abort();
      this.shown = null;
      this.say('');
      clear(this.results);
      this.syncFiles();
    });
    app.on('metadata', () => {
      this.syncFiles();
      if (this.shown && this.shown.revision !== app.revision) this.outdated('La maquette a changé : relancez le contrôle.');
    });
  }

  toggle(open = this.el.hidden): boolean {
    this.el.hidden = !open;
    if (open) this.syncFiles();
    // Des couleurs sans leur légende n'aident personne : elles partent avec la carte et reviennent avec elle.
    if (this.shown) this.app.setTransient(open && this.coloured ? this.layer() : null);
    return open;
  }

  // --- Ce qui est contrôlé -------------------------------------------------------------------------------------------------------

  /** Les maquettes de la scène. */
  private subjects(): Subject[] {
    const { model, sourceName } = this.app;
    if (!model) return [];
    if (model.sources.length === 0) return [{ index: 0, name: sourceName, ifc: kindOf(sourceName) === 'ifc', reference: false }];
    return model.sources.map(({ name, kind, role }, index) => ({ index, name, ifc: kind === 'ifc', reference: role === 'reference' }));
  }

  /** L'IFC à lire : celui qu'on a choisi, à défaut celui qui est affiché. */
  private get ifcFile(): File | null {
    if (this.chosen) return this.chosen;
    const shown = this.subjects().find((subject) => subject.ifc && !subject.reference);
    return (shown && this.app.sourceFiles.get(shown.name)) ?? null;
  }

  private syncFiles(): void {
    const models = this.subjects().filter((subject) => !subject.ifc);
    const before = this.source.value;
    clear(this.source);
    for (const { index, name } of models) this.source.append(h('option', { text: name, attrs: { value: String(index) } }));
    const preferred = models.find(({ index }) => String(index) === before) ?? models.find((subject) => !subject.reference && kindOf(subject.name) === 'revit') ?? models[0];
    if (preferred) this.source.value = String(preferred.index);
    this.source.hidden = models.length < 2;
    this.sourceCard.set(models.length > 1 ? 'À choisir parmi celles qui sont ouvertes' : models[0]?.name ?? null);
    const file = this.ifcFile;
    this.ifcCard.set(file ? `${file.name}${file.size < 1e6 ? '' : ` (${megabytes(file.size)} Mo)`}` : null);
    this.chooseIfc.textContent = file ? 'Changer' : 'Choisir…';
    this.askedCard.set(this.requirementsName());
    this.syncRun();
    this.run.disabled = !file && models.length === 0;
    this.run.title = this.run.disabled ? 'Ouvrez une maquette ou choisissez un IFC' : '';
  }

  /** Tant qu'aucun résultat n'est à jour, contrôler est l'action principale ; ensuite, c'est le rapport. */
  private syncRun(): void {
    this.run.classList.toggle('primary', !this.shown);
    this.run.lastChild!.textContent = this.shown ? 'Relancer le contrôle' : this.ifcFile ? 'Contrôler' : 'Contrôler la maquette seule';
  }

  private requirementsName(): string {
    if (this.ids) return this.ids.name;
    return this.list.value.trim() === STARTER.trim() ? 'Liste du viewer' : 'Votre liste';
  }

  private keepList(): void {
    const own = this.list.value.trim() !== STARTER.trim();
    stored.set(LIST_KEY, own ? this.list.value : null);
    this.askedCard.set(this.requirementsName());
  }

  /** La liste s'enregistre à la frappe : le dialogue n'a qu'à se fermer. */
  private editList(): void {
    const before = this.list.value;
    dialog({
      title: 'Valeurs demandées', size: 'l',
      body: [field({ label: 'Règles', control: this.list, hint: 'Une par ligne : les éléments, une flèche, ce qu’ils doivent porter. Une ligne qui commence par « # » donne un titre. La liste du viewer est un point de départ : mettez-y le cahier des charges de votre projet.' })],
      actions: [{ label: 'Remettre la liste du viewer', run: () => { this.list.value = STARTER; this.keepList(); return false; } }, { label: 'Terminé', primary: true }],
      onClose: () => { if (this.list.value !== before) this.outdated(); },
    });
  }

  private async openIds(file: File): Promise<void> {
    try {
      const { title, rules, unsupported, skipped } = parseIds(await file.text(), {
        classProperty: ifcPreset.classProperty, predefinedTypeProperty: ifcPreset.predefinedTypeProperty,
        attributes: { ...ifcPreset.attributes, Name: 'Nom' }, materialProperty: 'Matériaux', classificationProperty: CLASSIFICATION,
      }, { classes: IFC_CLASSES.map(({ name, kind }) => ({ name, seen: kind === 'element' || name === 'IfcSpace' })) });
      this.ids = { name: title || file.name, rules, unsupported, skipped };
      this.outdated();
      this.say(rules.length === 0 ? 'Cet IDS ne contient aucune règle que le viewer sache vérifier.' : `IDS lu : ${plural(rules.length, 'règle')}${skipped > 0 ? `, ${plural(skipped, 'règle laissée de côté', 'règles laissées de côté')} (voir « À savoir » sous le résultat)` : ''}.`, rules.length === 0);
    } catch (error) {
      this.say(`« ${file.name} » : ${errorText(error)}`, true);
    }
    this.syncFiles();
  }

  private say(text: string, warning = false): void {
    this.status.textContent = text;
    this.status.hidden = !text;
    this.status.classList.toggle('warning', warning);
  }

  /** Le résultat affiché ne correspond plus à ce qui est choisi. */
  private outdated(text = this.shown ? 'Le choix a changé : relancez le contrôle.' : ''): void {
    if (this.shown) this.app.setTransient(null);
    this.shown = null;
    clear(this.results);
    this.say(text);
    this.syncRun();
  }

  // --- Correspondances -----------------------------------------------------------------------------------------------------------

  private setPairs(pairs: NamePair[]): void {
    this.pairs = pairs;
    stored.set(PAIRS_KEY, pairs.length > 0 ? pairsToJson(pairs) : null);
    this.showPairs();
  }

  private showPairs(): void {
    clear(this.pairList);
    for (const pair of this.pairs) {
      this.pairList.append(h('li', {}, h('span', { text: `${pair.required}, lue dans ${pair.source}` }),
        iconButton('close', `Retirer la correspondance de ${pair.required}`, () => { this.setPairs(this.pairs.filter((other) => other !== pair)); this.outdated(); })));
    }
    this.pairList.hidden = this.pairs.length === 0;
  }

  private async importPairs(file: File): Promise<void> {
    try {
      const added = /\.json$/i.test(file.name) ? parsePairs(await file.text()) : parseMappingFile(new Uint8Array(await file.arrayBuffer()));
      if (added.length === 0) throw new Error('aucune correspondance trouvée.');
      this.setPairs(mergePairs(this.pairs, added));
      this.outdated();
      this.say(`${plural(added.length, 'correspondance lue', 'correspondances lues')} dans « ${file.name} ».`);
    } catch (error) {
      this.say(`« ${file.name} » : ${errorText(error)}`, true);
    }
  }

  // --- Contrôle ------------------------------------------------------------------------------------------------------------------

  /** La maquette choisie, vue par le contrôle : ses éléments du fichier, sans les pièces des découpages ni les autres maquettes. */
  private sideOf(subject: Subject): DeliverySide {
    const { app } = this;
    const model = app.model!, source = model.sources[subject.index], main = subject.index === 0;
    return storeSide({
      name: subject.name, paths: app.store.paths,
      keys: source ? model.keys.map((key) => sourceKey(key, source)) : [...model.keys],
      label: (i) => app.elementLabel(i), props: (i) => app.store.propsOf(i),
      ignored: (i) => model.parents[i] >= 0 || (source !== undefined && sourceIndexOf(model, i) !== subject.index),
      // Ce que le fichier dit, pas une position corrigée ensuite sur la carte. Une maquette ajoutée ne garde ni l'un ni l'autre.
      levels: main ? app.levels : [], georeference: (main && app.metadata?.georeference) || null,
    });
  }

  private async check(alone = false): Promise<void> {
    const { app } = this;
    this.controller?.abort();
    const controller = (this.controller = new AbortController()), { signal } = controller;
    this.outdated('');
    const file = this.ifcFile, model = app.model, revision = app.revision;
    const subjects = this.subjects();
    const subject = alone ? null : subjects.find((item) => !item.ifc && String(item.index) === this.source.value) ?? null;
    if (!file && !subject) return;
    this.stop.hidden = false;
    this.run.disabled = true;
    try {
      const rules = this.ids ? this.ids.rules : parseTitledList(this.list.value);
      if (rules.length === 0) throw new Error(this.ids ? 'Cet IDS ne contient aucune règle que le viewer sache vérifier.' : 'La liste des valeurs demandées est vide.');
      if (file && this.data?.file !== file) {
        this.data?.close();
        this.data = null;
        this.say('Lecture de l’IFC…');
        this.data = await IfcDataFile.open(file, (progress) => this.say(`Lecture de l’IFC… ${Math.round(progress * 100)} %`), signal);
      }
      const data = file ? this.data : null;
      this.say('Contrôle…');
      const source = subject && this.sideOf(subject);
      const paths = data?.summary.paths.map(({ path }) => path) ?? [];
      const exported = data && exportSide({ name: data.file.name, ...data.summary, keys: data.keys, labels: data.labels, paths }, await data.load(neededPaths(rules, this.pairs, source, paths)));
      const result = await runSliced(checkDeliveryJob({ source, export: exported, rules, pairs: this.pairs }, 5000), (progress) => this.say(`Contrôle… ${Math.round(progress * 100)} %`), signal);
      if (signal.aborted || model !== app.model || revision !== app.revision) return;
      this.say('');
      if (source && data && result.matched === 0) {
        this.results.append(h('p', { class: 'hint warning', text: `Aucun élément commun : « ${data.file.name} » n’a pas les identifiants de « ${source.name} ». L’IFC vient sans doute d’une autre maquette, ou ses identifiants ont été refaits à l’export.` }),
          h('div', { class: 'tool-row' }, button('Contrôler l’IFC seul', () => void this.check(true))));
        return;
      }
      // L'IFC contrôlé est-il aussi à l'écran ? Ses éléments se cliquent alors dans la vue.
      const inView = new Map<number, number>();
      const opened = data && subjects.find((item) => item.ifc && app.sourceFiles.get(item.name) === data.file);
      if (opened && model) {
        const shownSource = model.sources[opened.index];
        const byKey = new Map<string, number>();
        for (let i = 0; i < model.count; i++) if (model.parents[i] < 0 && (!shownSource || sourceIndexOf(model, i) === opened.index)) byKey.set(sourceKey(model.keys[i], shownSource), i);
        data.keys.forEach((key, i) => {
          const element = byKey.get(key);
          if (element !== undefined) inView.set(i, element);
        });
      }
      const twins = new Map<number, number>();
      if (source && data) {
        const byKey = new Map(source.keys.flatMap((key, i) => (source.ignored?.(i) ? [] : [[key, i] as const])));
        data.keys.forEach((key, i) => {
          const element = byKey.get(key);
          if (element !== undefined) twins.set(i, element);
        });
      }
      this.shown = { result, questions: deliveryQuestions(result, !subject), subject, data, revision, inView, twins, rules, skipped: this.ids?.skipped ?? 0, requirements: this.requirementsName(), notes: [...this.notesOf(subject, data), ...result.notes] };
      this.render();
      if (this.coloured && !this.el.hidden) app.setTransient(this.layer());
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        if (this.controller === controller) this.say('Contrôle arrêté.');
      } else this.say(errorText(error), true);
    } finally {
      if (this.controller === controller) {
        this.stop.hidden = true;
        this.controller = null;
        this.syncFiles();
      }
    }
  }

  /** Ce qu'il faut savoir pour lire le résultat : montré dans la carte et repris dans le rapport. */
  private notesOf(subject: Subject | null, data: IfcDataFile | null): string[] {
    const notes: string[] = [];
    if (!this.ids && this.list.value.trim() === STARTER.trim()) notes.push('Les valeurs demandées sont celles de la liste du viewer, pas celles d’un cahier des charges.');
    for (const text of this.ids?.unsupported ?? []) notes.push(`IDS, point non vérifié : ${text}.`);
    if (data?.summary.truncated) notes.push('L’IFC s’arrête avant sa fin : le fichier est incomplet, seul ce qui a pu être lu est contrôlé.');
    if (subject) {
      if (kindOf(subject.name) === 'revit') notes.push('Le viewer lit les éléments de la maquette qui ont une forme 3D. Il ne distingue pas un paramètre vide d’un paramètre inexistant : les deux sont dits « absent ou vide ».');
      if (this.app.edits > 0) notes.push('Des propriétés ont été modifiées dans le viewer : ce sont ces valeurs qui sont comparées, pas celles du fichier d’origine.');
    }
    if (subject && !data) notes.push('Aucun IFC choisi : seule la maquette est contrôlée.');
    if (!subject && data) notes.push('Aucune maquette comparée : le contrôle dit ce qui manque dans l’IFC, pas d’où cela vient.');
    return notes;
  }

  // --- Dans la vue ---------------------------------------------------------------------------------------------------------------

  /** Le numéro, dans la vue, de l'élément d'un constat ; rien s'il n'y est pas. */
  private readonly elementOf = (finding: DeliveryFinding): number | undefined => (finding.source >= 0 ? finding.source : this.shown?.inView.get(finding.export));

  private layer(): Map<number, ElementAppearance> | null {
    const { shown } = this, { model } = this.app;
    if (!shown || !model || (!shown.subject && shown.inView.size === 0)) return null;
    const own = shown.subject ? Array.from({ length: model.count }, (_, i) => i).filter((i) => model.parents[i] < 0 && (model.sources.length === 0 || sourceIndexOf(model, i) === shown.subject!.index)) : [...shown.inView.values()];
    const layer = deliveryLayer(shown.questions, own, this.elementOf);
    // L'IFC affiché par-dessus la maquette la cacherait.
    if (shown.subject) for (const i of shown.inView.values()) layer.set(i, { opacity: 0 });
    // Un élément découpé est montré par ses pièces.
    model.parents.forEach((parent, i) => {
      const look = parent >= 0 ? layer.get(parent) : undefined;
      if (look) layer.set(i, look);
    });
    return layer;
  }

  private focus(elements: readonly number[]): void {
    this.app.select(elements, 'panel');
    this.app.fitTo([...elements]);
  }

  // --- Résultat ------------------------------------------------------------------------------------------------------------------

  private render(): void {
    const { app, results } = this, { result, questions, notes, skipped, data } = this.shown!;
    clear(results);
    clear(this.paths);
    for (const path of app.store.paths) this.paths.append(h('option', { attrs: { value: path } }));
    const { checked, sentence } = deliverySummary(result, questions, skipped);
    const wrong = questions.filter(({ id }) => id !== 'unknown'), total = wrong.reduce((sum, { count }) => sum + count, 0);
    if (total > 0) {
      const figure = integer.format(total);
      // Une seule question : la phrase dit le nombre, écrit en grand, et ce qu'il compte.
      const rest = wrong.length === 1 && sentence.startsWith(`${figure} `) ? sentence.slice(figure.length + 1).replace(/\.$/, '') : `${total > 1 ? 'valeurs' : 'valeur'} à reprendre`;
      results.append(h('p', { class: 'figure' }, h('strong', { text: figure }), h('span', { text: rest })));
    } else results.append(h('p', { class: 'figure' }, checked > 0 ? icon('done') : null, h('span', { text: sentence.replace(/\.$/, '') })));
    const line = (color: string, label: string, count: number) => h('li', {}, h('span', { class: 'compare-swatch', attrs: { style: `background:${color}` } }), h('span', { text: label }), h('strong', { text: integer.format(count) }));
    if (checked > 0) results.append(h('ul', { class: 'delivery-counts' }, ...questions.map(({ id, count }) => line(QUESTIONS[id].color, QUESTIONS[id].action, count)), line('#c9ccd1', 'Conforme', result.counts.ok)));
    const failing = wrong.flatMap(({ groups }) => groups).flatMap(({ findings }) => findings);
    const inView = new Set(failing.map(this.elementOf).filter((i) => i !== undefined));
    if (this.layer()) results.append(checkbox({ label: 'Montrer ces couleurs sur la maquette', look: 'switch', checked: this.coloured, onChange: (on) => {
      this.coloured = on;
      app.setTransient(on ? this.layer() : null);
    } }));
    results.append(labelButton('print', 'Créer le rapport (PDF)', () => void this.report(), { class: 'primary wide', title: 'Un rapport daté à joindre à l’envoi, avec la vue telle qu’elle est à l’écran' }),
      h('div', { class: 'tool-row' },
        button('Excel', () => void this.excel(), { title: 'Une ligne par constat, à filtrer' }),
        inView.size > 0 ? labelButton('pin', 'Créer des observations', () => void this.observations(), { title: `Une par élément à reprendre (${integer.format(inView.size)}), avec la liste de ses valeurs`, attrs: { 'data-module': 'chantier' } }) : null));
    // Une règle prévue pour une autre version d'IFC n'est pas jugée : elle est nommée ici, avant les résultats des autres.
    const aside = notApplied(result), asideCount = result.rules.filter((rule) => rule.notApplied).length;
    if (aside.length > 0) results.append(h('details', { attrs: asideCount <= 5 ? { open: '' } : {} }, h('summary', { text: plural(asideCount, 'règle non appliquée', 'règles non appliquées') }), h('ul', { class: 'hint warning' }, ...aside.map((text) => h('li', { text })))));
    if (notes.length > 0) results.append(h('details', {}, h('summary', {}, h('span', { text: 'À savoir' }), h('span', { class: 'count', text: String(notes.length) })), h('ul', { class: 'hint' }, ...notes.map((text) => h('li', { text })))));
    const empty = result.rules.filter((rule) => rule.idle);
    if (empty.length > 0) results.append(h('p', { class: 'hint', text: `Aucun élément concerné par : ${empty.map((rule) => rule.name).join(', ')}.` }));
    questions.forEach((question, i) => results.append(this.question(question, i < 2 && question.id !== 'unknown')));
    if (result.general.length > 0) {
      const alerts = result.general.filter((check) => check.level === 'attention').length;
      results.append(h('details', { class: 'delivery-question', attrs: alerts > 0 || questions.length === 0 ? { open: '' } : {} },
        h('summary', {}, h('span', { text: data ? 'L’IFC est-il en ordre ?' : 'Autres contrôles' }), h('span', { class: 'count', text: alerts > 0 ? plural(alerts, 'point à regarder', 'points à regarder') : 'rien à signaler' })),
        ...result.general.map((check) => this.general(check))));
    }
  }

  private question({ id, groups, count }: DeliveryQuestion, open: boolean): HTMLElement {
    const { title, color, help } = QUESTIONS[id];
    return h('details', { class: 'delivery-question', attrs: open ? { open: '' } : {} },
      h('summary', {}, h('span', { class: 'compare-swatch', attrs: { style: `background:${color}` } }), h('span', { text: title }), h('span', { class: 'count', text: integer.format(count) })),
      id === 'unknown' ? h('p', { class: 'hint', text: 'Ni bon ni mauvais : à vérifier autrement, ou à préciser ici.' }) : help ? h('p', { class: 'hint', text: help }) : null,
      ...groups.map((group) => this.group(group)));
  }

  private group(group: FindingGroup): HTMLElement {
    const { result, subject } = this.shown!;
    const [first] = group.findings, { sourceName } = result.detail(first);
    // Le nom que la personne connaît : celui de Revit s'il y en a un, celui de l'IFC sinon.
    const short = (path: string) => path.split(' ou ')[0].split(PATH_SEP).at(-1)!.replace(/ \(type\)$/, '');
    const name = group.property ? short(subject && sourceName ? sourceName : group.property) : '';
    const reason = first.reason === 'no-match' || first.reason === 'no-match-present' ? (first.reason === 'no-match' ? 'Correspondance inconnue, absent de l’IFC' : 'Correspondance inconnue, présent dans l’IFC') : result.detail(first).note && group.status === 'unknown' ? result.detail(first).note : STATUS_LABELS[group.status];
    const body = h('div', { class: 'delivery-body' });
    const el = h('details', { class: 'delivery-group' },
      h('summary', {}, h('span', { class: 'dimensions-name', text: group.property ? `${group.rule} : ${name}` : STATUS_LABELS[group.status] }),
        h('span', { class: 'dimensions-values', text: `${group.property ? `${reason}, ` : ''}${groupCount(group)}` })), body);
    // Des milliers d'éléments : leurs lignes ne sont écrites qu'à l'ouverture du groupe.
    el.addEventListener('toggle', () => { if (el.open && !body.firstChild) this.fill(body, group); });
    return el;
  }

  private fill(body: HTMLElement, group: FindingGroup): void {
    const { app } = this, { result } = this.shown!;
    const findings = oncePerElement(group.findings);
    if (group.property) body.append(h('p', { class: 'hint', text: `Propriété demandée : ${group.property} (${group.required}).${group.status === 'missing-source' ? ` Cherché dans la maquette sous : ${result.detail(group.findings[0]).sourceName}.` : ''}` }));
    const reason = group.findings[0].reason;
    if (this.shown!.subject && (reason === 'no-match' || reason === 'no-match-present')) body.append(this.chooser(group.property));
    const elements = findings.map(this.elementOf).filter((i) => i !== undefined);
    const marks = [...new Set(findings.map((finding) => result.placeOf(finding).mark).filter(Boolean))];
    body.append(h('div', { class: 'tool-row' },
      elements.length > 0 ? button(elements.length > 1 ? `Choisir ces ${integer.format(elements.length)} éléments` : 'Choisir cet élément', () => this.focus(elements), { class: 'small' }) : null,
      marks.length > 0 ? button('Copier les numéros Revit', () => void navigator.clipboard.writeText(marks.join(';')).then(() => app.toast(`${plural(marks.length, 'numéro copié', 'numéros copiés')} : dans Revit, « Sélectionner par ID ».`), () => app.toast('Le navigateur refuse la copie.', true)), { class: 'small', title: 'Pour « Sélectionner par ID » dans Revit' }) : null));
    const rows = h('ol', { class: 'dimensions-list' });
    for (const finding of findings.slice(0, MAX_ROWS)) {
      const detail = result.detail(finding), { mark, className, level } = result.placeOf(finding), element = this.elementOf(finding);
      const values = group.property
        ? [detail.sourceValue && `Maquette : ${detail.sourceValue}`, detail.exportValue && `IFC : ${detail.exportValue}`, group.status === 'unknown' ? '' : detail.note]
        : [className, level];
      const content = [h('span', { class: 'dimensions-name', text: result.labelOf(finding) || result.keyOf(finding) }), h('span', { class: 'dimensions-values', text: [...values, mark && `n° ${mark}`].filter(Boolean).join(', ') })];
      if (element === undefined) rows.append(h('li', {}, h('div', { class: 'dimensions-row', title: `Identifiant IFC ${result.keyOf(finding)}` }, ...content)));
      else {
        const row = h('button', { class: 'dimensions-row', attrs: { type: 'button' } }, ...content);
        row.addEventListener('click', () => this.focus([element]));
        rows.append(h('li', {}, row));
      }
    }
    body.append(rows);
    if (findings.length > MAX_ROWS) body.append(h('p', { class: 'hint', text: `… et ${integer.format(findings.length - MAX_ROWS)} autres, dans le fichier Excel.` }));
  }

  /** « Où est cette valeur dans la maquette ? » : le choix est gardé, et le contrôle relancé. */
  private chooser(property: string): HTMLElement {
    const input = h('input', { attrs: { type: 'text', list: this.paths.id, placeholder: 'Paramètre de la maquette', 'aria-label': `Paramètre de la maquette qui correspond à ${property}` } });
    return h('div', { class: 'tool-row' }, input, button('Utiliser', () => {
      const chosen = input.value.trim();
      if (!this.app.store.paths.includes(chosen)) {
        this.app.toast('Choisissez un paramètre de la liste.', true);
        return;
      }
      this.setPairs(mergePairs(this.pairs, [{ required: property, source: chosen }]));
      void this.check();
    }, { title: 'Garder cette correspondance et relancer le contrôle' }));
  }

  private general(check: GeneralCheck): HTMLElement {
    const { inView, twins } = this.shown!;
    const elements = check.source.length > 0 ? check.source : check.export.map((i) => twins.get(i) ?? inView.get(i)).filter((i) => i !== undefined);
    return h('div', { class: `delivery-check ${check.level}` },
      h('p', { class: 'dimensions-name', text: check.title }, check.level === 'attention' ? badge({ label: CHECK_LEVELS[check.level], tone: 'warning' }) : null),
      h('p', { class: 'dimensions-values', text: check.text }),
      check.lines.length > 0 ? h('details', { class: 'dimensions-values' }, h('summary', { text: 'Détail' }), h('ul', {}, ...check.lines.slice(0, MAX_ROWS).map((text) => h('li', { text })))) : null,
      elements.length > 0 && check.level !== 'ok' ? button(elements.length > 1 ? `Choisir ces ${integer.format(elements.length)} éléments` : 'Choisir cet élément', () => this.focus(elements), { class: 'small' }) : null);
  }

  // --- Sorties -------------------------------------------------------------------------------------------------------------------

  private get baseName(): string {
    const { data, subject } = this.shown!;
    return `${withoutExtension(data?.file.name ?? subject!.name)} - contrôle avant livraison`;
  }

  /** Les fichiers, avec leur taille et leur empreinte SHA-256 : le rapport parle de ces fichiers-là et d'aucun autre. */
  private async facts(shown: Shown): Promise<DeliveryFacts> {
    const { app } = this, { data, subject, result } = shown;
    const facts: [string, string][] = [['Date du contrôle', new Date().toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })], ['Outil', `Viewer BIM ${APP_VERSION}`]];
    const size = (file: File) => `${integer.format(file.size)} octets`;
    if (subject) {
      const file = app.sourceFiles.get(subject.name);
      facts.push(['Maquette', subject.name]);
      if (file) facts.push(['Taille de la maquette', size(file)], ['SHA-256 de la maquette', await sha256Of(file, (progress) => app.busy(`Empreinte de la maquette… ${Math.round(progress * 100)} %`), 1 << 20)]);
    }
    if (data) {
      app.busy('Empreinte de l’IFC…');
      const { application, schema, written } = data.summary;
      facts.push(['IFC', data.file.name], ['Taille de l’IFC', size(data.file)], ['SHA-256 de l’IFC', await data.sha256()], ['Schéma de l’IFC', schema], ['IFC écrit par', application || 'non précisé'], ['IFC écrit le', written ? dateOf(written) : 'non précisé']);
    }
    facts.push(['Valeurs demandées', `${shown.requirements} (${plural(shown.rules.length, 'règle')})`]);
    if (subject && data) facts.push(['Éléments communs', integer.format(result.matched)]);
    return facts;
  }

  /** Une sortie à la fois, avec son avancement ; le résultat est celui du moment où elle a commencé. */
  private async output(what: string, make: (shown: Shown) => Promise<Blob>, extension: string): Promise<void> {
    const { app, shown } = this;
    if (!shown) return;
    const name = `${this.baseName}.${extension}`;
    app.busy(`${what}…`);
    try {
      download(await make(shown), name);
    } catch (error) {
      app.toast(`${what} impossible : ${errorText(error)}`, true);
    } finally {
      app.busy(null);
    }
  }

  private report(): Promise<void> {
    return this.output('Rapport', async (shown) => {
      const { app } = this;
      let image: Blob | null = null;
      const layer = this.layer();
      if (layer) {
        // La vue de l'écran, avec les couleurs du contrôle même si elles sont éteintes.
        if (!this.coloured) app.setTransient(layer);
        try {
          image = await capturePng(app.viewer, 1600, 900, { background: '#ffffff' });
        } finally {
          if (!this.coloured) app.setTransient(null);
        }
      }
      const facts = await this.facts(shown);
      return deliveryPdf({ result: shown.result, questions: shown.questions, facts, notes: shown.notes, rules: shown.rules, skipped: shown.skipped, ifc: Boolean(shown.data), image, author: authorName() }, (text) => app.busy(text));
    }, 'pdf');
  }

  private excel(): Promise<void> {
    return this.output('Fichier Excel', async (shown) => new Blob([await writeXlsx(deliverySheets(shown.result, !shown.subject, await this.facts(shown), shown.notes))], { type: XLSX_TYPE }), 'xlsx');
  }

  /** Une observation par élément, avec ses valeurs à reprendre et ce qu'il y a à faire. */
  private async observations(): Promise<void> {
    const { app } = this, { result, questions } = this.shown!;
    const byElement = new Map<number, string[]>();
    for (const { id, groups } of questions) {
      if (id === 'unknown') continue;
      for (const finding of groups.flatMap((group) => group.findings)) {
        const element = this.elementOf(finding);
        if (element === undefined) continue;
        const { property, required, sourceValue, exportValue } = result.detail(finding);
        const lines = byElement.get(element) ?? [];
        // Un élément absent de l'IFC : une ligne suffit.
        const text = finding.status === 'not-exported' ? `${QUESTIONS[id].action} : élément absent de l’IFC` : `${QUESTIONS[id].action} : ${property} (${[id === 'type' && `demandé : ${required}`, sourceValue && `maquette : ${sourceValue}`, exportValue && `IFC : ${exportValue}`].filter(Boolean).join(', ')})`;
        if (!lines.includes(text)) lines.push(text);
        byElement.set(element, lines);
      }
    }
    if (byElement.size > 200 && !await confirm({ title: `Créer ${integer.format(byElement.size)} observations ?`, text: 'Une par élément à reprendre. Vous les retrouverez dans « Observations ».', action: 'Créer' })) return;
    const author = authorName() || 'Viewer BIM', now = new Date();
    const { lists, settings } = app.observations;
    const list = [...byElement].map(([element, lines]) => {
      const ref = elementRef(app, element), label = app.elementLabel(element) || ref.key;
      return {
        files: openFiles(app),
        ...observationFromFailures(ref, label, lines, elementsPoint(app, [element]), author, now, lists),
        title: `${label} : à reprendre avant livraison`, origin: `livraison:${ref.model}:${ref.key}`, location: locate(app.store.propsOf(element), settings),
      };
    });
    const { book, added } = addObservations(app.observations, list);
    app.setObservations(book);
    app.toast(added > 0 ? `${plural(added, 'observation créée', 'observations créées')} : ouvrez « Observations » pour les suivre.` : 'Ces éléments ont déjà leurs observations.');
  }
}
