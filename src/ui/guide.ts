// La visite guidée d'une page. À la première venue, une petite carte la propose sans rien bloquer ; acceptée, quelques conseils se
// suivent, chacun contre le vrai bouton. Passée ou finie, elle ne revient pas dans ce navigateur : « Menu » la relance.
// Un conseil dont le bouton n'est pas là (outil fermé par l'entreprise, retiré de la barre) n'est pas montré.

import { button, h, stored } from './dom.ts';

export type Side = 'right' | 'left' | 'above' | 'below';
interface Size { width: number; height: number }
interface Box extends Size { left: number; top: number }

export interface Tip {
  /** Ce que le conseil montre, relu à chaque image : la page peut se redessiner dessous. Rien, ou caché : pas de conseil. */
  target(): Element | null | undefined | readonly (Element | null | undefined)[];
  title: string;
  text: string;
  /** Le côté préféré ; sans la place, il en prend un autre. */
  side?: Side;
}
export interface GuideOptions {
  /** Le nom sous lequel ce navigateur la retient. */
  id: string;
  /** Où se pose la carte qui la propose. */
  host: HTMLElement;
  tips(): readonly Tip[];
  /** La phrase de la carte ; sinon, le nombre de conseils. */
  offer?: string;
  /** Amène la page là où sont les conseils. */
  prepare?(): void | Promise<void>;
}
export interface Guide {
  /** La proposer, si elle n'a jamais été vue ; `false` : ce n'est plus le moment, la carte se retire sans être oubliée. */
  offer(now?: boolean): void;
  start(): Promise<void>;
}

const KEY = 'viewer-bim.guide';
const seen = (): string[] => (stored.get(KEY) ?? '').split(' ').filter(Boolean);
export const guideSeen = (id: string): boolean => seen().includes(id);
export function rememberGuide(id: string): void {
  if (!guideSeen(id)) stored.set(KEY, [...seen(), id].join(' '));
}

/** Entre le bouton et la carte ; autour, jusqu'au bord de l'écran ; de la flèche au coin de la carte ; l'épaisseur de l'anneau. */
const GAP = 14, EDGE = 12, CORNER = 18, RING = 6;
const SIDES: readonly Side[] = ['right', 'left', 'above', 'below'];
const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high));

/** Où poser la carte d'un conseil contre `target`, sans sortir de l'écran ni passer sur l'en-tête (`view.top`) ; `arrow` : la flèche, depuis le haut ou la gauche de la carte. */
export function placeTip(target: Box, card: Size, view: Size & { top?: number }, first: Side = 'below'): { side: Side; left: number; top: number; arrow: number } {
  const head = view.top ?? 0;
  const room: Record<Side, number> = {
    right: view.width - target.left - target.width - card.width, left: target.left - card.width,
    above: target.top - head - card.height, below: view.height - target.top - target.height - card.height,
  };
  const order = [first, ...SIDES.filter((side) => side !== first)];
  const side = order.find((item) => room[item] >= GAP + EDGE) ?? order.reduce((best, item) => (room[item] > room[best] ? item : best));
  const middle = { x: target.left + target.width / 2, y: target.top + target.height / 2 };
  const beside = side === 'right' || side === 'left';
  const left = clamp(side === 'right' ? target.left + target.width + GAP : side === 'left' ? target.left - card.width - GAP : middle.x - card.width / 2, EDGE, view.width - card.width - EDGE);
  const top = clamp(side === 'below' ? target.top + target.height + GAP : side === 'above' ? target.top - card.height - GAP : middle.y - card.height / 2, head + EDGE, view.height - card.height - EDGE);
  return { side, left, top, arrow: beside ? clamp(middle.y - top, CORNER, card.height - CORNER) : clamp(middle.x - left, CORNER, card.width - CORNER) };
}

const elementsOf = (tip: Tip): Element[] => [tip.target()].flat().filter((item) => item instanceof Element);

/** Dans la page et répondant au clic : ni caché, ni dans un volet fermé, ni sous une fiche ouverte par-dessus. */
const visible = (item: Element): boolean => (item.checkVisibility?.() ?? item.getClientRects().length > 0) && !item.closest('[inert]');

/** Ce qu'on voit de la cible, dans l'écran ; `null` si elle n'est pas là, ou si la page est inerte sous une autre. */
function boxOf(tip: Tip): Box | null {
  const boxes = elementsOf(tip).filter(visible).map((item) => item.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
  if (boxes.length === 0) return null;
  const left = Math.max(0, Math.min(...boxes.map((box) => box.left))), top = Math.max(0, Math.min(...boxes.map((box) => box.top)));
  const width = Math.min(window.innerWidth, Math.max(...boxes.map((box) => box.right))) - left;
  const height = Math.min(window.innerHeight, Math.max(...boxes.map((box) => box.bottom))) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}
const shown = (tip: Tip): boolean => elementsOf(tip).some(visible);
const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));

export function createGuide({ id, host, tips, offer: sentence, prepare }: GuideOptions): Guide {
  let proposal: HTMLElement | null = null, wanted = false;
  /** Répondu depuis l'ouverture de la page : vaut aussi quand le navigateur ne garde rien. */
  let answered = false;
  /** Range la visite en cours ; `turn` écarte un départ dépassé par un autre. */
  let clear: (() => void) | null = null, turn = 0, starting = false;

  const withdraw = () => {
    wanted = false;
    proposal?.remove();
    proposal = null;
  };
  const answer = () => {
    answered = true;
    rememberGuide(id);
  };

  const offer = (now = true) => {
    if (!now) return withdraw();
    if (wanted || starting || clear || answered || guideSeen(id)) return;
    wanted = true;
    // La page finit de se dessiner : les conseils se comptent sur ce qu'on y voit.
    void frame().then(() => {
      if (!wanted || proposal) return;
      const count = tips().filter(shown).length;
      if (!sentence && count < 2) return void (wanted = false);
      proposal = h('section', { class: 'guide-offer', attrs: { 'aria-label': 'Visite guidée' } },
        h('strong', { text: 'Première visite ?' }), h('p', { text: sentence ?? `${count} conseils, moins d’une minute.` }),
        h('div', { class: 'guide-actions' }, button('Me montrer', () => void start()), button('Non merci', () => { answer(); withdraw(); }, { class: 'quiet' })));
      host.append(proposal);
    });
  };

  const start = async () => {
    const mine = ++turn;
    withdraw();
    clear?.();
    starting = true;
    await prepare?.();
    const all = tips(), limit = performance.now() + 5000;
    while (mine === turn && all.length > 0 && !shown(all[0]) && performance.now() < limit) await frame();
    if (mine !== turn) return;
    starting = false;
    const list = all.filter(shown);
    if (list.length > 0) show(list);
  };

  const show = (list: readonly Tip[]) => {
    const before = document.activeElement;
    const title = h('h2', { attrs: { id: `guide-${id}` } }), text = h('p');
    const place = h('span', { class: 'guide-place' });
    const skip = button('Passer', () => end(), { class: 'quiet', title: 'Fermer la visite (Échap)' });
    const next = button('', () => go(list.findIndex((tip, i) => i > at && shown(tip))), { class: 'primary' });
    const card = h('div', { class: 'guide-tip', attrs: { role: 'dialog', 'aria-labelledby': `guide-${id}`, hidden: '' } },
      h('div', { attrs: { 'aria-live': 'polite' } }, title, text), h('div', { class: 'guide-actions' }, place, skip, next));
    const ring = h('div', { class: 'guide-ring', attrs: { hidden: '' } });
    let at = -1, following = 0, drawn = '';

    /** La carte et l'anneau suivent la cible : un panneau tiré, une page qui défile ou se redessine. */
    const follow = () => {
      following = requestAnimationFrame(follow);
      const box = boxOf(list[at]);
      card.hidden = ring.hidden = !box;
      if (!box) return;
      const { innerWidth: width, innerHeight: height } = window;
      const to = placeTip(box, { width: card.offsetWidth, height: card.offsetHeight }, { width, height, top: document.querySelector('.topbar')?.getBoundingClientRect().bottom }, list[at].side);
      const now = [box.left, box.top, box.width, box.height, to.left, to.top, to.arrow].map(Math.round).join(' ');
      if (now === drawn) return;
      drawn = now;
      card.dataset.side = to.side;
      Object.assign(card.style, { left: `${to.left}px`, top: `${to.top}px` });
      card.style.setProperty('--arrow', `${to.arrow}px`);
      // Contre un bord de l'écran, l'anneau rentre de son épaisseur : il reste entier.
      const left = Math.max(RING, box.left), top = Math.max(RING, box.top);
      Object.assign(ring.style, { left: `${left}px`, top: `${top}px`, width: `${Math.min(width - RING, box.left + box.width) - left}px`, height: `${Math.min(height - RING, box.top + box.height) - top}px` });
    };
    const go = (index: number) => {
      if (index < 0) return end();
      at = index;
      const last = !list.some((tip, i) => i > at && shown(tip));
      title.textContent = list[at].title;
      text.replaceChildren(...h('p', { text: list[at].text }).childNodes);
      place.textContent = list.length > 1 ? `${at + 1} sur ${list.length}` : '';
      next.textContent = list.length === 1 ? 'Compris' : last ? 'Terminer' : 'Suivant';
      skip.hidden = last;
      const [target] = elementsOf(list[at]);
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      cancelAnimationFrame(following);
      follow();
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        for (const item of [card, ring]) item.animate([{ opacity: 0, translate: item === card ? '0 6px' : '0' }, { opacity: 1, translate: '0' }], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
      }
      next.focus({ preventScroll: true });
    };
    const onKey = (event: KeyboardEvent) => {
      // Un dialogue ou un menu ouvert par-dessus garde sa touche.
      if (event.key !== 'Escape' || card.hidden || document.querySelector('dialog[open], .menu-list:not([hidden])')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      end();
    };
    const end = () => {
      answer();
      clear?.();
    };
    clear = () => {
      clear = null;
      cancelAnimationFrame(following);
      window.removeEventListener('keydown', onKey, true);
      const held = card.contains(document.activeElement);
      card.remove();
      ring.remove();
      if (held && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey, true);
    document.body.append(ring, card);
    go(0);
  };

  return { offer, start };
}
