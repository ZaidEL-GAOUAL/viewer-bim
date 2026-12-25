import { button } from './dom.ts';
import { icon } from './icons.ts';

export type EyeState = 'on' | 'off' | 'mixed';

/** L'œil d'une ligne : il dit si ses éléments se voient (`data-state`), et les montre ou les masque. */
export function eyeButton(onClick: (event: MouseEvent) => void, label = 'Afficher ou masquer'): HTMLButtonElement {
  const eye = button('', onClick, { class: 'eye', title: label, attrs: { 'data-state': 'on', 'aria-label': label } });
  for (const [name, kind] of [['eye', 'eye-on'], ['mask', 'eye-off']] as const) {
    const glyph = icon(name);
    glyph.classList.add(kind);
    eye.append(glyph);
  }
  return eye;
}
