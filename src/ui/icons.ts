// Les icônes de l'interface : Phosphor, une seule famille. Chaque outil se dit par une icône et son nom ; une icône seule ne sert
// qu'aux gestes que tout le monde connaît (fermer, chercher), avec un nom accessible.

import { button } from './dom.ts';
import { ICON_PATHS } from './iconPaths.ts';

export type IconName = keyof typeof ICON_PATHS;
const SVG = 'http://www.w3.org/2000/svg';

/** Une icône décorative, à placer à côté d'un texte. Celles des outils ont une version pleine, que la feuille de style montre quand leur bouton est enfoncé. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 256 256', fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
  const [line, full] = ICON_PATHS[name] as readonly [string, string?];
  for (const [kind, d] of full ? [['line', line], ['full', full]] : [['', line]]) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    if (kind) path.setAttribute('class', `icon-${kind}`);
    svg.append(path);
  }
  return svg;
}

/** Un bouton fait d'une seule icône : son nom accessible et sa bulle sont obligatoires. */
export function iconButton(name: IconName, label: string, onClick: () => void, title = label): HTMLButtonElement {
  const element = button('', onClick, { class: 'icon-button', title, attrs: { 'aria-label': label } });
  element.append(icon(name));
  return element;
}

/** Le « ? » d'un panneau : ce qu'il a de moins évident, montré sur place (guide.ts). */
export function helpButton(onClick: () => void): HTMLButtonElement {
  const element = iconButton('help', 'Comment ça marche', onClick);
  element.classList.add('dock-help');
  return element;
}

/** Une icône et son nom, dans un bouton ordinaire. */
export function labelButton(name: IconName, label: string, onClick: () => void, options: Parameters<typeof button>[2] = {}): HTMLButtonElement {
  const element = button(label, onClick, options);
  element.prepend(icon(name));
  return element;
}
