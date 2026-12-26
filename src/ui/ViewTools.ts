// Ce qui est posé sur la maquette : la barre des gestes de vue, en bas ; juste au-dessus, les actions de l'élément choisi, ou, sans
// sélection, ce qui change l'affichage en ce moment (une vue ouverte, des éléments masqués, une coupe) avec de quoi en sortir ; en
// haut, la consigne du geste en cours. Rien n'y est grisé : ce qui ne sert pas n'y est pas.

import { AXES } from '../engine/Sections.ts';
import { STANDARD_VIEWS, VIEW_ORDER } from '../engine/views.ts';
import { plural } from '../data/text.ts';
import type { App } from './App.ts';
import { button, h } from './dom.ts';
import { icon, iconButton, labelButton, type IconName } from './icons.ts';
import { menu, type MenuEntry } from './kit.ts';
import { MEASURES } from './MeasureMenu.ts';
import { currentModules, onModulesChange } from './modules.ts';

export interface ViewToolsOptions {
  /** Le bouton « Visite », qui suit lui-même son mode. */
  walk: HTMLButtonElement;
  /** Le panneau des coupes : l'ouvrir ou le fermer, et savoir s'il est devant. */
  toggleSections(): void;
  sectionsShown(): boolean;
  /** Noter une observation sur la sélection. */
  note(): void;
  /** La fiche de l'élément, quand la fenêtre étroite ne la montre pas d'office. */
  showDetails(): void;
  detailsShown(): boolean;
}

const SECTION_HINT = 'Cliquez une surface : la coupe s’y pose et retire ce qui est devant.';
const PIN_HINT = 'Cliquez la maquette, ou un plan ouvert : l’observation s’y pose, avec la vue du moment.';

/** Un geste de vue : une icône et son nom dessous. */
function viewTool(control: HTMLButtonElement, name: IconName, label: string): HTMLButtonElement {
  control.classList.add('view-tool');
  control.replaceChildren(icon(name), h('span', { text: label }));
  return control;
}

export class ViewTools {
  /** Le haut de la vue : les faces de la vue 2D, la consigne en cours, puis les messages. */
  readonly top = h('div', { class: 'view-top' });
  /** Les actions de l'élément choisi : sur un téléphone, au pied de sa fiche. */
  readonly actions: HTMLElement;
  readonly notes = h('div', { class: 'view-notes', attrs: { role: 'status' } });
  readonly bar: HTMLElement;
  private readonly app: App;
  private readonly options: ViewToolsOptions;
  private readonly name = h('b', { class: 'view-name-of' });
  readonly choose: HTMLButtonElement;
  readonly measure: HTMLButtonElement;
  readonly cut: HTMLButtonElement;
  readonly flat: HTMLButtonElement;
  readonly frame: HTMLButtonElement;
  private readonly faces: HTMLElement;
  private readonly hint = h('div', { class: 'view-hint', attrs: { hidden: '' } });
  private readonly isolate = labelButton('isolate', 'Isoler', () => this.app.toggleIsolate());
  private readonly mask = labelButton('mask', 'Masquer', () => this.app.toggleMask());
  private readonly note: HTMLButtonElement;
  private readonly details: HTMLButtonElement;

  constructor(app: App, options: ViewToolsOptions) {
    this.app = app;
    this.options = options;
    this.choose = viewTool(button('', () => app.setTool('select'), { title: 'Cliquer un élément pour voir sa fiche (Échap)' }), 'select', 'Choisir');
    const measures = menu({ label: 'Mesurer', title: 'Mesurer une distance, une surface, un volume, ou les cotes d’un élément', icon: 'distance', bare: true, items: () => this.measureItems() });
    this.measure = viewTool(measures.trigger, 'distance', 'Mesurer');
    this.cut = viewTool(button('', () => options.toggleSections(), { title: 'Couper la maquette par un plan ou une boîte' }), 'cut', 'Couper');
    this.flat = viewTool(button('', () => app.setTwoD(!app.twoD), { title: 'Vue 2D : de face, de côté ou de dessus, sans perspective' }), 'plan', 'Vue 2D');
    viewTool(options.walk, 'walk', 'Visite');
    this.frame = viewTool(button('', () => app.fitSelection(), { title: 'Cadrer la sélection, ou ce qui est affiché (F)' }), 'frame', 'Recentrer');
    this.bar = h('div', { class: 'view-tools', attrs: { role: 'toolbar', 'aria-label': 'Outils de vue' } },
      this.choose, measures, this.cut, this.flat, options.walk, this.frame);
    this.faces = h('div', { class: 'segmented view-faces', attrs: { hidden: '', role: 'group', 'aria-label': 'Côté regardé' } },
      ...VIEW_ORDER.map((id) => button(STANDARD_VIEWS[id].label, () => app.viewer.viewFrom(id), { title: STANDARD_VIEWS[id].title })));
    this.top.append(this.faces, this.hint);

    this.note = labelButton('pin', 'Observation', () => options.note(), { title: 'Noter une observation sur ces éléments', attrs: { 'data-module': 'chantier' } });
    this.details = labelButton('info', 'Fiche', () => options.showDetails(), { title: 'Voir les propriétés' });
    this.actions = h('div', { class: 'view-actions', attrs: { hidden: '', role: 'group', 'aria-label': 'Élément choisi' } },
      this.name, this.details, this.isolate, this.mask, this.note, iconButton('close', 'Ne plus choisir', () => app.select([], 'panel'), 'Vider la sélection (Échap)'));

    for (const event of ['selection', 'visibility', 'model', 'view', 'map', 'tool', 'projection'] as const) app.on(event, () => this.sync());
    app.viewer.onSectionsChange.add(() => this.sync());
    app.measure.onChange = () => this.sync();
    onModulesChange(() => this.sync());
    this.sync();
  }

  private measureItems(): MenuEntry[] {
    const { app } = this, count = app.measure.results.length;
    return [
      // Choisir la mesure en cours la termine.
      ...MEASURES.map((item) => ({ label: item.label, icon: item.icon, summary: item.summary, checked: app.tool === item.id, run: () => app.setTool(app.tool === item.id ? 'select' : item.id) })),
      ...(count > 0 ? [{ label: `Effacer ${count > 1 ? `les ${count} mesures` : 'la mesure'}`, icon: 'erase' as const, run: () => app.measure.clear() }] : []),
    ];
  }

  /** Tout ce qui dépend de l'état du viewer. Une vue sans maquette n'a pas d'outils (la feuille de style les cache). */
  sync(): void {
    const { app, options } = this, { tool } = app;
    const press = (control: HTMLElement, on: boolean) => control.setAttribute('aria-pressed', String(on));
    const measuring = MEASURES.find((item) => item.id === tool);
    press(this.choose, tool === 'select' && !options.sectionsShown() && !app.viewer.walk.active);
    press(this.measure, measuring !== undefined);
    press(this.cut, options.sectionsShown());
    press(this.flat, app.twoD);
    this.flat.hidden = app.mapOpen;
    this.faces.hidden = !app.twoD;

    // La consigne du geste en cours, et de quoi en sortir.
    const text = measuring?.hint ?? (tool === 'section' ? SECTION_HINT : tool === 'sketch' ? app.sketch.hint : tool === 'pin' ? PIN_HINT : '');
    this.hint.hidden = text === '';
    if (text) {
      this.hint.replaceChildren(h('span', { text, attrs: { role: 'status' } }),
        ...(measuring && app.measure.results.length > 0 ? [button('Effacer', () => app.measure.clear())] : []),
        ...(tool === 'sketch' ? [] : [button(measuring ? 'Terminer' : 'Annuler', () => app.setTool('select'))]));
    }

    const { size } = app.selection, [first] = app.selection;
    this.actions.hidden = size === 0;
    if (size > 0) {
      this.name.textContent = size === 1 ? app.elementLabel(first) : plural(size, 'élément');
      this.name.title = this.name.textContent;
      const label = (control: HTMLElement, value: string) => { control.lastChild!.textContent = value; };
      label(this.isolate, app.isolated ? 'Ne plus isoler' : 'Isoler');
      this.isolate.title = app.isolated ? 'Revenir à l’affichage d’avant (I)' : 'N’afficher que ces éléments (I)';
      const masked = app.maskAction === 'unmask';
      label(this.mask, masked ? 'Réafficher' : 'Masquer');
      this.mask.title = masked ? 'Réafficher ces éléments (H)' : 'Masquer ces éléments (H)';
      this.details.hidden = options.detailsShown();
    }
    const notes = size > 0 ? [] : this.state();
    this.notes.hidden = notes.length === 0;
    this.notes.replaceChildren(...notes.map(([text, action, run]) => h('div', { class: 'view-note' }, h('span', { text }), button(action, run, { class: 'quiet small' }))));
  }

  /** Ce qui fait que la vue n'est pas la maquette entière, dit en clair, avec le geste qui y revient. */
  private state(): [text: string, action: string, run: () => void][] {
    const { app } = this, { sections } = app.viewer, notes: [string, string, () => void][] = [];
    if (!app.model) return notes;
    const count = app.measure.results.length;
    if (app.mapOpen && currentModules().available.has('carte')) notes.push(['Sur la carte', 'Quitter', () => app.closeMap()]);
    if (app.activeView) notes.push([`Vue « ${app.activeView.name} »`, 'Quitter', () => app.openView(null)]);
    if (app.isolated) notes.push(['Éléments isolés', 'Tout remettre', () => app.toggleIsolate()]);
    else {
      const hidden = app.hiddenCount;
      if (hidden > 0) notes.push([`${plural(hidden, 'élément')} ${hidden > 1 ? 'masqués' : 'masqué'}`, 'Tout afficher', () => app.showAll()]);
    }
    if (sections.active && !this.options.sectionsShown() && !app.activeView) {
      notes.push(['Maquette coupée', 'Retirer la coupe', () => {
        for (const axis of AXES) sections.set(axis, { enabled: false });
        sections.setBoxEnabled(false);
        app.viewer.sectionsChanged();
      }]);
    }
    if (count > 0 && app.tool === 'select') notes.push([plural(count, 'mesure'), 'Effacer', () => app.measure.clear()]);
    return notes;
  }
}
