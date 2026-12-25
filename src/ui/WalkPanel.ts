import type { Viewer } from '../engine/Viewer.ts';
import { isTyping } from '../engine/WalkControls.ts';
import { formatSpeed } from '../engine/walkMath.ts';
import { button, h, stored } from './dom.ts';
import { iconButton } from './icons.ts';
import { checkbox } from './kit.ts';

const HELP_KEY = 'viewer-bim.walk-help';
/** Durée d'affichage de la vitesse après un coup de molette. */
const SPEED_SHOWN = 1400;

/** Les touches de la visite : une ligne par geste. */
const HELP: readonly [string[], string][] = [
  [['Z', 'Q', 'S', 'D'], 'Avancer, ou les flèches'],
  [['Maj'], 'Courir'],
  [['Glisser'], 'Regarder autour'],
  [['Molette'], 'Marcher plus ou moins vite'],
  [['E', 'C'], 'Monter, descendre (sans gravité)'],
  [['Double-clic'], 'Se placer à cet endroit'],
  [['Échap'], 'Quitter'],
];

/**
 * Bouton « Visite » de la barre d'outils et carte affichée pendant la visite : gravité, collisions, touches, vitesse de marche. Le moteur est dans `engine/WalkControls.ts`.
 */
export class WalkPanel {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly viewer: Viewer;
  private readonly notify: (message: string) => void;
  private readonly help: HTMLDetailsElement;
  private readonly gravity: HTMLInputElement;
  private readonly collisions: HTMLInputElement;
  private readonly speed: HTMLElement;
  private speedTimer = 0;

  /** `notify` affiche un message à l'utilisateur ; `canPlace` dit si un double-clic peut le replacer. */
  constructor(viewer: Viewer, notify: (message: string) => void, canPlace: () => boolean) {
    this.viewer = viewer;
    this.notify = notify;
    const walk = viewer.walk;
    walk.canPlace = canPlace;

    this.button = button('Visite', () => this.toggle(), {
      title: 'Marcher dans la maquette, à hauteur d’yeux (V)',
      attrs: { 'aria-pressed': 'false' },
    });

    const toggle = (label: string, hint: string, change: (on: boolean) => void) => {
      const line = checkbox({ label, look: 'switch', onChange: change });
      line.title = hint;
      // Après un clic de souris, le focus revient à la visite : Espace fait monter au lieu de recocher la case.
      line.control.addEventListener('click', (event) => event.detail > 0 && line.control.blur());
      return line;
    };
    const gravity = toggle('Rester au sol', 'Les yeux à 1,70 m du sol, on monte les marches. Sinon, vol libre.', (on) => walk.setGravity(on));
    const collisions = toggle('S’arrêter aux murs', 'Une porte fermée est un mur : masquez-la, ou traversez les murs.', (on) => walk.setCollisions(on));
    this.gravity = gravity.control;
    this.collisions = collisions.control;

    const keys = h('dl', { class: 'walk-keys' });
    for (const [names, text] of HELP) keys.append(h('dt', {}, ...names.map((key) => h('kbd', { text: key }))), h('dd', { text }));
    this.help = h('details', { attrs: stored.get(HELP_KEY) === 'hidden' ? {} : { open: '' } }, h('summary', { text: 'Touches' }), keys);
    const summary = this.help.firstElementChild as HTMLElement;
    summary.addEventListener('click', (event) => {
      stored.set(HELP_KEY, this.help.open ? 'hidden' : 'shown');
      if (event.detail > 0) summary.blur();
    });

    const card = h('section', { class: 'card walk-card', attrs: { 'aria-label': 'Visite', 'data-walk-controls': '' } },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Visite' }), iconButton('close', 'Quitter la visite', () => walk.exit(), 'Quitter la visite (Échap)')),
      gravity, collisions,
      this.help,
    );
    this.speed = h('div', { class: 'walk-speed', attrs: { hidden: '', role: 'status' } });
    // Une couche transparente sur la vue : la carte en haut à droite, la vitesse en bas au centre.
    this.el = h('div', { class: 'walk-layer', attrs: { hidden: '' } }, card, this.speed);

    // V : même raccourci pour entrer et sortir, sauf pendant une saisie de texte ou dans une boîte de dialogue.
    window.addEventListener('keydown', (event) => {
      if (event.key.toLowerCase() !== 'v' || event.repeat || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      event.preventDefault();
      this.toggle();
    });

    walk.onChange.add(() => this.sync());
    walk.onSpeed.add((value) => this.showSpeed(value));
    this.sync();
  }

  /** Touche V ou bouton : commence ou termine la visite, en disant pourquoi elle est impossible. */
  toggle(): void {
    const walk = this.viewer.walk;
    if (walk.active) {
      walk.exit();
      return;
    }
    const reason = walk.unavailable;
    if (reason) this.notify(reason);
    else walk.enter();
  }

  private sync(): void {
    const { active, gravity, collisions } = this.viewer.walk;
    this.button.setAttribute('aria-pressed', String(active));
    this.el.hidden = !active;
    this.gravity.checked = gravity;
    this.collisions.checked = collisions;
    if (!active) this.speed.hidden = true;
  }

  private showSpeed(value: number): void {
    this.speed.textContent = `Vitesse : ${formatSpeed(value)}`;
    this.speed.hidden = false;
    window.clearTimeout(this.speedTimer);
    this.speedTimer = window.setTimeout(() => (this.speed.hidden = true), SPEED_SHOWN);
  }
}
