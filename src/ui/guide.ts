// La visite guidée. À la première venue, une petite carte la propose sans rien bloquer ; acceptée, des conseils se suivent par
// chapitres, chacun contre le vrai bouton. Le haut de la carte ouvre le sommaire, d'où l'on va à un autre chapitre ou à un autre écran ;
// au dernier conseil d'une page, la visite propose de continuer sur l'écran suivant, parmi ceux que cette personne a (`?visite=` dans
// l'adresse). Passée ou finie, elle ne revient pas dans ce navigateur : « Menu » la relance, par le sommaire.
// Un conseil dont le bouton n'est pas là (outil fermé par l'entreprise, droit manquant) n'est pas montré, un chapitre vide non plus.
// Le « ? » d'un panneau montre de la même façon ce que l'outil a de moins évident (`explain`, toolTips.ts).
// Pendant un conseil, un voile léger couvre la page, sauf ce dont il parle ; elle répond toujours dessous.

import { hasPlatform } from '../platform/api.ts';
import { bind, button, h, stored } from './dom.ts';
import { PAGES, type Page, type PageId } from './header.ts';
import { icon, iconButton } from './icons.ts';
import { dialog } from './kit.ts';
import { currentModules } from './modules.ts';

export type Side = 'right' | 'left' | 'above' | 'below';
interface Size { width: number; height: number }
interface Box extends Size { left: number; top: number }

type Targets = Element | null | undefined | readonly (Element | null | undefined)[];

export interface Tip {
  /** Ce que le conseil montre, relu à chaque image : la page peut se redessiner dessous. Rien, ou caché : pas de conseil. */
  target(): Targets;
  /** Le reste de ce dont il parle, que le voile laisse clair aussi : d'abord le panneau autour, puis la maquette. */
  lit?(): Targets;
  title: string;
  text: string;
  /** Le côté préféré ; sans la place, il en prend un autre. */
  side?: Side;
  /** Met la page dans l'état dont il parle : un panneau, un écran à ouvrir. On y arrive aussi du conseil suivant, par « Précédent ». */
  show?(): void | Promise<void>;
  /** Avec `show` : ce conseil a lieu d'être, même si sa cible n'est pas encore à l'écran. */
  when?(): boolean;
}
export interface Chapter {
  id: string;
  title: string;
  /** Ce qu'on y voit, en quelques mots : la ligne du sommaire. */
  summary: string;
  /** Il existe pour cette personne (ses outils, son rôle) ; ce que la page montre en ce moment n'y change rien. */
  when?(): boolean;
  /** Amène la page là où sont ses conseils : un écran, une étape. */
  open?(): void | Promise<void>;
  tips(): readonly Tip[];
}
export interface GuideOptions {
  /** La page, et le nom sous lequel ce navigateur retient sa visite. */
  id: PageId;
  /** Où se pose la carte qui la propose. */
  host: HTMLElement;
  chapters(): readonly Chapter[];
  /**
   * Avant le premier chapitre : la page a de quoi être montrée (un exemple, sans rien d'ouvert). `false` : la visite continue sur une
   * autre page, dont l'adresse a reçu `again`.
   */
  prepare?(again: string): void | boolean | Promise<void | boolean>;
  /** Quitter la page perdrait ce qui y est ouvert : l'écran suivant s'ouvre dans un autre onglet. */
  keeps?(): boolean;
}
export interface Guide {
  /** La proposer, si elle n'a jamais été vue ; `false` : ce n'est plus le moment, la carte se retire sans être oubliée. */
  offer(now?: boolean): void;
  /** La page est prête : la visite commencée sur un autre écran continue ici. */
  resume(): void;
  /** Le sommaire : toute la visite, ou un chapitre. */
  open(): void;
}

const KEY = 'viewer-bim.guide';
const seen = (): string[] => (stored.get(KEY) ?? '').split(' ').filter(Boolean);
/** Une page (`maquette`), ou un chapitre vu jusqu'au bout (`maquette.vue`). */
export const guideSeen = (id: string): boolean => seen().includes(id);
export function rememberGuide(id: string): void {
  if (!guideSeen(id)) stored.set(KEY, [...seen(), id].join(' '));
}

// ------------------------------------------------------------------ d'un écran à l'autre

const ACCOUNT: Page = { id: 'compte', label: 'Projets et compte', icon: 'user', href: 'compte.html', summary: 'Fichiers, collègues, réglages' };
let signedIn = false, known = () => {};
/** Sur une installation, le compte dit quels écrans existent : on l'attend avant de continuer une visite. */
const account = hasPlatform() ? new Promise<void>((resolve) => { known = resolve; }) : Promise.resolve();
export function setGuideAccount(connected: boolean): void {
  signedIn = connected;
  known();
}

/** Les écrans qu'a cette personne, dans l'ordre de l'en-tête. */
const screens = (): Page[] => [...PAGES, ...(signedIn ? [ACCOUNT] : [])].filter((page) => !page.module || currentModules().available.has(page.module));

/** L'écran qui suit `current`, en tournant, parmi ceux que cette visite n'a pas encore montrés ; `null` : ils ont tous été vus. */
export function nextScreen(pages: readonly Page[], current: PageId, done: readonly string[]): Page | null {
  const at = pages.findIndex((page) => page.id === current);
  return [...pages.slice(at + 1), ...pages.slice(0, at + 1)].find((page) => page.id !== current && !done.includes(page.id)) ?? null;
}

/** Ce que l'adresse demande : continuer une visite (`visite` : les écrans déjà vus), à un chapitre au besoin. */
export function readVisit(search: string): { done: string[]; chapter?: string } | null {
  const query = new URLSearchParams(search), done = query.get('visite');
  return done === null ? null : { done: done.split('-').filter(Boolean), chapter: query.get('chapitre') ?? undefined };
}
const visit = (done: readonly string[], chapter?: string): string => `visite=${done.join('-')}${chapter ? `&chapitre=${chapter}` : ''}`;

// ------------------------------------------------------------------ la place de la carte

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

/** Ce qu'on voit de ces éléments, dans l'écran et dans le panneau où ils défilent : s'ils n'y sont pas, rien. */
function boxesOf(targets: Targets): Box[] {
  return listOf(targets).filter(visible).flatMap((item) => {
    const box = item.getBoundingClientRect();
    let left = Math.max(0, box.left), top = Math.max(0, box.top), right = Math.min(window.innerWidth, box.right), bottom = Math.min(window.innerHeight, box.bottom);
    for (let around = item.parentElement; around && around !== document.body; around = around.parentElement) {
      if (getComputedStyle(around).overflowY === 'visible') continue;
      const edge = around.getBoundingClientRect();
      left = Math.max(left, edge.left);
      top = Math.max(top, edge.top);
      right = Math.min(right, edge.right);
      bottom = Math.min(bottom, edge.bottom);
    }
    return right > left && bottom > top ? [{ left, top, width: right - left, height: bottom - top }] : [];
  });
}
const shown = (tip: Tip): boolean => (tip.when ? tip.when() : listOf(tip.target()).some(visible));
const frame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));

/** Range les conseils à l'écran : une seule visite à la fois dans la page. */
let clear: (() => void) | null = null;

/** Les conseils d'un outil, que son « ? » demande : montrés aussitôt, et rien n'est retenu. */
export function explain(tips: readonly Tip[]): void {
  const list = tips.filter(shown);
  if (list.length > 0) play({ chapters: [{ id: '', title: '', summary: '', tips: () => list }] });
}

/** La dernière carte d'une page : vers l'écran suivant (`href`), ou la fin. */
interface Closing extends Tip { href?: string; blank?: boolean }
interface Play {
  chapters: readonly Chapter[];
  /** Le chapitre par où commencer. */
  first?: number;
  /** Ouvre le sommaire, du haut de la carte ; `back` : il s'est refermé sans choix. Absent : les conseils d'un « ? », sans chapitre. */
  summary?(chapter: string, back: () => void): void;
  closing?(): Closing;
  /** Un chapitre vu jusqu'au bout. */
  onChapter?(id: string): void;
  /** Finie, passée, ou partie sur un autre écran. */
  onEnd?(): void;
}

/** Un conseil après l'autre, un chapitre après l'autre. */
function play({ chapters, first = 0, summary, closing, onChapter = () => {}, onEnd = () => {} }: Play): void {
  clear?.();
  const before = document.activeElement;
  const chapterName = h('span'), rank = h('span', { class: 'guide-place' }), chapterSaid = h('span', { class: 'visually-hidden' });
  const contents = button('', () => {
    paused = true;
    summary?.(chapters[Math.min(chapter, chapters.length - 1)].id, () => { paused = false; waiting = performance.now(); });
  }, { class: 'guide-chapter quiet', title: 'Voir tous les chapitres' });
  contents.append(icon('list'), chapterName);
  const progress = h('div', { class: 'guide-progress', attrs: { 'aria-hidden': 'true' } }, ...chapters.map(() => h('i')));
  const title = h('h2', { attrs: { id: 'guide-title' } }), text = h('p');
  const skip = button('Passer', () => end(), { class: 'quiet', title: 'Fermer la visite (Échap)' });
  const back = iconButton('back', 'Conseil précédent', () => move(-1));
  const next = button('', () => move(1), { class: 'primary' }), leave = h('a', { class: 'button-link primary', text: 'Y\u00a0aller' });
  leave.addEventListener('click', () => end());
  const card = h('div', { class: 'guide-tip', attrs: { role: 'dialog', 'aria-labelledby': 'guide-title', hidden: '' } },
    ...(summary ? [progress, h('div', { class: 'guide-head' }, contents, rank)] : []),
    h('div', { attrs: { 'aria-live': 'polite' } }, chapterSaid, title, text), h('div', { class: 'guide-actions' }, summary ? skip : rank, summary ? h('div', { class: 'spacer' }) : skip, back, next, leave));
  const ring = h('div', { class: 'guide-ring', attrs: { hidden: '' } }), veil = h('div', { class: 'guide-veil', attrs: { hidden: '' } });
  let chapter = first, list: readonly Closing[] = [], at = -1, step: 1 | -1 = 1, turn = 0, following = 0, drawn = '';
  /** Le sommaire est ouvert par-dessus. */
  let paused = false;
  /** Ce que l'anneau entoure porte `guided` : un bouton qui n'apparaît qu'au survol se montre alors. */
  let marked: Element[] = [];
  const mark = (now: Element[]) => {
    for (const item of marked) item.classList.remove('guided');
    for (const item of marked = now) item.classList.add('guided');
  };
  /** Depuis quand le conseil attend sa cible (un panneau qui s'ouvre) ; 0 : il est à l'écran ; infini : son écran se charge encore. */
  let waiting = 0;

  /** La carte, l'anneau et le voile suivent la cible : un panneau tiré, une page qui défile ou se redessine. */
  const follow = () => {
    following = requestAnimationFrame(follow);
    const tip = list[at];
    // Entre deux chapitres, la page change sous le voile.
    if (!tip || paused) {
      card.hidden = ring.hidden = true;
      veil.hidden = paused;
      return;
    }
    // Dès que la cible est là, la page ou le panneau défile jusqu'à elle.
    if (waiting > 0 && waiting < Infinity) listOf(tip.target()).find(visible)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const boxes = waiting === Infinity ? [] : boxesOf(tip.target());
    card.hidden = ring.hidden = boxes.length === 0;
    veil.hidden = card.hidden && waiting === 0;
    if (card.hidden) {
      if (waiting > 0 && performance.now() - waiting > 1000) move(step);
      return;
    }
    const box = unionOf(boxes), lit = boxesOf(tip.lit?.()), { innerWidth: width, innerHeight: height } = window;
    const place = (around: Box) => placeTip(around, { width: card.offsetWidth, height: card.offsetHeight }, { width, height, top: document.querySelector('.topbar')?.getBoundingClientRect().bottom }, tip.side);
    // Un réglage dans son panneau : la carte se met à côté du panneau, en face du réglage, pour ne rien en couvrir. Le reste de ce qui est
    // clair ne la pousse pas : à l'autre bout de la maquette, elle serait loin de ce dont elle parle.
    let to = place(box);
    if (lit.length > 0 && (tip.side === 'right' || tip.side === 'left')) {
      const panel = unionOf([box, lit[0]]), beside = place({ ...box, left: panel.left, width: panel.width });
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
    (next.hidden ? leave : next).focus({ preventScroll: true });
  };

  const say = (index: number) => {
    at = index;
    waiting = Infinity;
    const tip = list[at], over = chapter >= chapters.length;
    const ready = () => { if (list[at] === tip) waiting = performance.now(); }, opening = tip.show?.();
    if (opening) opening.then(ready, ready);
    else ready();
    title.textContent = bind(tip.title);
    text.textContent = bind(tip.text);
    const name = over ? 'Fin de la visite' : chapters[chapter].title;
    if (chapterName.textContent !== name) chapterSaid.textContent = (chapterName.textContent = name) && `${name}. `;
    [...progress.children].forEach((item, i) => { item.className = i < chapter ? 'done' : i === chapter ? 'now' : ''; });
    rank.textContent = list.length > 1 ? `${at + 1} sur ${list.length}` : '';
    const last = over || (!closing && chapter === chapters.length - 1 && !list.some((item, i) => i > at && shown(item)));
    next.textContent = !last ? 'Suivant' : summary || list.length > 1 ? 'Terminer' : 'Compris';
    next.hidden = tip.href !== undefined;
    leave.hidden = !next.hidden;
    if (tip.href !== undefined) {
      leave.href = tip.href;
      leave.target = tip.blank ? '_blank' : '';
    }
    skip.hidden = last && !tip.href;
    skip.textContent = tip.href ? 'Terminer' : 'Passer';
    back.hidden = at === 0 && chapter === 0;
  };

  /** Ouvre ce chapitre, ou le suivant dans le même sens s'il n'a rien à montrer ici. */
  const enter = async (index: number) => {
    const mine = ++turn;
    list = [];
    for (; index >= 0 && index < chapters.length; index += step) {
      await chapters[index].open?.();
      const limit = performance.now() + 2500;
      let found: Tip[] = [];
      while (mine === turn && (found = chapters[index].tips().filter(shown)).length === 0 && performance.now() < limit) await frame();
      if (mine !== turn) return;
      if (found.length === 0) continue;
      chapter = index;
      list = found;
      return say(step > 0 ? 0 : found.length - 1);
    }
    // Rien avant : on revient au début. Rien après : la fin.
    if (index < 0) {
      step = 1;
      return enter(0);
    }
    if (!closing) return end();
    chapter = chapters.length;
    list = [closing()];
    say(0);
  };
  const move = (by: 1 | -1) => {
    step = by;
    let index = at + by;
    while (list[index] && !shown(list[index])) index += by;
    if (list[index]) return say(index);
    if (chapter >= chapters.length && by > 0) return end();
    if (by > 0) onChapter(chapters[chapter].id);
    void enter(chapter + by);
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
    turn++;
    cancelAnimationFrame(following);
    window.removeEventListener('keydown', onKey, true);
    const held = card.contains(document.activeElement);
    mark([]);
    for (const item of [card, ring, veil]) item.remove();
    if (held && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
  };
  window.addEventListener('keydown', onKey, true);
  document.body.append(veil, ring, card);
  follow();
  void enter(first);
}

export function createGuide({ id, host, chapters, prepare, keeps = () => false }: GuideOptions): Guide {
  let proposal: HTMLElement | null = null, wanted = false;
  /** Répondu depuis l'ouverture de la page : vaut aussi quand le navigateur ne garde rien. */
  let answered = false;
  /** La visite commencée ailleurs ; lue tout de suite, avant que la page ne change son adresse. */
  let asked = readVisit(location.search);
  /** `turn` écarte un départ dépassé par un autre. */
  let turn = 0, starting = asked !== null;
  const mine = () => chapters().filter((chapter) => chapter.when?.() ?? true);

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
    // La page finit de se dessiner : son compte et ses outils sont connus.
    void frame().then(() => {
      if (!wanted || proposal) return;
      const count = mine().length;
      proposal = h('section', { class: 'guide-offer', attrs: { 'aria-label': 'Visite guidée' } },
        h('strong', { text: 'Première visite ?' }), h('p', { text: `Ce que vous pouvez faire ici, en ${count} courts chapitres. Vous arrêtez quand vous voulez.` }),
        h('div', { class: 'guide-actions' }, button('Me montrer', () => void start()), button('Non merci', () => { answer(); withdraw(); }, { class: 'quiet' })));
      host.append(proposal);
    });
  };

  /** `done` : les écrans déjà vus dans cette visite. */
  const start = async (from?: string, done: readonly string[] = []) => {
    const ticket = ++turn;
    withdraw();
    clear?.();
    starting = true;
    const ready = await prepare?.(visit(done, from));
    if (ticket !== turn) return;
    starting = false;
    if (ready === false) return void (answered = true);
    const list = mine();
    play({
      chapters: list, first: Math.max(0, list.findIndex((chapter) => chapter.id === from)),
      summary: (now, back) => open(done, now, back), closing: () => closing(done),
      onChapter: (chapter) => rememberGuide(`${id}.${chapter}`), onEnd: answer,
    });
  };

  /** Où mène la fin de cette page : l'écran suivant, montré à sa place dans l'en-tête, ou le menu d'où l'on relance la visite. */
  const closing = (done: readonly string[]): Closing => {
    const page = nextScreen(screens(), id, done);
    const find = (...at: string[]) => () => at.map((item) => document.querySelector(item)).find((item) => item !== null && visible(item));
    if (!page) return { target: find('.header-more .menu-trigger'), title: 'C’est tout', text: 'Ce menu contient « Visite guidée » : vous y choisissez un chapitre quand vous voulez.' };
    return {
      target: page.id === 'compte' ? find('.header-account .menu-trigger') : find(`a.page-tab[href="${page.href}"]`, '.page-switch .menu-trigger'),
      title: `La suite : ${page.label}`, text: `${page.summary}.${keeps() ? ' L’écran s’ouvre dans un autre onglet : votre maquette reste ouverte ici.' : ''}`,
      href: `${page.href}?${visit([...done, id])}`, blank: keeps(),
    };
  };

  /** Le sommaire : les chapitres de cette page, puis les autres écrans. */
  const open = (done: readonly string[] = [], now?: string, back?: () => void) => {
    let gone = false;
    const go = (chapter?: string) => {
      gone = true;
      box.close();
      void start(chapter, done);
    };
    const line = (name: Parameters<typeof icon>[0], label: string, what: string, said = '') => [icon(name), h('span', { class: 'dock-row-name', text: label }, said ? h('span', { class: 'visually-hidden', text: said }) : null), h('span', { class: 'dock-row-summary', text: what })];
    const here = mine().map((chapter) => {
      const over = guideSeen(`${id}.${chapter.id}`), row = button('', () => go(chapter.id), { class: `dock-row${over ? ' seen' : ''}`, attrs: chapter.id === now ? { 'aria-current': 'step' } : {} });
      row.append(...line(over ? 'check' : 'next', chapter.title, chapter.summary, over ? ', déjà vu' : ''));
      return row;
    });
    const elsewhere = screens().filter((page) => page.id !== id).map((page) => h('a', { class: 'dock-row', attrs: { href: `${page.href}?${visit([...done, id])}`, ...(keeps() ? { target: '_blank' } : {}) } }, ...line(page.icon, page.label, page.summary)));
    const box = dialog({
      title: 'Visite guidée', text: 'Suivez-la en entier, ou commencez par un chapitre.', size: 's',
      body: [h('div', { class: 'guide-list' }, ...here), ...(elsewhere.length > 0 ? [h('div', { class: 'guide-list' }, h('h3', { text: 'Les autres écrans' }), ...elsewhere)] : [])],
      actions: now === undefined ? [{ label: 'Tout voir', primary: true, run: () => go() }] : [], onClose: () => { if (!gone) back?.(); },
    });
  };

  const resume = () => {
    const visited = asked;
    asked = null;
    if (!visited) return;
    const query = new URLSearchParams(location.search);
    query.delete('visite');
    query.delete('chapitre');
    history.replaceState(history.state, '', `${location.pathname}${query.size > 0 ? `?${query}` : ''}${location.hash}`);
    void Promise.race([account, new Promise((resolve) => setTimeout(resolve, 4000))]).then(() => start(visited.chapter, visited.done));
  };

  return { offer, resume, open: () => open() };
}
