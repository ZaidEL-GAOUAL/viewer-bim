// Les composants partagés par toutes les pages : champs, listes, tableaux, onglets, dialogues, messages, jauges. Chacun reçoit un
// seul objet d'options et renvoie un élément HTML à placer où l'on veut ; ceux qui changent ensuite portent leurs méthodes sur
// l'élément (`champ.setError(…)`, `barre.set(…)`). Leurs styles sont dans src/styles/components.css, leurs états dans la galerie
// (composants.html, en développement). Un composant non importé n'entre pas dans le paquet d'une page.

import { button, h } from './dom.ts';
import { icon, type IconName } from './icons.ts';

/** Le ton d'un message : neutre, information, réussite, attention, erreur. */
export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
type Content = Node | string | null | undefined | false;

let lastId = 0;
const newId = (name: string): string => `kit-${name}-${++lastId}`;
const TONE_ICONS: Readonly<Record<Tone, IconName>> = { neutral: 'info', info: 'info', success: 'done', warning: 'warning', danger: 'warning' };

/** Met un bouton en attente (roue, clic sans effet) le temps d'un envoi, puis le rend. */
export function setBusy(element: HTMLButtonElement, busy: boolean): void {
  element.disabled = busy;
  if (busy) element.setAttribute('aria-busy', 'true');
  else element.removeAttribute('aria-busy');
}

// ------------------------------------------------------------------ champs

export type FieldControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export interface FieldOptions<T extends FieldControl = HTMLInputElement> {
  label: string;
  /** Le contrôle à étiqueter ; absent, un champ de saisie est créé avec les options qui suivent. */
  control?: T;
  type?: string;
  value?: string;
  placeholder?: string;
  /** Autres attributs du champ créé (`autocomplete`, `required`, `maxlength`…). */
  attrs?: Record<string, string>;
  disabled?: boolean;
  /** Une aide courte, sous le champ, lue avec lui. */
  hint?: string;
  error?: string;
  /** Écrit « facultatif » à côté du nom. */
  optional?: boolean;
}
export type Field<T extends FieldControl = HTMLInputElement> = HTMLElement & {
  readonly control: T;
  /** Montre l'erreur et la relie au champ ; `null` l'efface. Elle s'efface aussi dès qu'on corrige. */
  setError(message: string | null): void;
};

/** Un champ avec son nom, son aide et son erreur, reliés au contrôle (`for`, `aria-describedby`, `aria-invalid`). */
export function field<T extends FieldControl = HTMLInputElement>(options: FieldOptions<T>): Field<T> {
  const control = options.control ?? (h('input', { attrs: { type: options.type ?? 'text', ...(options.placeholder ? { placeholder: options.placeholder } : {}), ...options.attrs } }) as T);
  if (options.value !== undefined) control.value = options.value;
  if (options.disabled) control.disabled = true;
  control.id ||= newId('field');
  const hint = options.hint ? h('p', { class: 'field-hint', text: options.hint, attrs: { id: `${control.id}-hint` } }) : null;
  const error = h('p', { class: 'field-error', attrs: { id: `${control.id}-error`, role: 'alert', hidden: '' } });
  const el = h('div', { class: 'field' },
    h('label', { class: 'field-label', attrs: { for: control.id } }, options.label, options.optional ? h('span', { class: 'field-optional', text: ' (facultatif)' }) : null),
    control, error, hint);
  const setError = (message: string | null) => {
    error.textContent = message ?? '';
    error.hidden = !message;
    const described = [message ? error.id : '', hint?.id ?? ''].filter(Boolean).join(' ');
    if (described) control.setAttribute('aria-describedby', described);
    else control.removeAttribute('aria-describedby');
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  };
  setError(options.error ?? null);
  control.addEventListener('input', () => setError(null));
  return Object.assign(el, { control, setError });
}

export type SelectItem = string | { value: string; label: string; disabled?: boolean };
export interface SelectOptions {
  options: readonly SelectItem[];
  value?: string;
  /** Nom accessible, quand la liste n'est pas dans un `field`. */
  label?: string;
  /** Première entrée, sans valeur (« Tous les statuts »). */
  empty?: string;
  disabled?: boolean;
  onChange?(value: string): void;
}

/** Une liste déroulante. À placer dans un `field` (`control`), ou seule avec `label`. */
export function select({ options, value, label, empty, disabled, onChange }: SelectOptions): HTMLSelectElement {
  const el = h('select', label ? { attrs: { 'aria-label': label } } : {});
  if (empty !== undefined) el.append(h('option', { text: empty, attrs: { value: '' } }));
  for (const item of options) {
    const entry = typeof item === 'string' ? { value: item, label: item } : item;
    el.append(h('option', { text: entry.label, attrs: { value: entry.value, ...('disabled' in entry && entry.disabled ? { disabled: '' } : {}) } }));
  }
  if (value !== undefined) el.value = value;
  el.disabled = disabled ?? false;
  if (onChange) el.addEventListener('change', () => onChange(el.value));
  return el;
}

export interface CheckboxOptions {
  label: string;
  hint?: string;
  checked?: boolean;
  disabled?: boolean;
  /** `switch` : un interrupteur, pour ce qui prend effet tout de suite (un module activé). */
  look?: 'box' | 'switch';
  onChange?(checked: boolean): void;
}
export type Checkbox = HTMLLabelElement & { readonly control: HTMLInputElement };

/** Une case à cocher (ou un interrupteur) avec son texte et son aide ; toute la ligne se clique. */
export function checkbox({ label, hint, checked, disabled, look = 'box', onChange }: CheckboxOptions): Checkbox {
  const control = h('input', { class: look === 'switch' ? 'switch' : '', attrs: { type: 'checkbox', ...(look === 'switch' ? { role: 'switch' } : {}) } });
  control.checked = checked ?? false;
  control.disabled = disabled ?? false;
  const name = h('span', { class: 'check-name', text: label, attrs: { id: newId('check') } });
  control.setAttribute('aria-labelledby', name.id);
  const help = hint ? h('span', { class: 'field-hint', text: hint, attrs: { id: newId('check') } }) : null;
  if (help) control.setAttribute('aria-describedby', help.id);
  if (onChange) control.addEventListener('change', () => onChange(control.checked));
  // `control` est déjà une propriété des étiquettes HTML : leur premier champ, donc cette case.
  return h('label', { class: 'check' }, control, h('span', { class: 'check-text' }, name, help)) as Checkbox;
}

export interface SegmentedOptions<V extends string = string> {
  label: string;
  options: readonly { value: V; label: string; title?: string; disabled?: boolean }[];
  value: V;
  onChange?(value: V): void;
}
export type Segmented<V extends string = string> = HTMLElement & { value: V };

/** Un choix parmi deux à quatre valeurs courtes, toutes visibles (format GLB ou USD). Au-delà, prendre `select`. */
export function segmented<V extends string>({ label, options, value, onChange }: SegmentedOptions<V>): Segmented<V> {
  const el = h('div', { class: 'segmented', attrs: { role: 'group', 'aria-label': label } });
  let current = value;
  const buttons = options.map((option) => button(option.label, () => {
    if (option.value === current) return;
    set(option.value);
    onChange?.(option.value);
  }, { title: option.title, attrs: option.disabled ? { disabled: '' } : {} }));
  const set = (next: V) => {
    current = next;
    options.forEach((option, i) => buttons[i].setAttribute('aria-pressed', String(option.value === next)));
  };
  el.append(...buttons);
  set(value);
  return Object.defineProperty(el, 'value', { get: () => current, set }) as unknown as Segmented<V>;
}

// ------------------------------------------------------------------ menu

export interface MenuItem {
  label: string;
  icon?: IconName;
  summary?: string;
  /** L'action, ou l'adresse à ouvrir. */
  run?(): void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Une entrée à cocher : son état. */
  checked?: boolean;
  /** Le menu reste ouvert, ses entrées relues (un réglage qui change sur place). */
  stay?: boolean;
}
export type MenuEntry = MenuItem | { heading: string };
export interface MenuOptions {
  /** Nom du bouton ; seulement lu, avec `look: 'icon'`. */
  label: string;
  title?: string;
  /** Une fonction est relue à chaque ouverture : les entrées suivent l'état du moment. */
  items: readonly MenuEntry[] | (() => readonly MenuEntry[]);
  look?: 'button' | 'quiet' | 'icon';
  icon?: IconName;
  /** Sans chevron : un outil dans une barre d'icônes. */
  bare?: boolean;
}
/** Le bouton et sa liste ; `trigger` est le bouton, pour le désactiver ou le renommer. */
export type Menu = HTMLElement & { readonly trigger: HTMLButtonElement };

/** Un bouton qui ouvre une courte liste d'actions. Flèches, Début, Fin et Échap au clavier ; un clic ailleurs la referme. */
export function menu({ label, title = label, items, look = 'button', icon: glyph, bare = false }: MenuOptions): Menu {
  const trigger = h('button', { class: look === 'icon' ? 'icon-button' : `${bare ? '' : 'menu-trigger'}${look === 'quiet' ? ' quiet' : ''}`.trim(), title, attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' } },
    look === 'icon' ? icon(glyph ?? 'more') : null, look !== 'icon' && glyph ? icon(glyph) : null, look !== 'icon' ? h('span', { class: 'menu-label', text: label }) : null, look !== 'icon' && !bare ? icon('chevron') : null);
  if (look === 'icon') trigger.setAttribute('aria-label', label);
  // `popover` met la liste au-dessus de tout, sans être coupée par une barre ou un tableau qui défile.
  const list = h('div', { class: 'menu-list', attrs: { role: 'menu', 'aria-label': label, popover: 'manual', hidden: '' } });
  const wrap = h('div', { class: 'menu-wrap' }, trigger, list);
  const rows = () => [...list.querySelectorAll<HTMLElement>('.dock-row:not([aria-disabled])')];

  const outside = (event: Event) => { if (!wrap.contains(event.target as Node)) close(); };
  const close = (focus = false) => {
    if (list.hidden) return;
    list.hidePopover?.();
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', onResize);
    if (focus) trigger.focus();
  };
  const onResize = () => close();
  const fill = () => {
    const entries = typeof items === 'function' ? items() : items;
    // Dès qu'une entrée se coche, toutes laissent la place de la coche.
    list.classList.toggle('checks', entries.some((item) => !('heading' in item) && item.checked !== undefined));
    list.replaceChildren(...entries.map(entryRow));
  };
  const entryRow = (item: MenuEntry): HTMLElement => {
    if ('heading' in item) return h('p', { class: 'menu-heading', text: item.heading, attrs: { role: 'presentation' } });
    const row = h(item.href ? 'a' : 'button', {
      class: `dock-row${item.danger ? ' danger' : ''}`,
      attrs: {
        role: item.checked === undefined ? 'menuitem' : 'menuitemradio', tabindex: '-1',
        ...(item.checked === undefined ? {} : { 'aria-checked': String(item.checked) }),
        ...(item.href ? { href: item.href } : { type: 'button' }), ...(item.disabled ? { 'aria-disabled': 'true' } : {}),
      },
    }, item.icon ? icon(item.icon) : null, h('span', { class: 'dock-row-name', text: item.label }), item.summary ? h('span', { class: 'dock-row-summary', text: item.summary }) : null);
    row.addEventListener('click', (event) => {
      if (item.disabled) return event.preventDefault();
      if (!item.stay) close(!item.href);
      item.run?.();
      if (item.stay) {
        const at = [...list.children].indexOf(row);
        fill();
        (list.children[at] as HTMLElement | undefined)?.focus();
      }
    });
    return row;
  };
  /** Sous le bouton, calée sur son bord le plus proche du bord de la page ; au-dessus s'il n'y a pas la place. */
  const place = () => {
    const at = trigger.getBoundingClientRect(), { innerWidth: width, innerHeight: height } = window, gap = 4, edge = 8;
    const below = height - at.bottom - gap - edge, above = at.top - gap - edge;
    const up = below < list.scrollHeight && above > below;
    list.style.maxHeight = `${Math.max(96, up ? above : below)}px`;
    const left = at.left + at.width / 2 > width / 2 ? at.right - list.offsetWidth : at.left;
    list.style.left = `${Math.max(edge, Math.min(left, width - edge - list.offsetWidth))}px`;
    list.style.top = up ? 'auto' : `${at.bottom + gap}px`;
    list.style.bottom = up ? `${height - at.top + gap}px` : 'auto';
  };
  trigger.addEventListener('click', () => {
    if (!list.hidden) return close();
    fill();
    list.hidden = false;
    list.showPopover?.();
    place();
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', onResize);
    rows()[0]?.focus();
  });
  wrap.addEventListener('keydown', (event) => {
    if (list.hidden) return;
    const all = rows(), at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to !== undefined) all[(to + all.length) % all.length]?.focus();
    else if (event.key === 'Escape') close(true);
    else {
      if (event.key === 'Tab') close();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  return Object.assign(wrap, { trigger });
}

// ------------------------------------------------------------------ tableau

export interface Column<Row> {
  label: string;
  cell(row: Row): Node | string | number | null | undefined;
  /** `end` pour les nombres. */
  align?: 'start' | 'end';
  /** Largeur CSS (« 120px », « 30% ») ; absente, selon le contenu. */
  width?: string;
}
export interface TableOptions<Row> {
  /** Ce que contient le tableau, lu par un lecteur d'écran. */
  label: string;
  /** La première colonne nomme la ligne ; sur un téléphone, chaque ligne devient une fiche à ce titre. */
  columns: readonly Column<Row>[];
  /** `null` : en cours de chargement. */
  rows: readonly Row[] | null;
  /** Les actions d'une ligne, dans un menu au bout ; une liste vide n'en montre pas. */
  actions?(row: Row): readonly MenuEntry[];
  /** Ce qu'on voit sans aucune ligne (`emptyState`). */
  empty?: HTMLElement;
}
export type Table<Row> = HTMLElement & { setRows(rows: readonly Row[] | null): void };

/** Un tableau de lignes avec un menu d'actions par ligne, son attente et son état vide ; des fiches sur un téléphone. */
export function table<Row>({ label, columns, rows, actions, empty }: TableOptions<Row>): Table<Row> {
  const body = h('tbody');
  const head = h('tr', {}, ...columns.map((column) => h('th', { class: column.align === 'end' ? 'end' : '', text: column.label, attrs: { scope: 'col', ...(column.width ? { style: `width:${column.width}` } : {}) } })),
    actions ? h('th', { class: 'table-actions' }, h('span', { class: 'visually-hidden', text: 'Actions' })) : null);
  const grid = h('table', { class: 'table', attrs: { 'aria-label': label } }, h('thead', {}, head), body);
  const el = h('div', { class: 'table-box' }, grid);
  if (empty) el.append(empty);
  const setRows = (next: readonly Row[] | null) => {
    grid.setAttribute('aria-busy', String(next === null));
    grid.hidden = next?.length === 0 && Boolean(empty);
    if (empty) empty.hidden = next?.length !== 0;
    body.replaceChildren(...(next === null
      ? Array.from({ length: 3 }, () => h('tr', { class: 'table-waiting' }, ...[...columns, ...(actions ? [null] : [])].map(() => h('td', {}, h('span', { class: 'skeleton' })))))
      : next.map((row) => {
        const cells = columns.map((column, i) => {
          const value = column.cell(row);
          const content = typeof value === 'number' ? String(value) : value;
          return h(i === 0 ? 'th' : 'td', { class: column.align === 'end' ? 'end' : '', attrs: { 'data-label': column.label, ...(i === 0 ? { scope: 'row' } : {}) } }, content);
        });
        const list = actions?.(row) ?? [];
        return h('tr', {}, ...cells, actions ? h('td', { class: 'table-actions' }, list.length > 0 ? menu({ label: `Actions : ${cells[0].textContent}`, title: 'Actions', look: 'icon', items: list }) : null) : null);
      })));
  };
  setRows(rows);
  return Object.assign(el, { setRows });
}

// ------------------------------------------------------------------ onglets

export interface TabItem {
  id: string;
  label: string;
  count?: number;
  /** Un lien vers une autre vue de la page (toutes les entrées, ou aucune). */
  href?: string;
  /** Le contenu ; une fonction n'est appelée qu'à la première ouverture. */
  panel?: HTMLElement | (() => HTMLElement);
}
export interface TabsOptions { label: string; tabs: readonly TabItem[]; current?: string; onChange?(id: string): void }
export type Tabs = HTMLElement & { readonly current: string; select(id: string): void };

/** Des onglets : des liens (`href`, navigation par l'adresse) ou des panneaux montrés l'un après l'autre (`panel`, flèches au clavier). */
export function tabs({ label, tabs: items, current = items[0]?.id ?? '', onChange }: TabsOptions): Tabs {
  const links = items.every((item) => item.href);
  const strip = h(links ? 'nav' : 'div', { class: 'tabs', attrs: { 'aria-label': label, ...(links ? {} : { role: 'tablist' }) } });
  const el = links ? strip : h('div', { class: 'tabs-box' }, strip);
  const name = newId('tabs');
  const panels = new Map<string, HTMLElement>();
  const heads = items.map((item) => {
    const head = h(links ? 'a' : 'button', { class: 'tab', attrs: links ? { href: item.href! } : { type: 'button', role: 'tab', id: `${name}-${item.id}`, 'aria-controls': `${name}-${item.id}-panel` } },
      item.label, item.count === undefined ? null : h('span', { class: 'tab-count', text: String(item.count) }));
    if (!links) {
      head.addEventListener('click', () => { if (item.id !== current) { select(item.id); onChange?.(item.id); } });
      const panel = h('div', { class: 'tab-panel', attrs: { role: 'tabpanel', id: `${name}-${item.id}-panel`, 'aria-labelledby': `${name}-${item.id}`, hidden: '' } });
      panels.set(item.id, panel);
      el.append(panel);
    }
    return head;
  });
  strip.append(...heads);
  const select = (id: string) => {
    current = id;
    items.forEach((item, i) => {
      const on = item.id === id;
      if (links) {
        if (on) heads[i].setAttribute('aria-current', 'page');
        else heads[i].removeAttribute('aria-current');
        return;
      }
      heads[i].setAttribute('aria-selected', String(on));
      heads[i].tabIndex = on ? 0 : -1;
      const panel = panels.get(item.id)!;
      if (on && panel.childElementCount === 0 && item.panel) panel.append(typeof item.panel === 'function' ? item.panel() : item.panel);
      panel.hidden = !on;
    });
  };
  if (!links) {
    strip.addEventListener('keydown', (event) => {
      const at = items.findIndex((item) => item.id === current);
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: items.length - 1 }[(event as KeyboardEvent).key];
      if (to === undefined) return;
      event.preventDefault();
      const next = (to + items.length) % items.length;
      heads[next].click();
      heads[next].focus();
    });
  }
  select(current);
  return Object.defineProperty(Object.assign(el, { select }), 'current', { get: () => current }) as unknown as Tabs;
}

// ------------------------------------------------------------------ dialogue

export interface DialogAction {
  label: string;
  /** L'action principale : Entrée dans un champ la déclenche. */
  primary?: boolean;
  danger?: boolean;
  /**
   * Fait le travail, puis le dialogue se ferme. `false` le garde ouvert (une erreur montrée dans un champ) ; une promesse met le
   * bouton en attente ; une exception s'affiche dans le dialogue. Absent : ferme seulement.
   */
  run?(dialog: HTMLDialogElement): unknown;
}
export interface DialogOptions {
  title: string;
  /** Une phrase sous le titre. */
  text?: string;
  body?: readonly Content[];
  actions?: readonly DialogAction[];
  size?: 's' | 'm' | 'l';
  /** Faux : ni croix ni Échap (un choix est nécessaire). */
  closable?: boolean;
  onClose?(): void;
}

/** Ouvre un dialogue : le reste de la page est inerte, le clavier y reste, Échap ferme, le bouton d'avant retrouve le clavier. */
export function dialog({ title, text, body = [], actions = [], size = 'm', closable = true, onClose }: DialogOptions): HTMLDialogElement {
  const heading = h('h2', { class: 'dialog-title', text: title, attrs: { id: newId('dialog') } });
  const problem = h('div', { class: 'dialog-problem', attrs: { hidden: '' } });
  const cross = button('', () => el.close(), { class: 'icon-button quiet dialog-close', title: 'Fermer', attrs: { 'aria-label': 'Fermer' } });
  cross.append(icon('close'));
  const buttons = actions.map((action) => {
    const element = button(action.label, () => { if (!action.primary) void run(action, element); }, { class: [action.primary ? 'primary' : '', action.danger ? 'danger' : ''].filter(Boolean).join(' '), attrs: { type: action.primary ? 'submit' : 'button' } });
    return element;
  });
  const content = h('div', { class: 'dialog-body' }, text ? h('p', { class: 'dialog-text', text }) : null, ...body, problem);
  // `novalidate` : nos messages, en français et sous le champ, et non la bulle du navigateur.
  const form = h('form', { class: 'dialog-form', attrs: { novalidate: '' } }, h('header', { class: 'dialog-head' }, heading, closable ? cross : null), content,
    buttons.length > 0 ? h('footer', { class: 'dialog-foot' }, ...buttons) : null);
  const el = h('dialog', { class: `dialog dialog-${size}`, attrs: { 'aria-labelledby': heading.id } }, form);
  const run = async (action: DialogAction, element: HTMLButtonElement) => {
    problem.hidden = true;
    let keep = false;
    try {
      const result = action.run?.(el);
      if (result instanceof Promise) {
        setBusy(element, true);
        keep = (await result) === false;
      } else keep = result === false;
    } catch (error) {
      keep = true;
      problem.replaceChildren(notice({ tone: 'danger', text: error instanceof Error ? error.message : String(error) }));
      problem.hidden = false;
    }
    setBusy(element, false);
    if (!keep) el.close();
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const at = actions.findIndex((action) => action.primary);
    if (at >= 0 && !buttons[at].disabled) void run(actions[at], buttons[at]);
  });
  el.addEventListener('cancel', (event) => { if (!closable) event.preventDefault(); });
  el.addEventListener('close', () => {
    el.remove();
    onClose?.();
  });
  // Un clic à côté ferme, si le geste a commencé à côté (pas une sélection de texte qui déborde).
  let outside = false;
  el.addEventListener('pointerdown', (event) => { outside = event.target === el; });
  el.addEventListener('click', (event) => { if (closable && outside && event.target === el) el.close(); });
  el.addEventListener('keydown', (event) => {
    // Les raccourcis de la page ne voient pas ce qui se tape ici ; la tabulation tourne dans le dialogue.
    event.stopPropagation();
    if (event.key !== 'Tab') return;
    const stops = [...el.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex="0"]')].filter((item) => !item.matches(':disabled') && item.tabIndex >= 0 && item.getClientRects().length > 0);
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement !== edge && el.contains(document.activeElement) && document.activeElement !== el) return;
    event.preventDefault();
    (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
  });
  document.body.append(el);
  el.showModal();
  (content.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]):not(:disabled), select, textarea') ?? buttons.find((_, i) => !actions[i].danger) ?? buttons[0] ?? cross).focus();
  return el;
}

export interface ConfirmOptions {
  title: string;
  /** Ce qui va se passer, et si c'est définitif. */
  text?: string;
  /** Le verbe de l'action (« Retirer du projet »), jamais « OK ». */
  action: string;
  cancel?: string;
  danger?: boolean;
  /** Pour ce qui ne se rattrape pas : le mot à recopier avant de pouvoir confirmer. */
  typed?: string;
}

/** Demande confirmation ; la promesse donne vrai si l'action est confirmée, faux si on annule ou ferme. */
export function confirm({ title, text, action, cancel = 'Annuler', danger, typed }: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const word = typed ? field({ label: `Pour confirmer, recopiez « ${typed} »`, attrs: { autocomplete: 'off' } }) : null;
    dialog({
      title, text, size: 's', body: [word],
      actions: [{ label: cancel }, {
        label: action, primary: true, danger,
        run: () => {
          if (word && word.control.value.trim() !== typed) {
            word.setError('Ce n’est pas le même texte.');
            word.control.focus();
            return false;
          }
          answer = true;
          return true;
        },
      }],
      onClose: () => resolve(answer),
    });
  });
}

// ------------------------------------------------------------------ messages et états

export interface NoticeOptions {
  tone?: Tone;
  title?: string;
  text?: string;
  body?: readonly Content[];
  /** Un ou deux boutons (« Réessayer »). */
  actions?: readonly HTMLElement[];
  /** Montre une croix ; le message se retire, puis `onClose` est appelée. */
  onClose?(): void;
}

/** Un message dans la page : information, réussite, attention ou erreur (celle-ci est annoncée tout de suite). */
export function notice({ tone = 'info', title, text, body = [], actions = [], onClose }: NoticeOptions): HTMLElement {
  const el = h('div', { class: `notice ${tone}`, attrs: { role: tone === 'danger' ? 'alert' : 'status' } }, icon(TONE_ICONS[tone]),
    h('div', { class: 'notice-text' }, title ? h('strong', { text: title }) : null, text ? h('p', { text }) : null, ...body, actions.length > 0 ? h('div', { class: 'notice-actions' }, ...actions) : null));
  if (onClose) {
    const cross = button('', () => { el.remove(); onClose(); }, { class: 'icon-button quiet', title: 'Fermer', attrs: { 'aria-label': 'Fermer ce message' } });
    cross.append(icon('close'));
    el.append(cross);
  }
  return el;
}

export interface BadgeOptions { label: string; tone?: Tone; title?: string }

/** Un état en un mot, dans une ligne ou à côté d'un titre (« Administrateur », « En retard »). */
export function badge({ label, tone = 'neutral', title }: BadgeOptions): HTMLElement {
  return h('span', { class: `badge ${tone}`, text: label, title });
}

export interface EmptyStateOptions { icon?: IconName; title: string; text?: string; actions?: readonly HTMLElement[] }

/** Ce qu'on voit quand il n'y a rien : ce qui viendra ici, et le bouton pour commencer. */
export function emptyState({ icon: glyph, title, text, actions = [] }: EmptyStateOptions): HTMLElement {
  return h('div', { class: 'empty-state' }, glyph ? icon(glyph) : null, h('p', { class: 'empty-state-title', text: title }), text ? h('p', { class: 'empty-state-text', text }) : null,
    actions.length > 0 ? h('div', { class: 'empty-state-actions' }, ...actions) : null);
}

export interface ProgressState {
  /** De 0 à 1 ; `null` : en cours, sans mesure. */
  value?: number | null;
  /** Ce qui se passe (« 120 Mo sur 340 Mo », « Connexion perdue, nouvel essai »). */
  detail?: string;
  state?: 'running' | 'done' | 'error';
}
export interface ProgressOptions extends ProgressState {
  label: string;
  onCancel?(): void;
  onRetry?(): void;
  /** Retirer la ligne d'une tâche qui a échoué. */
  onClose?(): void;
}
export type Progress = HTMLElement & { set(state: ProgressState): void };

/** L'avancement d'une tâche longue (un envoi de fichier) : annuler tant qu'elle court, réessayer si elle échoue. */
export function progress({ label, onCancel, onRetry, onClose, ...initial }: ProgressOptions): Progress {
  const now: Required<ProgressState> = { value: null, detail: '', state: 'running' };
  const percent = h('span', { class: 'progress-value' });
  const fill = h('div', { class: 'bar-fill' });
  const bar = h('div', { class: 'bar', attrs: { role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100' } }, fill);
  const detail = h('span', { class: 'progress-detail', attrs: { role: 'status' } });
  const cancel = onCancel ? button('Annuler', onCancel, { class: 'small' }) : null;
  const retry = onRetry ? button('Réessayer', onRetry, { class: 'small' }) : null;
  const close = onClose ? button('Fermer', onClose, { class: 'small' }) : null;
  const el = h('div', { class: 'progress' }, h('div', { class: 'progress-head' }, h('span', { class: 'progress-label', text: label, title: label }), percent), bar, h('div', { class: 'progress-foot' }, detail, cancel, retry, close));
  const set = (state: ProgressState) => {
    Object.assign(now, state);
    const done = now.state === 'done', share = done ? 1 : now.value === null ? null : Math.min(1, Math.max(0, now.value));
    el.dataset.state = now.state;
    bar.classList.toggle('waiting', share === null && now.state === 'running');
    fill.style.width = share === null ? '' : `${share * 100}%`;
    percent.textContent = share === null ? '' : `${Math.floor(share * 100)} %`;
    if (share === null) bar.removeAttribute('aria-valuenow');
    else bar.setAttribute('aria-valuenow', String(Math.floor(share * 100)));
    detail.textContent = now.detail;
    if (cancel) cancel.hidden = now.state !== 'running';
    if (retry) retry.hidden = now.state !== 'error';
    if (close) close.hidden = now.state !== 'error';
  };
  set(initial);
  return Object.assign(el, { set });
}

export interface MeterOptions {
  label: string;
  value: number;
  /** La limite ; `null` : aucune. */
  max: number | null;
  /** Écrit une quantité (« 4,1 Gio ») ; absent, un nombre à la française. */
  format?(value: number): string;
  /** Part à partir de laquelle on prévient (0,8). */
  warnAt?: number;
  /** Une phrase sous la jauge (« Remis à zéro le 1er février »). */
  hint?: string;
}
export type Meter = HTMLElement & { set(value: number, max?: number | null): void };

/** Une consommation face à sa limite : bleue, orange dès 80 %, rouge à 100 % ; l'état est aussi écrit, pas seulement coloré. */
export function meter({ label, value, max, format = (n) => n.toLocaleString('fr-FR'), warnAt = 0.8, hint }: MeterOptions): Meter {
  const figure = h('span', { class: 'meter-figure' }), state = h('span', { class: 'meter-state' });
  const fill = h('div', { class: 'bar-fill' });
  const bar = h('div', { class: 'bar', attrs: { role: 'meter', 'aria-label': label, 'aria-valuemin': '0' } }, fill);
  const el = h('div', { class: 'meter' }, h('div', { class: 'meter-head' }, h('span', { class: 'meter-label', text: label }), figure), bar,
    h('div', { class: 'meter-foot' }, state, hint ? h('span', { class: 'field-hint', text: hint }) : null));
  let limit = max;
  const set = (amount: number, next: number | null = limit) => {
    limit = next;
    const share = limit === null ? 0 : limit > 0 ? amount / limit : 1;
    const level = limit === null ? 'none' : share >= 1 ? 'full' : share >= warnAt ? 'near' : 'ok';
    el.dataset.level = level;
    bar.hidden = limit === null;
    fill.style.width = `${Math.min(1, share) * 100}%`;
    figure.textContent = limit === null ? format(amount) : `${format(amount)} sur ${format(limit)}`;
    state.textContent = level === 'full' ? 'Limite atteinte' : level === 'none' ? 'Sans limite' : `${Math.floor(share * 100)} %${level === 'near' ? ' : limite bientôt atteinte' : ''}`;
    bar.setAttribute('aria-valuemax', String(limit ?? amount));
    bar.setAttribute('aria-valuenow', String(Math.min(amount, limit ?? amount)));
    bar.setAttribute('aria-valuetext', `${figure.textContent}, ${state.textContent}`);
  };
  set(value);
  return Object.assign(el, { set });
}

export interface AvatarOptions {
  /** Un nom, ou à défaut une adresse e-mail : ses initiales s'affichent. */
  name: string;
  size?: 's' | 'm' | 'l';
  href?: string;
  title?: string;
}

/** Les initiales d'une personne dans un rond, seules ou en lien vers son compte. */
export function avatar({ name, size = 'm', href, title = name }: AvatarOptions): HTMLElement {
  const letters = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || '?';
  const attrs: Record<string, string> = href ? { href, 'aria-label': title } : { 'aria-hidden': 'true' };
  return h(href ? 'a' : 'span', { class: `avatar avatar-${size}`, text: letters, title, attrs });
}
