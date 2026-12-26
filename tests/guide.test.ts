import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guideSeen, placeTip, rememberGuide } from '../src/ui/guide.ts';

const view = { width: 1440, height: 900 }, phone = { width: 390, height: 844 }, card = { width: 300, height: 160 };
const inside = (at: { left: number; top: number }, screen: typeof view, size = card) =>
  at.left >= 0 && at.top >= 0 && at.left + size.width <= screen.width && at.top + size.height <= screen.height;

test('un conseil se place du côté demandé, contre le bouton, la flèche en face de son milieu', () => {
  const button = { left: 100, top: 300, width: 80, height: 60 };
  const at = placeTip(button, card, view, 'right');
  assert.equal(at.side, 'right');
  assert.ok(at.left > button.left + button.width, 'il ne couvre pas le bouton');
  assert.equal(at.top + at.arrow, button.top + button.height / 2);
});

test('sans la place de ce côté, il en prend un autre et reste dans l’écran', () => {
  // La barre d'outils d'un téléphone, en bas : ni à droite, ni dessous.
  const rail = { left: 0, top: 774, width: 390, height: 70 };
  const at = placeTip(rail, card, phone, 'right');
  assert.equal(at.side, 'above');
  assert.ok(inside(at, phone));
  assert.ok(at.top + card.height <= rail.top);
  // Un bouton dans le coin : la carte est ramenée dans l'écran, la flèche reste sur le bouton.
  const corner = { left: 1340, top: 70, width: 90, height: 40 };
  const below = placeTip(corner, card, view, 'below');
  assert.equal(below.side, 'below');
  assert.ok(inside(below, view));
  assert.equal(below.left + below.arrow, corner.left + corner.width / 2);
});

test('un conseil ne passe pas sur l’en-tête', () => {
  const steps = { left: 0, top: 60, width: 350, height: 80 };
  const at = placeTip(steps, card, { ...view, top: 60 }, 'right');
  assert.ok(at.top > 60);
  assert.equal(at.top + at.arrow, 100, 'la flèche reste en face');
  // Sous l'en-tête, trop juste pour passer au-dessus : il va dessous.
  assert.equal(placeTip({ left: 0, top: 230, width: 390, height: 40 }, card, { ...phone, top: 60 }, 'above').side, 'below');
});

test('une zone qui remplit l’écran ne pousse pas le conseil dehors', () => {
  const all = { left: 0, top: 0, width: 390, height: 844 };
  assert.ok(inside(placeTip(all, card, phone, 'below'), phone));
});

test('chaque page retient sa visite à part, et une seule fois', () => {
  const data = new Map<string, string>();
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } });
  try {
    assert.equal(guideSeen('maquette'), false);
    rememberGuide('maquette');
    rememberGuide('maquette');
    assert.equal(guideSeen('maquette'), true);
    assert.equal(guideSeen('chantier'), false, 'l’autre page propose encore la sienne');
    rememberGuide('chantier');
    assert.deepEqual([...data.values()], ['maquette chantier']);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
