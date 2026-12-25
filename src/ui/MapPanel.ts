import { Box3 } from 'three';
import { azimuthOf, trueNorthFromAzimuth } from '../geo/georeference.ts';
import { GlobeView, IMAGERY, TERRAINS, type ImageryKind, type TerrainKind } from '../geo/GlobeView.ts';
import type { App } from './App.ts';
import { button, clear, h, stored } from './dom.ts';
import { labelButton } from './icons.ts';
import { checkbox, field, menu, select } from './kit.ts';

const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 6, useGrouping: false });
const KEY_ION = 'viewer-bim.cesiumIonToken';
const KEY_GOOGLE = 'viewer-bim.googleMapsKey';

const readKey = (name: string): string => stored.get(name) ?? '';
const writeKey = (name: string, value: string): void => stored.set(name, value);

/**
 * Carte « Carte » : le globe sous la maquette (CesiumJS, chargé à la demande), le choix du fond,
 * et la position de la maquette sur Terre — lue dans le fichier, saisie, ou prise d'un clic.
 */
export class MapPanel {
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly globe: GlobeView;
  private readonly status: HTMLElement;
  private readonly body: HTMLElement;
  private readonly fields = { latitude: h('input'), longitude: h('input'), elevation: h('input'), rotation: h('input') };
  private readonly position = h('div', { class: 'field-grid' },
    field({ label: 'Latitude', control: this.fields.latitude }), field({ label: 'Longitude', control: this.fields.longitude }),
    field({ label: 'Altitude (m)', control: this.fields.elevation, hint: 'Au-dessus de la mer' }), field({ label: 'Nord (°)', control: this.fields.rotation, hint: 'Depuis l’axe Y, sens horaire' }));
  private readonly ion = field({ label: 'Jeton Cesium ion', type: 'password', optional: true, attrs: { autocomplete: 'off' } });
  private readonly google = field({ label: 'Clé Google Maps Platform', type: 'password', optional: true, attrs: { autocomplete: 'off' } });
  /** On attend le clic qui pose la maquette. */
  private placing = false;
  private open = false;
  private loading = false;
  private keysOpen = false;
  /** Appelé quand le globe s'ouvre ou se ferme (l'application montre ou cache son hôte). */
  onChange: () => void = () => {};

  constructor(app: App, host: HTMLElement) {
    this.app = app;
    this.globe = new GlobeView(host, app.viewer);
    this.status = h('p', { class: 'hint map-status' });
    this.body = h('div', { class: 'map-body' });
    this.el = h('section', { class: 'card map-card', attrs: { hidden: '' } },
      this.status,
      this.body,
    );
    for (const input of Object.values(this.fields)) {
      input.type = 'number';
      input.step = 'any';
      input.addEventListener('change', () => this.applyFields());
    }
    this.globe.onStatus = () => this.render();
    this.globe.onNotice = (message, warning) => app.toast(message, warning);
    this.globe.setKeys(readKey(KEY_ION), readKey(KEY_GOOGLE));
    this.ion.control.value = readKey(KEY_ION);
    this.google.control.value = readKey(KEY_GOOGLE);
    for (const { control } of [this.ion, this.google]) control.addEventListener('change', () => {
      writeKey(KEY_ION, this.ion.control.value.trim());
      writeKey(KEY_GOOGLE, this.google.control.value.trim());
      this.globe.setKeys(this.ion.control.value, this.google.control.value);
    });
    app.on('model', () => this.onModel());
    app.on('georeference', () => {
      // Position saisie, cliquée ou reprise du fichier : le globe déplace la maquette.
      if (this.globe.active) this.pushPlacement();
      this.render();
    });
    this.render();
  }

  /** Vrai dès que la carte est demandée : son hôte doit être visible avant que le globe ne se crée. */
  get isOpen(): boolean {
    return this.open;
  }

  /** Ouvre ou ferme la carte ; renvoie l'état obtenu. */
  async toggle(): Promise<boolean> {
    if (this.open) {
      this.open = this.placing = false;
      this.el.hidden = true;
      this.globe.close();
      this.onChange();
      return false;
    }
    this.open = true;
    this.el.hidden = false;
    // L'hôte du globe est affiché avant la création : un canvas créé caché (0 × 0) ne dessine pas.
    this.onChange();
    this.render();
    await this.load();
    return this.open;
  }

  private async load(): Promise<void> {
    if (this.globe.active || this.loading) return;
    this.loading = true;
    this.status.textContent = 'La carte se charge, quelques mégaoctets la première fois…';
    try {
      await this.globe.open();
      if (!this.open) {
        this.globe.close();
        return;
      }
      this.pushPlacement();
      this.globe.setModel(this.app.model);
      // Premier affichage : la caméra du globe part de l'espace ; on l'amène sur la maquette d'un coup.
      this.globe.flyTo(this.app.model?.box ?? null, 0);
      this.onChange();
    } catch (error) {
      this.status.textContent = `La carte n’a pas pu se charger : ${error instanceof Error ? error.message : String(error)}`;
      this.status.classList.add('warning');
      return;
    } finally {
      this.loading = false;
    }
    this.render();
  }

  private onModel(): void {
    this.render();
    if (this.globe.active) {
      this.pushPlacement();
      this.globe.setModel(this.app.model);
      this.globe.flyTo(this.app.model?.box ?? null, 0.6);
    }
  }

  private pushPlacement(): void {
    const model = this.app.model;
    this.globe.setPlacement(model ? this.app.georeference : null, model?.offset ?? new Box3().min);
  }

  private applyFields(): void {
    const read = (input: HTMLInputElement) => (input.value.trim() === '' ? NaN : input.valueAsNumber);
    const latitude = read(this.fields.latitude), longitude = read(this.fields.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      this.app.toast('Latitude (−90 à 90) et longitude (−180 à 180) sont nécessaires.', true);
      return;
    }
    const current = this.app.georeference;
    const elevation = read(this.fields.elevation), rotation = read(this.fields.rotation);
    this.app.setGeoreference({
      latitude,
      longitude,
      elevation: Number.isFinite(elevation) ? elevation : current?.elevation ?? 0,
      origin: current?.origin ?? [0, 0, 0],
      trueNorth: Number.isFinite(rotation) ? trueNorthFromAzimuth(rotation) : current?.trueNorth ?? [0, 1],
      source: 'manuel',
    });
  }

  /** Altitude = hauteur du sol à la position de la maquette, d'après le relief ou les tuiles 3D affichés. */
  private async placeOnGround(): Promise<void> {
    const current = this.app.georeference;
    if (!current) return;
    const height = await this.globe.groundElevation();
    if (height === null) return;
    const elevation = Math.round(height * 100) / 100;
    if (elevation === current.elevation) return;
    this.app.setGeoreference({ ...current, elevation, source: 'manuel' });
    this.app.toast(`Maquette posée au sol : altitude ${number.format(elevation)} m.`);
  }

  private render(): void {
    clear(this.body);
    const { app } = this;
    const model = app.model;
    if (!this.open) return;
    if (!model) {
      this.status.textContent = 'Ouvrez une maquette pour la poser sur la carte.';
      this.status.classList.remove('warning');
      return;
    }
    const georeference = app.georeference;
    if (this.globe.active) {
      this.status.classList.remove('warning');
      const modelStatus = this.globe.modelStatus;
      const osm = this.globe.osmStatus;
      const sent = (modelStatus === 'loading' ? ' La maquette arrive sur la carte…'
        : modelStatus === 'error' ? ` La carte n’a pas pu dessiner la maquette (${this.globe.modelError}).`
        : '') + (osm === 'loading' ? ' Les bâtiments voisins se chargent…' : osm === 'on' ? ` ${this.globe.osmBuildingsCount} bâtiments voisins.` : '');
      this.status.textContent = georeference
        ? `${georeference.source && georeference.source !== 'manuel' ? `Position lue dans le fichier (${georeference.source}).` : 'Position donnée à la main.'}${sent}`
        : `Le fichier ne dit pas où se trouve la maquette : placez-la d’un clic ou donnez sa position.${sent}`;
      if (this.placing) this.status.textContent = 'Cliquez l’endroit de la carte où poser la maquette : elle y sera centrée, au sol.';
      if (modelStatus === 'error') this.status.classList.add('warning');
    }

    this.fields.latitude.value = georeference ? String(georeference.latitude) : '';
    this.fields.longitude.value = georeference ? String(georeference.longitude) : '';
    this.fields.elevation.value = georeference ? String(georeference.elevation) : '';
    this.fields.rotation.value = georeference ? String(azimuthOf(georeference.trueNorth)) : '';

    const { keys } = this.globe;
    const fromFile = app.metadata?.georeference;
    const paid = h('details', { attrs: this.keysOpen ? { open: '' } : {} },
      h('summary', { text: 'Relief et 3D avec une clé' }),
      h('div', { class: 'tool-block' },
        h('p', { class: 'hint', text: 'Facultatif. Les clés restent dans ce navigateur, jamais dans les fichiers.' }),
        this.ion, checkbox({ label: 'Bâtiments du monde (Cesium)', look: 'switch', checked: this.globe.ionBuildingsShown, disabled: !keys.ion, onChange: (on) => void this.globe.setIonBuildings(on) }),
        this.google, checkbox({ label: 'Ville photoréaliste (Google, payant)', look: 'switch', checked: this.globe.googleTilesShown, disabled: !keys.google, onChange: (on) => void this.globe.setGoogleTiles(on) })));
    paid.addEventListener('toggle', () => { this.keysOpen = paid.open; });
    this.body.append(
      h('div', { class: 'tool-row map-place' },
        labelButton(this.placing ? 'close' : 'pin', this.placing ? 'Annuler' : georeference ? 'Déplacer d’un clic' : 'Placer d’un clic', () => this.pick(), { class: georeference || this.placing ? '' : 'primary', title: 'Le prochain clic sur la carte y centre la maquette, posée au sol' }),
        button('Cadrer', () => this.globe.flyTo(model.box, 1), { title: 'Voler jusqu’à la maquette' }),
        georeference ? menu({ label: 'Autres actions sur la position', title: 'Autres actions', look: 'icon', items: [
          { label: 'Poser au sol', summary: 'L’altitude devient celle du terrain', run: () => void this.placeOnGround() },
          ...(fromFile ? [{ label: 'Reprendre la position du fichier', run: () => app.setGeoreference(fromFile) }] : []),
        ] }) : null),
      this.position,
      field({ label: 'Fond de carte', control: select({ options: IMAGERY.map((item) => ({ value: item.id, label: item.label })), value: this.globe.imageryKind, onChange: (kind) => this.globe.setImagery(kind as ImageryKind) }) }),
      field({ label: 'Relief', control: select({ options: TERRAINS.map((item) => ({ value: item.id, label: item.label, disabled: item.needsIon && !keys.ion })), value: this.globe.terrainKind, onChange: (kind) => this.globe.setTerrain(kind as TerrainKind) }) }),
      checkbox({ label: 'Bâtiments voisins', look: 'switch', hint: 'OpenStreetMap, gratuit', checked: this.globe.osmBuildingsShown, onChange: (on) => this.globe.setOsmBuildings(on) }),
      paid,
    );
  }

  /** Le prochain clic sur la carte pose la maquette ; un second appui sur le bouton y renonce. */
  private pick(): void {
    if (!this.globe.active) return;
    this.placing = !this.placing;
    this.render();
    if (!this.placing) return this.globe.pickOnce(null);
    this.globe.pickOnce(({ latitude, longitude, elevation }) => {
      const { app } = this;
      if (!this.placing) return;
      this.placing = false;
      if (!app.model) return;
      const current = app.georeference;
      app.setGeoreference({ latitude, longitude, elevation, origin: current?.origin ?? [0, 0, 0], trueNorth: current?.trueNorth ?? [0, 1], source: 'manuel' });
      app.fitTo([...Array(app.model.count).keys()]);
    });
  }
}
