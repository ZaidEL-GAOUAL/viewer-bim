import { QUANTITIES, QUANTITY_LABELS, computeQuantities, quantityUpdates, type ElementQuantities, type QuantityName, type QuantityPreset } from '../engine/quantities.ts';
import { UNDEFINED_LABEL } from '../data/metadata.ts';
import groupPreset from '../data/presets/quantites-groupe.json' with { type: 'json' };
import ifcPreset from '../data/presets/quantites-ifc.json' with { type: 'json' };
import { groupPaths, quantitySheets, type QuantityRow } from '../data/quantitySheets.ts';
import { integer, plural } from '../data/text.ts';
import { XLSX_TYPE, writeXlsx } from '../data/xlsx.ts';
import { withoutExtension } from '../engine/fileKinds.ts';
import type { App } from './App.ts';
import { button, clear, download, h } from './dom.ts';
import { labelButton } from './icons.ts';
import { checkbox, field } from './kit.ts';

const PRESETS = [groupPreset as QuantityPreset, ifcPreset as QuantityPreset];

/**
 * Carte « Quantités » : longueur, largeur, hauteur, emprise, surfaces et volume calculés depuis la forme affichée
 * (valeurs nettes), écrits dans les propriétés choisies par un préréglage. Les valeurs déjà renseignées sont gardées, sauf
 * « Remplacer ». Une seule étape annulable ; le compte rendu dit ce qui a été écrit et ce qui ne l'a pas été. « Exporter vers
 * Excel » donne les mêmes quantités, élément par élément et par niveau et type, sans rien écrire dans les propriétés.
 */
export class QuantitiesPanel {
  readonly label = 'Quantités';
  readonly summary = 'Longueurs, surfaces et volumes, vers Excel ou dans les propriétés';
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly scope = h('select', {},
    h('option', { text: 'Tout ce qui est affiché', attrs: { value: 'visible' } }), h('option', { text: 'Les éléments choisis', attrs: { value: 'selection' } }));
  private readonly preset = h('select', {}, ...PRESETS.map((preset, i) => h('option', { text: preset.name, attrs: { value: String(i) } })));
  private readonly mapping = h('div', { class: 'quantity-mapping' });
  private readonly overwrite = checkbox({ label: 'Remplacer les valeurs déjà écrites' });
  private readonly run: HTMLButtonElement;
  private readonly excel: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private readonly report = h('p', { class: 'hint', attrs: { role: 'status' } });
  private readonly targets = new Map<QuantityName, HTMLInputElement>();
  private controller: AbortController | null = null;

  constructor(app: App) {
    this.app = app;
    this.run = button('Calculer et écrire', () => void this.compute());
    this.excel = labelButton('export', 'Exporter vers Excel', () => void this.exportExcel(), { class: 'primary wide' });
    this.stop = button('Arrêter', () => this.controller?.abort(), { attrs: { hidden: '' } });
    this.preset.addEventListener('change', () => this.renderMapping());
    this.el = h('section', { class: 'card tool-card', attrs: { hidden: '', 'aria-label': this.label } },
      field({ label: 'Éléments à mesurer', control: this.scope }),
      this.excel,
      h('p', { class: 'hint', text: 'Le détail par élément, puis les totaux par niveau et par type. Longueurs, surfaces et volumes sont mesurés sur la forme, ouvertures déduites.' }),
      this.stop, this.report,
      h('details', {}, h('summary', { text: 'Écrire dans les propriétés' }), h('div', { class: 'tool-block' },
        field({ label: 'Où les écrire', control: this.preset }),
        this.mapping, this.overwrite, this.run)),
    );
    this.renderMapping();
  }

  toggle(open = this.el.hidden): boolean {
    this.el.hidden = !open;
    if (open) this.scope.value = this.app.selection.size > 0 ? 'selection' : 'visible';
    return open;
  }

  /** Le groupe se règle quantité par quantité ; les quantités de base IFC dépendent de la classe : elles sont données telles quelles. */
  private renderMapping(): void {
    clear(this.mapping);
    this.targets.clear();
    const preset = PRESETS[Number(this.preset.value)];
    if (preset.targets) {
      for (const quantity of QUANTITIES) {
        const path = Object.entries(preset.targets).find(([, value]) => value === quantity)?.[0] ?? '';
        const input = h('input', { attrs: { type: 'text', value: path, placeholder: 'Ne pas écrire' } });
        this.targets.set(quantity, input);
        this.mapping.append(field({ label: QUANTITY_LABELS[quantity], control: input }));
      }
    } else {
      const classes = Object.entries(preset.classes ?? {});
      this.mapping.append(h('p', { class: 'hint', text: `Selon la classe de l’élément (« ${preset.classProperty} ») : ${classes.map(([name, entry]) => `${name}, ${entry.group}`).join(' ; ')}. Les autres classes ne sont pas concernées.` }));
    }
  }

  private currentPreset(): QuantityPreset {
    const preset = PRESETS[Number(this.preset.value)];
    if (!preset.targets) return preset;
    const targets: Record<string, QuantityName> = {};
    for (const [quantity, input] of this.targets) if (input.value.trim()) targets[input.value.trim()] = quantity;
    return { ...preset, targets };
  }

  /** Les quantités des éléments choisis, ou null (rien à calculer, arrêt, modèle changé) : la phrase est alors déjà écrite. */
  private async measure(): Promise<Map<number, ElementQuantities | null> | null> {
    const { app } = this;
    const model = app.model;
    if (!model) return null;
    const indices = this.scope.value === 'selection' ? [...app.selection] : Array.from({ length: model.count }, (_, i) => i).filter((i) => model.state.isRendered(i));
    if (indices.length === 0) {
      this.report.textContent = this.scope.value === 'selection' ? 'Choisissez d’abord des éléments.' : 'Aucun élément affiché.';
      return null;
    }
    const keys = indices.map((index) => model.keys[index]);
    const controller = (this.controller = new AbortController());
    this.run.disabled = this.excel.disabled = true;
    this.stop.hidden = false;
    try {
      const results = await computeQuantities(model, indices, (progress) => (this.report.textContent = `Calcul… ${Math.round(progress * 100)} %`), controller.signal);
      // Un découpage pendant le calcul renumérote les pièces : rien n'est écrit sur des numéros périmés.
      if (model === app.model && indices.every((index, k) => model.keys[index] === keys[k])) return results;
      this.report.textContent = 'Le modèle a changé pendant le calcul : relancez-le.';
    } catch (error) {
      this.report.textContent = controller.signal.aborted ? 'Calcul arrêté : rien n’a été écrit.' : `Calcul impossible : ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.controller = null;
      this.run.disabled = this.excel.disabled = false;
      this.stop.hidden = true;
    }
    return null;
  }

  private async compute(): Promise<void> {
    const { app } = this;
    const results = await this.measure();
    if (!results) return;
    try {
      const { updates, report } = quantityUpdates(app.store, results, this.currentPreset(), this.overwrite.control.checked);
      if (updates.length > 0) app.editProperties(updates);
      const parts = [`${plural(report.filled, 'valeur écrite', 'valeurs écrites')} sur ${plural(results.size, 'élément')}`];
      if (report.present) parts.push(`${plural(report.present, 'déjà renseignée', 'déjà renseignées')} et gardée${report.present > 1 ? 's' : ''}`);
      if (report.notComputable) parts.push(`${plural(report.notComputable, 'élément')} sans géométrie`);
      if (report.unmatched) parts.push(`${plural(report.unmatched, 'élément')} d’une classe sans quantités de base`);
      if (report.approximate) parts.push(`${plural(report.approximate, 'élément')} à forme approchée, ${report.approximate > 1 ? 'mesurés sur leur' : 'mesuré sur sa'} boîte englobante : « indicatif »`);
      if (report.locked) parts.push(`${integer.format(report.locked)} verrouillée${report.locked > 1 ? 's' : ''} par le fichier`);
      this.report.textContent = `${parts.join(', ')}.${updates.length > 0 ? ' Ctrl+Z annule tout en une fois.' : ''}`;
    } catch (error) {
      this.report.textContent = `Calcul impossible : ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private async exportExcel(): Promise<void> {
    const { app } = this;
    const model = app.model;
    const results = await this.measure();
    if (!model || !results) return;
    try {
      const paths = groupPaths(app.store.paths);
      const read = (index: number, path: string | undefined): string => {
        const text = path ? app.store.displayValue(index, path) : UNDEFINED_LABEL;
        return text === UNDEFINED_LABEL ? '' : text;
      };
      const rows: QuantityRow[] = [...results].map(([index, quantities]) => ({
        key: model.keys[index], label: app.store.labelOf(index) ?? model.keys[index], quantities,
        level: read(index, paths.level), category: read(index, paths.category), type: read(index, paths.type),
      }));
      const bytes = await writeXlsx(quantitySheets(rows, app.levels.map((level) => level.name)));
      download(new Blob([bytes], { type: XLSX_TYPE }), `${withoutExtension(app.fileName || 'maquette')} - quantités.xlsx`);
      const missing = ([['niveau', paths.level], ['type', paths.type]] as const).filter(([, path]) => !path).map(([name]) => name);
      this.report.textContent = `Classeur téléchargé : ${plural(rows.length, 'élément')}, une feuille de détail et une de totaux.${missing.length > 0 ? ` Le fichier ne donne pas de ${missing.join(' ni de ')} : cette colonne est vide.` : ''}`;
    } catch (error) {
      this.report.textContent = `Export impossible : ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
