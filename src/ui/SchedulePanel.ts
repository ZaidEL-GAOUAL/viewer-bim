import { DAY_MS, compileSchedule, evaluateSchedule, formatScheduleDate, parseSchedule, parseScheduleDate, scheduleFromMetadata, type CompiledSchedule, type MetadataScheduleOptions, type Schedule, type ScheduleFrame } from '../data/schedule.ts';
import type { App } from './App.ts';
import { IN_PROGRESS_HEX } from '../engine/elementState.ts';
import type { Model } from '../engine/Model.ts';
import { button, download, h } from './dom.ts';
import { icon, iconButton, labelButton } from './icons.ts';
import { dialog, field, menu, select } from './kit.ts';
import { integer, s } from '../data/text.ts';
import './schedule-panel.css';
import { buildScheduleTree, collectTaskElements, visibleScheduleRows, type ScheduleTree } from '../data/scheduleTree.ts';

const ROW = 32;
const STATUS = ['Hors planning', 'À venir', 'En cours', 'Terminé'];
const dateLabel = (day: number) => new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(day * DAY_MS));

/** Local construction playback. Tasks and links are separate from the immutable model. */
export class SchedulePanel {
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly body = h('div', { class: 'schedule-body', attrs: { hidden: '' } });
  private readonly title = h('h2', { class: 'schedule-title', text: 'Planning' });
  private readonly input = h('input', { attrs: { type: 'file', accept: '.json,application/json', hidden: '' } });
  private readonly summary = h('p', { class: 'schedule-summary' });
  private readonly empty: HTMLElement;
  private readonly controls = h('div', { class: 'schedule-controls', attrs: { hidden: '' } });
  private readonly play: HTMLButtonElement;
  private readonly date = h('input', { attrs: { type: 'date', 'aria-label': 'Date de simulation' } });
  private readonly slider = h('input', { attrs: { type: 'range', step: '1', 'aria-label': 'Date du planning' } });
  private readonly speed = select({ label: 'Vitesse de lecture', value: '7', options: [{ value: '1', label: '1 jour par seconde' }, { value: '7', label: '1 semaine par seconde' }, { value: '30', label: '1 mois par seconde' }] });
  /** Les éléments sans tâche restent montrés. */
  private context = true;
  private readonly gantt = h('div', { class: 'schedule-gantt', attrs: { hidden: '' } });
  private readonly ticks = h('div', { class: 'schedule-ticks' });
  private readonly scroll = h('div', { class: 'schedule-scroll', attrs: { role: 'region', 'aria-label': 'Tâches du planning', tabindex: '0' } });
  private readonly rows = h('div', { class: 'schedule-rows' });
  private readonly cursor = h('div', { class: 'schedule-cursor', attrs: { 'aria-hidden': 'true' } });
  private readonly example: HTMLButtonElement;
  private readonly more: HTMLElement;
  private compiled: CompiledSchedule | null = null;
  private model: Model | null = null;
  private source = '';
  private day = 0;
  private timer = 0;
  private elapsed = 0;
  private lastTick = 0;
  private ticket = 0;
  private taskState: Uint8Array = new Uint8Array();
  private frame: ScheduleFrame | undefined;
  private order: { index: number; depth: number; hasChildren: boolean }[] = [];
  private tree: ScheduleTree = { roots: [], children: new Map(), descendantTaskCounts: new Uint32Array() };
  private readonly collapsed = new Set<string>();
  private fadeFrame = 0;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private metadataMapping: MetadataScheduleOptions | null = null;
  private metadataNote = '';
  private bindingError = '';
  private selectedTask = -1;
  private readonly visibleRows = new Map<number, HTMLElement>();

  constructor(app: App) {
    this.app = app;
    this.play = labelButton('play', 'Lire', () => this.timer ? this.pause() : this.start(), { class: 'primary schedule-play' });
    this.reducedMotion.addEventListener('change', () => {
      if (this.reducedMotion.matches) { this.stopFade(); this.applyDay(); }
    });
    this.date.addEventListener('change', () => {
      try { this.seek(parseScheduleDate(this.date.value)); } catch { this.date.value = formatScheduleDate(this.day); }
    });
    this.slider.addEventListener('input', () => this.seek(Number(this.slider.value)));
    this.input.addEventListener('change', () => {
      const file = this.input.files?.[0]; this.input.value = '';
      if (file) void this.readFile(file);
    });
    this.example = button('Essayer avec un exemple', () => void this.loadExample(), { class: 'quiet', title: 'Des dates fictives, pour le petit bâtiment de démonstration' });
    this.example.hidden = true;
    const sources = [
      { label: 'Importer un planning…', summary: 'Un fichier .json', run: () => this.input.click() },
      { label: 'Lire les dates de la maquette…', summary: 'Deux propriétés donnent le début et la fin', run: () => this.mapMetadata() },
    ];
    this.empty = h('div', { class: 'schedule-empty' },
      h('p', { text: 'Reliez les tâches du chantier aux éléments : la maquette se construit au fil des dates.' }),
      h('div', { class: 'tool-row' },
        labelButton('folder', 'Importer un planning…', () => this.input.click(), { class: 'primary', title: 'Un fichier .json' }),
        button('Lire les dates de la maquette…', () => this.mapMetadata(), { title: 'Deux propriétés donnent le début et la fin' }),
        this.example,
        button('Enregistrer un modèle de fichier', () => this.download(), { class: 'quiet', title: 'Un planning d’exemple à remplir' })));
    this.controls.append(this.play, iconButton('start', 'Revenir au début', () => this.seek(this.minimum)),
      this.date, this.slider, this.speed);
    this.more = menu({ label: 'Autres actions du planning', title: 'Autres actions', look: 'icon', items: () => [
      ...(this.compiled ? [
        { label: 'Montrer les éléments sans tâche', checked: this.context, run: () => { this.context = !this.context; this.applyDay(); } },
        { label: 'Voir les liens avec la maquette…', run: () => this.showLinks() },
        { label: 'Enregistrer le planning', run: () => this.download() },
        { heading: 'Changer de planning' },
      ] : []),
      ...sources,
      ...(this.compiled ? [{ label: 'Retirer le planning', danger: true, run: () => this.clear() }] : []),
    ] });
    this.scroll.append(this.ticks, this.rows, this.cursor);
    this.scroll.addEventListener('scroll', () => this.renderRows());
    this.gantt.append(this.scroll);
    this.body.append(this.empty, this.controls, this.summary, this.gantt);
    this.el = h('section', { class: 'schedule-panel', attrs: { 'aria-label': 'Planning 4D' } },
      h('div', { class: 'schedule-heading' }, this.title, this.more, iconButton('close', 'Fermer le planning', () => this.setOpen(false))), this.body, this.input);
    this.el.style.setProperty('--schedule-in-progress', IN_PROGRESS_HEX);
    new ResizeObserver(() => this.renderRows()).observe(this.scroll);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
    app.on('model', () => {
      if (this.model && this.model !== app.model) this.clear();
      this.model = app.model;
      this.example.hidden = app.fileName !== 'demo.glb';
      this.rebind();
    });
    app.on('metadata', () => this.rebind());
  }

  /** Invalid imports leave the previous planning and view untouched. */
  loadJson(raw: unknown, source = 'Planning JSON'): void {
    this.loadSchedule(parseSchedule(raw), source);
  }

  /** Un planning déjà lu et validé (par `parseSchedule`). */
  loadSchedule(schedule: Schedule, source: string): void {
    const compiled = compileSchedule(schedule, this.app.model?.keys ?? [], this.app.store);
    this.ticket++; this.pause(); this.stopFade();
    this.compiled = compiled; this.frame = undefined; this.model = this.app.model; this.source = source;
    this.metadataMapping = null; this.metadataNote = ''; this.bindingError = '';
    this.day = this.minimum; this.selectedTask = -1;
    this.collapsed.clear();
    for (const { task } of compiled.tasks) if (task.parentId) this.collapsed.add(task.parentId);
    this.render(); this.setOpen(true);
  }

  private async readFile(file: File): Promise<void> {
    const ticket = ++this.ticket, model = this.app.model;
    try {
      const raw: unknown = JSON.parse(await file.text());
      if (ticket !== this.ticket || model !== this.app.model) return;
      this.loadJson(raw, file.name);
    } catch (error) { if (ticket === this.ticket) this.app.toast(error instanceof Error ? error.message : String(error), true); }
  }

  private async loadExample(): Promise<void> {
    const ticket = ++this.ticket, model = this.app.model;
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}samples/demo-planning.json`);
      if (!response.ok) throw new Error('Planning d’exemple indisponible.');
      const data: unknown = await response.json();
      if (ticket === this.ticket && model === this.app.model) this.loadJson(data, 'Exemple, dates fictives');
    } catch (error) { if (ticket === this.ticket) this.app.toast(String(error), true); }
  }

  private get minimum(): number { return Math.max(parseScheduleDate('0001-01-01'), (this.compiled?.startDay ?? 1) - 1); }
  private get maximum(): number { return Math.min(parseScheduleDate('9999-12-31'), (this.compiled?.endDay ?? -1) + 1); }

  /** Déplie le planning (depuis le rail). */
  show(): void { this.setOpen(true); }

  private setOpen(open: boolean): void {
    this.body.hidden = !open;
    if (!open) { this.pause(); this.stopFade(); this.app.model?.state.setSchedule(null); this.app.viewer.invalidate(); }
    else { this.applyDay(); this.renderRows(); }
  }

  private clear(): void {
    this.ticket++; this.pause(); this.stopFade(); this.compiled = null; this.frame = undefined; this.metadataMapping = null; this.metadataNote = ''; this.bindingError = ''; this.collapsed.clear();
    this.app.model?.state.setSchedule(null); this.app.viewer.invalidate();
    this.render();
  }

  private rebind(): void {
    if (!this.compiled) return;
    this.pause(); this.stopFade();
    try {
      let schedule = this.compiled.schedule;
      if (this.metadataMapping && this.app.model) {
        const result = scheduleFromMetadata(this.app.model.keys, this.app.store, this.metadataMapping);
        if (!result.schedule) throw new Error('Les propriétés choisies ne contiennent plus de dates utilisables.');
        schedule = result.schedule;
        this.metadataNote = this.mappingNotice(result.report);
      }
      this.compiled = compileSchedule(schedule, this.app.model?.keys ?? [], this.app.store); this.frame = undefined;
      this.bindingError = '';
      this.day = Math.max(this.minimum, Math.min(this.maximum, this.day));
      this.render(); this.applyDay();
    } catch (error) {
      // Keep the mapping for undo, but never simulate stale dates after a metadata edit.
      this.bindingError = error instanceof Error ? error.message : String(error);
      this.app.model?.state.setSchedule(null); this.app.viewer.invalidate(); this.render();
    }
  }

  private seek(day: number): void {
    this.pause();
    if (!this.compiled || !Number.isFinite(day)) return;
    this.day = Math.max(this.minimum, Math.min(this.maximum, Math.floor(day)));
    this.applyDay(true);
  }

  private start(): void {
    if (!this.compiled || this.bindingError) return;
    if (this.day >= this.maximum) this.day = this.minimum;
    this.elapsed = 0; this.lastTick = performance.now();
    this.applyDay();
    this.play.replaceChildren(icon('pause'), 'Pause');
    this.timer = window.setInterval(() => {
      const now = performance.now();
      this.elapsed += (now - this.lastTick) / 1000 * Number(this.speed.value); this.lastTick = now;
      if (this.elapsed < 1) return;
      const days = Math.floor(this.elapsed); this.elapsed -= days;
      this.day = Math.min(this.maximum, this.day + days); this.applyDay(true);
      if (this.day >= this.maximum) this.pause();
    }, 100);
  }

  private pause(): void {
    window.clearInterval(this.timer); this.timer = 0;
    this.play.replaceChildren(icon('play'), 'Lire');
  }

  private stopFade(): void {
    cancelAnimationFrame(this.fadeFrame); this.fadeFrame = 0;
  }

  private animateFade(): void {
    const model = this.app.model;
    if (this.fadeFrame || !model?.state.hasScheduleFade) return;
    this.fadeFrame = requestAnimationFrame((now) => {
      this.fadeFrame = 0;
      if (model !== this.app.model || this.body.hidden) return;
      const active = model.state.advanceScheduleFade(now);
      this.app.viewer.invalidate();
      if (active) this.animateFade();
    });
  }

  private applyDay(animate = false): void {
    if (!this.compiled || this.bindingError) return;
    const state = evaluateSchedule(this.compiled, this.day, this.frame); this.frame = state;
    this.taskState = state.tasks;
    if (!this.context) for (let i = 0; i < state.elements.length; i++) if (state.elements[i] === 0) state.elements[i] = 1;
    this.app.model?.state.setSchedule(!this.body.hidden ? state.elements : null, { animate: animate && !this.reducedMotion.matches, nowMs: performance.now() });
    this.animateFade();
    this.app.viewer.invalidate();
    this.date.value = formatScheduleDate(this.day); this.slider.value = String(this.day);
    this.slider.setAttribute('aria-valuetext', dateLabel(this.day));
    this.cursor.style.left = `calc(var(--task-width) + (100% - var(--task-width)) * ${(this.day - this.minimum) / (this.maximum - this.minimum + 1)})`;
    for (const [index, row] of this.visibleRows) {
      row.dataset.status = String(this.taskState[index]);
      row.title = this.describe(index);
    }
  }

  private render(): void {
    const compiled = this.compiled;
    this.more.hidden = !compiled;
    this.empty.hidden = !!compiled; this.controls.hidden = this.gantt.hidden = this.summary.hidden = !compiled;
    this.title.textContent = compiled ? compiled.schedule.name || this.source : 'Planning';
    for (const control of [this.play, this.date, this.slider]) control.disabled = !!this.bindingError;
    this.summary.replaceChildren(); this.rows.replaceChildren(); this.visibleRows.clear();
    if (!compiled) return;
    if (this.bindingError) this.summary.append(h('span', { text: `Simulation suspendue : ${this.bindingError}`, attrs: { role: 'status' } }));
    const { report } = compiled;
    this.tree = buildScheduleTree(compiled.tasks);
    const groups = this.tree.children.size, tasks = compiled.tasks.length - groups;
    const swatch = (status: number, text: string) => h('span', { class: 'schedule-key', attrs: { 'data-status': String(status) } }, text);
    this.summary.append(
      h('span', { text: `${integer.format(tasks)} tâche${s(tasks)}${groups ? ` en ${integer.format(groups)} groupe${s(groups)}` : ''}, ${integer.format(report.linkedElementCount)} élément${report.linkedElementCount > 1 ? 's reliés' : ' relié'}, ${integer.format(report.unlinkedElementCount)} sans tâche` }),
      swatch(1, 'À venir, masqué'), swatch(2, 'En cours'), swatch(3, 'Terminé'));
    if (this.metadataNote) this.summary.append(h('span', { text: this.metadataNote }));
    this.date.min = formatScheduleDate(this.minimum); this.date.max = formatScheduleDate(this.maximum);
    this.slider.min = String(this.minimum); this.slider.max = String(this.maximum);
    this.ticks.replaceChildren(h('span', { class: 'schedule-tick-label', text: 'Tâche' }));
    const scale = h('div', { class: 'schedule-scale' });
    const days = new Set(Array.from({ length: 5 }, (_, i) => Math.round(this.minimum + i / 4 * (this.maximum - this.minimum))));
    for (const day of days) scale.append(h('span', { text: dateLabel(day), attrs: { style: `left:${(day - this.minimum) / (this.maximum - this.minimum + 1) * 100}%` } }));
    this.ticks.append(scale);
    this.layoutRows();
    this.scroll.scrollTop = 0; this.applyDay(); this.renderRows();
  }

  private layoutRows(): void {
    if (!this.compiled) return;
    const collapsedIndices = new Set<number>();
    this.compiled.tasks.forEach(({ task }, index) => { if (this.collapsed.has(task.id)) collapsedIndices.add(index); });
    this.order = visibleScheduleRows(this.tree, collapsedIndices);
    this.rows.style.height = `${this.order.length * ROW}px`;
    this.cursor.style.height = `${this.order.length * ROW}px`;
  }

  /** Only the visible Gantt rows exist in the DOM, including for large schedules. */
  private renderRows(): void {
    if (!this.compiled || this.body.hidden) return;
    this.rows.replaceChildren(); this.visibleRows.clear();
    const start = Math.max(0, Math.floor(this.scroll.scrollTop / ROW) - 2);
    const end = Math.min(this.order.length, start + Math.ceil(this.scroll.clientHeight / ROW) + 5);
    const duration = this.maximum - this.minimum + 1;
    for (let at = start; at < end; at++) {
      const { index, depth, hasChildren } = this.order[at], { task, startDay, endDay, elements } = this.compiled.tasks[index];
      const descendants = this.tree.descendantTaskCounts[index];
      const count = hasChildren ? `${descendants} tâche${s(descendants)}` : `${elements.length} élément${s(elements.length)}`;
      const row = h('div', { class: `schedule-row${hasChildren ? ' schedule-group' : ''}${this.selectedTask === index ? ' selected' : ''}`, attrs: { style: `top:${at * ROW}px` } });
      const select = button('', () => {
        if (this.bindingError) return;
        this.selectedTask = index; this.seek(startDay);
        this.app.select(hasChildren ? collectTaskElements(this.tree, this.compiled!.tasks, index) : elements, 'panel'); this.renderRows();
      }, { class: 'schedule-row-select', attrs: { 'aria-label': `${task.name}, ${count}`, 'aria-pressed': String(this.selectedTask === index) } });
      row.title = this.describe(index);
      select.disabled = !!this.bindingError;
      row.dataset.status = String(this.taskState[index]);
      select.append(h('span', { class: 'schedule-task-name', attrs: { style: `padding-left:${32 + Math.min(depth, 10) * 14}px` } }, h('span', { text: task.name }), h('span', { class: 'count', text: count })),
        h('span', { class: 'schedule-track' }, h('span', { class: 'schedule-bar', attrs: { style: `left:${(startDay - this.minimum) / duration * 100}%;width:${(endDay - startDay + 1) / duration * 100}%` } })));
      row.append(select);
      if (hasChildren) {
        const folded = this.collapsed.has(task.id);
        const expand = iconButton('next', `${folded ? 'Déplier' : 'Replier'} ${task.name}`, () => {
          if (folded) this.collapsed.delete(task.id); else this.collapsed.add(task.id);
          this.layoutRows(); this.renderRows();
          this.visibleRows.get(index)?.querySelector<HTMLButtonElement>('.schedule-expand')?.focus({ preventScroll: true });
        });
        expand.classList.add('schedule-expand');
        expand.setAttribute('aria-expanded', String(!folded));
        expand.style.left = `${4 + Math.min(depth, 10) * 14}px`;
        row.append(expand);
      }
      this.rows.append(row); this.visibleRows.set(index, row);
    }
  }

  /** La bulle d'une tâche : son nom, ses dates, où elle en est. */
  private describe(index: number): string {
    const { task, startDay, endDay } = this.compiled!.tasks[index];
    return `${task.name}, du ${dateLabel(startDay)} au ${dateLabel(endDay)} : ${STATUS[this.taskState[index]].toLowerCase()}`;
  }

  private showLinks(): void {
    if (!this.compiled) return;
    const { report } = this.compiled;
    const some = (ids: readonly string[]) => `${ids.slice(0, 100).join(', ')}${ids.length > 100 ? '…' : ''}`;
    const line = (title: string, text: string) => h('div', {}, h('h3', { class: 'block-title', text: title }), h('p', { class: 'hint', text }));
    dialog({
      title: 'Liens avec la maquette',
      text: this.app.model ? `${integer.format(report.linkedElementCount)} éléments reliés à une tâche, ${integer.format(report.unlinkedElementCount)} sans tâche. ${integer.format(report.multipleTaskElementCount)} éléments ont plusieurs tâches : ils restent visibles entre deux.` : 'Ouvrez la maquette pour voir ses liens avec le planning.',
      body: [
        report.unlinkedTaskIds.length ? line('Tâches sans élément', some(report.unlinkedTaskIds)) : null,
        report.unknownElementIds.length ? line(`Identifiants introuvables dans la maquette (${integer.format(report.unknownElementIds.length)})`, some(report.unknownElementIds)) : null,
        h('p', { class: 'hint', text: 'Un élément se relie par son identifiant exact, ou par la valeur d’une propriété. Une tâche qui en contient d’autres les range ; elle ne reprend pas leurs éléments.' }),
      ],
      actions: [{ label: 'Fermer', primary: true }],
    });
  }

  private mappingNotice(report: ReturnType<typeof scheduleFromMetadata>['report']): string {
    const parts = ([[report.missingDateIds.length, 'éléments sans dates'], [report.invalidDateIds.length, 'dates invalides'], [report.missingTaskIdIds.length, 'éléments sans code de tâche'], [report.conflictingTaskIds.length, 'tâches écartées, dates contradictoires']] as const).filter(([count]) => count > 0);
    return parts.map(([count, what]) => `${integer.format(count)} ${what}`).join(', ');
  }

  private mapMetadata(): void {
    if (!this.app.model || !this.app.store.paths.length) { this.app.toast('Ouvrez une maquette et ses propriétés pour choisir les dates.'); return; }
    const { paths } = this.app.store;
    const start = field({ label: 'Début de la tâche', control: select({ options: paths, empty: 'Choisir une propriété…' }) });
    const end = field({ label: 'Fin de la tâche', control: select({ options: paths, empty: 'Choisir une propriété…' }) });
    const id = field({ label: 'Code de la tâche', optional: true, control: select({ options: paths, empty: 'Une tâche par élément' }), hint: 'Les éléments de même code forment une seule tâche.' });
    dialog({
      title: 'Planning depuis la maquette', text: 'Choisissez les propriétés qui portent les dates, écrites AAAA-MM-JJ.', body: [start, end, id],
      actions: [{ label: 'Annuler' }, { label: 'Créer le planning', primary: true, run: () => {
        for (const property of [start, end]) if (!property.control.value) {
          property.setError('Choisissez une propriété.');
          property.control.focus();
          return false;
        }
        this.fromMetadata({ startProperty: start.control.value, endProperty: end.control.value, ...(id.control.value ? { taskIdProperty: id.control.value } : {}) });
      } }],
    });
  }

  /**
   * Le panneau tel qu'il est (fermé, vide, ou un autre planning) ; la fonction rendue y revient, si `opened` (ouvert
   * ensuite par `fromMetadata`) est toujours le planning affiché : annuler ses dates ne laisse pas un planning sans dates.
   */
  snapshot(opened: MetadataScheduleOptions): () => void {
    const schedule = this.compiled?.schedule ?? null, source = this.source, mapping = this.metadataMapping, open = !this.body.hidden;
    return () => {
      if (this.metadataMapping !== opened) return;
      if (schedule) {
        this.loadSchedule(schedule, source);
        // Un planning tiré des métadonnées se relit sur les valeurs revenues.
        if (mapping) { this.metadataMapping = mapping; this.rebind(); }
      } else this.clear();
      this.setOpen(open);
    };
  }

  /** Opens the planning built from date properties, kept in sync with later edits. Returns the task count. */
  fromMetadata(mapping: MetadataScheduleOptions): number {
    if (!this.app.model) throw new Error('Ouvrez une maquette pour créer le planning.');
    const result = scheduleFromMetadata(this.app.model.keys, this.app.store, mapping);
    if (!result.schedule) throw new Error(`Aucune tâche utilisable. ${this.mappingNotice(result.report)}`);
    this.loadJson(result.schedule, 'Dates de la maquette'); this.metadataMapping = mapping; this.metadataNote = this.mappingNotice(result.report);
    this.render();
    return result.schedule.tasks.length;
  }

  private download(): void {
    const template: Schedule = { version: 1, name: 'Planning de construction', tasks: [{ id: 'T001', name: 'Exemple de tâche', start: '2026-01-05', end: '2026-01-16', match: { property: 'Planning / Code tâche', values: ['T001'] } }] };
    const blob = new Blob([JSON.stringify({ type: 'bim-schedule', ...(this.compiled?.schedule ?? template) }, null, 2)], { type: 'application/json' });
    download(blob, this.compiled ? 'planning.json' : 'planning-modele.json');
  }
}
