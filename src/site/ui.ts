// Les petites pièces de la page « Étude de site » : la suite des étapes, les chiffres clés, une ligne à choisir, un champ de
// nombre, les formes à dessiner. Rien ici ne connaît l'étude ; leurs styles sont dans site.css, le reste vient du kit.

import { button, h } from '../ui/dom.ts';
import { icon, type IconName } from '../ui/icons.ts';
import { dialog, field } from '../ui/kit.ts';
import { STEPS, type StepId } from './steps.ts';
import { safeColor } from './study.ts';

/** Remplace le contenu d'un conteneur ; les enfants vides (null, false) sont ignorés. */
export function fill(box: HTMLElement, ...children: (Node | string | null | false | undefined)[]): void {
  box.replaceChildren(...children.filter((child): child is Node | string => Boolean(child)));
}

export const para = (text: string) => h('p', { class: 'site-text', text });
export const note = (text: string) => h('p', { class: 'dock-note', text });
export const heading = (text: string) => h('h3', { class: 'block-title', text });
/** Un bloc du panneau : ses éléments sont plus proches entre eux que du bloc suivant. */
export const block = (...children: (Node | null | false)[]) => h('div', { class: 'site-block' }, ...children);
export const row = (...children: (Node | null | false)[]) => h('div', { class: 'tool-row' }, ...children);

/** Un volet pour ce qui sert rarement. */
export const fold = (title: string, ...children: (Node | null | false)[]) => h('details', {}, h('summary', { text: title }), block(...children));

/** Pastille de couleur ; la couleur passe par `safeColor` puis par la propriété DOM, jamais par une chaîne de style. */
export function swatch(color: string): HTMLElement {
  const el = h('span', { class: 'site-swatch', attrs: { 'aria-hidden': 'true' } });
  el.style.backgroundColor = safeColor(color, '#9b7fd1');
  return el;
}

/** Une légende : une couleur, ce qu'elle veut dire, et combien. */
export const legendLine = (color: string, label: string, count = '') =>
  h('div', { class: 'site-legend-line' }, swatch(color), h('span', { text: label }), count ? h('strong', { text: count }) : null);

/** Les deux ou quatre chiffres qui comptent à cette étape. */
export const facts = (...items: [label: string, value: string][]) =>
  h('div', { class: 'key-facts' }, ...items.map(([label, value]) => h('div', {}, h('span', { text: label }), h('strong', { text: value }))));

/** Une ligne à choisir : son nom, ce qu'on en sait, et sa couleur s'il en faut une. `pressed` : absent, elle ne reste pas enfoncée. */
export function choice(name: string, detail: string, run: () => void, options: { pressed?: boolean; color?: string; title?: string } = {}): HTMLButtonElement {
  const el = button('', run, { class: 'dimensions-row', title: options.title ?? name, attrs: options.pressed === undefined ? {} : { 'aria-pressed': String(options.pressed) } });
  el.replaceChildren(h('span', { class: 'dimensions-name' }, options.color ? swatch(options.color) : null, name), h('span', { class: 'dimensions-values', text: detail }));
  return el;
}
export const choices = (rows: readonly HTMLElement[]) => h('div', { class: 'site-list' }, ...rows);

/** Un geste de vue : une icône et son nom dessous, comme sur la page Maquette. */
export function viewTool(control: HTMLButtonElement, name: IconName, label: string): HTMLButtonElement {
  control.classList.add('view-tool');
  control.replaceChildren(icon(name), h('span', { text: label }));
  return control;
}

/** Un champ numérique : `apply` reçoit la valeur validée (à `change`) ; une valeur hors limites est refusée. */
export function numberInput(value: number, apply: (value: number) => void, options: { min?: number; max?: number; step?: number; integer?: boolean } = {}): HTMLInputElement {
  const input = h('input', { attrs: { type: 'number', value: String(value), step: String(options.step ?? 'any') } });
  if (options.min !== undefined) input.min = String(options.min);
  if (options.max !== undefined) input.max = String(options.max);
  input.addEventListener('change', () => {
    const next = Number(input.value.replace(',', '.'));
    if (input.value.trim() === '' || !Number.isFinite(next) || (options.min !== undefined && next < options.min) || (options.max !== undefined && next > options.max) || (options.integer && !Number.isInteger(next))) {
      input.value = String(value);
      return;
    }
    value = next;
    apply(next);
  });
  return input;
}

// ------------------------------------------------------------- les étapes

export type StepMark = 'todo' | 'done' | 'busy' | 'failed';
const MARK_TEXT: Record<StepMark, string> = { todo: '', done: ', fait', busy: ', en cours', failed: ', à reprendre' };

/** La suite des étapes : où l'on est, ce qui est fait, ce qui vient. `marks` null : pas encore d'étude, seule la première est ouverte. */
export function stepper(current: StepId, marks: Record<StepId, StepMark> | null, open: (step: StepId) => void): HTMLElement {
  return h('ol', {}, ...STEPS.map((step, i) => {
    const mark = marks?.[step.id] ?? 'todo', here = step.id === current;
    const sign = h('span', { class: 'site-step-mark', attrs: { 'aria-hidden': 'true' } }, mark === 'done' && !here ? null : mark === 'failed' && !here ? '!' : String(i + 1));
    const el = button('', () => open(step.id), { class: 'site-step', title: step.heading, attrs: { 'data-state': mark, ...(here ? { 'aria-current': 'step' } : {}), ...(marks || here ? {} : { disabled: '' }) } });
    el.replaceChildren(sign, h('span', { class: 'site-step-name', text: step.title }), h('span', { class: 'visually-hidden', text: MARK_TEXT[mark] }));
    return h('li', {}, el);
  }));
}

// -------------------------------------------------------------- les formes

type Shape = 'rectangle' | 'polygon' | 'bar';
const SVG = 'http://www.w3.org/2000/svg';
/** Dessinées ici : la famille d'icônes n'a pas ces trois contours vus du dessus. */
const SHAPE_PATHS: Record<Shape, string> = {
  rectangle: 'M36 60H220V196H36Z',
  polygon: 'M44 44H140V112H212V212H44Z',
  bar: 'M32 172L196 56L224 96L60 212Z',
};

export function shapeButton(shape: Shape, label: string, title: string, run: () => void): HTMLButtonElement {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  for (const [key, value] of Object.entries({ viewBox: '0 0 256 256', fill: 'none', stroke: 'currentColor', 'stroke-width': '16', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  path.setAttribute('d', SHAPE_PATHS[shape]);
  svg.append(path);
  const el = button('', run, { class: 'site-shape', title });
  el.replaceChildren(svg, h('span', { text: label }));
  return el;
}

// ---------------------------------------------------------------- un nom

/** Demande un nom dans un dialogue ; `apply` ne reçoit jamais un nom vide. */
export function askName(title: string, label: string, value: string, apply: (name: string) => void): void {
  const name = field({ label, value, attrs: { maxlength: '200' } });
  dialog({
    title, size: 's', body: [name],
    actions: [{ label: 'Annuler' }, {
      label: 'Renommer', primary: true,
      run: () => {
        const text = name.control.value.trim();
        if (!text) {
          name.setError('Donnez un nom.');
          return false;
        }
        apply(text);
      },
    }],
  });
  name.control.select();
}
