import { levelPlans } from '../data/levels.ts';
import type { SavedView } from '../data/savedViews.ts';
import type { App } from './App.ts';
import { button, clear, h } from './dom.ts';
import { labelButton } from './icons.ts';
import { confirm, dialog, field, menu, type MenuItem } from './kit.ts';
import { captureView, newViewId } from './userViews.ts';

/** Ce que dit une vue 2D sans type de Revit. Un plan de plafond est vu d'en dessous, renversé comme dans Revit (`Viewer.setMirrored`). */
const FLAT_KINDS: Partial<Record<SavedView['kind'], string>> = { plan: 'plan', ceiling: 'plan de plafond', section: 'coupe', elevation: 'façade' };

/**
 * Ce que la vue règle en plus de la caméra, en quelques mots pour la liste. Une vue 2D (plan, plan de plafond, coupe, façade) dit
 * son type de vue (« Floor Plan », « Building Section »…), pas sa projection ni sa boîte de coupe : toujours parallèle, sa boîte
 * est celle de sa hauteur de coupe ou de son cadre.
 */
function details(view: SavedView): string {
  const flat = view.kind !== '3d';
  const parts = [flat ? view.type ?? FLAT_KINDS[view.kind] ?? '' : view.camera.projection === 'perspective' ? '3D en perspective' : '3D sans perspective'];
  if (view.kind === 'ceiling') parts.push('vu d’en dessous');
  if (!flat && view.sectionBox) parts.push('boîte de coupe');
  if (view.sections?.some((plane) => plane.enabled)) parts.push('coupes');
  const hidden = (view.hiddenElements?.length ?? 0) + (view.hiddenCategories?.values.length ?? 0);
  if (hidden > 0) parts.push('éléments masqués');
  if (view.isolated) parts.push('éléments isolés');
  if (view.appearanceRules?.length) parts.push('couleurs');
  if (view.phase) parts.push(`phase « ${view.phase} »`);
  return parts.join(' · ');
}

/**
 * Les vues : celles de la personne (« Mes vues » : tout ce qu'elle voit, à rouvrir, mettre à jour, renommer, ranger), celles du fichier
 * (section `views` du contrat : pour Revit, ses vues 3D nommées, ses plans, ses coupes et ses façades ; à ouvrir ou à copier), et un plan
 * par niveau (section `levels`) que le fichier n'a pas, calculé à la demande. Un clic ouvre la vue ; « Vue par défaut » rend l'affichage
 * normal. Ce qu'on fait plus rarement d'une vue est dans le menu de sa ligne.
 */
export class ViewsPanel {
  readonly label = 'Vues et niveaux';
  readonly summary = 'Un plan par niveau, les vues du fichier et les vôtres';
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly list: HTMLElement;
  private readonly save: HTMLButtonElement;
  /** Les plans par niveau du modèle ouvert : les mêmes objets d'une reconstruction à l'autre (la vue ouverte est reconnue). */
  private generated: SavedView[] = [];

  constructor(app: App) {
    this.app = app;
    this.list = h('div', { class: 'views-list', attrs: { role: 'group', 'aria-label': 'Vues enregistrées' } });
    this.save = labelButton('plus', 'Enregistrer cette vue', () => this.saveCurrent(), { class: 'primary wide', title: 'Garder ce que vous voyez : la caméra, les coupes, ce qui est masqué ou isolé, les couleurs' });
    this.el = h('section', { class: 'card views-card', attrs: { hidden: '', 'aria-label': 'Vues et niveaux' } }, h('h2', { class: 'card-title', text: 'Vues' }), this.save, this.list);
    app.on('model', () => {
      this.generated = levelPlans(app.levels, app.savedViews);
      this.rebuild();
    });
    app.on('userViews', () => this.rebuild());
    app.on('view', () => this.sync());
    this.rebuild();
  }

  toggle(open = this.el.hidden): boolean {
    this.el.hidden = !open;
    return open;
  }

  private rebuild(): void {
    const { app } = this;
    clear(this.list);
    const entry = (key: string, view: SavedView | null, label: string, note: string, actions: MenuItem[] = []) => {
      const item = button('', () => app.openView(view), { class: 'view-item', attrs: { 'aria-pressed': 'false' } });
      item.append(h('span', { class: 'view-name', text: label }), h('span', { class: 'view-note', text: note }));
      item.dataset.view = key;
      return actions.length === 0 ? item : h('div', { class: 'view-row' }, item, menu({ label: `Actions : ${label}`, title: 'Actions', look: 'icon', items: actions }));
    };
    const group = (title: string, items: HTMLElement[]) => {
      if (items.length > 0) this.list.append(h('h3', { class: 'views-group', text: title }), ...items);
    };
    const duplicate = (view: SavedView, label: string): MenuItem => ({ label, icon: 'copy', run: () => this.store([...app.userViews, { ...structuredClone(view), name: `${view.name} (copie)`, id: newViewId(), origin: 'user' }]) });

    this.list.append(entry('', null, 'Vue par défaut', 'Toute la maquette, affichage normal'));
    const mine = app.userViews;
    group('Mes vues', mine.map((view, index) => entry(`u:${index}`, view, view.name, details(view), [
      { label: 'Remplacer par ce que je vois', icon: 'update', run: () => this.replace(index, captureView(app, view.name, view.id)) },
      { label: 'Renommer…', icon: 'edit', run: () => this.askName('Renommer la vue', view.name, 'Renommer', (name) => this.replace(index, { ...view, name })) },
      duplicate(view, 'Dupliquer'),
      { label: 'Monter', icon: 'up', disabled: index === 0, run: () => this.move(index, -1) },
      { label: 'Descendre', icon: 'down', disabled: index === mine.length - 1, run: () => this.move(index, 1) },
      { label: 'Supprimer…', icon: 'trash', danger: true, run: () => void confirm({ title: `Supprimer « ${view.name} » ?`, action: 'Supprimer la vue', danger: true }).then((yes) => {
        if (!yes) return;
        if (app.activeView === view) app.activeView = null;
        this.store(app.userViews.filter((item) => item !== view));
      }) },
    ])));
    const files = app.savedViews;
    // L'indice d'une vue du fichier reste celui de la liste entière (voir `sync`).
    const fileEntries = (member: (view: SavedView) => boolean) => files.flatMap((view, index) => member(view) ? [entry(`f:${index}`, view, view.name, details(view), [duplicate(view, 'Copier dans Mes vues')])] : []);
    group('Vues 3D', fileEntries((view) => view.kind === '3d'));
    group('Plans d’étage', fileEntries((view) => view.kind === 'plan'));
    group('Plans de plafond', fileEntries((view) => view.kind === 'ceiling'));
    group('Coupes', fileEntries((view) => view.kind === 'section'));
    group('Façades', fileEntries((view) => view.kind === 'elevation'));
    group('Plans par niveau', this.generated.map((view, index) => entry(`g:${index}`, view, view.name, 'Vu de dessus, coupé à 1,20 m du sol')));
    this.sync();
  }

  private store(views: SavedView[]): void {
    this.app.setUserViews(views);
  }

  private replace(index: number, view: SavedView): void {
    const views = [...this.app.userViews];
    if (this.app.activeView === views[index]) this.app.activeView = view;
    views[index] = view;
    this.store(views);
  }

  private move(index: number, step: number): void {
    const views = [...this.app.userViews];
    const target = index + step;
    if (target < 0 || target >= views.length) return;
    [views[index], views[target]] = [views[target], views[index]];
    this.store(views);
  }

  private askName(title: string, value: string, action: string, done: (name: string) => void): void {
    const name = field({ label: 'Nom de la vue', value, attrs: { maxlength: '120' } });
    dialog({ title, size: 's', body: [name], actions: [{ label: 'Annuler' }, { label: action, primary: true, run: () => {
      const text = name.control.value.trim();
      if (text) return done(text);
      name.setError('Donnez un nom à la vue.');
      return false;
    } }] });
    name.control.select();
  }

  /** « Enregistrer cette vue » : un nom, puis ce que la personne voit devient une vue de « Mes vues », ouverte. */
  private saveCurrent(): void {
    const { app } = this;
    if (!app.model) return;
    this.askName('Enregistrer cette vue', `Vue ${app.userViews.length + 1}`, 'Enregistrer la vue', (name) => {
      const view = captureView(app, name);
      app.activeView = view;
      this.store([...app.userViews, view]);
      this.toggle(true);
    });
  }

  /** La vue ouverte est mise en évidence. */
  private sync(): void {
    const { app } = this;
    const view = app.activeView;
    const index = (list: readonly SavedView[], prefix: string) => (view && list.includes(view) ? `${prefix}:${list.indexOf(view)}` : null);
    const active = view === null ? '' : index(app.userViews, 'u') ?? index(app.savedViews, 'f') ?? index(this.generated, 'g');
    for (const item of this.list.querySelectorAll<HTMLButtonElement>('.view-item')) item.setAttribute('aria-pressed', String(item.dataset.view === active));
  }
}
