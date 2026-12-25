import { suggestGrouping } from '../data/grouping.ts';
import { categoryColor } from '../data/palette.ts';
import { UNDEFINED_LABEL, coerceTo, ownValue } from '../data/metadata.ts';
import { validateAppearanceRules, type AppearanceRule } from '../data/appearanceRules.ts';
import { type RuleCondition, type RuleOp } from '../data/conditions.ts';
import { ELEMENT_FIELDS, fieldLabel, isElementField } from '../data/elementFields.ts';
import type { App } from './App.ts';
import { fold, integer } from '../data/text.ts';
import { button, clear, h } from './dom.ts';
import { eyeButton } from './eye.ts';
import { iconButton, labelButton } from './icons.ts';
import { checkbox, emptyState, field, menu, select, type Checkbox } from './kit.ts';
import { PhasePanel } from './PhasePanel.ts';

const MAX_ROWS = 300;
const MAX_RULES = 50;

const paletteId = (path: string, label: string) => `palette:${encodeURIComponent(path)}:${encodeURIComponent(label)}`;
/** La propriété dont cette règle donne une couleur par valeur ; null pour une règle écrite à la main. */
function palettePath(rule: AppearanceRule): string | null {
  const [kind, path, label] = rule.id.split(':');
  if (kind !== 'palette' || label === undefined) return null;
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

/** Une ligne de la liste des règles : une règle écrite à la main, ou les couleurs d'une propriété, qui n'en font qu'une. */
interface RuleEntry { path: string | null; rules: AppearanceRule[] }

/**
 * « Couleurs et filtres » : une propriété, et pour chacune de ses valeurs sa couleur et son œil. Les règles écrites à la main
 * (une condition, une couleur ou une opacité) sont dans un volet, et l'emportent sur ces couleurs.
 */
export class FilterPanel {
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly property: HTMLSelectElement;
  private readonly paint: Checkbox;
  private readonly search: HTMLInputElement;
  private readonly values: HTMLElement;
  private readonly note: HTMLElement;
  private readonly showAll: HTMLButtonElement;
  private readonly block: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly rules: HTMLDetailsElement;
  private readonly rulesTitle: HTMLElement;
  private readonly ruleList: HTMLElement;
  private readonly ruleForm: HTMLElement;
  private readonly addRule: HTMLButtonElement;
  /** Les couleurs réglées à la main, gardées quand on change de propriété puis revient. */
  private readonly palettes = new Map<string, Map<string, string>>();
  private rows: { elements: number[]; eye: HTMLButtonElement }[] = [];
  private path = '';
  private ruleLimit = MAX_RULES;

  constructor(app: App) {
    this.app = app;
    this.property = select({ options: [], onChange: (path) => {
      const painted = this.painted();
      this.path = path;
      this.search.value = '';
      if (painted !== null) this.setPainted(true);
      this.renderValues();
    } });
    this.paint = checkbox({ label: 'Une couleur par valeur', look: 'switch', onChange: (on) => this.setPainted(on) });
    this.search = h('input', { attrs: { type: 'search', placeholder: 'Chercher une valeur', 'aria-label': 'Chercher une valeur' } });
    this.search.addEventListener('input', () => this.renderValues());
    this.values = h('div', { class: 'values', attrs: { role: 'group', 'aria-label': 'Valeurs de la propriété' } });
    this.note = h('p', { class: 'hint' });
    this.showAll = button('Tout afficher', () => this.setAll(true), { class: 'quiet small' });
    this.block = h('div', { class: 'filter-block' },
      field({ label: 'Selon la propriété', control: this.property }), this.paint, this.search, this.values, this.note,
      h('div', { class: 'filter-actions value-actions' }, button('Tout masquer', () => this.setAll(false), { class: 'quiet small' }), this.showAll));
    this.empty = emptyState({ title: 'Pas de propriétés', text: 'Cette maquette est arrivée sans ses propriétés. Joignez son fichier .json pour la colorer et la filtrer.', actions: [button('Joindre les propriétés…', () => app.chooseMetadata())] });

    this.rulesTitle = h('span', { text: 'Règles sur mesure' });
    this.ruleList = h('div', { class: 'appearance-rules' });
    this.ruleForm = h('div', { class: 'appearance-form', attrs: { hidden: '' } });
    this.addRule = labelButton('plus', 'Ajouter une règle', () => this.editRule());
    this.rules = h('details', { class: 'filter-rules' }, h('summary', {}, this.rulesTitle),
      h('div', { class: 'filter-block' }, this.ruleList, this.addRule, this.ruleForm));

    this.el = h('section', { class: 'panel filter-panel' }, new PhasePanel(app).el, this.empty, this.block, this.rules);

    app.on('model', () => this.reset());
    app.on('metadata', () => this.refreshPaths());
    app.on('visibility', () => this.refreshEyes());
    app.on('appearance', () => this.showRules());
    this.reset();
  }

  private reset(): void {
    this.palettes.clear();
    this.closeForm();
    this.ruleLimit = MAX_RULES;
    this.path = '';
    this.search.value = '';
    this.rules.open = false;
    this.refreshPaths();
    this.showRules();
  }

  /** Après un chargement ou une modification de propriétés : mêmes choix, liste des propriétés et des valeurs à jour. */
  private refreshPaths(): void {
    const { store, model } = this.app;
    this.property.replaceChildren(...store.paths.map((path) => h('option', { text: path, attrs: { value: path } })));
    if (!store.paths.includes(this.path)) this.path = suggestGrouping(store) ?? store.paths[0] ?? '';
    this.property.value = this.path;
    this.empty.hidden = !model || store.paths.length > 0;
    this.block.hidden = this.path === '';
    this.rules.hidden = !model;
    this.renderValues();
  }

  // ---------------------------------------------------------------- une couleur par valeur

  /** Les couleurs de cette propriété, y compris pour ses valeurs apparues depuis. */
  private palette(path: string): Map<string, string> {
    let palette = this.palettes.get(path);
    if (!palette) this.palettes.set(path, palette = new Map());
    for (const label of this.app.store.groups(path).keys()) if (!palette.has(label)) palette.set(label, categoryColor(palette.size, label));
    return palette;
  }

  /** La propriété qui colore la maquette, ou null. */
  private painted(): string | null {
    for (const rule of [...this.app.appearanceRules].reverse()) {
      const path = palettePath(rule);
      if (path !== null) return path;
    }
    return null;
  }

  private setPainted(on: boolean): void {
    const { appearanceRules: rules, store } = this.app, { path } = this;
    const at = rules.findIndex((rule) => palettePath(rule) !== null);
    const others = rules.filter((rule) => palettePath(rule) === null);
    if (on) {
      const palette = this.palette(path);
      const added = [...store.groups(path)].map(([label, elements]): AppearanceRule => {
        const missing = label === UNDEFINED_LABEL;
        const value = elements.length === 0 ? label : ownValue(store.propsOf(elements[0]), path) ?? null;
        return { id: paletteId(path, label), name: `${path} : ${label}`, enabled: true, color: palette.get(label)!, conditions: [{ property: path, op: missing ? 'missing' : 'equals', ...(missing ? {} : { value }) }] };
      });
      // En tête, ou à leur place : une règle écrite à la main passe après, et l'emporte.
      others.splice(Math.max(at, 0), 0, ...added);
    }
    if (!this.commit(others)) this.showRules();
  }

  private commit(rules: readonly AppearanceRule[]): boolean {
    try {
      this.app.setAppearanceRules(validateAppearanceRules(rules));
      return true;
    } catch (error) {
      this.app.toast(error instanceof Error ? error.message : String(error), true);
      return false;
    }
  }

  /** Les règles ont changé, d'ici ou d'ailleurs (une vue ouverte, l'assistant) : l'interrupteur, les couleurs et la liste suivent. */
  private showRules(): void {
    const painted = this.painted();
    if (painted !== null) {
      if (painted !== this.path && this.app.store.paths.includes(painted)) this.property.value = this.path = painted;
      const palette = this.palette(painted);
      const colors = new Map(this.app.appearanceRules.map((rule) => [rule.id, rule.color]));
      for (const label of palette.keys()) {
        const color = colors.get(paletteId(painted, label));
        if (color) palette.set(label, color);
      }
    }
    this.paint.control.checked = painted !== null && painted === this.path;
    this.renderValues();
    this.renderRules();
  }

  // ---------------------------------------------------------------- les règles sur mesure

  private closeForm(): void {
    this.ruleForm.hidden = true;
    this.ruleList.hidden = this.addRule.hidden = false;
  }

  private entries(): RuleEntry[] {
    const entries: RuleEntry[] = [];
    for (const rule of this.app.appearanceRules) {
      const path = palettePath(rule), last = entries.at(-1);
      if (path !== null && last?.path === path) last.rules.push(rule);
      else entries.push({ path, rules: [rule] });
    }
    return entries;
  }

  private renderRules(): void {
    clear(this.ruleList);
    const entries = this.entries();
    const own = entries.filter((entry) => entry.path === null).length;
    this.rulesTitle.textContent = own > 0 ? `Règles sur mesure (${integer.format(own)})` : 'Règles sur mesure';
    if (own === 0) {
      this.ruleList.append(h('p', { class: 'hint', text: 'Colorez ou rendez transparents les éléments qui remplissent une condition, par exemple « Résistance au feu = REI 120 ».' }));
      return;
    }
    const put = (next: RuleEntry[]) => this.commit(next.flatMap((entry) => entry.rules));
    entries.slice(0, this.ruleLimit).forEach((entry, index) => {
      const [rule] = entry.rules;
      const name = entry.path !== null ? `Une couleur par « ${entry.path} »` : rule.name || `Règle ${index + 1}`;
      const active = h('input', { title: 'Appliquer cette règle', attrs: { type: 'checkbox', 'aria-label': `Appliquer ${name}` } });
      active.checked = entry.rules.some((item) => item.enabled);
      active.addEventListener('change', () => put(entries.map((item) => (item === entry ? { ...item, rules: item.rules.map((one) => ({ ...one, enabled: active.checked })) } : item))));
      const move = (to: number) => () => {
        const next = [...entries];
        [next[index], next[to]] = [next[to], next[index]];
        put(next);
      };
      const look = [rule.opacity === undefined ? '' : `${Math.round(rule.opacity * 100)} % d’opacité`, rule.opacityBy ? `opacité selon ${rule.opacityBy.property}` : ''].filter(Boolean).join(', ');
      this.ruleList.append(h('div', { class: 'appearance-rule' }, active,
        entry.path === null && rule.color ? h('span', { class: 'appearance-rule-swatch', attrs: { style: `background:${rule.color}` } }) : null,
        entry.path === null ? button(name, () => this.editRule(rule), { class: 'appearance-rule-name', title: look ? `Modifier « ${name} » (${look})` : `Modifier « ${name} »` }) : h('span', { class: 'appearance-rule-name', text: name, title: name }),
        menu({ label: `Actions : ${name}`, title: 'Actions', look: 'icon', items: [
          ...(entry.path === null ? [{ label: 'Modifier…', icon: 'edit' as const, run: () => this.editRule(rule) }] : []),
          { label: 'Monter', icon: 'up', disabled: index === 0, run: move(index - 1) },
          { label: 'Descendre', icon: 'down', summary: 'En cas de conflit, la règle du bas l’emporte', disabled: index === entries.length - 1, run: move(index + 1) },
          { label: 'Supprimer', icon: 'trash', danger: true, run: () => put(entries.filter((item) => item !== entry)) },
        ] })));
    });
    if (entries.length > this.ruleLimit) this.ruleList.append(button(`Afficher la suite (${integer.format(entries.length - this.ruleLimit)})`, () => { this.ruleLimit += MAX_RULES; this.renderRules(); }, { class: 'quiet' }));
  }

  private editRule(existing?: AppearanceRule): void {
    clear(this.ruleForm);
    this.ruleForm.hidden = false;
    this.ruleList.hidden = this.addRule.hidden = true;
    const name = h('input', { attrs: { type: 'text', value: existing?.name ?? '' } });
    const propertySelect = (label: string, value?: string, withElementFields = false) => {
      const select = h('select', { attrs: { 'aria-label': label } });
      // Une condition peut aussi viser un élément par son nom ou son identifiant.
      if (withElementFields) for (const field of ELEMENT_FIELDS) select.append(h('option', { text: fieldLabel(field), attrs: { value: field } }));
      for (const path of this.app.store.paths) select.append(h('option', { text: path, attrs: { value: path } }));
      if (value && !this.app.store.paths.includes(value) && !(withElementFields && isElementField(value))) select.append(h('option', { text: `${value} (absente)`, attrs: { value } }));
      select.value = value ?? this.path;
      return select;
    };
    const conditions = h('div', { class: 'appearance-conditions' });
    const everyone = h('p', { class: 'hint', text: 'Sans condition, la règle concerne tous les éléments.' });
    const readers: { row: HTMLElement; read: () => RuleCondition }[] = [];
    const labels: [RuleOp, string][] = [['equals', 'est'], ['not_equals', 'n’est pas'], ['contains', 'contient'], ['greater', 'plus de'], ['greater_or_equal', 'au moins'], ['less', 'moins de'], ['less_or_equal', 'au plus'], ['missing', 'est vide'], ['present', 'est rempli']];
    const addCondition = (initial?: RuleCondition) => {
      const property = propertySelect('Propriété de la condition', initial?.property, true);
      const op = h('select', { attrs: { 'aria-label': 'Comparaison' } });
      for (const [value, label] of labels) op.append(h('option', { text: label, attrs: { value } }));
      op.value = initial?.op ?? 'equals';
      const value = h('input', { attrs: { type: 'text', value: initial?.value === undefined || initial.value === null ? '' : String(initial.value), placeholder: 'Valeur', 'aria-label': 'Valeur de la condition' } });
      const scale = h('select', { attrs: { 'aria-label': 'Échelle numérique' } },
        h('option', { text: 'Un nombre', attrs: { value: 'number' } }), h('option', { text: 'Un pourcentage, de 0 à 100', attrs: { value: 'percent' } }), h('option', { text: 'Une fraction, de 0 à 1', attrs: { value: 'fraction' } }));
      scale.value = initial?.numericScale ?? 'number';
      const sync = () => { value.hidden = ['missing', 'present'].includes(op.value); scale.hidden = scale.value === 'number' && !op.value.startsWith('greater') && !op.value.startsWith('less'); };
      op.addEventListener('change', sync); sync();
      const row = h('div', { class: 'appearance-condition' }, property, op, value, scale,
        iconButton('close', 'Retirer cette condition', () => { row.remove(); readers.splice(readers.findIndex((entry) => entry.row === row), 1); everyone.hidden = readers.length > 0; }));
      readers.push({ row, read: () => {
        // Comme une propriété nouvelle : « 12,5 » est un nombre, true et false des booléens ; un champ vide reste vide.
        const parsed = coerceTo(undefined, value.value) ?? '';
        return { property: property.value, op: op.value as RuleOp, ...(['missing', 'present'].includes(op.value) ? {} : { value: parsed }), numericScale: scale.value as RuleCondition['numericScale'] };
      } });
      conditions.append(row);
      everyone.hidden = true;
    };
    for (const condition of existing?.conditions ?? [{ property: this.path, op: 'equals' as const, value: '' }]) addCondition(condition);
    const colorEnabled = checkbox({ label: 'Couleur', checked: existing ? existing.color !== undefined : true, onChange: (on) => { color.hidden = !on; } });
    const color = h('input', { class: 'swatch', attrs: { type: 'color', value: existing?.color ?? '#e15759', 'aria-label': 'Couleur de la règle' } });
    color.hidden = !colorEnabled.control.checked;
    const opacityMode = h('select', {},
      h('option', { text: 'Celle de la maquette', attrs: { value: 'none' } }),
      h('option', { text: 'Fixe', attrs: { value: 'fixed' } }),
      h('option', { text: 'Selon une propriété', attrs: { value: 'property' } }));
    opacityMode.value = existing?.opacityBy ? 'property' : existing?.opacity !== undefined ? 'fixed' : 'none';
    const opacity = h('input', { attrs: { type: 'number', min: '0', max: '100', step: '1', value: String((existing?.opacity ?? 1) * 100), 'aria-label': 'Opacité en pourcentage' } });
    const opacityProperty = propertySelect('Propriété d’opacité', existing?.opacityBy?.property);
    const opacityScale = h('select', { attrs: { 'aria-label': 'Échelle de la propriété d’opacité' } },
      h('option', { text: 'De 0 à 100', attrs: { value: 'percent' } }), h('option', { text: 'De 0 à 1', attrs: { value: 'fraction' } }));
    opacityScale.value = existing?.opacityBy?.scale ?? 'percent';
    const syncOpacity = () => { opacity.hidden = opacityMode.value !== 'fixed'; opacityProperty.hidden = opacityScale.hidden = opacityMode.value !== 'property'; };
    opacityMode.addEventListener('change', syncOpacity); syncOpacity();
    this.ruleForm.append(
      h('h3', { class: 'block-title', text: existing ? 'Modifier la règle' : 'Nouvelle règle' }),
      field({ label: 'Nom', control: name, optional: true }),
      h('div', { class: 'appearance-conditions' }, h('span', { class: 'field-label', text: 'Les éléments qui remplissent' }), conditions, everyone,
        labelButton('plus', 'Ajouter une condition', () => addCondition(), { class: 'quiet small' })),
      h('div', { class: 'appearance-color' }, colorEnabled, color),
      field({ label: 'Opacité', control: opacityMode }), opacity, opacityProperty, opacityScale,
      h('div', { class: 'filter-actions' },
        button(existing ? 'Enregistrer la règle' : 'Ajouter la règle', () => {
          const rule: AppearanceRule = { id: existing?.id ?? crypto.randomUUID(), name: name.value.trim() || undefined, enabled: existing?.enabled ?? true, conditions: readers.map((entry) => entry.read()), ...(colorEnabled.control.checked ? { color: color.value } : {}), ...(opacityMode.value === 'fixed' ? { opacity: Number(opacity.value) / 100 } : {}), ...(opacityMode.value === 'property' ? { opacityBy: { property: opacityProperty.value, scale: opacityScale.value as 'percent' | 'fraction' } } : {}) };
          try {
            validateAppearanceRules([rule], this.app.store, this.app.appearanceRules);
          } catch (error) {
            this.app.toast(error instanceof Error ? error.message : String(error), true);
            return;
          }
          const rules = [...this.app.appearanceRules], index = rules.findIndex((item) => item.id === rule.id);
          if (index === -1) rules.push(rule); else rules[index] = rule;
          if (this.commit(rules)) this.closeForm();
        }, { class: 'primary' }),
        button('Annuler', () => this.closeForm(), { class: 'quiet' }),
      ),
    );
    this.rules.open = true;
    name.focus();
    this.ruleForm.scrollIntoView({ block: 'nearest' });
  }

  // ---------------------------------------------------------------- montrer, masquer

  private setAll(visible: boolean): void {
    if (this.search.value.trim() === '') {
      if (visible) this.app.showAll();
      else this.app.setVisible(Array.from({ length: this.app.model!.count }, (_, i) => i), false);
      return;
    }
    // Pendant une recherche, l'action porte sur toutes les valeurs trouvées, y compris celles que la liste ne montre pas faute de place.
    const elements: number[] = [];
    for (const [label, members] of this.app.store.groups(this.path)) if (this.matches(label)) for (const index of members) elements.push(index);
    this.app.setVisible(elements, visible);
  }

  private matches(label: string): boolean {
    const query = fold(this.search.value);
    return query === '' || fold(label).includes(query);
  }

  private renderValues(): void {
    clear(this.values);
    this.rows = [];
    if (!this.app.model || !this.path) return;
    const groups = this.app.store.groups(this.path);
    const palette = this.painted() === this.path ? this.palette(this.path) : null;
    this.search.hidden = groups.size <= 12 && this.search.value === '';
    let matching = 0;
    for (const [label, elements] of groups) {
      if (!this.matches(label) || ++matching > MAX_ROWS) continue;
      const swatch = palette ? h('input', { class: 'swatch', title: 'Changer la couleur', attrs: { type: 'color', value: palette.get(label)!, 'aria-label': `Couleur de ${label}` } }) : null;
      swatch?.addEventListener('change', () => {
        palette!.set(label, swatch.value);
        this.setPainted(true);
      });
      const name = button(label, (event) => this.app.select(elements, 'panel', event.ctrlKey || event.metaKey || event.shiftKey), { class: 'value-label', title: `Choisir : ${label}` });
      const eye = eyeButton(() => this.app.setVisible(elements, eye.dataset.state === 'off'), `Afficher ou masquer ${label}`);
      this.values.append(h('div', { class: 'value-row' }, swatch, name, h('span', { class: 'count', text: integer.format(elements.length) }), eye));
      this.rows.push({ elements, eye });
    }
    this.note.textContent = matching === 0 ? 'Aucune valeur trouvée.' : matching > MAX_ROWS ? `${integer.format(matching - MAX_ROWS)} autres valeurs : précisez la recherche.` : '';
    this.note.hidden = this.note.textContent === '';
    this.refreshEyes();
  }

  private refreshEyes(): void {
    const state = this.app.model?.state;
    if (!state) return;
    for (const { elements, eye } of this.rows) {
      let visible = 0;
      for (const index of elements) if (state.isVisible(index)) visible++;
      eye.dataset.state = visible === elements.length ? 'on' : visible === 0 ? 'off' : 'mixed';
    }
    this.showAll.hidden = this.app.hiddenCount === 0;
  }
}
