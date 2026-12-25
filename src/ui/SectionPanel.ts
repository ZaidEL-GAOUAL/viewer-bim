import { Box3, Vector3 } from 'three';
import { PLAN_CUT_HEIGHT } from '../data/levels.ts';
import type { CutColorMode } from '../engine/CutDisplay.ts';
import { formatLength } from '../engine/Measure.ts';
import { AXES, PLANE_NAMES, boxAround, type Axis } from '../engine/Sections.ts';
import type { App } from './App.ts';
import { button, h } from './dom.ts';
import { iconButton, labelButton } from './icons.ts';
import { checkbox, field, menu, select, type Checkbox, type MenuEntry } from './kit.ts';

interface PlaneRow {
  el: HTMLElement;
  name: HTMLButtonElement;
  slider: HTMLInputElement;
  readout: HTMLElement;
  /** Ses réglages au centimètre, sous la coupe qu'on manipule. */
  exact: HTMLElement;
  label: HTMLInputElement;
  position: HTMLInputElement;
}

const MAP_NOTE = 'Carte ouverte : la coupe retire la matière, sans remplir ce qu’elle tranche.';

/**
 * Les coupes. On en pose une (sur une surface cliquée, à un niveau, au milieu, à travers la sélection), puis chacune a sa ligne :
 * un curseur, le côté gardé, une croix. La ligne choisie montre ses poignées dans la vue et ses réglages au centimètre. La boîte de
 * coupe et le dessin de la coupe viennent ensuite. Les positions saisies sont dans le repère du modèle (voir data/modelFrame.ts).
 */
export class SectionPanel {
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly rows: PlaneRow[];
  private readonly place: HTMLButtonElement;
  private readonly help: HTMLElement;
  private readonly box: Checkbox;
  private readonly boxActions: HTMLElement;
  private readonly boxSelection: HTMLButtonElement;
  private readonly status: HTMLElement;
  private progress: number | null = null;

  constructor(app: App) {
    this.app = app;
    const { viewer } = app;
    const { sections } = viewer;

    this.place = button('Couper sur une surface', () => app.setTool(app.activeTool === 'section' ? 'select' : 'section'), { class: 'primary', title: 'Puis cliquez une surface de la maquette : la coupe s’y pose et retire ce qui est devant' });
    const others = menu({ label: 'Autre coupe', items: () => this.choices() });
    this.rows = AXES.map((axis) => this.planeRow(axis));
    this.help = h('p', { class: 'hint', text: 'Dans la vue, tirez la flèche bleue pour déplacer la coupe, un cercle pour l’incliner.' });

    this.box = checkbox({ label: 'Boîte de coupe', look: 'switch', onChange: (on) => {
      if (on && !sections.boxCut) return this.boxAround('visible');
      sections.setBoxEnabled(on);
      viewer.sectionsChanged();
    } });
    this.boxSelection = button('Autour de la sélection', () => this.boxAround('selection'), { class: 'small' });
    this.boxActions = h('div', { class: 'section-block' },
      h('p', { class: 'hint', text: 'Dans la vue, tirez un carré bleu pour pousser une face, le rond pour tourner la boîte.' }),
      h('div', { class: 'section-place' }, this.boxSelection, button('Autour de ce qui se voit', () => this.boxAround('visible'), { class: 'small' })));

    const color = field({ label: 'Couleur', control: select({ options: [{ value: 'element', label: 'Celle de chaque élément' }, { value: 'single', label: 'Une seule couleur' }], onChange: (mode) => {
      viewer.cut.setColorMode(mode as CutColorMode);
      viewer.invalidate();
    } }) });
    color.hidden = !sections.fill;
    const fill = checkbox({ label: 'Remplir ce que la coupe tranche', checked: sections.fill, onChange: (on) => {
      sections.fill = on;
      color.hidden = !on;
      viewer.sectionsChanged();
    } });
    this.status = h('p', { class: 'hint section-status', attrs: { role: 'status' } });

    this.el = h('section', { class: 'card section-card', attrs: { hidden: '' } },
      h('h2', { class: 'card-title', text: 'Coupes' }),
      h('div', { class: 'section-place' }, this.place, others),
      this.status,
      ...this.rows.map((row) => row.el), this.help,
      h('div', { class: 'section-block' }, this.box, this.boxActions),
      h('details', { class: 'section-more' }, h('summary', { text: 'Dessin de la coupe' }), h('div', { class: 'section-block' }, fill, color)),
    );

    app.on('tool', () => {
      const placing = app.activeTool === 'section';
      this.place.textContent = placing ? 'Annuler' : 'Couper sur une surface';
      this.place.classList.toggle('primary', !placing);
    });
    app.on('model', () => this.sync());
    app.on('selection', () => this.sync());
    viewer.onSectionsChange.add(() => this.sync());
    viewer.sectionHandles.onChange.add(() => this.sync());
    viewer.onExternalCameraChange.add(() => this.sync());
    viewer.cut.onProgress.add((progress) => {
      this.progress = progress;
      this.syncStatus();
    });
    this.sync();
  }

  private planeRow(axis: Axis): PlaneRow {
    const { app } = this, { sections, sectionHandles: handles } = app.viewer;
    // Rechoisir la coupe qu'on manipule range ses poignées.
    const name = button('', () => handles.select(handles.axis === axis ? null : axis), { class: 'section-name', title: 'Montrer ses poignées et ses réglages', attrs: { 'aria-expanded': 'false' } });
    const readout = h('span', { class: 'readout' });
    const slider = h('input', { attrs: { type: 'range', min: '0', max: '1000', step: '1' } });
    // « input » suit le curseur en continu : déplacer un plan ne modifie que des uniformes GPU.
    slider.addEventListener('input', () => this.change(axis, { position: sections.min[axis] + (Number(slider.value) / 1000) * (sections.max[axis] - sections.min[axis]) }));
    const label = h('input', { attrs: { type: 'text', maxlength: '60' } });
    label.addEventListener('change', () => {
      sections.names[axis] = label.value.trim() || PLANE_NAMES[axis];
      this.sync();
    });
    const position = h('input', { title: 'Dans les coordonnées de la maquette', attrs: { type: 'number', step: '0.01' } });
    position.addEventListener('change', () => {
      const value = Number(position.value);
      if (app.model && position.value !== '' && Number.isFinite(value)) this.change(axis, { position: value - sections.normals[axis].dot(app.model.offset) });
    });
    const exact = h('div', { class: 'section-exact' }, field({ label: 'Nom', control: label }), field({ label: 'Position (m)', control: position }),
      labelButton('reset', 'Redresser', () => {
        sections.resetOrientation(axis);
        app.viewer.sectionsChanged();
      }, { class: 'small', title: 'Remettre la coupe d’aplomb' }));
    const el = h('div', { class: 'section-row' }, name, readout,
      iconButton('flip', 'Garder l’autre côté', () => this.change(axis, { flipped: !sections.flipped[axis] })),
      iconButton('close', 'Retirer cette coupe', () => {
        this.change(axis, { enabled: false });
        handles.select(AXES.find((slot) => sections.enabled[slot]) ?? null);
      }), slider, exact);
    return { el, name, slider, readout, exact, label, position };
  }

  /** Les autres façons de poser une coupe : à travers ce qui est choisi, au milieu de la maquette, à un niveau. */
  private choices(): MenuEntry[] {
    const { app } = this;
    return [
      ...(app.selection.size > 0 ? [{ label: 'À travers la sélection', summary: 'Face à vous, par son milieu', run: () => this.cutThroughSelection() }] : []),
      { label: 'Horizontale', run: () => this.add(new Vector3(0, 1, 0), 'Horizontale') },
      { label: 'Verticale, dans un sens', run: () => this.add(new Vector3(1, 0, 0), 'Verticale') },
      { label: 'Verticale, dans l’autre sens', run: () => this.add(new Vector3(0, 0, 1), 'Verticale') },
      ...(app.levels.length > 0 ? [{ heading: `À un niveau, ${formatLength(PLAN_CUT_HEIGHT)} au-dessus du sol` }] : []),
      ...app.levels.map((level) => ({ label: level.name, run: () => this.add(new Vector3(0, 1, 0), level.name, level.elevation + PLAN_CUT_HEIGHT) })),
    ];
  }

  toggle(): boolean {
    this.el.hidden = !this.el.hidden;
    const { viewer } = this.app;
    viewer.sectionHandles.select(this.el.hidden ? null : AXES.find((axis) => viewer.sections.enabled[axis]) ?? null);
    viewer.boxHandles.setShown(!this.el.hidden);
    return !this.el.hidden;
  }

  private change(axis: Axis, change: { enabled?: boolean; position?: number; flipped?: boolean }): void {
    this.app.viewer.sections.set(axis, change);
    this.app.viewer.sectionsChanged();
    this.sync();
  }

  /** Pose un plan, nommé, et en montre les poignées. Le côté retiré est celui de `normal`. */
  private pose(axis: Axis, point: Vector3, normal: Vector3, name: string): void {
    const { viewer } = this.app;
    viewer.sections.setTransform(axis, point, normal);
    viewer.sections.set(axis, { enabled: true, flipped: false });
    viewer.sections.names[axis] = name;
    viewer.sectionsChanged();
    viewer.sectionHandles.select(axis);
  }

  /** Un emplacement libre pour un nouveau plan ; les trois pris, il remplace celui qu'on manipule. */
  private free(preferred: Axis = 0): Axis {
    const { sections, sectionHandles } = this.app.viewer;
    return [preferred, ...AXES].find((axis) => !sections.enabled[axis]) ?? sectionHandles.axis ?? preferred;
  }

  /** Un plan par le milieu de la maquette, ou à cette hauteur (repère du modèle). */
  private add(normal: Vector3, name: string, height?: number): void {
    const { model } = this.app;
    if (!model) return;
    const point = model.box.getCenter(new Vector3());
    if (height !== undefined) point.y = height - model.offset.y;
    this.pose(this.free(normal.y ? 1 : normal.x ? 0 : 2), point, normal, name);
  }

  /** Un plan par le centre de la sélection, face à la caméra : il retire ce qui est entre elle et ce centre. */
  private cutThroughSelection(): void {
    const { app } = this;
    const { model, viewer } = app;
    if (!model || app.selection.size === 0) return;
    const box = model.boxOf(app.selection, new Box3());
    if (box.isEmpty()) return;
    const toward = viewer.camera.getWorldDirection(new Vector3()).negate();
    this.pose(this.free(), box.getCenter(new Vector3()), toward, 'Sélection');
  }

  private boxAround(what: 'selection' | 'visible'): void {
    const { app } = this;
    const model = app.model;
    if (!model) return;
    const indices = what === 'selection' ? [...app.selection] : Array.from({ length: model.count }, (_, i) => i).filter((i) => model.state.isVisible(i));
    const box = model.boxOf(indices, new Box3());
    if (box.isEmpty()) {
      app.toast(what === 'selection' ? 'La sélection n’a pas de géométrie.' : 'Aucun élément affiché.');
      this.sync();
      return;
    }
    app.viewer.sections.setBox(boxAround(box));
    app.viewer.sectionsChanged();
  }

  private syncStatus(): void {
    this.status.textContent = this.app.viewer.hasExternalCamera ? MAP_NOTE : this.progress !== null ? `Calcul de la coupe… ${Math.round(this.progress * 100)} %` : '';
    this.status.hidden = this.status.textContent === '';
  }

  private sync(): void {
    const { model, selection, viewer } = this.app;
    const { sections, sectionHandles: handles } = viewer;
    AXES.forEach((axis) => {
      const row = this.rows[axis], span = sections.max[axis] - sections.min[axis], current = handles.axis === axis;
      row.el.hidden = !sections.enabled[axis];
      row.exact.hidden = !current;
      row.name.textContent = sections.names[axis];
      row.name.setAttribute('aria-expanded', String(current));
      row.slider.setAttribute('aria-label', `Position de la coupe « ${sections.names[axis]} »`);
      // La position se lit depuis le bas (ou le bord) de la maquette, plus parlante que sa coordonnée.
      row.readout.textContent = formatLength(sections.position[axis] - sections.min[axis]);
      // Ce que la personne est en train de régler n'est pas réécrit sous sa main.
      if (document.activeElement !== row.slider) row.slider.value = String(Math.round((span > 0 ? (sections.position[axis] - sections.min[axis]) / span : 0.5) * 1000));
      if (document.activeElement !== row.label) row.label.value = sections.names[axis];
      if (document.activeElement !== row.position) row.position.value = model ? (sections.position[axis] + sections.normals[axis].dot(model.offset)).toFixed(2) : '';
    });
    this.help.hidden = handles.axis === null || !sections.enabled[handles.axis];
    this.box.control.checked = sections.boxEnabled;
    this.boxActions.hidden = !sections.boxEnabled;
    this.boxSelection.hidden = selection.size === 0;
    this.syncStatus();
  }
}
