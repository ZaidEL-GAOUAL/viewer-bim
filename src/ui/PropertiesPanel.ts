import { PATH_SEP, coerceTo, formatValue, toPropertyPath, ownValue, type PropValue } from '../data/metadata.ts';
import { combineMeasures, measureElement } from '../engine/dimensions.ts';
import { formatArea, formatLength, formatVolume } from '../engine/Measure.ts';
import type { App } from './App.ts';
import { button, clear, h } from './dom.ts';
import { helpButton, icon, iconButton } from './icons.ts';
import { explain } from './guide.ts';
import { emptyState } from './kit.ts';
import { SHEET_LINES, tipsIn } from './toolTips.ts';
import { integer } from '../data/text.ts';

const MULTI_LIMIT = 5000;
const MIXED = '(valeurs multiples)';
const ADD_TITLE = 'Ajouter une propriété';
const LOCKED_HINT = 'Donnée par le fichier : elle identifie l’élément ou découle de la structure de la maquette, et ne se modifie pas ici.';
const MODIFIED_HINT = 'Modifiée : différente du fichier d’origine';
/** Au-delà, un maillage n'est pas mesuré à chaque clic : son emprise suffit. */
const MAX_TRIANGLES = 200_000;

/** Une ligne de la fiche : la valeur commune aux éléments sélectionnés, ou `undefined` si elle diffère. */
interface Row {
  path: string;
  name: string;
  value: PropValue | undefined;
  kind: 'text' | 'number' | 'boolean' | 'date';
  /** La valeur qui donne son type au champ : une saisie est convertie dans ce type (`coerceTo`). */
  sample: PropValue | undefined;
  editable: boolean;
  /** Différente du fichier d'origine pour au moins un élément de la sélection. */
  modified: boolean;
}

/** Une valeur à modifier, telle qu'on la tape : virgule décimale à la française. */
const editText = (value: PropValue | undefined): string => value === undefined || value === null ? '' : typeof value === 'number' ? String(value).replace('.', ',') : String(value);

/**
 * La fiche de l'élément choisi : son nom, ses dimensions, puis ses propriétés par catégorie, modifiables sauf verrou. Elle n'est là
 * que tant qu'un élément est choisi ; la fermer vide la sélection.
 */
export class PropertiesPanel {
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly body: HTMLElement;
  private readonly titleEl = h('h2', { class: 'dock-title' });
  /** Catégories repliées par l'utilisateur. */
  private readonly folded = new Set<string>([ADD_TITLE]);
  /** « Modifiées seulement » : la fiche ne montre que ce qui diffère du fichier. */
  private modifiedOnly = false;

  /** `history` : annuler et rétablir, au pied de la fiche tant qu'il y a de quoi. */
  constructor(app: App, history: readonly HTMLButtonElement[]) {
    this.app = app;
    this.body = h('div', { class: 'properties-body' });
    const foot = h('div', { class: 'properties-history' }, ...history.map((source) => {
      const control = button('', () => source.click(), { class: 'quiet small', title: source.title });
      control.append(...[...source.childNodes].map((node) => node.cloneNode(true)));
      const sync = () => { control.hidden = source.hidden; foot.hidden = history.every((item) => item.hidden); };
      for (const event of ['history', 'model'] as const) app.on(event, sync);
      queueMicrotask(sync);
      return control;
    }));
    this.el = h('section', { class: 'panel properties-panel' },
      h('header', { class: 'dock-head' }, this.titleEl, helpButton(() => explain(tipsIn(this.el, SHEET_LINES, 'left'))), iconButton('close', 'Fermer', () => app.select([], 'panel'), 'Fermer la fiche (Échap)')), this.body, foot);
    app.on('selection', () => this.render());
    app.on('model', () => this.render());
    // Une modification ne redessine pas la fiche (le champ en cours garderait difficilement le
    // focus) : seul le titre suit.
    app.on('metadata', () => this.syncEdits());
    app.on('history', () => this.syncEdits());
    this.render();
  }

  private syncEdits(): void {
    const { app } = this;
    const indices = [...app.selection];
    if (indices.length === 1) this.titleEl.textContent = app.elementLabel(indices[0]);
  }

  private render(): void {
    const { app } = this;
    const { model, selection } = app;
    // Plus rien de choisi : la fiche s'en va avec ce qu'elle montrait.
    if (!model || selection.size === 0) return;
    clear(this.body);

    const indices = [...selection];
    const single = indices.length === 1;
    this.titleEl.textContent = single ? app.elementLabel(indices[0]) : `${integer.format(indices.length)} éléments`;
    const size = this.sizes(indices);
    this.body.append(h('div', { class: 'key-facts' }, ...size.slice(0, 2).map(([name, value]) => h('div', {}, h('span', { text: name }), h('strong', { text: value })))));

    const all = this.collectRows(indices);
    const rows = this.modifiedOnly ? all.filter((row) => row.modified) : all;
    if (this.modifiedOnly || all.some((row) => row.modified)) {
      const only = h('input', { attrs: { type: 'checkbox' } });
      only.checked = this.modifiedOnly;
      only.addEventListener('change', () => { this.modifiedOnly = only.checked; this.render(); });
      this.body.append(h('label', { class: 'check modified-only', title: 'Ne montrer que les propriétés différentes du fichier d’origine' }, only, 'Modifiées seulement'));
    }
    if (rows.length === 0) {
      const message = all.length > 0
        ? 'Aucune propriété modifiée.'
        : single
          ? 'Aucune métadonnée pour cet élément.'
          : indices.length > MULTI_LIMIT
            ? 'Sélection trop grande pour comparer les propriétés.'
            : 'Aucune métadonnée pour ces éléments.';
      this.body.append(emptyState({ title: message }));
    } else {
      // Le préfixe avant le dernier séparateur sert de titre de catégorie.
      const sections = new Map<string, Row[]>();
      for (const row of rows) {
        const cut = row.path.lastIndexOf(PATH_SEP);
        const category = cut < 0 ? '' : row.path.slice(0, cut);
        const list = sections.get(category);
        if (list) list.push(row);
        else sections.set(category, [row]);
      }
      for (const [category, list] of sections) this.body.append(this.section(category || 'Général', this.propertyList(list, indices)));
    }

    const geometry = h('dl', { class: 'props' });
    for (const [name, value] of size.slice(2)) geometry.append(h('dt', { text: name }), h('dd', { text: value }));
    if (single) geometry.append(h('dt', { text: 'Identifiant' }), h('dd', { class: 'element-key', text: model.keys[indices[0]], title: 'Ce qui relie l’élément à ses propriétés' }));
    if (geometry.childElementCount > 0) this.body.append(this.section('Mesuré sur la maquette', geometry));
    this.body.append(this.section(ADD_TITLE, this.addForm(indices)));
  }

  /** Longueur et hauteur d'abord. Un élément seul est mesuré sur son maillage, quelle que soit son orientation ; plusieurs, sur leur emprise. */
  private sizes(indices: readonly number[]): [string, string][] {
    const model = this.app.model!;
    const small = indices.length === 1 && model.ranges[indices[0]].reduce((sum, range) => sum + range.count / 3, 0) <= MAX_TRIANGLES;
    const measure = small ? measureElement(model.parts(indices[0])) : null, dims = measure && combineMeasures([measure]);
    if (!dims) {
      const { x, y, z } = model.sizeOf(indices);
      return [['Longueur', formatLength(Math.max(x, z))], ['Hauteur', formatLength(y)], ['Largeur', formatLength(Math.min(x, z))]];
    }
    const about = dims.closed ? '' : 'environ ';
    return [['Longueur', formatLength(dims.length)], ['Hauteur', formatLength(dims.height)], ['Largeur', formatLength(dims.width)], ['Surface', about + formatArea(dims.area)], ['Volume', about + formatVolume(dims.volume)]];
  }

  /** Propriétés de la sélection : pour plusieurs éléments, une valeur n'est retenue que si elle est identique partout. */
  private collectRows(indices: number[]): Row[] {
    const { store, propertyEdits: edits } = this.app;
    const rows: Row[] = [];
    const anyModified = (edits?.modifiedCount ?? 0) > 0;
    const push = (path: string, value: PropValue | undefined, sample: PropValue | undefined) => {
      const cut = path.lastIndexOf(PATH_SEP);
      const kind = typeof sample === 'number' ? 'number' : typeof sample === 'boolean' ? 'boolean' : typeof sample === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(sample) ? 'date' : 'text';
      const modified = anyModified && indices.some((index) => edits!.isModified(index, path));
      rows.push({ path, name: cut < 0 ? path : path.slice(cut + PATH_SEP.length), value, kind, sample, editable: store.isEditable(path), modified });
    };
    if (indices.length === 1) {
      const props = store.propsOf(indices[0]);
      if (props) for (const [path, value] of Object.entries(props)) push(path, value as PropValue, value as PropValue);
    } else if (indices.length <= MULTI_LIMIT) {
      for (const path of store.paths) {
        // Une propriété qu'aucun élément de la sélection ne possède n'est pas proposée.
        let sample: PropValue | undefined;
        let owned = false;
        for (const index of indices) {
          const value = ownValue(store.propsOf(index), path);
          if (value === undefined) continue;
          owned = true;
          // Le type du champ suit la première valeur renseignée.
          if (value !== null) {
            sample = value;
            break;
          }
        }
        if (!owned) continue;
        const first = store.displayValue(indices[0], path);
        let same = true;
        for (let i = 1; i < indices.length && same; i++) same = store.displayValue(indices[i], path) === first;
        push(path, same ? (ownValue(store.propsOf(indices[0]), path) ?? null) : undefined, sample);
      }
    }
    return rows;
  }

  private propertyList(rows: Row[], indices: number[]): HTMLElement {
    const { app } = this;
    const list = h('dl', { class: 'props' });
    for (const row of rows) {
      const display = row.value === undefined ? MIXED : formatValue(row.value);
      if (!row.editable) {
        list.append(
          h('dt', { text: row.name, title: `${row.name}. ${LOCKED_HINT}`, class: 'locked' }),
          h('dd', { text: display, title: display, class: row.value === undefined ? 'mixed locked' : 'locked' }),
        );
        continue;
      }
      const name = h('dt', { text: row.name });
      const revert = iconButton('undo', `Revenir à la valeur du fichier pour ${row.path}`, () => { if (app.revertProperty(indices, row.path)) this.render(); }, 'Revenir à la valeur du fichier d’origine');
      const remove = iconButton('trash', `Supprimer la propriété ${row.path}`, () => { if (app.deleteProperty(indices, row.path)) this.render(); }, 'Supprimer cette propriété de la sélection');
      revert.classList.add('small');
      remove.classList.add('small', 'property-delete');
      // Une saisie ne redessine pas la fiche : la marque « modifiée » suit ici.
      const mark = () => {
        name.classList.toggle('modified', row.modified);
        name.title = row.modified ? `${row.name}. ${MODIFIED_HINT}` : row.name;
        revert.hidden = !row.modified;
      };
      const changed = () => { row.modified = indices.some((index) => app.propertyEdits?.isModified(index, row.path)); mark(); };
      mark();
      list.append(name, h('dd', { class: 'editable property-edit-cell' }, this.field(row, indices, changed), revert, remove));
    }
    return list;
  }

  /**
   * Champ de saisie d'une propriété : case à cocher, date ou texte selon la valeur actuelle. Une saisie garde le type de la
   * propriété (un nombre reste un nombre, « 12,5 » compris) ; une valeur qui ne s'y convertit pas est refusée avec un message.
   */
  private field(row: Row, indices: number[], changed: () => void): HTMLElement {
    const { app } = this;
    const label = `${row.name} (modifiable)`;
    if (row.kind === 'boolean') {
      const checkbox = h('input', { attrs: { type: 'checkbox', 'aria-label': label } });
      const valueLabel = h('span');
      const show = () => {
        checkbox.checked = row.value === true;
        checkbox.indeterminate = row.value === undefined;
        valueLabel.textContent = row.value === undefined ? MIXED : row.value ? 'Oui' : 'Non';
        valueLabel.classList.toggle('mixed', row.value === undefined);
      };
      show();
      checkbox.addEventListener('change', () => {
        if (app.editProperty(indices, row.path, checkbox.checked)) { row.value = checkbox.checked; changed(); }
        show();
      });
      return h('label', { class: 'check' }, checkbox, valueLabel);
    }

    const input = h('input', { attrs: { type: row.kind === 'date' ? 'date' : 'text', 'aria-label': label } });
    if (row.kind === 'number') input.inputMode = 'decimal';
    let shown = editText(row.value);
    const show = () => {
      input.value = shown;
      input.placeholder = row.value === undefined ? MIXED : row.value === null ? formatValue(null) : '';
      input.classList.toggle('mixed', row.value === undefined);
    };
    show();
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.blur();
      if (event.key === 'Escape') {
        show();
        input.blur();
      }
    });
    input.addEventListener('change', () => {
      let value: PropValue;
      try {
        value = coerceTo(row.sample, input.value);
      } catch (error) {
        app.toast(`${error instanceof Error ? error.message : String(error)} Valeur refusée pour « ${row.name} ».`, true);
        show();
        return;
      }
      if (app.editProperty(indices, row.path, value)) {
        row.value = value;
        shown = editText(value);
        changed();
      }
      show();
    });
    return input;
  }

  /** Formulaire d'ajout : un nom (avec « / » pour une catégorie) et une valeur, appliqués à toute la sélection. */
  private addForm(indices: number[]): HTMLElement {
    const { app } = this;
    const name = h('input', { attrs: { type: 'text', placeholder: 'Nom, ou Catégorie / Nom', 'aria-label': 'Nom de la nouvelle propriété' } });
    const value = h('input', { attrs: { type: 'text', placeholder: 'Valeur', 'aria-label': 'Valeur de la nouvelle propriété' } });
    const valueType = h('select', { attrs: { 'aria-label': 'Type de la nouvelle propriété' } }, h('option', { text: 'Valeur', attrs: { value: 'text' } }), h('option', { text: 'Date', attrs: { value: 'date' } }));
    valueType.addEventListener('change', () => { value.type = valueType.value; value.value = ''; });
    const submit = () => {
      const path = toPropertyPath(name.value);
      if (!path) {
        name.focus();
        return;
      }
      if (!app.store.isEditable(path)) {
        app.toast(`« ${path} » est une propriété verrouillée.`, true);
        return;
      }
      let typed: PropValue;
      try {
        typed = coerceTo(indices.map((index) => ownValue(app.store.propsOf(index), path)).find((existing) => existing !== undefined && existing !== null), value.value);
      } catch (error) {
        app.toast(`${error instanceof Error ? error.message : String(error)} Valeur refusée pour « ${path} ».`, true);
        return;
      }
      if (!app.editProperty(indices, path, typed)) return;
      this.render();
      // La fiche a été redessinée : on rouvre le formulaire pour enchaîner les ajouts.
      const next = this.body.querySelector<HTMLInputElement>('.props-add input');
      next?.focus();
    };
    for (const input of [name, value]) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') submit();
      });
    }
    return h('div', { class: 'props-add' }, name, valueType, value, button('Ajouter', submit, { title: 'Ajouter cette propriété à la sélection' }));
  }

  /** Catégorie pliable ; son état est conservé d'un élément à l'autre. */
  private section(title: string, content: HTMLElement): HTMLElement {
    const section = h('details', { class: 'props-section' }, h('summary', {}, icon('next'), title), content);
    section.open = !this.folded.has(title);
    section.addEventListener('toggle', () => {
      if (section.open) this.folded.delete(title);
      else this.folded.add(title);
    });
    return section;
  }
}
