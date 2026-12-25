// L'ossature de l'interface : un rail de groupes à gauche et, à côté, un panneau où s'ouvre un groupe à la fois. Un groupe
// montre soit son contenu (arborescence, assistant…), soit la liste de ses outils ; un outil s'ouvre à la place de la liste,
// avec un retour. Les cartes d'outils (`section.card`, que leur propre `toggle` affiche ou masque) sont logées ici : plus rien
// ne flotte sur la maquette. Une carte qui s'ouvre d'ailleurs (raccourci, bouton de la vue) amène son groupe devant.
//
// Chaque groupe et chaque outil peut dépendre d'un module (`setModules`) : fermé par l'entreprise, le projet ou le profil, il est
// absent ; disponible sans être dans la barre, il se range derrière « Plus d'outils », au bout du rail, d'où il s'ouvre comme
// d'habitude. L'épingle lui donne son propre bouton dans la barre ; la même épingle, dans la liste ou en tête de son panneau, l'en
// retire.

import { MODULES, type ModuleId } from '../platform/modules.ts';
import { button, h } from './dom.ts';
import { icon, iconButton, type IconName } from './icons.ts';
import { planGroup, type GroupPlan, type ModuleSets } from './modules.ts';

export interface ShellTool {
  label: string;
  summary: string;
  /** Le module dont l'outil dépend ; absent, celui de son groupe. */
  module?: ModuleId;
  /** La carte de l'outil, s'il en a une : la liste du groupe s'efface quand elle s'ouvre. */
  el?: HTMLElement;
  /** Ouvre l'outil, ou lance l'action. */
  open(): void;
  /** Ferme la carte ; absent : la carte est simplement masquée. */
  close?(): void;
  /** Outil sans carte actuellement en service (une mesure en cours) : sa ligne est marquée. */
  active?(): boolean;
  /** Son bouton dans la barre, une fois épinglé : une icône et un nom court ; sinon, l'icône du groupe et le nom de l'outil. */
  icon?: IconName;
  short?: string;
}

/** Une carte d'outil que le rail ouvre et ferme (la plupart des panneaux du viewer). */
export interface MenuCard {
  label: string;
  summary: string;
  el: HTMLElement;
  toggle(open?: boolean): boolean;
}

export interface ShellGroup {
  id: string;
  /** Nom court, sous l'icône du rail. */
  label: string;
  /** Titre du panneau, s'il est plus long que le nom du rail. */
  title?: string;
  icon: IconName;
  /** Le module du contenu, et des outils qui n'en nomment pas un autre ; absent, toujours montré. */
  module?: ModuleId;
  /** Une phrase sous le titre : ce qu'on fait ici. */
  intro?: string;
  /** Contenu toujours présent dans le groupe (arborescence, assistant, liste d'exports). */
  content?: HTMLElement[];
  tools?: ShellTool[];
  /** Sections sous la liste et sous l'outil ouvert, qui restent quand un outil s'ouvre (les réglages du mode carte). */
  footer?: HTMLElement[];
}

interface Page { group: ShellGroup; plan: GroupPlan; el: HTMLElement; intro: HTMLElement | null; list: HTMLElement | null; rows: HTMLButtonElement[]; railButton: HTMLButtonElement }

/** La page « Plus d'outils » : ce que le profil ne met pas dans la barre. */
const MORE = 'plus';

export class Shell {
  readonly rail: HTMLElement;
  readonly dock: HTMLElement;
  /** Le rail demande d'afficher (`true`) ou de replier le panneau. */
  onDockVisible: (visible: boolean) => void = () => {};
  /** L'épingle : garder ce module dans la barre, ou l'en retirer. */
  onKeep: (module: ModuleId, keep: boolean) => void = () => {};
  private readonly title = h('h2', { class: 'dock-title' });
  private readonly back: HTMLButtonElement;
  private readonly pages = new Map<string, Page>();
  private readonly moreButton: HTMLButtonElement;
  private readonly morePage: HTMLElement;
  private readonly moreList = h('div', { class: 'more-list' });
  private readonly moreRows = new Map<ShellTool, HTMLButtonElement>();
  /** Les boutons des outils épinglés, entre les groupes et « Plus d'outils ». */
  private readonly pinButtons = new Map<ShellTool, HTMLButtonElement>();
  private readonly pins = h('div', { class: 'rail-pins', attrs: { role: 'group', 'aria-label': 'Outils épinglés', hidden: '' } });
  /** L'épingle de l'outil ouvert, en tête du panneau. */
  private readonly pin = iconButton('keep', '', () => this.togglePin());
  /** Le contenu d'un groupe rangé, ouvert depuis « Plus d'outils ». */
  private unfolded = false;
  private current = '';
  private visible = true;

  constructor(groups: readonly ShellGroup[]) {
    this.back = button('', () => this.goBack(), { class: 'dock-back', attrs: { hidden: '' } });
    this.back.append(icon('back'));
    const body = h('div', { class: 'dock-body' });
    this.rail = h('nav', { class: 'rail', attrs: { 'aria-label': 'Outils' } });
    for (const group of groups) {
      const railButton = this.railButton(group.id, group.label, group.icon, group.intro ?? group.title ?? group.label);
      const el = h('section', { class: 'dock-page', attrs: { 'aria-label': group.title ?? group.label, hidden: '' } });
      const intro = group.intro ? h('p', { class: 'dock-intro', text: group.intro }) : null;
      if (intro) el.append(intro);
      for (const content of group.content ?? []) el.append(content);
      const rows: HTMLButtonElement[] = [];
      let list: HTMLElement | null = null;
      if (group.tools?.length) {
        list = h('div', { class: 'dock-list' });
        for (const tool of group.tools) {
          const row = this.toolRow(tool);
          rows.push(row);
          list.append(row);
        }
        el.append(list);
        for (const tool of group.tools) {
          if (!tool.el) continue;
          el.append(tool.el);
          // La carte s'ouvre ou se ferme d'elle-même (sa croix, un raccourci, un autre bouton) : le panneau suit.
          new MutationObserver(() => this.onCard(group, tool)).observe(tool.el, { attributes: true, attributeFilter: ['hidden'] });
        }
      }
      for (const section of group.footer ?? []) el.append(section);
      body.append(el);
      this.pages.set(group.id, { group, plan: planGroup(group, EVERYTHING), el, intro, list, rows, railButton });
    }
    this.rail.append(this.pins);
    this.moreButton = this.railButton(MORE, 'Plus d’outils', 'more', 'Les outils à votre disposition qui ne sont pas dans la barre');
    this.moreButton.hidden = true;
    this.morePage = h('section', { class: 'dock-page', attrs: { 'aria-label': 'Plus d’outils', hidden: '' } },
      h('p', { class: 'dock-intro', text: 'Ces outils sont à votre disposition, sans être dans la barre. L’épingle y garde celui que vous voulez ; cliquez-la de nouveau pour l’en retirer.' }), this.moreList);
    body.append(this.morePage);
    const hide = iconButton('close', 'Fermer le panneau', () => this.setVisible(false));
    hide.classList.add('quiet', 'dock-close');
    this.pin.classList.add('quiet', 'dock-pin');
    this.dock = h('aside', { class: 'sidebar left dock' }, h('header', { class: 'dock-head' }, this.back, this.title, this.pin, hide), body);
    if (groups.length > 0) this.show(groups[0].id);
  }

  /** Amène ce groupe devant et affiche le panneau. */
  open(id: string): void {
    this.show(id);
    this.setVisible(true);
  }

  /** L'état du panneau, quand il change par ailleurs (bouton de repli, fenêtre étroite). */
  setVisible(visible: boolean, notify = true): void {
    this.visible = visible;
    this.syncRail();
    if (notify) this.onDockVisible(visible);
  }

  /** Remet à jour les marques des outils sans carte (mesure en cours). */
  refresh(): void {
    for (const page of this.pages.values()) page.group.tools?.forEach((tool, i) => {
      const active = String(tool.active?.() ?? false);
      page.rows[i].setAttribute('aria-pressed', active);
      this.moreRows.get(tool)?.setAttribute('aria-pressed', active);
    });
    this.syncRail();
  }

  /** Ce qui existe et ce qui est montré : l'absent disparaît (un outil ouvert se ferme), le reste passe derrière « Plus d'outils ». */
  setModules(sets: ModuleSets): void {
    let folded = 0;
    const pinned: ShellTool[] = [];
    for (const page of this.pages.values()) {
      const { group } = page;
      page.plan = planGroup(group, sets);
      folded += [page.plan.content, ...page.plan.tools].filter((place) => place === 'folded' || place === 'pinned').length + (page.plan.pinned ? 1 : 0);
      page.railButton.hidden = !page.plan.onRail;
      page.plan.tools.forEach((place, i) => {
        const tool = group.tools![i];
        page.rows[i].hidden = place !== 'shown';
        if (place === 'off' && tool.el && !tool.el.hidden) this.close(tool);
        else if (place === 'off' && tool.active?.()) tool.close?.();
        if (place === 'pinned') pinned.push(tool);
      });
    }
    this.fillPins(pinned);
    this.moreButton.hidden = folded === 0;
    this.fillMore();
    const page = this.pages.get(this.current);
    const first = [...this.pages.values()].find((item) => item.plan.onRail);
    const lost = page ? !page.plan.onRail && !this.openTool(page) && !(this.unfolded && page.plan.content === 'folded') : folded === 0;
    if (lost && first) this.show(first.group.id);
    else this.syncPage();
    this.syncRail();
  }

  private railButton(id: string, label: string, name: IconName, title: string): HTMLButtonElement {
    const element = h('button', { class: 'rail-button', title, attrs: { type: 'button', 'aria-pressed': 'false' } }, icon(name), h('span', { text: label }));
    element.addEventListener('click', () => {
      if (this.railId() === id && this.visible) {
        // Le même bouton replie le panneau ; « Plus d'outils », depuis un de ses outils, revient d'abord à sa liste.
        if (id === MORE && this.current !== MORE) this.show(MORE);
        else this.setVisible(false);
      } else this.open(id);
    });
    this.rail.append(element);
    return element;
  }

  private toolRow(tool: ShellTool): HTMLButtonElement {
    const row = h('button', { class: 'dock-row', attrs: { type: 'button' } }, h('span', { class: 'dock-row-name', text: tool.label }), h('span', { class: 'dock-row-summary', text: tool.summary }));
    // La carte ouverte remplace la liste : le clavier passe à son retour.
    row.addEventListener('click', () => { if (this.launch(tool)) this.back.focus(); });
    return row;
  }

  /** Ouvre l'outil ; `true` si sa carte est maintenant devant (son groupe est peut-être un autre que celui affiché). */
  private launch(tool: ShellTool): boolean {
    tool.open();
    this.refresh();
    if (!tool.el || tool.el.hidden) return false;
    this.open(this.pageOf(tool)!.group.id);
    return true;
  }

  /** Un bouton par outil épinglé. Le bouton déjà là est gardé : le clavier peut y être. */
  private fillPins(tools: readonly ShellTool[]): void {
    for (const tool of [...this.pinButtons.keys()]) if (!tools.includes(tool)) this.pinButtons.delete(tool);
    for (const tool of tools) {
      if (this.pinButtons.has(tool)) continue;
      const page = this.pageOf(tool)!;
      const element = h('button', { class: 'rail-button', title: tool.summary || tool.label, attrs: { type: 'button', 'aria-pressed': 'false' } }, icon(tool.icon ?? page.group.icon), h('span', { text: tool.short ?? tool.label }));
      element.addEventListener('click', () => {
        // Ouvert et visible : le même bouton replie le panneau, comme pour un groupe. Un outil sans carte s'allume et s'éteint.
        if (tool.el && this.openTool(page) === tool && this.current === page.group.id) this.setVisible(!this.visible);
        else this.launch(tool);
      });
      this.pinButtons.set(tool, element);
    }
    this.pins.replaceChildren(...tools.map((tool) => this.pinButtons.get(tool)!));
    this.pins.hidden = tools.length === 0;
  }

  private readonly pageOf = (tool: ShellTool): Page | undefined => [...this.pages.values()].find((page) => page.group.tools?.includes(tool));

  private isPinned(module: ModuleId): boolean {
    return [...this.pages.values()].some(({ group, plan }) => (plan.pinned && group.module === module) || (group.tools ?? []).some((tool, i) => plan.tools[i] === 'pinned' && tool.module === module));
  }

  /** Le module que l'épingle du panneau garde ou retire : celui de l'outil ouvert ou du contenu affiché, s'il n'est pas dans la barre par son profil. */
  private pinTarget(): { module: ModuleId; name: string } | null {
    const page = this.pages.get(this.current);
    if (!page) return null;
    const { group, plan } = page, tool = this.openTool(page);
    const module = tool ? tool.module ?? group.module : group.module;
    if (!module) return null;
    const place = tool ? plan.tools[group.tools!.indexOf(tool)] : plan.content;
    if (place !== 'folded' && place !== 'pinned' && !(plan.pinned && module === group.module)) return null;
    return { module, name: tool?.label ?? group.title ?? group.label };
  }

  private togglePin(): void {
    const target = this.pinTarget();
    if (!target) return;
    const keep = !this.isPinned(target.module), page = this.pages.get(this.current)!;
    // Un groupe retiré de la barre reste ouvert, comme s'il venait de « Plus d'outils ».
    if (!keep && !this.openTool(page) && page.plan.pinned) this.unfolded = true;
    this.onKeep(target.module, keep);
  }

  /** La liste de « Plus d'outils », par groupe, chaque ligne avec son épingle. */
  private fillMore(): void {
    const sections: HTMLElement[] = [];
    this.moreRows.clear();
    for (const page of this.pages.values()) {
      const { group, plan } = page, lines: HTMLElement[] = [];
      const line = (row: HTMLButtonElement, module: ModuleId | undefined, name: string) => {
        if (!module) return;
        const pin = iconButton('keep', '', () => {
          const at = [...this.moreList.querySelectorAll<HTMLElement>('.more-line')].findIndex((item) => item.contains(pin));
          this.onKeep(module, pin.getAttribute('aria-pressed') !== 'true');
          // La liste vient d'être refaite : le clavier retrouve l'épingle de la même ligne.
          this.moreList.querySelectorAll<HTMLElement>('.more-line')[at]?.querySelector<HTMLElement>('.icon-button')?.focus();
        });
        pin.classList.add('quiet');
        setPin(pin, name, this.isPinned(module));
        lines.push(h('div', { class: 'more-line' }, row, pin));
      };
      if (plan.content && (plan.content === 'folded' || plan.pinned)) {
        const module = MODULES.find((item) => item.id === group.module)!;
        const row = h('button', { class: 'dock-row', attrs: { type: 'button' } }, h('span', { class: 'dock-row-name', text: module.label }), h('span', { class: 'dock-row-summary', text: module.summary }));
        row.addEventListener('click', () => {
          if (page.plan.pinned) return this.open(group.id);
          this.show(group.id, true);
          this.back.focus();
        });
        line(row, group.module, module.label);
      }
      plan.tools.forEach((place, i) => {
        const tool = group.tools![i], own = tool.module ?? group.module;
        // Les outils d'un groupe épinglé restent dans la liste, avec leur épingle ; ceux d'un groupe à contenu y sont déjà par lui.
        if (place !== 'folded' && place !== 'pinned' && !(plan.pinned && own === group.module && !plan.content)) return;
        const row = this.toolRow(tool);
        row.setAttribute('aria-pressed', String(tool.active?.() ?? false));
        this.moreRows.set(tool, row);
        line(row, own, tool.label);
      });
      // Un groupe d'une seule ligne au même nom se passe d'intertitre.
      const title = group.title ?? group.label;
      const same = lines.length === 1 && lines[0].querySelector('.dock-row-name')?.textContent === title;
      if (lines.length > 0) sections.push(h('section', { class: 'more-group' }, same ? null : h('h3', { class: 'more-title', text: title }), ...lines));
    }
    this.moreList.replaceChildren(...sections);
  }

  private show(id: string, unfolded = false): void {
    // La page quittée emporterait le clavier avec elle : il passe au retour, sinon au bouton du rail.
    const held = id !== this.current && [this.morePage, ...[...this.pages.values()].map((page) => page.el)].some((el) => !el.hidden && el.contains(document.activeElement));
    this.current = id;
    this.unfolded = unfolded;
    for (const [key, page] of this.pages) page.el.hidden = key !== id;
    this.morePage.hidden = id !== MORE;
    if (id === MORE) this.fillMore();
    this.syncPage();
    this.syncRail();
    if (held) (this.back.hidden ? this.railId() === MORE ? this.moreButton : this.pages.get(id)?.railButton : this.back)?.focus();
  }

  /** Le bouton du rail qui correspond à ce qu'on voit : « Plus d'outils » pour ce qu'il range. */
  private railId(): string {
    const page = this.pages.get(this.current);
    return page && this.fromMore(page) ? MORE : this.current;
  }

  /** Ce qui est affiché vient-il de « Plus d'outils » (un contenu rangé, ou un outil rangé ouvert) ? */
  private fromMore(page: Page): boolean {
    const tool = this.openTool(page);
    return tool ? page.plan.tools[page.group.tools!.indexOf(tool)] === 'folded' : this.unfolded && page.plan.content === 'folded';
  }

  /** L'outil ouvert, s'il a son propre bouton dans la barre. */
  private openPin(): ShellTool | undefined {
    const page = this.pages.get(this.current), tool = page && this.openTool(page);
    return tool && this.pinButtons.has(tool) ? tool : undefined;
  }

  private syncRail(): void {
    const id = this.railId(), pin = this.openPin();
    for (const [key, page] of this.pages) page.railButton.setAttribute('aria-pressed', String(this.visible && key === id && !pin));
    for (const [tool, element] of this.pinButtons) element.setAttribute('aria-pressed', String(tool.active?.() ?? (this.visible && tool === pin)));
    this.moreButton.setAttribute('aria-pressed', String(this.visible && id === MORE));
  }

  private openTool(page: Page): ShellTool | undefined {
    return page.group.tools?.find((tool) => tool.el && !tool.el.hidden);
  }

  /** Le titre, le retour, le contenu et la liste du groupe affiché, selon qu'un de ses outils est ouvert. */
  private syncPage(): void {
    const page = this.pages.get(this.current), target = this.pinTarget();
    this.pin.hidden = target === null;
    if (target) setPin(this.pin, target.name, this.isPinned(target.module));
    if (!page) {
      this.back.hidden = true;
      this.title.textContent = 'Plus d’outils';
      return;
    }
    const tool = this.openTool(page), fromMore = this.fromMore(page), alone = fromMore && !tool;
    if (page.list) page.list.hidden = tool !== undefined || alone || !page.plan.tools.includes('shown');
    if (page.intro) page.intro.classList.toggle('folded', alone);
    // Un contenu rangé ou fermé ne se voit pas dans son groupe ; `folded` n'écrase pas son propre `hidden`.
    for (const content of page.group.content ?? []) content.classList.toggle('folded', !(alone || page.plan.content === 'shown'));
    this.back.hidden = tool === undefined && !alone;
    const back = fromMore || this.openPin() ? 'Revenir à « Plus d’outils »' : 'Revenir à la liste des outils';
    this.back.title = back;
    this.back.setAttribute('aria-label', back);
    this.title.textContent = tool ? tool.label : page.group.title ?? page.group.label;
    page.el.classList.toggle('in-tool', tool !== undefined);
  }

  private onCard(group: ShellGroup, tool: ShellTool): void {
    const page = this.pages.get(group.id)!;
    if (tool.el && !tool.el.hidden) {
      // Un module fermé ne s'ouvre pas non plus d'un bouton placé ailleurs.
      if (page.plan.tools[group.tools!.indexOf(tool)] === 'off') return this.close(tool);
      // Un outil à la fois : les autres cartes ouvertes se referment.
      for (const item of this.pages.values()) for (const other of item.group.tools ?? []) if (other !== tool && other.el && !other.el.hidden) this.close(other);
      this.open(group.id);
    }
    this.syncPage();
    this.syncRail();
    if (!tool.el?.hidden) return;
    // Refermée de l'intérieur (son bouton, Échap) alors que le clavier y était : il revient à la ligne de l'outil.
    const active = document.activeElement;
    this.leave(page, tool, !active || active === document.body || tool.el.contains(active));
  }

  private close(tool: ShellTool): void {
    if (tool.close) tool.close();
    else if (tool.el) tool.el.hidden = true;
  }

  private goBack(): void {
    const page = this.pages.get(this.current);
    if (!page) return;
    const tool = this.openTool(page), row = tool?.label ?? MODULES.find((item) => item.id === page.group.module)?.label;
    if (this.fromMore(page) || this.openPin()) {
      if (tool) this.close(tool);
      this.show(MORE);
      this.focusMore(row);
    } else if (tool) {
      this.close(tool);
      this.leave(page, tool, true);
    }
  }

  /** L'outil vient de se fermer : retour à la liste d'où il a été ouvert, le clavier sur sa ligne. */
  private leave(page: Page, tool: ShellTool, focus: boolean): void {
    // Un autre outil du groupe vient de prendre sa place : rien à faire.
    if (page.group.id !== this.current || this.openTool(page)) return;
    const at = page.group.tools!.indexOf(tool);
    if (page.plan.tools[at] === 'folded' || page.plan.tools[at] === 'pinned') {
      this.show(MORE);
      if (focus) this.focusMore(tool.label);
      return;
    }
    this.syncPage();
    if (focus && !page.list?.hidden) page.rows[at]?.focus();
  }

  private focusMore(label: string | undefined): void {
    [...this.moreList.querySelectorAll<HTMLElement>('.dock-row')].find((row) => row.firstElementChild?.textContent === label)?.focus();
  }
}

const EVERYTHING: ModuleSets = { available: new Set(MODULES.map((module) => module.id)), shown: new Set(MODULES.map((module) => module.id)), pinned: new Set() };

/** L'épingle dit ce qu'elle fera : garder l'outil dans la barre, ou l'en retirer. */
function setPin(pin: HTMLButtonElement, name: string, pinned: boolean): void {
  const label = pinned ? `Retirer « ${name} » de la barre` : `Garder « ${name} » dans la barre`;
  pin.title = label;
  pin.setAttribute('aria-label', label);
  pin.setAttribute('aria-pressed', String(pinned));
}
