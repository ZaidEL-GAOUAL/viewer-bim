// La visite guidée d'une page. À la première venue, une petite carte la propose sans rien bloquer ; acceptée, quelques conseils se
// suivent, chacun contre le vrai bouton. Passée ou finie, elle ne revient pas dans ce navigateur : « Menu » la relance.
// Un conseil dont le bouton n'est pas là (outil fermé par l'entreprise, retiré de la barre) n'est pas montré.
// Le « ? » d'un panneau montre de la même façon ce que l'outil a de moins évident (`explain`, toolTips.ts).
// Pendant un conseil, un voile léger couvre la page, sauf ce dont il parle ; elle répond toujours dessous.

import { bind, button, h, stored } from './dom.ts';

export type Side = 'right' | 'left' | 'above' | 'below';
interface Size { width: number; height: number }
interface Box extends Size { left: number; top: number }

type Targets = Element | null | undefined | readonly (Element | null | undefined)[];

export interface Tip {
  /** Ce que le conseil montre, relu à chaque image : la page peut se redessiner dessous. Rien, ou caché : pas de conseil. */
  target(): Targets;
  /** Le reste de ce dont il parle, que le voile laisse clair aussi : le panneau autour, la maquette. */
  lit?(): Targets;
  title: string;
  text: string;
  /** Le côté préféré ; sans la place, il en prend un autre. */
  side?: Side;
  /** Met la page dans l'état dont il parle : un panneau à ouvrir, ou à replier. */
  show?(): void;
  /** Avec `show` : ce conseil a lieu d'être, même si sa cible n'est pas encore à l'écran. */
  when?(): boolean;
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

/** Le voile, percé où la page reste claire. Deux zones qui se touchent n'en font qu'une : leur partie commune redeviendrait sombre. */
export function veilPath({ width, height }: Size, lit: readonly Box[], corner = 10): string {
  const holes: Box[] = [];
  for (const box of lit) {
    let hole = box;
    for (let at; (at = holes.findIndex((item) => item.left <= hole.left + hole.width && hole.left <= item.left + item.width && item.top <= hole.top + hole.height && hole.top <= item.top + item.height)) >= 0;) {
      hole = unionOf([hole, ...holes.splice(at, 1)]);
    }
    holes.push(hole);
  }
  return [`M0 0H${width}V${height}H0Z`, ...holes.map((hole) => {
    const { left, top, width: w, height: high } = hole, r = Math.min(corner, w / 2, high / 2);
    return `M${left + r} ${top}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${high - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - high}a${r} ${r} 0 0 1 ${r} ${-r}Z`;
  })].join('');
}
function unionOf(boxes: readonly Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.left)), top = Math.min(...boxes.map((box) => box.top));
  return { left, top, width: Math.max(...boxes.map((box) => box.left + box.width)) - left, height: Math.max(...boxes.map((box) => box.top + box.height)) - top };
}

const listOf = (targets: Targets): Element[] => [targets].flat().filter((item) => item instanceof Element);

/** Dans la page et répondant au clic : ni caché, ni dans un volet fermé, ni sous une fiche ouverte par-dessus. */
const visible = (item: Element): boolean => (item.checkVisibility?.() ?? item.getClientRects().length > 0) && !item.closest('[inert]');

/** Ce qu'on voit de ces éléments, dans l'écran : s'ils n'y sont pas, ou si la page est inerte sous une autre, rien. */
function boxesOf(targets: Targets): Box[] {
  return listOf(targets).filter(visible).flatMap((item) => {
    const box = item.getBoundingClientRect();
    const left = Math.max(0, box.left), top = Math.max(0, box.top), width = Math.min(window.innerWidth, box.right) - left, height = Math.min(window.innerHeight, box.bottom) - top;
    return width > 0 && height > 0 ? [{ left, top, width, height }] : [];
  });
}
const shown = (tip: Tip): boolean => (tip.when ? tip.when() : listOf(tip.target()).some(visible));
const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));

/** Range les conseils à l'écran : une seule visite à la fois dans la page. */
let clear: (() => void) | null = null;

/** Les conseils d'un outil, que son « ? » demande : montrés aussitôt, et rien n'est retenu. */
export function explain(tips: readonly Tip[]): void {
  const list = tips.filter(shown);
  if (list.length > 0) showTips(list);
}

/** Un conseil après l'autre ; `onEnd` : finis ou passés. */
function showTips(list: readonly Tip[], onEnd: () => void = () => {}): void {
  clear?.();
  const before = document.activeElement;
  const title = h('h2', { attrs: { id: 'guide-title' } }), text = h('p');
  const rank = h('span', { class: 'guide-place' });
  const skip = button('Passer', () => end(), { class: 'quiet', title: 'Fermer la visite (Échap)' });
  const next = button('', () => go(list.findIndex((tip, i) => i > at && shown(tip))), { class: 'primary' });
  const card = h('div', { class: 'guide-tip', attrs: { role: 'dialog', 'aria-labelledby': 'guide-title', hidden: '' } },
    h('div', { attrs: { 'aria-live': 'polite' } }, title, text), h('div', { class: 'guide-actions' }, rank, skip, next));
  const ring = h('div', { class: 'guide-ring', attrs: { hidden: '' } }), veil = h('div', { class: 'guide-veil', attrs: { hidden: '' } });
  let at = -1, following = 0, drawn = '';
  /** Ce que l'anneau entoure porte `guided` : un bouton qui n'apparaît qu'au survol se montre alors. */
  let marked: Element[] = [];
  const mark = (next: Element[]) => {
    for (const item of marked) item.classList.remove('guided');
    for (const item of marked = next) item.classList.add('guided');
  };
  /** Depuis quand le conseil attend sa cible (un panneau qui s'ouvre) ; 0 : il est à l'écran. */
  let waiting = 0;

  /** La carte, l'anneau et le voile suivent la cible : un panneau tiré, une page qui défile ou se redessine. */
  const follow = () => {
    following = requestAnimationFrame(follow);
    const tip = list[at];
    // Dès que la cible est là, la page ou le panneau défile jusqu'à elle.
    if (waiting > 0) listOf(tip.target()).find(visible)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const boxes = boxesOf(tip.target());
    card.hidden = ring.hidden = boxes.length === 0;
    veil.hidden = card.hidden && waiting === 0;
    if (card.hidden) {
      if (waiting > 0 && performance.now() - waiting > 1000) next.click();
      return;
    }
    const box = unionOf(boxes), lit = boxesOf(tip.lit?.()), { innerWidth: width, innerHeight: height } = window;
    const place = (around: Box) => placeTip(around, { width: card.offsetWidth, height: card.offsetHeight }, { width, height, top: document.querySelector('.topbar')?.getBoundingClientRect().bottom }, tip.side);
    // Un réglage dans son panneau : la carte se met à côté du panneau, en face du réglage, pour ne rien couvrir de ce dont elle parle.
    let to = place(box);
    if (lit.length > 0 && (tip.side === 'right' || tip.side === 'left')) {
      const panel = unionOf([box, ...lit]), beside = place({ ...box, left: panel.left, width: panel.width });
      if (beside.side === tip.side) to = beside;
    }
    // Contre un bord de l'écran, l'anneau rentre de son épaisseur : il reste entier.
    const left = Math.max(RING, box.left), top = Math.max(RING, box.top);
    const around = { left, top, width: Math.min(width - RING, box.left + box.width) - left, height: Math.min(height - RING, box.top + box.height) - top };
    const holes = veilPath({ width, height }, [{ left: left - RING, top: top - RING, width: around.width + 2 * RING, height: around.height + 2 * RING }, ...lit]);
    const now = `${[...Object.values(around), to.left, to.top, to.arrow].map(Math.round).join(' ')} ${holes}`;
    if (now !== drawn) {
      drawn = now;
      card.dataset.side = to.side;
      Object.assign(card.style, { left: `${to.left}px`, top: `${to.top}px` });
      card.style.setProperty('--arrow', `${to.arrow}px`);
      Object.assign(ring.style, Object.fromEntries(Object.entries(around).map(([side, value]) => [side, `${value}px`])));
      veil.style.clipPath = `path(evenodd, "${holes}")`;
    }
    if (waiting === 0) return;
    waiting = 0;
    mark(listOf(tip.target()));
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const item of [card, ring]) item.animate([{ opacity: 0, translate: item === card ? '0 6px' : '0' }, { opacity: 1, translate: '0' }], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    }
    next.focus({ preventScroll: true });
  };
  const go = (index: number) => {
    if (index < 0) return end();
    at = index;
    waiting = performance.now();
    const tip = list[at], last = !list.some((item, i) => i > at && shown(item));
    tip.show?.();
    title.textContent = bind(tip.title);
    text.textContent = bind(tip.text);
    rank.textContent = list.length > 1 ? `${at + 1} sur ${list.length}` : '';
    next.textContent = list.length === 1 ? 'Compris' : last ? 'Terminer' : 'Suivant';
    skip.hidden = last;
    cancelAnimationFrame(following);
    follow();
  };
  const onKey = (event: KeyboardEvent) => {
    // Un dialogue ou un menu ouvert par-dessus garde sa touche.
    if (event.key !== 'Escape' || card.hidden || document.querySelector('dialog[open], .menu-list:not([hidden])')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    end();
  };
  const end = () => {
    onEnd();
    clear?.();
  };
  clear = () => {
    clear = null;
    cancelAnimationFrame(following);
    window.removeEventListener('keydown', onKey, true);
    const held = card.contains(document.activeElement);
    mark([]);
    for (const item of [card, ring, veil]) item.remove();
    if (held && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
  };
  window.addEventListener('keydown', onKey, true);
  document.body.append(veil, ring, card);
  go(0);
}

export function createGuide({ id, host, tips, offer: sentence, prepare }: GuideOptions): Guide {
  let proposal: HTMLElement | null = null, wanted = false;
  /** Répondu depuis l'ouverture de la page : vaut aussi quand le navigateur ne garde rien. */
  let answered = false;
  /** `turn` écarte un départ dépassé par un autre. */
  let turn = 0, starting = false;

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
    if (list.length > 0) showTips(list, answer);
  };

  return { offer, start };
}
