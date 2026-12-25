// La largeur des panneaux de gauche et de droite : on tire leur bord, à la souris, au doigt ou aux flèches, et le navigateur la
// garde. Un double-clic remet celle du départ. La feuille de style lit `--left-size` et `--right-size` sur la page.

import { h, stored } from './dom.ts';

export type PanelSide = 'left' | 'right';
const KEY = 'viewer-bim.panneaux';
const START: Record<PanelSide, number> = { left: 352, right: 340 };
export const PANEL_MIN = 260;
const PANEL_MAX = 620;
/** Un panneau ne prend jamais plus de la moitié de l'écran, ou presque : la maquette reste ce qu'on regarde. */
const SHARE = 0.45;

/** Les largeurs gardées, « 352 340 » ; illisibles, celles du départ. */
export function readSizes(text: string | null): Record<PanelSide, number> {
  const [left, right] = (text ?? '').split(' ').map(Number);
  const valid = (value: number, side: PanelSide) => (value >= PANEL_MIN && value <= PANEL_MAX ? Math.round(value) : START[side]);
  return { left: valid(left, 'left'), right: valid(right, 'right') };
}
export const clampSize = (width: number, room: number): number => Math.round(Math.max(PANEL_MIN, Math.min(width, PANEL_MAX, room * SHARE)));

let sizes: Record<PanelSide, number> | null = null;
const show = (side: PanelSide) => document.documentElement.style.setProperty(`--${side}-size`, `${sizes![side]}px`);

/** La poignée au bord d'un panneau : à placer dedans, il doit être en `position: relative`. */
export function panelGrip(side: PanelSide): HTMLElement {
  sizes ??= readSizes(stored.get(KEY));
  show(side);
  const label = side === 'left' ? 'Largeur du panneau de gauche' : 'Largeur du panneau de droite';
  const grip = h('div', { class: `grip ${side}`, title: 'Glisser pour changer la largeur, double-clic pour la remettre', attrs: { role: 'separator', 'aria-orientation': 'vertical', tabindex: '0', 'aria-label': label, 'aria-valuemin': String(PANEL_MIN), 'aria-valuemax': String(PANEL_MAX), 'aria-valuenow': String(sizes[side]) } });
  const set = (width: number, keep = true) => {
    sizes![side] = clampSize(width, window.innerWidth);
    show(side);
    grip.setAttribute('aria-valuenow', String(sizes![side]));
    if (keep) stored.set(KEY, `${sizes!.left} ${sizes!.right}`);
  };
  const outward = side === 'left' ? 1 : -1;
  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    grip.classList.add('dragging');
    const from = event.clientX, width = grip.parentElement!.offsetWidth;
    const move = (at: PointerEvent) => set(width + (at.clientX - from) * outward, false);
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', () => {
      grip.removeEventListener('pointermove', move);
      grip.classList.remove('dragging');
      set(sizes![side]);
    }, { once: true });
  });
  grip.addEventListener('dblclick', () => set(START[side]));
  grip.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -20, ArrowRight: 20 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    set(sizes![side] + step * outward);
  });
  return grip;
}
