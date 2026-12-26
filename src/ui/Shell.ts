// L'ossature de la page Maquette : une barre d'outils, un bouton par outil, et à côté un panneau où s'ouvre un outil à la fois.
// Une entrée montre son contenu (arborescence, assistant…), sa carte (`main`), et au besoin des lignes qui ouvrent un outil voisin à
// la même place, avec un retour. Une carte qui s'ouvre d'ailleurs (raccourci, bouton de la vue) amène son entrée devant.
//
// La barre commence par l'essentiel du profil (platform/modules.ts). « Plus d'outils » ne liste que ce qui n'y est pas (sur un téléphone,
// ce qui n'y tient pas aussi) : on ouvre un outil d'un clic, on l'ajoute avec l'épingle. Tant que cette liste est ouverte, une croix sur
// chaque bouton de la barre l'en retire.
// Fermer le panneau (croix) ferme l'outil et ses couleurs ; recliquer son bouton ne fait que replier le panneau.

import { FIXED, type ModuleId } from '../platform/modules.ts';
import { button, h } from './dom.ts';
import { helpButton, icon, iconButton, type IconName } from './icons.ts';
import type { ModuleSets } from './modules.ts';
import { panelGrip } from './panelSize.ts';

export interface ShellTool {
  label: string;
  summary: string;
  /** Le module dont l'outil dépend, s'il n'est pas celui de son entrée. */
  module?: ModuleId;
  icon?: IconName;
  /** La carte de l'outil : le panneau la montre quand elle s'ouvre. Absente, l'outil est une simple action. */
  el?: HTMLElement;
  open(): void;
  close?(): void;
  /** Un mode de la vue (la carte du monde) : ouvrir un autre outil ne le quitte pas. */
  stays?: true;
}

/** Une carte qui s'ouvre et se ferme par son propre `toggle` (la plupart des panneaux). */
export interface MenuCard {
  label: string;
  summary: string;
  el: HTMLElement;
  toggle(open?: boolean): boolean;
}

export interface ShellEntry {
  id: string;
  /** Ce dont l'entrée dépend : elle existe dès que l'un d'eux est ouvert, et entre dans la barre avec eux. */
  modules: readonly ModuleId[];
  /** Le titre du panneau, et le nom court sous l'icône de la barre. */
  label: string;
  short: string;
  icon: IconName;
  summary: string;
  content?: HTMLElement[];
  main?: ShellTool;
  tools?: ShellTool[];
  /** Ce qui vient sous les lignes. */
  after?: HTMLElement[];
  /** Sans maquette ouverte, l'entrée le dit au lieu de montrer des commandes sans effet. */
  needsModel?: true;
  /** L'outil se sert de la sélection : choisir un élément ne le remplace pas par la fiche. */
  usesSelection?: true;
  /** Ni dans la barre ni dans la liste : s'ouvre d'un bouton de la vue (coupes, cotes). */
  aside?: true;
}

interface Page { entry: ShellEntry; el: HTMLElement; list: HTMLElement | null; rows: HTMLButtonElement[]; item: HTMLElement; button: HTMLButtonElement }

const MORE = 'plus';
/** Sur un téléphone, la barre montre autant d'outils, puis « Plus d'outils ». */
const NEAR = 4;

export class Shell {
  readonly rail: HTMLElement;
  readonly dock: HTMLElement;
  /** La barre demande d'afficher (`true`) ou de replier le panneau. */
  onDockVisible: (visible: boolean) => void = () => {};
  /** Le « ? » du panneau : expliquer cet outil (son identifiant, ou le nom de la ligne ouverte). */
  onHelp: (key: string) => void = () => {};
  /** L'épingle ou la croix : mettre ces modules dans la barre, ou les en retirer. */
  onKeep: (modules: readonly ModuleId[], keep: boolean) => void = () => {};
  private readonly title = h('h2', { class: 'dock-title' });
  private readonly back = iconButton('back', 'Revenir', () => this.goBack());
  private readonly pin = iconButton('keep', '', () => this.togglePin());
  readonly help = helpButton(() => { if (this.helpKey) this.onHelp(this.helpKey); });
  private readonly pages = new Map<string, Page>();
  private readonly more: { button: HTMLButtonElement; item: HTMLElement; page: HTMLElement; list: HTMLElement };
  private sets: ModuleSets = { available: new Set(), bar: [] };
  /** Les entrées de la barre, dans l'ordre. */
  private bar: Page[] = [];
  private current = '';
  private visible = true;

  /** Les outils qui ont un « ? ». */
  private readonly explained: ReadonlySet<string>;

  constructor(entries: readonly ShellEntry[], explained: ReadonlySet<string> = new Set()) {
    this.explained = explained;
    const body = h('div', { class: 'dock-body' });
    for (const entry of entries) {
      const { item, button: control } = this.barItem(entry.id, entry.short, entry.icon, `${entry.label} : ${entry.summary}`);
      const el = h('section', { class: 'dock-page', attrs: { 'aria-label': entry.label, hidden: '' } }, ...(entry.content ?? []), entry.main?.el);
      const rows = (entry.tools ?? []).map((tool) => toolRow(tool.label, tool.summary, tool.icon, () => this.openRow(tool)));
      entry.tools?.forEach((tool, i) => { if (tool.module) rows[i].dataset.module = tool.module; });
      const list = rows.length > 0 ? h('div', { class: 'dock-list' }, ...rows) : null;
      if (list) el.append(list);
      for (const tool of [entry.main, ...(entry.tools ?? [])]) {
        if (!tool?.el) continue;
        if (tool !== entry.main) el.append(tool.el);
        // La carte s'ouvre ou se ferme d'elle-même (un raccourci, un autre bouton) : le panneau suit.
        new MutationObserver(() => this.onCard(entry.id, tool)).observe(tool.el, { attributes: true, attributeFilter: ['hidden'] });
      }
      if (entry.after) el.append(...entry.after);
      if (entry.needsModel) el.append(h('p', { class: 'dock-needs', text: 'Ouvrez d’abord une maquette.' }));
      body.append(el);
      this.pages.set(entry.id, { entry, el, list, rows, item, button: control });
    }
    const list = h('div', { class: 'more-list' });
    const page = h('section', { class: 'dock-page', attrs: { 'aria-label': 'Plus d’outils', hidden: '' } },
      h('p', { class: 'dock-intro', text: 'Ouvrez un outil, ou ajoutez-le à votre barre avec l’épingle. Pour en retirer un, cliquez la croix sur son bouton.' }), list);
    body.append(page);
    this.more = { ...this.barItem(MORE, 'Plus d’outils', 'tools', 'Les outils qui ne sont pas dans votre barre'), page, list };
    this.back.classList.add('dock-back');
    this.back.hidden = true;
    this.pin.classList.add('dock-pin');
    this.rail = h('nav', { class: 'rail', attrs: { 'aria-label': 'Outils' } });
    this.dock = h('aside', { class: 'sidebar left dock' }, panelGrip('left'),
      h('header', { class: 'dock-head' }, this.back, this.title, this.help, this.pin, iconButton('close', 'Fermer', () => this.close())), body);
    this.current = entries[0].id;
    this.show(this.current);
  }

  /** Ce qu'on voit dans le panneau : l'entrée ouverte, ou `null` s'il est replié. */
  get shown(): string | null { return this.visible ? this.current : null; }

  get usesSelection(): boolean { return this.visible && this.pages.get(this.current)?.entry.usesSelection === true; }

  /** Le bouton de cet outil, s'il est dans la barre. */
  button(id: string): HTMLElement | null { return this.bar.find((page) => page.entry.id === id)?.button ?? null; }

  /** Cet outil existe pour cette personne, dans sa barre ou dans « Plus d'outils ». */
  has(id: string): boolean {
    const page = this.pages.get(id);
    return page !== undefined && this.exists(page.entry);
  }

  /** Son nom, et celui, court, de son bouton. */
  labelOf(id: string): string { return this.pages.get(id)?.entry.label ?? ''; }
  shortOf(id: string): string { return this.pages.get(id)?.entry.short ?? ''; }

  /** Amène cette entrée devant, avec sa carte, et affiche le panneau. */
  open(id: string): void {
    const page = this.pages.get(id);
    this.show(id);
    if (page && !this.openTool(page)) page.entry.main?.open();
    this.setVisible(true);
  }

  /** Ouvre l'entrée ; déjà devant, la ferme. */
  toggle(id: string): void {
    if (this.shown === id) this.close();
    else this.open(id);
  }

  /** Ferme le panneau et l'outil ouvert, dont les couleurs s'en vont. */
  close(): void {
    const page = this.pages.get(this.current), held = this.dock.contains(document.activeElement);
    this.setVisible(false);
    if (page) for (const tool of toolsOf(page.entry)) if (isOpen(tool)) shut(tool);
    if (held) this.anchor()?.focus();
  }

  /** L'état du panneau, quand il change par ailleurs (fenêtre étroite). */
  setVisible(visible: boolean, notify = true): void {
    this.visible = visible;
    this.sync();
    if (notify) this.onDockVisible(visible);
  }

  /** Ce qui existe et ce qui est dans la barre : l'absent disparaît, et un outil ouvert qui n'existe plus se ferme. */
  setModules(sets: ModuleSets): void {
    this.sets = sets;
    const pages = [...this.pages.values()], place = (page: Page) => Math.min(...page.entry.modules.map((id) => sets.bar.indexOf(id)).filter((at) => at >= 0));
    this.bar = pages.filter((page) => !page.entry.aside && Number.isFinite(place(page))).sort((a, b) => place(a) - place(b));
    this.rail.replaceChildren(...this.bar.map((page) => page.item), h('hr', { class: 'rail-line' }), this.more.item);
    for (const page of pages) for (const tool of toolsOf(page.entry)) if (isOpen(tool) && !this.exists(page.entry, tool)) shut(tool);
    const page = this.pages.get(this.current);
    if (page && !this.exists(page.entry)) this.show(this.bar[0].entry.id);
    else if (this.current === MORE) this.fillMore();
    this.sync();
  }

  private exists(entry: ShellEntry, tool?: ShellTool): boolean {
    return tool?.module ? this.sets.available.has(tool.module) : entry.modules.some((id) => this.sets.available.has(id));
  }

  private barItem(id: string, label: string, name: IconName, title: string): { item: HTMLElement; button: HTMLButtonElement } {
    const element = h('button', { class: 'rail-button', title, attrs: { type: 'button', 'aria-pressed': 'false' } }, icon(name), h('span', { text: label }));
    element.addEventListener('click', () => {
      // Le même bouton replie le panneau ; « Plus d'outils », depuis un de ses outils, revient d'abord à sa liste.
      if (this.visible && this.current === id) this.setVisible(false);
      else this.open(id);
    });
    return { item: h('div', { class: 'rail-item' }, element), button: element };
  }

  private openRow(tool: ShellTool): void {
    tool.open();
    if (isOpen(tool)) this.back.focus();
  }

  /** La liste : ce qui existe et n'est pas dans la barre, et (`far`, montré sur un téléphone seulement) la fin d'une barre trop longue pour lui. */
  private fillMore(): void {
    const rest = [...this.pages.values()].filter((page) => !page.entry.aside && !this.bar.includes(page) && this.exists(page.entry));
    const lines = [...this.bar.slice(NEAR), ...rest];
    this.more.list.replaceChildren(...lines.map((page, at) => {
      const { entry } = page, inBar = at < lines.length - rest.length;
      const pin = iconButton('keep', inBar ? `Retirer « ${entry.label} » de la barre` : `Ajouter « ${entry.label} » à la barre`, () => {
        this.onKeep(entry.modules, !inBar);
        // La liste vient d'être refaite, sans cette ligne : le clavier passe à la suivante.
        const pins = [...this.more.list.querySelectorAll<HTMLElement>('.icon-button')].filter((item) => item.offsetParent !== null);
        (pins[Math.min(at, pins.length - 1)] ?? this.more.button).focus();
      });
      if (inBar) {
        pin.classList.add('dock-pin');
        pin.setAttribute('aria-pressed', 'true');
      }
      return h('div', { class: `more-line${inBar ? ' far' : ''}` }, toolRow(entry.label, entry.summary, entry.icon, () => {
        this.open(entry.id);
        (this.back.hidden ? this.anchor() : this.back).focus();
      }), pin);
    }));
    if (rest.length === 0) this.more.list.append(h('p', { class: 'dock-intro', text: 'Tous vos outils sont dans la barre.' }));
    for (const { entry, item } of this.bar) {
      if (entry.modules.includes(FIXED) || item.querySelector('.rail-cut')) continue;
      const cut = iconButton('close', `Retirer « ${entry.label} » de la barre`, () => {
        this.onKeep(entry.modules, false);
        this.more.button.focus();
      });
      cut.classList.add('rail-cut');
      item.append(cut);
    }
  }

  private show(id: string): void {
    // La page quittée emporterait le clavier avec elle : il passe au bouton de la barre.
    const held = id !== this.current && this.dock.querySelector('.dock-body')!.contains(document.activeElement);
    this.current = id;
    for (const [key, page] of this.pages) page.el.hidden = key !== id;
    this.more.page.hidden = id !== MORE;
    if (id === MORE) this.fillMore();
    this.sync();
    if (held) this.anchor()?.focus();
  }

  /** Le bouton de la barre qui correspond à ce qu'on voit. */
  private anchor(): HTMLButtonElement {
    return this.bar.find((page) => page.entry.id === this.current)?.button ?? this.more.button;
  }

  private openTool(page: Page): ShellTool | undefined {
    const open = toolsOf(page.entry).filter(isOpen);
    // La ligne ouverte passe devant la carte de l'entrée.
    return open.find((tool) => tool !== page.entry.main) ?? open[0];
  }

  /** Le titre, le retour, l'épingle, les lignes, et les marques de la barre. */
  private sync(): void {
    const page = this.pages.get(this.current), tool = page && this.openTool(page), sub = tool !== undefined && tool !== page!.entry.main;
    const listed = page !== undefined && !page.entry.aside, inBar = page !== undefined && this.bar.includes(page);
    this.title.textContent = !page ? 'Plus d’outils' : sub ? tool.label : page.entry.label;
    if (page?.list) page.list.hidden = sub;
    page?.el.classList.toggle('in-tool', sub);
    this.back.hidden = !sub && !(listed && !inBar);
    const back = sub ? `Revenir à « ${page!.entry.label} »` : 'Revenir à « Plus d’outils »';
    this.back.title = back;
    this.back.setAttribute('aria-label', back);
    this.pin.hidden = !listed || sub || page.entry.modules.includes(FIXED);
    if (!this.pin.hidden) {
      const label = inBar ? 'Retirer de la barre' : 'Ajouter à la barre';
      this.pin.title = label;
      this.pin.setAttribute('aria-label', label);
      this.pin.setAttribute('aria-pressed', String(inBar));
    }
    this.help.hidden = this.helpKey === null;
    const anchor = page?.entry.aside ? null : this.anchor(), at = this.bar.findIndex((item) => item.button === anchor);
    this.bar.forEach((item, i) => {
      item.button.setAttribute('aria-pressed', String(this.visible && item.button === anchor));
      // Sur un téléphone, l'outil ouvert prend la dernière place s'il n'est pas parmi les premiers.
      item.item.classList.toggle('far', i !== at && i >= (at >= NEAR ? NEAR - 1 : NEAR));
    });
    this.more.button.setAttribute('aria-pressed', String(this.visible && this.more.button === anchor));
    this.rail.classList.toggle('editing', this.visible && this.current === MORE);
  }

  /** L'outil qu'on voit, s'il a une explication. */
  private get helpKey(): string | null {
    const page = this.pages.get(this.current), tool = page && this.openTool(page);
    const key = !page ? null : tool && tool !== page.entry.main ? tool.label : page.entry.id;
    return key !== null && this.explained.has(key) ? key : null;
  }

  private togglePin(): void {
    const page = this.pages.get(this.current);
    if (page) this.onKeep(page.entry.modules, !this.bar.includes(page));
  }

  private goBack(): void {
    const page = this.pages.get(this.current), tool = page && this.openTool(page);
    if (page && tool && tool !== page.entry.main) {
      shut(tool);
      page.entry.main?.open();
      this.sync();
      page.rows[page.entry.tools!.indexOf(tool)].focus();
    } else {
      const label = page?.entry.label;
      this.show(MORE);
      if (page) for (const item of toolsOf(page.entry)) if (isOpen(item) && !item.stays) shut(item);
      [...this.more.list.querySelectorAll<HTMLElement>('.dock-row')].find((row) => row.querySelector('.dock-row-name')?.textContent === label)?.focus();
    }
  }

  private onCard(id: string, tool: ShellTool): void {
    const page = this.pages.get(id)!;
    if (isOpen(tool)) {
      // Un outil fermé par l'entreprise ne s'ouvre pas non plus d'un bouton placé ailleurs.
      if (!this.exists(page.entry, tool)) return shut(tool);
      // Un outil à la fois : les autres cartes ouvertes se referment.
      for (const item of this.pages.values()) for (const other of toolsOf(item.entry)) if (other !== tool && !other.stays && isOpen(other)) shut(other);
      if (this.current !== id) this.show(id);
      this.setVisible(true);
    } else if (this.current === id && !this.openTool(page)) {
      // La carte s'est refermée d'elle-même : son entrée n'a plus rien à montrer, sauf ses lignes.
      if (tool === page.entry.main && !page.entry.content) this.setVisible(false);
      else this.sync();
    }
  }
}

const toolsOf = (entry: ShellEntry): ShellTool[] => [...(entry.main ? [entry.main] : []), ...(entry.tools ?? [])];
const isOpen = (tool: ShellTool): boolean => tool.el !== undefined && !tool.el.hidden;
const shut = (tool: ShellTool): void => { if (tool.close) tool.close(); else if (tool.el) tool.el.hidden = true; };

/** Une ligne de liste : l'icône, le nom et ce que fait l'outil. */
export function toolRow(label: string, summary: string, name: IconName | undefined, run: () => void): HTMLButtonElement {
  const row = button('', run, { class: 'dock-row' });
  if (name) row.append(icon(name));
  row.append(h('span', { class: 'dock-row-name', text: label }), h('span', { class: 'dock-row-summary', text: summary }));
  return row;
}
