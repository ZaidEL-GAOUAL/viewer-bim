import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  HemisphereLight,
  LineBasicMaterial,
  LineLoop,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Ray,
  LineSegments,
  Raycaster,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Camera,
  type IUniform,
  type WebGLRenderTarget,
  type Plane,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AdaptiveResolution } from './AdaptiveResolution.ts';
import { BoxHandles } from './BoxHandles.ts';
import { CutDisplay } from './CutDisplay.ts';
import { cameraUp, clonePose, easeInOut, interpolatePose, samePose, type PoseState } from './cameraPose.ts';
import type { CameraPose } from '../data/savedViews.ts';
import { clipRange } from './clipRange.ts';
import { TRANSPARENT_LAYER } from './buildModel.ts';
import type { Model, PickHit, RaycastOptions } from './Model.ts';
import { AXES, Sections } from './Sections.ts';
import { SectionHandles } from './SectionHandles.ts';
import { STANDARD_VIEWS, type StandardView } from './views.ts';
import { WalkControls } from './WalkControls.ts';

const NO_PLANES: Plane[] = [];
const UNIT = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
const DEFAULT_DIRECTION = new Vector3(1, 0.7, 1).normalize();

export type Projection = 'perspective' | 'orthographic';

interface FrameStats {
  calls: number;
  triangles: number;
}

/** Durée du déplacement de la caméra vers une vue enregistrée, en millisecondes. */
const TRANSITION_MS = 650;

/** Délai sans mouvement après lequel la vue est recalculée en pleine résolution. */
const SHARPEN_DELAY = 160;

export class Viewer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  /** Objets dessinés par-dessus le modèle, sans plans de coupe (surfaces mesurées, contours). */
  readonly overlay = new Scene();
  readonly perspective = new PerspectiveCamera(45, 1, 0.1, 1000);
  /** Vue 2D : projection orthographique, cadrée par `setOrthoHalfHeight`, zoomée par les contrôles. */
  readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  /** Caméra active : la perspective, ou l'orthographique en vue 2D. */
  camera: PerspectiveCamera | OrthographicCamera = this.perspective;
  readonly controls: OrbitControls;
  readonly sections = new Sections();
  readonly sectionHandles: SectionHandles;
  /** Poignées de la boîte de coupe (faces et rotation). */
  readonly boxHandles: BoxHandles;
  /** Contour et remplissage de la coupe, calculés quand la vue est immobile (voir `sharpen`). */
  readonly cut: CutDisplay;
  /** Prévenu quand la caméra passe au globe (mode carte) ou en revient. */
  readonly onExternalCameraChange = new Set<() => void>();
  /** Mode visite : la caméra marche dans la maquette à hauteur d'yeux, à la place des contrôles d'orbite. */
  readonly walk: WalkControls;
  readonly onSectionsChange = new Set<() => void>();
  readonly selectColor: IUniform<Color> = { value: new Color(0xd13d00) };
  /** Appelé après chaque image : sert à replacer les étiquettes HTML sur la vue 3D. */
  readonly afterRender = new Set<() => void>();
  readonly stats: FrameStats = { calls: 0, triangles: 0 };
  /** Mesure de fluidité et résolution réduite en mouvement sur les machines lentes. */
  readonly adaptive = new AdaptiveResolution();
  /** Appelé à la fin d'un mouvement de caméra, pour afficher la fluidité mesurée. */
  onMotionEnd: () => void = () => {};
  model: Model | null = null;

  private readonly container: HTMLElement;
  private readonly raycaster = new Raycaster();
  private readonly freeRay = new Ray();
  private readonly pointer = new Vector2();
  private readonly sphere = new Sphere(new Vector3(), 10);
  /** Couleur unique du remplissage des coupes (thème). */
  private readonly capColor = new Color(0x39424f);
  private readonly outlines: LineLoop[] = [];
  /** Le plan de coupe lui-même, translucide, pour le voir et le saisir dans la vue. */
  private readonly planeFills: Mesh[] = [];
  /** Arêtes de la boîte de coupe d'une vue enregistrée. */
  private readonly boxOutline: LineSegments;
  /** Déplacement de caméra en cours vers une vue enregistrée. */
  private tween: { from: PoseState; to: PoseState; start: number; duration: number } | null = null;
  private readonly tweenPose: PoseState = { position: new Vector3(), target: new Vector3(), up: new Vector3(0, 1, 0), fov: 45, halfHeight: 1 };
  private readonly scratch = new Vector3();
  private readonly scratchBox = new Box3();
  private dirty = true;
  /** Vrai si l’image demandée fait partie d’un mouvement de l’utilisateur (voir invalidateMotion). */
  private moving = false;
  private resolutionScale = 1;
  private sharpenTimer = 0;
  private externalCamera = false;
  /** Vrai tant que la caméra attend un modèle avec de la géométrie pour se cadrer (voir modelGrown). */
  private pendingFit = false;
  /**
   * Vrai si l'utilisateur a pris la caméra en main (orbite, déplacement, molette, visite, vue enregistrée) depuis le
   * dernier cadrage automatique (`fit`) : le cadrage final d'un modèle lu par morceaux la laisse alors où il l'a mise.
   */
  private cameraMoved = false;
  private readonly background = new Color(0xe9ebef);
  private width = 1;
  private height = 1;
  /** Vue parallèle renversée gauche-droite (`setMirrored`). */
  private mirror = false;
  /** Vrai pendant une passe dessinée par une caméra en miroir : le sens des faces avant est inversé (voir le constructeur). */
  private flipFaces = false;

  constructor(container: HTMLElement) {
    this.container = container;
    // alpha : en mode carte, le fond devient transparent pour laisser voir le globe dessiné dessous.
    this.renderer = new WebGLRenderer({ antialias: true, stencil: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    // Le dessin de la coupe d'un plan est découpé par les autres plans (matériau par matériau).
    this.renderer.localClippingEnabled = true;
    // three.js déduit le sens des faces avant de la seule matrice de chaque objet ; une caméra en miroir (`setMirrored`) le
    // retourne à l'écran : il est retourné ici pour toute passe qu'elle dessine (élimination des faces, coupes, éclairage).
    const state = this.renderer.state;
    const setMaterial = state.setMaterial.bind(state);
    state.setMaterial = (material, frontFaceCW, clipping) => setMaterial(material, frontFaceCW !== this.flipFaces, clipping);
    container.appendChild(this.renderer.domElement);

    this.camera.position.copy(DEFAULT_DIRECTION).multiplyScalar(30);
    this.perspective.layers.enable(TRANSPARENT_LAYER);
    this.orthographic.layers.enable(TRANSPARENT_LAYER);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.18;
    this.controls.zoomToCursor = true;
    this.controls.zoomSpeed = 1.3;
    this.controls.addEventListener('change', this.invalidateMotion);
    // Saisir la vue (glisser, molette) interrompt le déplacement vers une vue enregistrée, et la compte comme déplacée
    // par l'utilisateur (« start » part dès le début du geste, même un simple clic : au pire, le cadrage final s'abstient).
    this.controls.addEventListener('start', () => { this.tween = null; this.cameraMoved = true; });

    // Éclairage fixe et peu coûteux : une lumière d'ambiance et deux directions opposées,
    // pour qu'aucune face ne soit complètement noire.
    const lights = [new HemisphereLight(0xffffff, 0x8a8f98, 1.9), new DirectionalLight(0xffffff, 1.7), new DirectionalLight(0xffffff, 0.7)];
    lights[1].position.set(0.6, 1, 0.8);
    lights[2].position.set(-0.8, 0.3, -0.5);
    for (const light of lights) {
      light.layers.enable(TRANSPARENT_LAYER);
      this.scene.add(light);
    }

    for (const axis of AXES) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(12), 3));
      const outline = new LineLoop(geometry, new LineBasicMaterial({ color: 0x1d8bff }));
      outline.visible = false;
      outline.frustumCulled = false;
      this.outlines[axis] = outline;
      this.overlay.add(outline);
      // Même tampon de sommets que le contour : le quadrilatère suit le plan sans recopie.
      const fillGeometry = new BufferGeometry();
      fillGeometry.setAttribute('position', geometry.getAttribute('position'));
      fillGeometry.setIndex([0, 1, 2, 0, 2, 3]);
      const fill = new Mesh(fillGeometry, new MeshBasicMaterial({ color: 0x1d8bff, transparent: true, opacity: 0.08, depthWrite: false, side: DoubleSide }));
      fill.visible = false;
      fill.frustumCulled = false;
      this.planeFills[axis] = fill;
      this.overlay.add(fill);
    }
    const boxGeometry = new BufferGeometry();
    boxGeometry.setAttribute('position', new BufferAttribute(new Float32Array(24 * 3), 3));
    this.boxOutline = new LineSegments(boxGeometry, new LineBasicMaterial({ color: 0x1d8bff }));
    this.boxOutline.visible = false;
    this.boxOutline.frustumCulled = false;
    this.overlay.add(this.boxOutline);
    this.cut = new CutDisplay(this.sections, () => this.capColor, this.invalidate, () => this.externalCamera);
    this.overlay.add(this.cut.group);
    this.sectionHandles = new SectionHandles(this);
    this.boxHandles = new BoxHandles(this);
    this.walk = new WalkControls(this);
    this.walk.onChange.add(() => { if (this.walk.active) this.cameraMoved = true; });

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    // Fenêtre déplacée vers un écran d'une autre densité, ou contexte graphique rétabli par le
    // navigateur : dans les deux cas l'image doit être recalculée.
    window.addEventListener('resize', () => this.resize());
    this.renderer.domElement.addEventListener('webglcontextrestored', this.invalidate);
    this.renderer.setAnimationLoop(this.tick);
  }

  readonly invalidate = (): void => {
    this.dirty = true;
  };

  /**
   * Demande une image qui fait partie d'un mouvement mené par l'utilisateur (caméra, poignée de
   * coupe) : elle compte pour la résolution adaptative. Le reste passe par `invalidate`.
   */
  readonly invalidateMotion = (): void => {
    this.dirty = true;
    this.moving = true;
    // Le calcul de la coupe reprendra à l'arrêt : il ne prend pas de temps aux images du mouvement.
    this.cut.interrupt();
  };

  setBackground(color: string): void {
    this.background.set(color);
    this.renderer.setClearColor(this.background, this.externalCamera ? 0 : 1);
    this.invalidate();
  }

  /**
   * Caméra pilotée de l'extérieur (le globe, en mode carte) : les contrôles d'orbite se taisent,
   * le fond devient transparent, et chaque image est demandée par `applyCamera`.
   */
  setExternalCamera(active: boolean): void {
    if (this.externalCamera === active) return;
    if (active) this.walk.exit();
    // Le globe pilote une caméra en perspective : la vue 2D s'interrompt le temps de la carte.
    if (active) this.setProjection('perspective');
    this.externalCamera = active;
    this.controls.enabled = !active;
    this.renderer.domElement.classList.toggle('external-camera', active);
    this.renderer.setClearColor(this.background, active ? 0 : 1);
    if (!active) {
      // Retour aux contrôles d'orbite : ils repartent de la caméra laissée par le globe.
      this.camera.up.set(0, 1, 0);
      this.controls.update();
    }
    // Le globe dessine la maquette sans partager la profondeur : ni contour de coupe ni poignées de boîte par-dessus.
    this.cut.stale();
    this.boxHandles.sync();
    for (const callback of this.onExternalCameraChange) callback();
    this.invalidate();
  }

  /** Place la caméra (position, direction, haut, champ vertical en degrés) et dessine tout de suite. */
  applyCamera(position: Vector3, direction: Vector3, up: Vector3, fov: number): void {
    const camera = this.perspective;
    camera.position.copy(position);
    camera.up.copy(up);
    this.scratch.copy(position).add(direction);
    camera.lookAt(this.scratch);
    if (Math.abs(camera.fov - fov) > 1e-6) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    // Le point de pivot sert au plan proche (voir updateClipRange) : devant la caméra, à portée du modèle.
    this.controls.target.copy(position).addScaledVector(direction, Math.max(this.sphere.radius, 1));
    this.moving = true;
    this.dirty = true;
    this.renderNow();
  }

  /** Dessine maintenant si une image est demandée (même chemin que la boucle d'animation). */
  renderNow(): void {
    this.tick();
  }

  setCapColor(color: string): void {
    this.capColor.set(color);
    this.cut.refresh();
    this.invalidate();
  }

  /** La couleur de ce qui est choisi : celle des listes, un peu plus vive. */
  setSelectColor(color: string): void {
    this.selectColor.value.set(color);
    this.invalidate();
  }

  setModel(model: Model | null): void {
    if (model && model === this.model) {
      // Le modèle lu par morceaux, maintenant complet : les plans de coupe réglés pendant la lecture restent, et la
      // caméra se cadre une dernière fois sur le modèle entier, dans la direction de vue du moment, sauf si
      // l'utilisateur l'a déplacée depuis le dernier cadrage ou est en visite (le cadrage le ferait sortir).
      this.modelGrown();
      if (!this.cameraMoved && !this.walk.active) this.fit(model.box);
      return;
    }
    this.walk.exit();
    this.sectionHandles.select(null);
    if (this.model) this.scene.remove(this.model.group);
    this.model = model;
    this.cut.setModel(model);
    if (model) {
      this.scene.add(model.group);
      const box = this.boundsOf(model);
      box.getBoundingSphere(this.sphere);
      this.sections.setBounds(box);
      this.sectionsChanged();
      // Un modèle lu par morceaux peut commencer sans géométrie : la caméra sera cadrée au premier morceau qui en a.
      this.pendingFit = model.box.isEmpty();
      this.fit(model.box, DEFAULT_DIRECTION);
    }
    this.invalidate();
  }

  /**
   * Le modèle affiché vient de grandir d'un morceau (lecture Revit) : la sphère englobante, les plans proche et
   * lointain et les limites des coupes suivent sa nouvelle boîte, sans toucher aux plans de coupe réglés. La caméra
   * ne bouge pas, sauf si elle n'a encore jamais été cadrée sur lui.
   */
  modelGrown(): void {
    const model = this.model;
    if (!model) return;
    const box = this.boundsOf(model);
    box.getBoundingSphere(this.sphere);
    this.sections.growBounds(box);
    this.cut.modelGrown();
    this.sectionsChanged();
    if (this.pendingFit && !model.box.isEmpty()) {
      this.pendingFit = false;
      this.fit(model.box, DEFAULT_DIRECTION);
    }
    this.invalidate();
  }

  /** La boîte d'un modèle, ou celle d'une petite pièce s'il n'a pas (encore) de géométrie. */
  private boundsOf(model: Model): Box3 {
    return model.box.isEmpty() ? new Box3(new Vector3(-5, 0, -5), new Vector3(5, 3, 5)) : model.box;
  }

  get hasExternalCamera(): boolean {
    return this.externalCamera;
  }

  get projection(): Projection {
    return this.camera === this.perspective ? 'perspective' : 'orthographic';
  }

  /**
   * Vue 2D : caméra orthographique, sans rotation (déplacement et zoom seulement), qui garde le
   * cadrage de la perspective ; retour en perspective à la distance qui montre la même hauteur.
   */
  setProjection(kind: Projection, rotate = kind === 'perspective'): void {
    // Le miroir n'existe qu'en vue 2D : rendre l'orbite le retire.
    if (rotate) this.setMirrored(false);
    if (this.projection === kind || (this.externalCamera && kind === 'orthographic')) {
      if (this.projection === kind && !this.externalCamera) this.controls.enableRotate = rotate;
      return;
    }
    if (kind === 'orthographic') this.walk.exit(); // la visite ne se fait qu'en perspective
    const from = this.camera;
    const to = kind === 'perspective' ? this.perspective : this.orthographic;
    const distance = Math.max(from.position.distanceTo(this.controls.target), 1e-3);
    const halfFov = (this.perspective.fov * Math.PI) / 360;
    const dir = this.scratch.copy(from.position).sub(this.controls.target).normalize();
    if (dir.lengthSq() < 1e-12) dir.copy(DEFAULT_DIRECTION);
    if (to === this.orthographic) {
      to.up.copy(from.up);
      to.position.copy(from.position);
      this.setOrthoHalfHeight(Math.tan(halfFov) * distance);
    } else {
      const halfHeight = (this.orthographic.top - this.orthographic.bottom) / 2 / this.orthographic.zoom;
      to.up.copy(UNIT[1]);
      to.position.copy(this.controls.target).addScaledVector(dir, halfHeight / Math.tan(halfFov));
    }
    this.camera = to;
    this.controls.object = to;
    this.controls.enableRotate = rotate;
    this.sectionHandles.setCamera(to);
    this.controls.update();
    this.invalidate();
  }

  /** La caméra active, telle qu'elle est maintenant : de quoi la retrouver (`restorePose`). */
  capturePose(): { projection: Projection; pose: PoseState } {
    const camera = this.camera;
    const halfHeight = this.camera === this.orthographic ? (this.orthographic.top - this.orthographic.bottom) / 2 / this.orthographic.zoom : this.defaultHalfHeight();
    return {
      projection: this.projection,
      pose: { position: camera.position.clone(), target: this.controls.target.clone(), up: camera.up.clone(), fov: this.perspective.fov, halfHeight },
    };
  }

  /** Demi-hauteur que la perspective montre à la distance du pivot : de quoi passer en parallèle sans changer le cadrage. */
  private defaultHalfHeight(): number {
    const distance = Math.max(this.perspective.position.distanceTo(this.controls.target), 1e-3);
    return Math.tan((this.perspective.fov * Math.PI) / 360) * distance;
  }

  /** Remet une caméra capturée par `capturePose`. */
  restorePose(snapshot: { projection: Projection; pose: PoseState }, animate = true): void {
    if (this.externalCamera) return;
    this.moveTo(snapshot.projection, snapshot.pose, animate, snapshot.projection === 'perspective');
  }

  /**
   * Place la caméra d'une vue enregistrée (le repère est celui du modèle recentré). Une projection parallèle garde la
   * rotation de l'orbite : c'est une vue 3D en isométrique, pas la vue 2D. La caméra glisse vers la nouvelle pose, sauf
   * si `animate` est faux ou si l'utilisateur préfère les animations réduites. Renvoie faux si la caméra n'est pas à
   * nous (mode carte).
   */
  setCameraPose(pose: CameraPose, animate = true): boolean {
    if (this.externalCamera) return false;
    const target = new Vector3(...pose.target);
    const position = new Vector3(...pose.position);
    const direction = target.clone().sub(position).normalize();
    const up = cameraUp(new Vector3(...pose.up), direction);
    const current = this.capturePose().pose;
    const end: PoseState = { position, target, up, fov: pose.fov ?? current.fov, halfHeight: pose.halfHeight ?? current.halfHeight };
    this.moveTo(pose.projection, end, animate, true);
    return true;
  }

  private moveTo(projection: Projection, end: PoseState, animate: boolean, rotate: boolean): void {
    this.walk.exit();
    this.tween = null;
    this.cameraMoved = true;
    // Le changement de projection garde le cadrage ; la pose de départ est celle de la nouvelle caméra.
    this.setProjection(projection, rotate);
    const from = this.capturePose().pose;
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const scale = Math.max(this.sphere.radius, 1);
    if (!animate || reduced || samePose(from, end, scale)) {
      this.applyPose(end);
      return;
    }
    this.tween = { from, to: clonePose(end), start: performance.now(), duration: TRANSITION_MS };
    this.invalidateMotion();
  }

  /** Écrit une pose dans la caméra active et ses contrôles. */
  private applyPose(pose: PoseState): void {
    const camera = this.camera;
    camera.position.copy(pose.position);
    camera.up.copy(pose.up);
    this.controls.target.copy(pose.target);
    if (camera === this.perspective) {
      if (Math.abs(this.perspective.fov - pose.fov) > 1e-6) {
        this.perspective.fov = pose.fov;
        this.perspective.updateProjectionMatrix();
      }
    } else {
      this.setOrthoHalfHeight(pose.halfHeight);
    }
    camera.lookAt(pose.target);
    this.controls.update();
    this.invalidateMotion();
  }

  private stepTween(now: number): void {
    const tween = this.tween;
    if (!tween) return;
    const t = (now - tween.start) / tween.duration;
    if (t >= 1) {
      this.tween = null;
      this.applyPose(tween.to);
      return;
    }
    this.applyPose(interpolatePose(tween.from, tween.to, easeInOut(t), this.tweenPose));
  }

  /** Vue standard (face, dessus…) : la maquette entière, regardée depuis cette direction. */
  viewFrom(view: StandardView): void {
    this.setMirrored(false);
    const { direction, up } = STANDARD_VIEWS[view];
    this.camera.up.copy(up);
    const box = this.model && !this.model.box.isEmpty() ? this.model.box : new Box3(new Vector3(-5, 0, -5), new Vector3(5, 3, 5));
    this.fit(box, direction);
  }

  private setOrthoHalfHeight(halfHeight: number): void {
    const camera = this.orthographic;
    const aspect = this.width / this.height;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.left = -halfHeight * aspect * (this.mirror ? -1 : 1);
    camera.right = -camera.left;
    camera.zoom = 1;
    camera.updateProjectionMatrix();
  }

  get mirrored(): boolean {
    return this.mirror;
  }

  /**
   * Vue 2D renversée gauche-droite : la projection parallèle a sa gauche et sa droite échangées. Un plan de plafond, regardé
   * d'en dessous, se lit alors comme Revit le montre, superposable au plan d'étage. Tout suit la projection : le picking, les
   * étiquettes, le déplacement à la souris, les captures ; le sens des faces est retourné à chaque passe (`flipFaces`).
   * Retiré par toute vue qui rend l'orbite, une vue standard ou `setMirrored(false)`.
   */
  setMirrored(on: boolean): void {
    if (on === this.mirror) return;
    this.mirror = on;
    const ortho = this.orthographic;
    [ortho.left, ortho.right] = [ortho.right, ortho.left];
    ortho.updateProjectionMatrix();
    this.invalidate();
  }

  /** Cadre la caméra sur une boîte, en conservant la direction de vue sauf indication contraire. */
  /** En mode carte, le cadrage est délégué au globe ; renvoie vrai s'il l'a pris en charge. */
  onExternalFit: ((box: Box3) => boolean) | null = null;

  fit(box: Box3, direction?: Vector3): void {
    if (box.isEmpty()) return;
    this.cameraMoved = false; // un cadrage, du viewer ou demandé par l'utilisateur, repart de zéro
    this.walk.exit(); // cadrer, c'est reprendre la vue d'ensemble
    if (this.externalCamera && this.onExternalFit?.(box)) return;
    const sphere = box.getBoundingSphere(new Sphere());
    const radius = Math.max(sphere.radius, 1e-4);
    const dir = direction ? this.scratch.copy(direction) : this.scratch.copy(this.camera.position).sub(this.controls.target);
    if (dir.lengthSq() < 1e-12) dir.copy(DEFAULT_DIRECTION);
    dir.normalize();
    this.controls.target.copy(sphere.center);
    if (this.camera === this.orthographic) {
      // La sphère tient dans la plus petite dimension de la vue ; la caméra reste à distance du modèle.
      const aspect = this.width / this.height;
      this.setOrthoHalfHeight((radius * 1.05) / Math.min(1, aspect));
      this.camera.position.copy(sphere.center).addScaledVector(dir, radius * 3);
    } else {
      const halfV = (this.perspective.fov * Math.PI) / 360;
      const halfH = Math.atan(Math.tan(halfV) * this.perspective.aspect);
      const distance = (radius / Math.sin(Math.min(halfV, halfH))) * 1.05;
      this.camera.position.copy(sphere.center).addScaledVector(dir, distance);
    }
    this.controls.update();
    this.invalidate();
  }

  /** À appeler après toute modification des plans de coupe. */
  /** Prévenu après tout changement des plans de coupe (un autre moteur peut les reprendre). */
  readonly onSectionsChanged = new Set<() => void>();

  sectionsChanged(): void {
    for (const notify of this.onSectionsChanged) notify();
    this.cut.stale();
    const { enabled } = this.sections;
    for (const axis of AXES) {
      const outline = this.outlines[axis];
      outline.visible = enabled[axis];
      this.planeFills[axis].visible = enabled[axis];
      if (!enabled[axis]) continue;
      const attribute = outline.geometry.getAttribute('position') as BufferAttribute;
      this.sections.outline(axis).forEach((point, i) => {
        attribute.setXYZ(i, point.x, point.y, point.z);
      });
      attribute.needsUpdate = true;
    }
    this.updateBoxOutline();
    this.sectionHandles.sync();
    this.boxHandles.sync();
    for (const callback of this.onSectionsChange) callback();
    // Un plan qui bouge est un mouvement : seule la coupe des matériaux est dessinée, le remplissage attend l'arrêt.
    this.invalidateMotion();
  }

  /** Un geste sur une poignée (plan ou boîte) est en cours : le clic n'est pas une sélection. */
  get handlesBusy(): boolean {
    return this.sectionHandles.blocksPicking || this.boxHandles.blocksPicking;
  }

  /** Les douze arêtes de la boîte de coupe d'une vue, quand elle est active. */
  private updateBoxOutline(): void {
    const cut = this.sections.boxCut;
    const visible = this.sections.boxEnabled && cut !== null;
    this.boxOutline.visible = visible;
    if (!visible) return;
    const centre = new Vector3((cut.min[0] + cut.max[0]) / 2, (cut.min[1] + cut.max[1]) / 2, (cut.min[2] + cut.max[2]) / 2);
    const half = [(cut.max[0] - cut.min[0]) / 2, (cut.max[1] - cut.min[1]) / 2, (cut.max[2] - cut.min[2]) / 2];
    const angle = (cut.rotation * Math.PI) / 180, c = Math.cos(angle), s = Math.sin(angle);
    const corner = (sx: number, sy: number, sz: number) => {
      const x = sx * half[0], z = sz * half[2];
      // Rotation autour de Y : x → (cos, 0, −sin), z → (sin, 0, cos).
      return new Vector3(centre.x + x * c + z * s, centre.y + sy * half[1], centre.z - x * s + z * c);
    };
    const attribute = this.boxOutline.geometry.getAttribute('position') as BufferAttribute;
    let at = 0;
    const edge = (a: Vector3, b: Vector3) => { attribute.setXYZ(at++, a.x, a.y, a.z); attribute.setXYZ(at++, b.x, b.y, b.z); };
    const corners: Vector3[] = [];
    for (const sy of [-1, 1]) for (const sx of [-1, 1]) for (const sz of [-1, 1]) corners.push(corner(sx, sy, sz));
    // Indices : bit 2 = y, bit 1 = x, bit 0 = z ; une arête relie deux coins qui ne diffèrent que d'un bit.
    for (const [a, b] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) edge(corners[a], corners[b]);
    attribute.needsUpdate = true;
  }

  /** Élément et point 3D sous le pointeur, en tenant compte des éléments masqués et des coupes. */
  pick(clientX: number, clientY: number): PickHit | null {
    if (!this.model) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const ray = this.raycaster.ray;
    const model = this.model;
    const cutting = this.sections.active;
    const filled = cutting && this.sections.fill;
    const options: RaycastOptions = { clipped: cutting ? this.sections.isClipped : undefined, capBackfaces: filled, minDistance: 0 };

    // Le lancer ne renvoie l'envers d'une face que dans deux cas : matériau à double face (l'envers
    // est affiché), ou solide fermé vu à travers une section remplie. Dans le second cas, ce que
    // l'on voit est la section : on y ramène le point. Si aucune section n'explique ce contact
    // (caméra à l'intérieur du solide), rien n'est affiché à cet endroit et le rayon continue.
    for (let attempt = 0; attempt < 16; attempt++) {
      const hit = model.raycast(ray, options);
      if (!hit || !hit.backface) return hit;
      const { doubleSided, transparent } = model.chunks[hit.chunk];
      const opacity = model.state.opacityOf(hit.element);
      if (filled && !transparent && (opacity === null || opacity === 1) && model.state.scheduleOpacityOf(hit.element) === 1 && !model.state.isOpen(hit.element) && this.moveToCap(hit, ray)) return hit;
      if (doubleSided) return hit;
      options.minDistance = hit.distance;
    }
    return null;
  }

  /**
   * Un rayon qui touche l'envers d'une face d'un solide fermé y est entré par une section coupée :
   * le point visible à l'écran est sur le plan de coupe, pas sur la face intérieure. On ramène donc
   * le point touché sur ce plan, pour que les mesures prises sur une section soient exactes.
   */
  private moveToCap(hit: PickHit, ray: Ray): boolean {
    const sections = this.sections;
    const planes = sections.clipPlanes;
    const box = this.model!.elementBox(hit.element, this.scratchBox);
    const margin = Math.max(1e-6, this.sphere.radius * 1e-5);
    let best = -1;
    let bestT = 0;
    for (let axis = 0; axis < planes.length; axis++) {
      if (!sections.planeEnabled(axis)) continue;
      const plane = planes[axis];
      const toward = plane.normal.dot(ray.direction);
      if (toward <= 1e-12) continue; // le rayon doit passer du côté retiré au côté conservé
      const t = -(plane.normal.dot(ray.origin) + plane.constant) / toward;
      if (t <= 0 || t >= hit.distance || t <= bestT) continue;
      const point = this.scratch.copy(ray.direction).multiplyScalar(t).add(ray.origin);
      if (box.distanceToPoint(point) > margin) continue;
      let kept = true;
      for (let other = 0; other < planes.length; other++) {
        if (other !== axis && sections.planeEnabled(other) && planes[other].distanceToPoint(point) < 0) kept = false;
      }
      if (!kept) continue;
      best = axis;
      bestT = t;
    }
    if (best < 0) return false;
    hit.point.copy(ray.direction).multiplyScalar(bestT).add(ray.origin);
    hit.normal.copy(planes[best].normal).negate();
    hit.distance = bestT;
    hit.cap = true;
    return true;
  }

  /**
   * Rayon libre contre le modèle (sol et murs du mode visite), avec les règles du picking : éléments
   * masqués ignorés, parties retirées par un plan de coupe traversées. `maxDistance` borne la recherche.
   */
  castRay(origin: Vector3, direction: Vector3, maxDistance = Infinity): PickHit | null {
    const model = this.model;
    if (!model) return null;
    this.freeRay.set(origin, direction);
    return model.raycast(this.freeRay, { clipped: this.sections.active ? this.sections.isClipped : undefined, maxDistance });
  }

  /** Projette un point 3D en pixels dans la vue. Renvoie faux s'il est derrière la caméra. */
  toScreen(point: Vector3, out: { x: number; y: number }): boolean {
    const v = this.scratch.copy(point).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z > -this.camera.near) return false;
    v.applyMatrix4(this.camera.projectionMatrix);
    out.x = (v.x * 0.5 + 0.5) * this.width;
    out.y = (0.5 - v.y * 0.5) * this.height;
    return true;
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.width = width;
    this.height = height;
    this.resolutionScale = 1;
    this.renderer.setPixelRatio(this.basePixelRatio());
    this.renderer.setSize(width, height);
    this.perspective.aspect = width / height;
    this.perspective.updateProjectionMatrix();
    const ortho = this.orthographic;
    ortho.left = -ortho.top * (width / height) * (this.mirror ? -1 : 1);
    ortho.right = -ortho.left;
    ortho.updateProjectionMatrix();
    this.cut.setResolution(width, height);
    // Rendu immédiat : évite une image vide ou étirée pendant le redimensionnement.
    this.draw();
  }

  private basePixelRatio(): number {
    return Math.min(window.devicePixelRatio, 2);
  }

  /** Change la résolution de rendu (1 = celle de l'écran) sans changer la taille affichée. */
  private setResolutionScale(scale: number): void {
    if (scale === this.resolutionScale) return;
    this.resolutionScale = scale;
    this.renderer.setPixelRatio(this.basePixelRatio() * scale);
  }

  private readonly tick = (): void => {
    if (this.tween) this.stepTween(performance.now());
    if (this.walk.active) this.walk.update(performance.now());
    else if (!this.externalCamera) this.controls.update();
    if (!this.dirty) return;
    this.dirty = false;
    const motion = this.moving;
    this.moving = false;
    // Pendant un mouvement continu, la résolution suit ce que la machine arrive à tenir ;
    // la vue repasse en pleine résolution dès que la caméra s'arrête. Les images qui ne
    // viennent pas d'un mouvement (lecture du planning, fondus…) sont toujours nettes.
    this.setResolutionScale(this.adaptive.frame(performance.now(), motion));
    this.draw();
    window.clearTimeout(this.sharpenTimer);
    this.sharpenTimer = window.setTimeout(this.sharpen, SHARPEN_DELAY);
  };

  /**
   * La vue est immobile depuis `SHARPEN_DELAY` : pleine résolution, et la coupe (contour, remplissage) est calculée pour
   * les plans du moment (par tranches sur un gros modèle ; voir `CutDisplay`).
   */
  private readonly sharpen = (): void => {
    this.cut.idle();
    if (this.resolutionScale !== 1) {
      this.setResolutionScale(1);
      this.draw();
    }
    this.onMotionEnd();
  };

  /** Ajuste les plans proche et lointain au modèle pour garder un maximum de précision en profondeur. */
  private updateClipRange(): void {
    const camera = this.camera;
    const { center, radius } = this.sphere;

    // Si la caméra rattrape son point de pivot, le zoom se bloquerait : on repousse le pivot
    // le long de l'axe de vue, ce qui ne change pas l'image et permet d'avancer dans le modèle.
    const minDistance = radius * 0.02;
    const toTarget = this.scratch.copy(this.controls.target).sub(camera.position);
    const targetDistance = toTarget.length();
    if (targetDistance < minDistance) {
      if (targetDistance < 1e-9) camera.getWorldDirection(toTarget);
      else toTarget.divideScalar(targetDistance);
      this.controls.target.copy(camera.position).addScaledVector(toTarget, minDistance);
    }

    // Plans mesurés le long de l'axe de vue (voir clipRange) : une maquette poussée dans un coin
    // de l'écran n'est plus coupée par le plan proche.
    const pivotDistance = camera.position.distanceTo(this.controls.target);
    const { near, far } = clipRange(camera.position, camera.getWorldDirection(this.scratch), center, radius, pivotDistance);
    if (Math.abs(camera.near - near) > near * 1e-3 || Math.abs(camera.far - far) > far * 1e-3) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
  }

  /**
   * Les plans proche et lointain d'une image vue par `camera`, autour du modèle (voir `clipRange`). Une capture les calcule pour
   * sa propre caméra : ceux de la caméra de la vue ne valent que pour la dernière image que la boucle d'affichage a dessinée.
   */
  clipRangeOf(camera: Camera): { near: number; far: number } {
    const { center, radius } = this.sphere;
    return clipRange(camera.position, camera.getWorldDirection(new Vector3()), center, radius, camera.position.distanceTo(this.controls.target));
  }

  private draw(): void {
    const { renderer } = this;
    this.updateClipRange();
    renderer.info.reset();
    renderer.clear(true, true, true);
    this.renderLayers(this.camera);
    this.stats.calls = renderer.info.render.calls;
    this.stats.triangles = renderer.info.render.triangles;
    for (const callback of this.afterRender) callback();
  }

  /** Les passes d'une image (opaque, coupe, transparent, superpositions) vue par `camera`, dans la cible courante. */
  private renderLayers(camera: Camera): void {
    const { renderer, scene, sections } = this;
    // Une projection en miroir (gauche et droite échangées) retourne le sens des faces à l'écran.
    const projection = camera.projectionMatrix.elements;
    this.flipFaces = projection[0] * projection[5] < 0;
    if (!this.model || !sections.active) {
      renderer.clippingPlanes = NO_PLANES;
      renderer.render(scene, camera);
    } else {
      // 1. Géométrie opaque, coupée par les plans (les trois plans libres, et ceux de la boîte).
      const planes = sections.clipPlanes;
      renderer.clippingPlanes = planes;
      camera.layers.set(0);
      renderer.render(scene, camera);
      // 2. Le remplissage et le contour de la coupe sont dans `overlay` (voir `CutDisplay`) : un appel par plan, aucun
      //    rendu de la scène en plus.

      // 3. Géométrie transparente.
      renderer.clippingPlanes = planes;
      camera.layers.set(TRANSPARENT_LAYER);
      renderer.render(scene, camera);
      camera.layers.set(0);
      camera.layers.enable(TRANSPARENT_LAYER);
    }

    renderer.clippingPlanes = NO_PLANES;
    renderer.render(this.overlay, camera);
    this.flipFaces = false;
  }

  /**
   * Dessine une image pour une capture (voir `capture.ts`) dans `target`, sur `tile.width` × `tile.height` pixels, et la lit
   * dans `pixels` (RGBA, ligne du bas d'abord). Le tout d'un seul tenant : la boucle d'affichage ne peut rien dessiner entre
   * deux, donc rien de ce qui est changé ici (cible, couleur de fond, sélection, traits de coupe) n'est visible à l'écran.
   * Seuls le modèle et sa coupe sont dessinés : ni poignées, ni plans de coupe, ni mesures. `lineScale` épaissit les traits
   * de coupe (ils se mesurent en pixels), `cutLines` faux les retire.
   */
  renderToPixels(camera: Camera, target: WebGLRenderTarget, tile: { width: number; height: number }, style: { cutLines: boolean; lineScale: number; background?: string }, pixels: Uint8Array): void {
    const { renderer } = this;
    const previous = renderer.getRenderTarget();
    const hidden = this.overlay.children.filter((child) => child !== this.cut.group && child.visible);
    for (const child of hidden) child.visible = false;
    const restoreSelection = this.model?.state.hideSelection();
    const restoreCut = this.cut.captureStyle(style.lineScale, tile.width, tile.height, style.cutLines);
    try {
      // La fenêtre de la cible se règle avant de la poser : c'est à la pose que le moteur la reprend.
      target.viewport.set(0, 0, tile.width, tile.height);
      renderer.setRenderTarget(target);
      // Le fond en linéaire (la cible est sRGB) : la couleur de fond se règle une fois la cible posée.
      renderer.setClearColor(style.background ?? this.background, 1);
      renderer.clear(true, true, true);
      this.renderLayers(camera);
      renderer.readRenderTargetPixels(target, 0, 0, tile.width, tile.height, pixels);
    } finally {
      renderer.setRenderTarget(previous);
      renderer.setClearColor(this.background, this.externalCamera ? 0 : 1);
      restoreCut();
      restoreSelection?.();
      for (const child of hidden) child.visible = true;
      this.invalidate();
    }
  }

  /** Vrai pendant le glissement de la caméra vers une vue enregistrée. */
  get animating(): boolean {
    return this.tween !== null;
  }
}
