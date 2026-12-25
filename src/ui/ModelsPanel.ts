import { sourceIndexOf, type ModelSourceInfo } from '../data/federation.ts';
import { integer, plural } from '../data/text.ts';
import { filesFromList } from '../engine/loadModel.ts';
import { addModelFiles, federationBlocked, removeLastModel } from './addModel.ts';
import type { App } from './App.ts';
import { button, clear, h } from './dom.ts';
import { eyeButton } from './eye.ts';
import { iconButton, labelButton } from './icons.ts';
import { confirm } from './kit.ts';

/** Fichiers qu'« Ajouter… » accepte : un modèle 3D, un IFC ou un fichier Revit, et ses JSON, .bin et textures. */
export const MODEL_ACCEPT = '.ifc,.rvt,.rfa,.rte,.rft,.glb,.gltf,.usdz,.usda,.usdc,.usd,.json,.bin,.png,.jpg,.jpeg,.webp';

/**
 * Carte « Maquettes » : les maquettes réunies dans la scène (voir data/federation.ts), les afficher ou les masquer, en ajouter une,
 * retirer la dernière ajoutée (les éléments des suivantes sont numérotés après les siens). Désactivée en mode carte : le globe dessine sa propre copie de la maquette.
 */
export class ModelsPanel {
  readonly label = 'Maquettes';
  readonly summary = 'Plusieurs maquettes ensemble : ajouter, afficher, retirer';
  readonly el: HTMLElement;
  readonly addButton: HTMLButtonElement;
  private readonly app: App;
  private readonly input = h('input', { attrs: { type: 'file', multiple: '', accept: MODEL_ACCEPT, hidden: '' } });
  private readonly list = h('div', { class: 'views-list' });
  private readonly status = h('p', { class: 'hint', attrs: { role: 'status' } });

  constructor(app: App) {
    this.app = app;
    this.input.addEventListener('change', () => {
      const files = this.input.files?.length ? filesFromList(this.input.files) : [];
      this.input.value = '';
      if (files.length) void addModelFiles(app, files).then(() => this.render());
    });
    const choose = () => {
      const blocked = federationBlocked(app);
      if (blocked) app.toast(blocked, true);
      else this.input.click();
    };
    this.addButton = labelButton('plus', 'Ajouter une maquette…', choose, { class: 'primary wide', title: 'IFC, Revit, GLB ou USDZ, avec son .json s’il y en a un' });
    this.el = h('section', { class: 'card tool-card', attrs: { hidden: '', 'aria-label': this.label } }, this.addButton, this.input, this.status, this.list);
    for (const event of ['model', 'metadata', 'visibility'] as const) app.on(event, () => this.render());
  }

  toggle(open = this.el.hidden): boolean {
    this.el.hidden = !open;
    if (open) this.render();
    return open;
  }

  /** Les éléments d'une maquette, pièces de ses originaux comprises. */
  private elementsOf(index: number): number[] {
    const model = this.app.model!;
    const out: number[] = [];
    for (let i = 0; i < model.count; i++) if (sourceIndexOf(model, i) === index) out.push(i);
    return out;
  }

  private render(): void {
    if (this.el.hidden) return;
    const { app } = this;
    const model = app.model;
    clear(this.list);
    const blocked = federationBlocked(app);
    this.status.textContent = blocked || (model && model.sources.length > 1 ? '' : 'Ajoutez la structure, les fluides ou un autre bâtiment : les maquettes se placent ensemble par leurs coordonnées, et l’arbre, les couleurs et les filtres portent sur toutes.');
    this.status.hidden = this.status.textContent === '';
    if (!model) return;
    const sources: ModelSourceInfo[] = model.sources.length > 0 ? model.sources
      : [{ id: 'm1', name: app.sourceName, kind: 'glb', role: 'model', start: 0, count: model.count, chunkStart: 0, chunkCount: model.chunks.length, triangles: model.triangleCount, offset: [0, 0, 0], origin: app.sourceOrigin ?? undefined }];
    sources.forEach((source, index) => {
      const elements = model.sources.length > 0 ? this.elementsOf(index) : Array.from({ length: model.count }, (_, i) => i);
      const visible = elements.some((i) => model.state.isVisible(i));
      const item = button('', () => { app.select(elements, 'panel'); app.fitTo(elements); }, { class: 'view-item', title: 'Choisir et cadrer cette maquette' });
      item.append(h('span', { class: 'view-name', text: `${source.name}${source.role === 'reference' ? ' (référence)' : ''}` }),
        h('span', { class: 'view-note', text: plural(source.count, 'élément'), title: [`${integer.format(source.triangles)} triangles`, source.origin?.producer].filter(Boolean).join(', ') }));
      const eye = eyeButton(() => app.setVisible(elements, !visible), `${visible ? 'Masquer' : 'Afficher'} ${source.name}`);
      eye.dataset.state = visible ? 'on' : 'off';
      const last = index > 0 && index === model.sources.length - 1 && blocked === '';
      this.list.append(h('div', { class: 'view-row' }, item, eye, last ? iconButton('close', `Retirer ${source.name}`, () => void this.remove(source)) : null));
    });
  }

  private async remove(source: ModelSourceInfo): Promise<void> {
    const { app } = this;
    const model = app.model, edits = app.propertyEdits;
    if (!model || !edits) return;
    const keys = new Set(model.keys.slice(source.start, source.start + source.count));
    const modified = Object.keys(edits.diff(model.keys).elements).filter((key) => keys.has(key)).length;
    if (modified > 0 && !await confirm({ title: `Retirer « ${source.name} » ?`, text: `${plural(modified, 'élément modifié')} : ces modifications seront perdues. Pour les garder, enregistrez-les d’abord depuis « Exporter ».`, action: 'Retirer la maquette', danger: true })) return;
    removeLastModel(app);
    this.render();
  }
}
