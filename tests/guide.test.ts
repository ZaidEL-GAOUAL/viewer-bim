import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guideSeen, nextScreen, placeTip, readVisit, rememberGuide, veilPath } from '../src/ui/guide.ts';
import { PAGES } from '../src/ui/header.ts';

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

test('le voile couvre la page et laisse claires les zones dont le conseil parle', () => {
  const holes = (path: string) => path.split('Z').filter(Boolean).slice(1);
  const button = { left: 10, top: 100, width: 60, height: 60 }, panel = { left: 84, top: 60, width: 350, height: 840 };
  assert.ok(veilPath(view, []).startsWith('M0 0H1440V900H0Z'));
  assert.equal(holes(veilPath(view, [])).length, 0);
  assert.equal(holes(veilPath(view, [button, panel])).length, 2);
  // Un réglage dans son panneau : une seule zone, sinon leur partie commune redeviendrait sombre.
  const field = { left: 100, top: 200, width: 300, height: 40 };
  assert.deepEqual(veilPath(view, [field, panel]), veilPath(view, [panel]));
  // Une troisième zone relie les deux premières.
  assert.equal(holes(veilPath(view, [button, panel, { left: 60, top: 110, width: 40, height: 20 }])).length, 1);
});

test('la visite passe d’un écran au suivant, sans en montrer un deux fois', () => {
  const next = (current: Parameters<typeof nextScreen>[1], done: string[], pages = PAGES) => nextScreen(pages, current, done)?.id ?? null;
  assert.equal(next('maquette', []), 'etude');
  assert.equal(next('etude', ['maquette']), 'chantier');
  assert.equal(next('chantier', ['maquette', 'etude']), null, 'tout a été vu');
  // Commencée au milieu, elle fait le tour.
  assert.equal(next('chantier', ['etude']), 'maquette');
  // Un écran que le profil n'a pas n'est pas proposé.
  assert.equal(next('maquette', [], PAGES.filter((page) => page.id !== 'etude')), 'chantier');
});

test('l’adresse dit ce que la visite a déjà montré', () => {
  assert.equal(readVisit(''), null);
  assert.equal(readVisit('?exemple=admin'), null);
  assert.deepEqual(readVisit('?visite='), { done: [], chapter: undefined });
  assert.deepEqual(readVisit('?exemple=guest&visite=maquette-etude&chapitre=plans'), { done: ['maquette', 'etude'], chapter: 'plans' });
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
