// La page « Suivi de chantier » (chantier.html) : faite pour un téléphone d'abord, utilisable sur un ordinateur. Deux étages : la
// page (projets, puis observations, plans, membres et réglages d'un projet) et la fiche, un panneau qui glisse par-dessus ou à
// côté (une observation, ou celle qu'on note). Tout se lit et s'écrit dans le magasin de l'appareil (store.ts) ; la ligne d'état
// dit ce qui n'est pas encore envoyé. Navigation par l'adresse (#/p/<projet>/o/<observation>…) : le « retour » du téléphone marche.

import { pageHeader, type PageHeader } from '../ui/header.ts';
import { hasPlatform } from '../platform/api.ts';
import { icon, iconButton, labelButton, type IconName } from '../ui/icons.ts';
import { avatar, badge, confirm, dialog, emptyState, field, menu, notice, segmented, select, tabs, type EmptyStateOptions, type Field, type FieldOptions, type MenuEntry, type Tone } from '../ui/kit.ts';
import { writeBcf } from '../data/bcf.ts';
import {
  addComment, allowedStatuses, changeStatus, extensionsOf, filterObservations, isOverdue, newObservation, nextNumber, seenOn, statusColor, toBcfTopic, touched,
  type Observation, type ObservationBook, type ObservationLists,
} from '../data/observations.ts';
import { sortedStoreys } from '../data/storeys.ts';
import { integer, oneDecimal, plural } from '../data/text.ts';
import { button, download, h } from '../ui/dom.ts';
import { createGuide, type Guide } from '../ui/guide.ts';
import { reducePhoto } from '../ui/photo.ts';
import { chantierChapters } from './chantierTour.ts';
import { examplePage } from './exampleProject.ts';
import { planImage } from './planImage.ts';
import { initials, listsOf, ROLE_LABELS, type MembershipRow, type PhotoRow, type PlanRow, type ProjectRow, type Role, type TopicRow } from './rows.ts';
import type { ChantierStore } from './store.ts';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const localDay = () => new Date().toLocaleDateString('sv-SE');
const FIELD_LABELS: Readonly<Record<string, string>> = {
  status: 'état', title: 'titre', description: 'description', type: 'type', labels: 'lot', stage: 'phase', assigned_to: 'attribution', due_date: 'échéance',
  priority: 'priorité', extra: 'emplacement', deleted_at: 'suppression', modified_author: '', creation_author: 'auteur',
};
const LIST_LABELS: Readonly<Record<Exclude<keyof ObservationLists, 'transitions'>, string>> = {
  kinds: 'Types', statuses: 'États', done: 'États terminés', trades: 'Lots', priorities: 'Priorités', phases: 'Phases', companies: 'Entreprises',
};
const ROLE_HELP: Readonly<Record<Role, string>> = {
  admin: 'Tout voir et tout modifier, inviter, régler le projet.',
  editor: 'Voir et modifier toutes les observations et tous les plans.',
  guest: 'Voir les observations attribuées à cette personne ou à son entreprise : changer leur état, commenter, ajouter des photos.',
};
const SIGN_IN = hasPlatform() ? 'compte.html?retour=chantier.html#connexion' : '#/compte';
// Les deux seuils de chantier.css : la fiche passe par-dessus la page, puis la remplace.
const OVER = window.matchMedia('(max-width: 1080px)');
const TOUCH = window.matchMedia('(pointer: coarse)');

const link = (text: string, href: string, className?: string) => h('a', { text, class: className, attrs: { href } });
const linkButton = (glyph: IconName, text: string, href: string, className = 'button-link') => h('a', { class: className, attrs: { href } }, icon(glyph), text);
const present = (values: readonly (string | undefined | null | false)[]): string[] => values.filter((value): value is string => Boolean(value));
const unique = (values: readonly (string | undefined | null)[]): string[] => [...new Set(present(values))];
/** « 8 janvier », avec l'année si ce n'est pas celle-ci. */
const dayText = (iso: string): string => {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', ...(iso.startsWith(localDay().slice(0, 4)) ? {} : { year: 'numeric' }), timeZone: 'UTC' });
};
const momentText = (iso: string): string => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', ...(iso.startsWith(localDay().slice(0, 4)) ? {} : { year: 'numeric' }) });
const nameOf = (topic: Pick<Observation, 'title'>): string => topic.title || 'Sans titre';
/** Le chiffre d'un repère : blanc, ou sombre sur une couleur trop claire pour le blanc (orange, vert). */
const inkOn = (color: string): string => {
  const [r, g, b] = [1, 3, 5].map((at) => (parseInt(color.slice(at, at + 2), 16) / 255) ** 2.2);
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 4.5 ? '#1a1c18' : '#fff';
};
const numberOf = (topic: Pick<Observation, 'number'>): string => (topic.number > 0 ? `N° ${topic.number}` : 'Sans numéro');
const placeOf = (topic: Observation): string => present([topic.location.level, topic.location.room, topic.location.zone]).join(', ');
/** L'état : sa pastille a la couleur des repères sur les plans, dans la maquette et dans le rapport. */
const stateBadge = (status: string, lists: ObservationLists) => {
  const element = badge({ label: status });
  element.classList.add('ch-state');
  element.style.setProperty('--c', statusColor(status, lists));
  return element;
};
const choice = (values: readonly string[], value: string, empty: string | undefined, onChange?: (value: string) => void) => select({ options: unique([...values, value]), value, empty, onChange });
const fileInput = (accept: string, onFiles: (files: File[]) => void, attrs: Record<string, string> = {}) => {
  const input = h('input', { attrs: { type: 'file', accept, hidden: '', ...attrs } });
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length > 0) onFiles(files);
  });
  return input;
};

/** Une ligne de texte demandée dans un dialogue ; `null` si on renonce. `save` peut refuser : l'erreur se lit dans le dialogue. */
function askText(options: { title: string; action: string; missing: string; save?(value: string): Promise<unknown> } & Pick<FieldOptions, 'label' | 'value' | 'hint' | 'attrs' | 'placeholder'>): Promise<string | null> {
  return new Promise((resolve) => {
    let answer: string | null = null;
    const line = field({ label: options.label, value: options.value ?? '', hint: options.hint, placeholder: options.placeholder, attrs: { maxlength: '200', ...options.attrs } });
    dialog({
      title: options.title, size: 's', body: [line],
      actions: [{ label: 'Annuler' }, {
        label: options.action, primary: true,
        run: async () => {
          const value = line.control.value.trim();
          if (!value && options.missing) {
            line.setError(options.missing);
            line.control.focus();
            return false;
          }
          await options.save?.(value);
          answer = value;
          return true;
        },
      }],
      onClose: () => resolve(answer),
    });
    line.control.select();
  });
}

type View = 'all' | 'todo' | 'late';
interface Filters { view: View; status: string; who: string; level: string; trade: string; phase: string; text: string }
const noFilters = (): Filters => ({ view: 'all', status: '', who: '', level: '', trade: '', phase: '', text: '' });

type Nodes = (Node | null)[];
/** Le projet d'une adresse de la page, ou vide. */
const projectOf = (hash: string): string => /^#\/p\/([^/]+)/.exec(hash)?.[1] ?? '';

/** Un écran de la page : son retour, son nom (celui de l'onglet du navigateur) et son contenu. */
interface Screen { back?: { label: string; href: string }; title: string; nodes: Nodes }
/** Le contenu de la fiche ; `foot` reste au bas du panneau. */
interface Sheet { title: string; note?: string; actions?: readonly HTMLElement[]; body: Nodes; foot?: HTMLElement | null }
/** L'observation qu'on est en train de noter : gardée tant qu'elle n'est pas créée, même si on ferme sa fiche. */
interface Draft { projectId: string; topic: Partial<Observation> & { documents: Observation['documents'] } }
const started = (topic: Draft['topic']): boolean => Boolean(topic.title || topic.description || topic.documents.length > 0);

export interface PageOptions {
  /** Démonstration (serveur en mémoire) : une entrée du menu simule la coupure du réseau. */
  demo?: { setOffline(offline: boolean): void; offline: boolean };
  /** Le projet d'exemple de la visite (magasin en mémoire) ; `server` : les vrais projets, eux, sont reliés à un serveur. */
  example?: { server: boolean };
}

export class ChantierPage {
  private readonly store: ChantierStore;
  private readonly options: PageOptions;
  private readonly main = h('main', { class: 'ch-main' });
  private readonly back = h('a', { class: 'ch-back' });
  /** Le rapport et le menu du projet affiché, pour la visite guidée. */
  private pdf: HTMLElement | null = null;
  private plus: HTMLElement | null = null;
  private readonly status = h('div', { class: 'ch-status', attrs: { role: 'status' } });
  private readonly alerts = h('div', { class: 'ch-alerts' });
  private readonly body: HTMLElement;
  private readonly sheet = h('aside', { class: 'ch-sheet', attrs: { hidden: '' } });
  private readonly scrim = h('div', { class: 'ch-scrim', attrs: { hidden: '' } });
  /** Avec un serveur, le compte est celui de toute l'application : sa case est posée par platform/header.ts. */
  readonly header: PageHeader;
  private readonly account = h('a', { class: 'avatar', attrs: { href: '#/compte' } });
  private readonly toastEl = h('div', { class: 'toast ch-toast', attrs: { role: 'status', hidden: '' } });
  private urls: string[] = [];
  private filters = noFilters();
  private filtersOpen = false;
  private filtersProject = '';
  private zoom = 1;
  private token = 0;
  private soon: ReturnType<typeof setTimeout> | undefined;
  /** La page montrée (l'adresse sans la fiche) ; la fiche fermée, on y revient. */
  private page = '#/';
  /** La fiche montrée, ou vide. */
  private opened = '';
  /** La page juste avant la fiche dans l'historique du navigateur : la fermer est un « retour ». */
  private overPage = false;
  private draft: Draft | null = null;
  /** Les commentaires commencés, par observation : un envoi qui redessine la fiche ne les efface pas. */
  private readonly comments = new Map<string, string>();
  /** Les volets de la fiche laissés ouverts. */
  private readonly unfolded = new Set<string>();
  private connected = false;
  /** Un doigt ou un bouton est appuyé : remplacer la page maintenant perdrait le geste. */
  private pressed = false;
  private books = new Map<string, Promise<ObservationBook>>();
  private readonly guide: Guide;
  /** Ce que la visite montre : un projet, une de ses observations, un de ses plans. */
  private tour = { project: '', observation: '', plan: null as string | null, role: 'admin' as Role };

  constructor(root: HTMLElement, store: ChantierStore, options: PageOptions = {}) {
    this.store = store;
    this.options = options;
    root.className = 'ch-app';
    const { demo, example } = options;
    // Le compte n'est pas celui de l'exemple : sa page est celle des vrais projets.
    if (example) this.account.href = 'chantier.html#/compte';
    this.header = pageHeader({
      current: 'chantier', home: '#/', account: hasPlatform() ? null : this.account,
      guide: () => () => this.guide.open(),
      more: [
        ...(hasPlatform() ? [{ label: 'Données de cet appareil', href: '#/compte' }] : []),
        ...(demo ? [{ label: 'Simuler hors ligne (démonstration)', get checked() { return demo.offline; }, stay: true, run: () => { demo.setOffline(!demo.offline); void store.sync(); } }] : []),
      ],
    });
    this.body = h('div', { class: 'ch-body' }, h('div', { class: 'ch-page' }, h('div', { class: 'ch-line' }, this.back, this.status), this.alerts, this.main));
    root.append(this.header, this.body, this.scrim, this.sheet, this.toastEl);
    this.guide = createGuide({
      id: 'chantier', host: root, prepare: (again) => this.prepareTour(again), keeps: () => this.draft !== null && started(this.draft.topic),
      chapters: () => chantierChapters({
        ...this.tour, main: this.main, sheet: this.sheet, status: this.status, server: example?.server ?? store.backend !== null,
        go: async (hash) => {
          if ((location.hash || '#/') === hash) return;
          if (!this.opened) this.overPage = false;
          history.replaceState(null, '', hash);
          await this.render();
        },
        report: () => this.pdf, more: () => this.plus,
      }),
    });

    window.addEventListener('hashchange', () => {
      const over = !this.opened;
      void this.render().then(() => { this.overPage = over && this.opened !== ''; });
    });
    // Une autre observation, la fiche déjà ouverte : elle la remplace, sans allonger le chemin du retour.
    root.addEventListener('click', (event) => {
      const target = (event.target as Element).closest<HTMLAnchorElement>('a[href*="/o/"]');
      if (!target || !this.opened || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      this.go(target.getAttribute('href')!, true);
    });
    this.scrim.addEventListener('click', () => this.close());
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && this.opened && !document.querySelector('dialog[open]')) this.close();
    });
    OVER.addEventListener('change', () => this.settle());
    window.addEventListener('pointerdown', () => { this.pressed = true; }, true);
    // Le clic suit le relâchement : on attend qu'il soit passé.
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => setTimeout(() => { this.pressed = false; }, 50), true);

    store.onChange(() => {
      void this.renderStatus();
      this.renderSoon();
    });
    // Envoyer et recevoir : à l'ouverture, au retour du réseau, quand la page revient au premier plan, et chaque minute.
    window.addEventListener('online', () => void store.sync());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void store.sync(); });
    setInterval(() => { if (document.visibilityState === 'visible') void store.sync(); }, 60_000);
    void this.render().then(() => this.guide.resume());
    void store.sync();
  }

  // ------------------------------------------------------------------ outils

  toast(text: string, error = false): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.toggle('error', error);
    this.toastEl.hidden = false;
    clearTimeout(Number(this.toastEl.dataset.timer));
    this.toastEl.dataset.timer = String(setTimeout(() => { this.toastEl.hidden = true; }, error ? 8000 : 4000));
  }

  private url(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    this.urls.push(url);
    return url;
  }

  /** Les observations du projet, lues une fois par affichage (la page et la fiche les partagent). */
  private book(projectId: string): Promise<ObservationBook> {
    const known = this.books.get(projectId) ?? this.store.book(projectId);
    this.books.set(projectId, known);
    return known;
  }

  /** Redessine après une synchronisation ; pendant une saisie, un menu ou un dialogue, on attend qu'il soit fini. */
  private renderSoon(delay = 300): void {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => {
      const active = document.activeElement;
      const typing = active && (this.main.contains(active) || this.sheet.contains(active)) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
      if (typing || this.pressed || document.querySelector('dialog[open], .menu-list:not([hidden])')) return this.renderSoon(1000);
      void this.render(true);
    }, delay);
  }

  /** Le nom qui signe observations et commentaires : celui du profil, demandé une fois s'il manque. */
  private async author(): Promise<string> {
    const profile = await this.store.profile();
    return profile.name || (await askText({
      title: 'Votre nom', label: 'Nom affiché', hint: 'Il signe vos observations et vos commentaires.', action: 'Enregistrer mon nom', missing: 'Écrivez votre nom.',
      attrs: { autocomplete: 'name', maxlength: '120' }, save: (name) => this.store.saveProfile(name, profile.company),
    })) || '';
  }

  private async run(task: () => Promise<unknown>, done?: string): Promise<void> {
    try {
      await task();
      if (done) this.toast(done);
    } catch (error) {
      this.toast(errorText(error), true);
    }
  }

  // ------------------------------------------------------------------ état de l'envoi

  /** Une ligne discrète tant que tout va bien ; un message avec son bouton dès qu'il faut agir. */
  private async renderStatus(): Promise<void> {
    const { store } = this;
    const { waiting, refused } = await store.pending();
    const state = store.state;
    const changes = plural(waiting, 'modification');
    const line = (label: string, tone: Tone, title?: string) => badge({ label, tone, title });
    const retry = () => button('Réessayer', () => void store.sync(), { class: 'small' });
    let sign: HTMLElement;
    const problems: HTMLElement[] = [];
    if (!store.backend) sign = line('Sur cet appareil', 'neutral', 'Ce site n’est relié à aucun serveur : vos données restent sur cet appareil');
    else if (store.held) {
      sign = line('Envoi arrêté', 'warning');
      problems.push(notice({ tone: 'warning', text: store.held, actions: [h('a', { class: 'button-link small', text: 'Gérer cet appareil', attrs: { href: '#/compte' } })] }));
    } else if (!store.account) sign = line('Sur cet appareil', 'neutral', 'Vos données restent sur cet appareil tant que vous n’êtes pas connecté');
    else if (state.phase === 'syncing') sign = line('Synchronisation…', 'info');
    else if (state.phase === 'offline') sign = line(waiting > 0 ? `Hors ligne, ${changes} gardée${waiting > 1 ? 's' : ''} ici` : 'Hors ligne', 'warning', 'Tout est gardé sur cet appareil et partira au retour du réseau');
    else if (state.phase === 'auth') {
      sign = line('Déconnecté', 'warning');
      problems.push(notice({ tone: 'warning', text: `${state.message ?? 'Votre session a expiré.'} Vos données restent sur cet appareil.`, actions: [h('a', { class: 'button-link small', text: 'Se connecter', attrs: { href: SIGN_IN } })] }));
    } else if (state.phase === 'error') {
      sign = line('Synchronisation interrompue', 'danger');
      problems.push(notice({ tone: 'danger', title: 'La synchronisation s’est arrêtée', text: state.message, actions: [retry()] }));
    } else if (waiting > 0) sign = line(`${changes} à envoyer`, 'info');
    else sign = state.at ? line(`Synchronisé à ${new Date(state.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`, 'success') : line('Connecté', 'success');
    if (refused.length > 0) {
      problems.push(notice({ tone: 'danger', title: `${plural(refused.length, 'modification refusée', 'modifications refusées')} par le serveur`, text: refused[0].error, actions: [button('Réessayer', () => void store.retry(), { class: 'small' })] }));
    }
    if (this.options.example) problems.push(notice({ tone: 'info', title: 'Projet d’exemple', text: 'Rien n’est gardé ni envoyé : essayez ce que vous voulez.', actions: [h('a', { class: 'button-link small', text: 'Quitter l’exemple', attrs: { href: 'chantier.html' } })] }));
    else if (!store.kv.persistent) problems.push(notice({ tone: 'warning', title: 'Ce navigateur ne garde rien', text: 'En navigation privée, fermer la page efface ce qui n’est pas envoyé.' }));
    this.status.replaceChildren(sign, ...(store.backend && !store.account && !store.held && this.page !== SIGN_IN ? [link('Se connecter', SIGN_IN)] : []));
    // Le même message n'est pas relu à chaque passage de la synchronisation.
    if (problems.map((item) => item.textContent).join() !== [...this.alerts.children].map((item) => item.textContent).join()) this.alerts.replaceChildren(...problems);
    // Seulement quand cela change : redessiner l'en-tête fermerait son menu sous le doigt.
    const connected = !!store.backend && !!store.account;
    if (connected !== this.connected) this.header.setActions(connected ? [{ label: 'Synchroniser maintenant', place: 'menu', run: () => void store.sync() }] : []);
    this.connected = connected;
    const profile = await store.profile();
    this.account.replaceChildren(store.account ? initials(profile.name || store.account.email) : icon('user'));
    this.account.title = store.account ? `Compte de ${profile.name || store.account.email}` : 'Se connecter ou créer un compte';
    this.account.setAttribute('aria-label', this.account.title);
  }

  // ------------------------------------------------------------------ visite guidée

  /**
   * La visite se fait dans le projet ouvert, s'il a de quoi être montré ; sinon dans le projet d'exemple, une autre page (`false`) : elle
   * ne crée rien chez la personne.
   */
  private async prepareTour(again: string): Promise<boolean> {
    const { store } = this, project = projectOf(location.hash);
    // Venue d'un autre écran, la page n'a peut-être pas encore reçu les projets de cette personne.
    if (!project && store.backend) await Promise.race([store.sync(), new Promise((resolve) => setTimeout(resolve, 4000))]).catch(() => undefined);
    const book = project ? await store.book(project) : null;
    const topic = book?.topics.find((item) => item.drawingPin) ?? book?.topics[0];
    if (!topic) {
      const example = `${examplePage(await this.roleIn(project))}&${again}`;
      // Une observation commencée se perdrait en quittant la page.
      if (this.draft && started(this.draft.topic)) window.open(example, '_blank', 'noopener');
      else location.href = example;
      return false;
    }
    const plans = await store.plans(project);
    this.tour = { project, observation: topic.guid, plan: (plans.find((plan) => plan.id === topic.drawingPin?.plan) ?? plans[0])?.id ?? null, role: await store.role(project) };
    return true;
  }

  /** Son rôle dans ce projet ; sans projet ouvert, le plus large qu'elle a, ou celui qu'elle aura dans le sien. */
  private async roleIn(project: string): Promise<Role> {
    const { store } = this;
    const roles = await Promise.all((project ? [project] : (await store.projects()).map((item) => item.id)).map((id) => store.role(id)));
    return (['admin', 'editor', 'guest'] as const).find((role) => roles.includes(role)) ?? 'admin';
  }

  // ------------------------------------------------------------------ navigation

  private go(hash: string, replace = false): void {
    if (!replace) {
      location.hash = hash;
      return;
    }
    if (!this.opened) this.overPage = false;
    history.replaceState(null, '', hash);
    void this.render();
  }

  /** Ferme la fiche : la page est toujours là, dessous. Le champ quitté s'enregistre d'abord. */
  private close(): void {
    if (this.sheet.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (this.overPage) history.back();
    else this.go(this.page, true);
  }

  /** `quiet` : l'envoi a changé les données, personne n'a rien demandé ; un geste en cours passe d'abord. */
  private async render(quiet = false): Promise<void> {
    const token = ++this.token;
    const previous = this.urls;
    this.urls = [];
    this.books = new Map();
    const hash = location.hash || '#/';
    const [a, b, c, d] = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    const opened = a === 'p' && b && ((c === 'o' && d) || c === 'nouvelle') ? hash : '';
    // Sous la fiche : la page d'où l'on vient (la liste, ou un plan), sinon la liste.
    const kept = this.page.replace(/\/placer\/.*$/, '');
    const page = !opened ? hash : kept === `#/p/${b}` || kept.startsWith(`#/p/${b}/plans/`) ? kept : `#/p/${b}`;
    let screen: Screen, sheet: Sheet | null = null;
    // La fiche d'une nouvelle observation est un formulaire en cours : un envoi ne le redessine pas.
    const keepSheet = opened !== '' && c === 'nouvelle' && opened === this.opened;
    try {
      screen = await this.screen(page);
      if (opened && !keepSheet) {
        const project = await this.store.project(b);
        if (project) sheet = c === 'nouvelle' ? await this.newSheet(project) : await this.observationSheet(project, d);
      }
    } catch (error) {
      screen = { title: 'Chantier', nodes: [notice({ tone: 'danger', title: 'Affichage impossible', text: errorText(error) })] };
    }
    const late = token !== this.token;
    // Les images encore affichées gardent leur adresse jusqu'au prochain affichage.
    if (late || keepSheet || (quiet && this.pressed)) this.urls.push(...previous.splice(0));
    if (late) return;
    if (quiet && this.pressed) return this.renderSoon();

    const focus = this.focusKey();
    const moved = page !== this.page;
    const before = this.opened;
    this.page = page;
    this.main.replaceChildren(...screen.nodes.filter((node): node is Node => node !== null));
    this.back.hidden = !screen.back;
    if (screen.back) {
      this.back.replaceChildren(icon('back'), screen.back.label);
      this.back.href = screen.back.href;
    }
    document.title = `${screen.title} · Chantier`;
    if (sheet) {
      const scrolled = before === opened ? this.sheet.querySelector('.ch-sheet-body')?.scrollTop ?? 0 : 0;
      this.fillSheet(sheet);
      this.sheet.querySelector('.ch-sheet-body')!.scrollTop = scrolled;
    }
    this.opened = sheet || keepSheet ? opened : '';
    // Une fiche refermée sans rien y écrire : la prochaine est vierge.
    if (!this.opened && this.draft && !started(this.draft.topic)) this.draft = null;
    this.settle();
    for (const item of this.main.querySelectorAll('a[href*="/o/"]')) {
      if (item.getAttribute('href') === this.opened) item.setAttribute('aria-current', 'true');
    }
    for (const url of previous) URL.revokeObjectURL(url);
    if (moved) window.scrollTo(0, 0);
    if (this.opened && this.opened !== before) this.sheet.querySelector<HTMLElement>(c === 'nouvelle' && !TOUCH.matches ? '.field input' : '.ch-sheet-title')?.focus();
    // La fiche fermée, le clavier revient sur la ligne d'où elle s'est ouverte.
    else if (!moved) this.refocus(before && !this.opened ? before : focus);
    void this.renderStatus();
    if (this.opened || !/^#\/(p\/[^/]+)?$/.test(this.page)) return this.guide.offer(false);
    const role = await this.roleIn(projectOf(this.page));
    // Son nombre de chapitres dépend du rôle ; une visite déjà partie garde le sien.
    if (!this.tour.project) this.tour.role = role;
    if (token === this.token) this.guide.offer();
  }

  /** La fiche montrée ou non ; par-dessus la page, le reste ne répond plus. */
  private settle(): void {
    const open = this.opened !== '';
    if (!open && this.sheet.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    this.sheet.hidden = this.scrim.hidden = !open;
    this.body.classList.toggle('noting', this.opened.endsWith('/nouvelle'));
    this.body.inert = this.header.inert = open && OVER.matches;
  }

  /** Ce qui a le clavier, retrouvé après un affichage : une adresse, le nom d'un champ ou d'un bouton. */
  private focusKey(element: Element | null = document.activeElement): string {
    if (!element || !(this.main.contains(element) || this.sheet.contains(element))) return '';
    return element.getAttribute('href') ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? element.getAttribute('aria-label') ?? element.textContent ?? '';
  }
  private refocus(key: string): void {
    if (!key || (document.activeElement !== document.body && document.activeElement !== null)) return;
    for (const root of [this.main, this.sheet]) {
      const found = [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary')].find((item) => this.focusKey(item) === key);
      if (found) return found.focus({ preventScroll: true });
    }
  }

  private async screen(hash: string): Promise<Screen> {
    const [a, b, c, d, e, f] = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    if (a === 'compte') return this.accountScreen(b === 'inscription' ? 'up' : 'in');
    if (a === 'mentions') return this.legalScreen();
    if (a !== 'p' || !b) return this.projectsScreen();
    const project = await this.store.project(b);
    const back = { label: 'Projets', href: '#/' };
    if (!project) {
      return { back, title: 'Projet', nodes: [this.store.state.phase === 'syncing' ? h('p', { class: 'ch-wait', text: 'Recherche du projet…' })
        : emptyState({ icon: 'search', title: 'Projet introuvable', text: 'Il n’est pas sur cet appareil : il a été supprimé, ou il faut se connecter pour le recevoir.' })] };
    }
    if (c === 'plans' && d) return this.planScreen(project, d, e === 'placer' ? f : undefined);
    if (c === 'reglages') return this.settingsScreen(project);
    const nodes = c === 'plans' ? await this.plansScreen(project) : c === 'membres' ? await this.membersScreen(project) : await this.listScreen(project);
    return { back, title: project.name, nodes };
  }

  /** Le haut d'un écran : son titre, ses actions, et la principale (au pouce sur un téléphone : chantier.css la met en bas). */
  private top(title: string, actions: readonly (HTMLElement | null)[], primary: HTMLElement | null): HTMLElement {
    return h('div', { class: 'ch-top' }, h('h1', { text: title }), ...actions, primary ? h('div', { class: 'ch-primary' }, primary) : null);
  }

  /** Rien encore : ce qui viendra ici, et l'action principale à côté de la phrase qui l'explique. */
  private empty(state: Omit<EmptyStateOptions, 'actions'>, primary?: HTMLElement | null): HTMLElement {
    return h('div', { class: 'ch-empty' }, emptyState({ ...state, actions: primary ? [h('div', { class: 'ch-primary' }, primary)] : [] }));
  }

  /** Le haut commun aux trois onglets d'un projet. */
  private async projectTop(project: ProjectRow, active: 'list' | 'plans' | 'members', primary: HTMLElement | null, report?: () => void): Promise<Nodes> {
    const base = `#/p/${project.id}`;
    const [topics, plans, role] = await Promise.all([this.store.rows<TopicRow>('topics', project.id), this.store.plans(project.id), this.store.role(project.id)]);
    const count = topics.filter((topic) => !topic.deleted_at).length;
    const picker = fileInput('.bcf,.bcfzip,.json', ([file]) => void this.run(async () => {
      const result = await this.store.importFile(project.id, file);
      this.toast([`${plural(result.added, 'observation ajoutée', 'observations ajoutées')}, ${plural(result.updated, 'mise à jour', 'mises à jour')}.`, ...result.notes].join(' '));
      this.go(base);
      await this.render();
    }));
    const pdf = report ? labelButton('print', 'Rapport PDF', report, { class: 'ch-wide-only', title: 'Un PDF des observations affichées, avec leurs photos' }) : null;
    const entries = (): MenuEntry[] => [
      // La place manque pour le bouton (chantier.css) : le rapport passe dans le menu.
      ...(report && !pdf?.offsetParent ? [{ label: 'Créer un rapport PDF', run: report }] : []),
      ...(count > 0 ? [{ label: 'Exporter en .bcf', summary: 'Toutes les observations, pour un autre logiciel BIM', run: () => void this.exportBcf(project) }] : []),
      ...(role !== 'guest' ? [{ label: 'Importer des observations…', summary: 'Un .bcf, ou le fichier enregistré depuis la maquette', run: () => picker.click() }] : []),
      ...(role === 'admin' ? [{ label: 'Régler le projet', summary: 'Son nom, ses listes de choix, sa suppression', href: `${base}/reglages` }] : []),
    ];
    this.pdf = pdf;
    this.plus = entries().length > 0 ? menu({ label: 'Plus', title: 'Exporter, importer, régler le projet', items: entries }) : null;
    return [
      this.top(project.name, [
        pdf, this.plus, picker,
      ], primary),
      project._lost ? notice({ tone: 'warning', title: 'Vous n’avez plus accès à ce projet', text: 'Vous en avez été retiré, ou il a été supprimé. Ce qui est sur cet appareil reste lisible.' }) : null,
      tabs({
        label: 'Le projet', current: active,
        tabs: [{ id: 'list', label: 'Observations', count, href: base }, { id: 'plans', label: 'Plans', count: plans.length, href: `${base}/plans` }, { id: 'members', label: 'Membres', href: `${base}/membres` }],
      }),
    ];
  }

  // ------------------------------------------------------------------ projets

  private async projectsScreen(): Promise<Screen> {
    const { store } = this;
    const [projects, topics] = await Promise.all([store.projects(), store.rows<TopicRow>('topics')]);
    const create = labelButton('plus', 'Créer un projet…', () => void askText({
      title: 'Nouveau projet', label: 'Nom du projet', placeholder: 'Résidence Les Tilleuls', action: 'Créer le projet', missing: 'Donnez un nom au projet.',
      save: async (name) => this.go(`#/p/${(await store.createProject(name)).id}`),
    }), { class: 'primary' });
    const today = localDay();
    const rows = projects.map((project) => {
      const { done } = listsOf(project);
      const mine = topics.filter((topic) => topic.project_id === project.id && !topic.deleted_at);
      const todo = mine.filter((topic) => !done.includes(topic.status));
      const late = todo.filter((topic) => topic.due_date && topic.due_date.slice(0, 10) < today).length;
      return h('a', { class: 'ch-item ch-project', attrs: { href: `#/p/${project.id}` } }, icon('site'),
        h('span', { class: 'ch-what' }, h('strong', { text: project.name }),
          h('small', { text: present([mine.length === 0 ? 'Aucune observation' : todo.length === 0 ? 'Tout est terminé' : `${integer.format(todo.length)} à traiter sur ${integer.format(mine.length)}`, project._lost && 'plus accessible avec votre compte', !project._lost && store.account && !project.created_at && 'pas encore envoyé']).join(', ') })),
        late > 0 ? badge({ label: `${integer.format(late)} en retard`, tone: 'danger' }) : null, icon('next'));
    });
    return {
      title: 'Projets',
      nodes: [
        this.top('Projets', [], rows.length > 0 ? create : null),
        rows.length > 0 ? h('div', { class: 'ch-list' }, ...rows)
          : this.empty({ icon: 'site', title: 'Aucun projet pour l’instant', text: 'Un projet réunit les observations, les photos et les plans d’un chantier.' }, create),
        store.backend && !store.account ? h('p', { class: 'ch-hint', text: 'Avec un compte, vous retrouvez vos projets sur vos autres appareils et vous les partagez.' }) : null,
        h('p', { class: 'ch-foot' }, link('Mentions et données personnelles', '#/mentions')),
      ],
    };
  }

  // ------------------------------------------------------------------ liste des observations

  private filtered(book: ObservationBook, members: readonly MembershipRow[]): Observation[] {
    const f = this.filters, { lists } = book;
    // Une observation est attribuée à une entreprise ou à une personne : son entreprise compte aussi.
    const companyOf = new Map(members.map((member) => [member.email, member.company]));
    const list = book.topics.filter((topic) => (f.view !== 'todo' || !lists.done.includes(topic.status))
      && (!f.who || topic.assignedTo === f.who || companyOf.get(topic.assignedTo?.toLowerCase() ?? '') === f.who));
    return filterObservations(list, {
      statuses: f.status ? [f.status] : undefined, level: f.level || undefined, trade: f.trade || undefined, phase: f.phase || undefined, overdue: f.view === 'late', text: f.text.trim() || undefined,
    }, lists, localDay());
  }

  private async listScreen(project: ProjectRow): Promise<Nodes> {
    const { store } = this;
    void store.openProject(project.id);
    if (this.filtersProject !== project.id) {
      this.filters = noFilters();
      this.filtersOpen = false;
      this.filtersProject = project.id;
    }
    const [book, role, members, queue] = await Promise.all([this.book(project.id), store.role(project.id), store.members(project.id), store.queue()]);
    const unsent = new Set(store.account ? queue.filter((entry) => entry.table === 'topics' || entry.table === 'comments' || entry.table === 'photos').map((entry) => String(entry.fields.topic_id ?? entry.id)) : []);
    const { lists, topics } = book;
    const team = role !== 'guest';
    const today = localDay();
    const create = team ? linkButton('plus', 'Nouvelle observation', `#/p/${project.id}/nouvelle`, 'button-link primary') : null;
    const report = topics.length > 0 ? () => void this.report(project, this.filtered(book, members)) : undefined;
    const top = await this.projectTop(project, 'list', topics.length > 0 ? create : null, report);
    if (topics.length === 0) {
      return [...top, this.empty(team
        ? { icon: 'pin', title: 'Aucune observation pour l’instant', text: 'Notez ce qui est à reprendre, avec une photo : chaque observation garde son état, son responsable et son échéance.' }
        : { icon: 'pin', title: 'Rien ne vous est attribué', text: 'Les observations attribuées à votre adresse ou à votre entreprise arriveront ici.' }, create)];
    }

    const row = (topic: Observation) => {
      const late = isOverdue(topic, lists, today);
      return h('a', { class: 'ch-item', attrs: { href: `#/p/${project.id}/o/${topic.guid}`, ...(`#/p/${project.id}/o/${topic.guid}` === this.opened ? { 'aria-current': 'true' } : {}) } },
        h('span', { class: 'ch-what' }, h('strong', { text: nameOf(topic) }), h('small', { text: present([numberOf(topic), placeOf(topic), unsent.has(topic.guid) && 'à envoyer']).join(', ') })),
        stateBadge(topic.status, lists),
        h('span', { class: `ch-who${topic.assignedTo ? '' : ' none'}`, text: topic.assignedTo ?? 'Non attribuée' }),
        h('span', { class: `ch-when${topic.dueDate ? '' : ' none'}` }, topic.dueDate ? dayText(topic.dueDate) : 'Sans échéance', late ? badge({ label: 'En retard', tone: 'danger' }) : null));
    };
    const f = this.filters;
    const results = h('div', { class: 'ch-results' });
    const more = h('button', { class: 'menu-trigger', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'ch-filters' } }, h('span'), icon('chevron'));
    const reset = () => {
      this.filters = noFilters();
      void this.render();
    };
    const update = () => {
      const list = this.filtered(book, members);
      const set = [f.status, f.who, f.level, f.trade, f.phase].filter(Boolean).length;
      more.firstElementChild!.textContent = set > 0 ? `Filtrer (${set})` : 'Filtrer';
      const narrowed = set > 0 || f.text.trim() !== '';
      results.replaceChildren(...(narrowed ? [h('div', { class: 'ch-count' }, h('span', { text: `${plural(list.length, 'observation')} sur ${integer.format(topics.length)}` }), button('Effacer les filtres', reset, { class: 'quiet small' }))] : []),
        list.length > 0 ? h('div', { class: 'ch-list ch-observations' }, h('div', { class: 'ch-columns', attrs: { 'aria-hidden': 'true' } }, ...['Observation', 'État', 'Attribuée à', 'Échéance'].map((text) => h('span', { text }))), ...list.map(row))
          : this.empty(narrowed ? { icon: 'search', title: 'Aucune observation ne correspond', text: 'Essayez un autre mot ou effacez les filtres.' }
            : f.view === 'late' ? { icon: 'done', title: 'Aucun retard' } : { icon: 'done', title: 'Tout est terminé' }));
    };

    const counts: Record<View, number> = { all: topics.length, todo: topics.filter((topic) => !lists.done.includes(topic.status)).length, late: topics.filter((topic) => isOverdue(topic, lists, today)).length };
    const views = segmented<View>({ label: 'Montrer', value: f.view, options: [{ value: 'all', label: 'Toutes' }, { value: 'todo', label: 'À traiter' }, { value: 'late', label: 'En retard' }], onChange: (view) => { f.view = view; update(); } });
    [...views.children].forEach((item, i) => item.append(h('span', { class: 'tab-count', text: integer.format(Object.values(counts)[i]) })));
    const search = h('input', { attrs: { type: 'search', 'aria-label': 'Chercher une observation', placeholder: 'Chercher' } });
    search.value = f.text;
    search.addEventListener('input', () => { f.text = search.value; update(); });
    // Une liste sans valeur dans ce projet n'aide personne : elle n'est pas proposée.
    const pick = (label: string, values: readonly string[], key: 'status' | 'who' | 'level' | 'trade' | 'phase', empty: string) => (values.length > 0 || f[key]
      ? field({ label, control: choice(values, f[key], empty, (value) => { f[key] = value; update(); }) }) : null);
    const panel = h('div', { class: 'ch-filters', attrs: { id: 'ch-filters', role: 'group', 'aria-label': 'Filtres' } },
      pick('État', lists.statuses.filter((status) => topics.some((topic) => topic.status === status)), 'status', 'Tous'),
      pick('Attribuée à', unique([...topics.map((topic) => topic.assignedTo), ...members.map((member) => member.company)]).sort((a, b) => a.localeCompare(b, 'fr')), 'who', 'Tout le monde'),
      pick('Niveau', sortedStoreys(present(topics.map((topic) => topic.location.level))), 'level', 'Tous'),
      pick('Lot', lists.trades.filter((trade) => topics.some((topic) => topic.labels.includes(trade))), 'trade', 'Tous'),
      pick('Phase', lists.phases.filter((phase) => topics.some((topic) => topic.stage === phase)), 'phase', 'Toutes'));
    const fold = (open: boolean) => {
      this.filtersOpen = open;
      panel.hidden = !open;
      more.setAttribute('aria-expanded', String(open));
    };
    more.addEventListener('click', () => fold(panel.hidden));
    fold(this.filtersOpen);
    update();
    return [...top, h('div', { class: 'ch-tools' }, views, search, more), panel, results];
  }

  private async report(project: ProjectRow, list: readonly Observation[]): Promise<void> {
    if (list.length === 0) return this.toast('Aucune observation affichée : effacez les filtres, puis réessayez.', true);
    this.toast('Rapport en cours…');
    await this.run(async () => {
      const { observationsPdf } = await import('../ui/observationReport.ts');
      const author = (await this.store.profile()).name;
      download(await observationsPdf(list, listsOf(project), { title: project.name, author }), `${project.name} - observations.pdf`);
    }, 'Rapport PDF enregistré.');
  }

  private async exportBcf(project: ProjectRow): Promise<void> {
    await this.run(async () => {
      const book = await this.store.book(project.id);
      const missing = book.topics.reduce((sum, topic) => sum + topic.documents.filter((document) => !document.data).length, 0);
      download(await writeBcf(book.topics.map((topic) => toBcfTopic(topic)), extensionsOf(book)), `${project.name} - observations.bcf`);
      if (missing > 0) this.toast(`${plural(missing, 'photo n’est', 'photos ne sont')} pas encore sur cet appareil, donc pas dans le fichier. Synchronisez, puis exportez de nouveau.`, true);
      else this.toast('Fichier .bcf enregistré.');
    });
  }

  // ------------------------------------------------------------------ fiche : ce qui est commun

  private fillSheet({ title, note, actions = [], body, foot }: Sheet): void {
    const heading = h('h2', { class: 'ch-sheet-title', text: title, attrs: { tabindex: '-1', id: 'ch-sheet-title' } });
    this.sheet.setAttribute('aria-labelledby', heading.id);
    this.sheet.replaceChildren(
      h('header', { class: 'ch-sheet-head' }, h('div', { class: 'ch-sheet-name' }, heading, note ? h('p', { class: 'ch-hint', text: note }) : null), ...actions, iconButton('close', 'Fermer', () => this.close())),
      h('div', { class: 'ch-sheet-body' }, ...body.filter((node): node is Node => node !== null)),
      ...(foot ? [h('footer', { class: 'ch-sheet-foot' }, foot)] : []));
  }

  /** Un volet de la fiche ; ce qu'il contient se lit à côté de son nom tant qu'il est fermé. */
  private fold(name: string, value: string, ...children: Nodes): HTMLElement {
    const element = h('details', { class: 'ch-fold' }, h('summary', {}, icon('chevron'), h('span', { text: name }), value ? h('small', { text: value }) : null), h('div', { class: 'ch-fold-body' }, ...children));
    element.open = this.unfolded.has(name);
    element.addEventListener('toggle', () => { if (element.open) this.unfolded.add(name); else this.unfolded.delete(name); });
    return element;
  }

  /** Les boutons de photo : l'appareil photo n'est proposé qu'au doigt, où il existe. */
  private photoPickers(onFiles: (files: File[]) => void): { take: HTMLElement | null; choose: HTMLElement; inputs: HTMLElement[] } {
    const camera = fileInput('image/*', onFiles, { capture: 'environment' });
    const files = fileInput('image/*', onFiles, { multiple: '' });
    return {
      take: TOUCH.matches ? labelButton('camera', 'Prendre une photo', () => camera.click()) : null,
      choose: labelButton('image', TOUCH.matches ? 'Choisir des photos' : 'Ajouter des photos…', () => files.click()),
      inputs: [camera, files],
    };
  }

  /** Les photos en vignettes ; chacune s'ouvre en grand, et se retire de là : pas de croix à toucher par erreur. */
  private photoStrip(photos: readonly { name: string; src: string; remove?(): Promise<void> }[]): HTMLElement | null {
    if (photos.length === 0) return null;
    return h('div', { class: 'ch-photos' }, ...photos.map((photo, i) => {
      if (!photo.src) return h('span', { class: 'ch-photo ch-missing', text: 'Pas encore reçue' });
      const thumb = button('', () => this.showPhotos(photos.filter((item) => item.src), photos.slice(0, i).filter((item) => item.src).length), { class: 'ch-photo', title: 'Voir en grand', attrs: { 'aria-label': `Voir en grand : ${photo.name}` } });
      thumb.append(h('img', { attrs: { src: photo.src, alt: '' } }));
      return thumb;
    }));
  }

  private showPhotos(photos: readonly { name: string; src: string; remove?(): Promise<void> }[], at: number): void {
    const image = h('img'), full = h('a', { text: 'Ouvrir en taille réelle', attrs: { target: '_blank', rel: 'noopener' } });
    const show = (next: number) => {
      at = (next + photos.length) % photos.length;
      image.src = full.href = photos[at].src;
      image.alt = photos[at].name;
      const title = box?.querySelector('.dialog-title');
      if (title) title.textContent = name();
      return false;
    };
    const name = () => (photos.length > 1 ? `Photo ${at + 1} sur ${photos.length}` : photos[0].name);
    let box: HTMLDialogElement | null = null;
    box = dialog({
      title: name(), size: 'l', body: [h('div', { class: 'ch-large' }, image), full],
      actions: [
        ...(photos.some((photo) => photo.remove) ? [{ label: 'Retirer la photo…', danger: true, run: async () => {
          const { remove } = photos[at];
          if (!remove || !(await confirm({ title: 'Retirer cette photo ?', text: 'Elle disparaît de l’observation pour tous les membres.', action: 'Retirer la photo', danger: true }))) return false;
          await remove();
          return true;
        } }] : []),
        ...(photos.length > 1 ? [{ label: 'Précédente', run: () => show(at - 1) }, { label: 'Suivante', run: () => show(at + 1) }] : []),
      ],
    });
    show(at);
  }

  /** Les photos choisies, réduites une à une (une seule pleine taille en mémoire). */
  private async reduce(files: readonly File[]): Promise<Observation['documents']> {
    const documents: Observation['documents'] = [];
    for (const [i, file] of files.entries()) {
      this.toast(files.length > 1 ? `Préparation des photos, ${i + 1} sur ${files.length}…` : 'Préparation de la photo…');
      try {
        documents.push({ guid: globalThis.crypto.randomUUID(), filename: `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`, data: await reducePhoto(file) });
      } catch (error) {
        this.toast(`Photo illisible : ${errorText(error)}`, true);
      }
    }
    return documents;
  }

  /** Les choix qu'on règle rarement : type, priorité, lot, phase. */
  private sorting(lists: ObservationLists, topic: Partial<Observation>, set: (changes: Partial<Observation>) => void): HTMLElement {
    return this.fold('Classement', present([topic.type, topic.priority, topic.labels?.[0], topic.stage]).join(', '), h('div', { class: 'ch-pair' },
      field({ label: 'Type', control: choice(lists.kinds, topic.type ?? lists.kinds[0] ?? '', undefined, (value) => set({ type: value })) }),
      field({ label: 'Priorité', control: choice(lists.priorities, topic.priority ?? '', 'Aucune', (value) => set({ priority: value || undefined })) }),
      field({ label: 'Lot', control: choice(lists.trades, topic.labels?.[0] ?? '', 'Aucun', (value) => set({ labels: value ? [value] : [] })) }),
      field({ label: 'Phase', control: choice(lists.phases, topic.stage ?? '', 'Aucune', (value) => set({ stage: value || undefined })) })));
  }

  /** À qui, et pour quand. */
  private assignment(lists: ObservationLists, members: readonly MembershipRow[], topic: Partial<Observation>, set: (changes: Partial<Observation>) => void): HTMLElement {
    const names = h('datalist', { attrs: { id: 'ch-assignees' } }, ...unique([...lists.companies, ...members.map((member) => member.company), ...members.map((member) => member.email)]).map((value) => h('option', { attrs: { value } })));
    const who = field({ label: 'Attribuée à', value: topic.assignedTo ?? '', placeholder: 'Entreprise ou e-mail', attrs: { list: 'ch-assignees' } });
    who.control.addEventListener('change', () => set({ assignedTo: who.control.value.trim() || undefined }));
    const due = field({ label: 'Échéance', type: 'date', value: topic.dueDate?.slice(0, 10) ?? '' });
    due.control.addEventListener('change', () => set({ dueDate: due.control.value ? `${due.control.value}T00:00:00Z` : undefined }));
    return h('div', { class: 'ch-pair' }, who, due, names);
  }

  // ------------------------------------------------------------------ fiche : une nouvelle observation

  private async newSheet(project: ProjectRow): Promise<Sheet> {
    const [members, plans] = await Promise.all([this.store.members(project.id), this.store.plans(project.id)]);
    const lists = listsOf(project);
    if (this.draft?.projectId !== project.id) this.draft = { projectId: project.id, topic: { documents: [] } };
    const { topic } = this.draft;
    const set = (changes: Partial<Observation>) => void Object.assign(topic, changes);

    const title = field({ label: 'Ce que vous constatez', value: topic.title ?? '', placeholder: 'Garde-corps à reprendre', attrs: { maxlength: '500', enterkeyhint: 'done' } });
    title.control.addEventListener('input', () => set({ title: title.control.value }));
    const photos = h('div', { class: 'ch-block' });
    const showPhotos = () => {
      photos.replaceChildren(...[this.photoStrip(topic.documents.map((document) => ({
        name: document.filename, src: this.keptUrl(document.data!),
        remove: async () => { topic.documents = topic.documents.filter((item) => item !== document); showPhotos(); },
      }))), h('div', { class: pickers.take ? 'ch-shoot' : 'ch-buttons' }, pickers.take, pickers.choose, ...pickers.inputs)].filter((node): node is HTMLDivElement => node !== null));
    };
    const pickers = this.photoPickers((files) => void this.reduce(files).then((documents) => {
      topic.documents = [...topic.documents, ...documents];
      this.toastEl.hidden = documents.length === files.length;
      showPhotos();
      title.setError(null);
    }));
    showPhotos();
    const description = field({ label: 'Précisions', control: h('textarea', { attrs: { rows: '3' } }), value: topic.description ?? '', optional: true });
    description.control.addEventListener('input', () => set({ description: description.control.value.trim() || undefined }));

    const plan = topic.drawingPin ? plans.find((item) => item.id === topic.drawingPin!.plan) : undefined;
    const create = labelButton('plus', 'Créer l’observation', () => {
      if (!topic.title?.trim() && topic.documents.length === 0) {
        title.setError('Écrivez ce que vous constatez, ou ajoutez une photo.');
        title.control.focus();
        return;
      }
      void this.createObservation(project.id);
    }, { class: 'primary wide' });
    title.control.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) create.click(); });
    return {
      title: 'Nouvelle observation', note: plan ? `Placée sur « ${plan.name} »` : undefined,
      body: [
        started(topic) ? h('p', { class: 'ch-resume' }, 'Vous aviez commencé cette observation. ', button('Tout effacer', () => {
          this.draft = null;
          this.opened = '';
          void this.render();
        }, { class: 'quiet small' })) : null,
        title, photos,
        this.assignment(lists, members, topic, set),
        description,
        this.sorting(lists, topic, set),
      ],
      foot: create,
    };
  }

  /** L'adresse d'une photo du brouillon : gardée avec lui, pas le temps d'un affichage. */
  private readonly draftUrls = new WeakMap<Blob, string>();
  private keptUrl(blob: Blob): string {
    const url = this.draftUrls.get(blob) ?? URL.createObjectURL(blob);
    this.draftUrls.set(blob, url);
    return url;
  }

  private async createObservation(projectId: string): Promise<void> {
    const author = await this.author();
    const topic = this.draft?.topic;
    if (!author || !topic) return;
    await this.run(async () => {
      const book = await this.store.book(projectId);
      const observation = newObservation({ ...topic, title: topic.title?.trim() ?? '' }, author, new Date(), book.lists, nextNumber(book.topics));
      await this.store.saveObservation(projectId, observation);
      for (const { data } of topic.documents) if (data && this.draftUrls.has(data)) URL.revokeObjectURL(this.draftUrls.get(data)!);
      this.draft = null;
      this.toast(observation.number > 0 ? `Observation n° ${observation.number} créée.` : 'Observation créée.');
      // Retour à la liste ou au plan, pour en noter une autre ; la nouvelle est mise sous les yeux.
      this.close();
      const href = `#/p/${projectId}/o/${observation.guid}`;
      setTimeout(() => this.main.querySelector(`a[href="${href}"]`)?.scrollIntoView({ block: 'center' }), 400);
    });
  }

  // ------------------------------------------------------------------ fiche : une observation

  private async edit(projectId: string, guid: string, change: (topic: Observation, author: string, now: Date) => Observation, options: { rerender?: boolean; done?: string } = {}): Promise<void> {
    const author = await this.author();
    if (!author) return this.render();
    await this.run(async () => {
      const topic = (await this.store.book(projectId)).topics.find((item) => item.guid === guid);
      if (!topic) throw new Error('Observation introuvable.');
      await this.store.saveObservation(projectId, change(topic, author, new Date()));
    }, options.done);
    if (options.rerender) await this.render();
  }

  private async observationSheet(project: ProjectRow, guid: string): Promise<Sheet> {
    const { store } = this;
    void store.openProject(project.id);
    const [book, role, members, plans, events, queue] = await Promise.all([this.book(project.id), store.role(project.id), store.members(project.id), store.plans(project.id), store.events(guid), store.queue()]);
    const topic = book.topics.find((item) => item.guid === guid);
    if (!topic) return { title: 'Observation introuvable', body: [h('p', { class: 'ch-hint', text: 'Elle a été supprimée, ou elle n’est pas encore arrivée sur cet appareil.' })] };
    const { lists } = book;
    const team = role !== 'guest';
    const save = (changes: Partial<Observation>) => void this.edit(project.id, guid, (t, author, now) => touched(t, changes, author, now), { done: 'Modification enregistrée.' });

    const status = choice([topic.status, ...allowedStatuses(lists, topic.status)], topic.status, undefined, (value) => void this.edit(project.id, guid, (t, author, now) => changeStatus(t, value, lists, author, now), { rerender: true, done: `État : ${value}.` }));
    const state = field({ label: 'État', control: status });
    state.classList.add('ch-state-field');
    state.style.setProperty('--c', statusColor(topic.status, lists));

    const pickers = this.photoPickers((files) => void this.reduce(files).then(async (documents) => {
      if (documents.length > 0) await this.edit(project.id, guid, (t, author, now) => touched(t, { documents: [...t.documents, ...documents] }, author, now), { rerender: true, done: `${plural(documents.length, 'photo ajoutée', 'photos ajoutées')}.` });
    }));
    const photos = this.photoStrip([
      ...topic.viewpoints.flatMap((viewpoint) => (viewpoint.snapshot ? [{ name: 'Vue de la maquette', src: this.url(viewpoint.snapshot) }] : [])),
      ...topic.documents.map((document) => ({
        name: document.filename, src: document.data ? this.url(document.data) : '',
        remove: team ? () => this.edit(project.id, guid, (t, author, now) => touched(t, { documents: t.documents.filter((item) => item.guid !== document.guid) }, author, now), { rerender: true, done: 'Photo retirée.' }) : undefined,
      })),
    ]);
    pickers.take?.classList.add('primary', 'wide');

    const late = isOverdue(topic, lists, localDay());
    const who = team ? this.assignment(lists, members, topic, save) : h('dl', { class: 'ch-facts' }, ...[['Attribuée à', topic.assignedTo], ['Échéance', topic.dueDate && dayText(topic.dueDate)], ['Type', topic.type], ['Priorité', topic.priority], ['Lot', topic.labels[0]], ['Phase', topic.stage]]
      .flatMap(([name, value]) => (value ? [h('dt', { text: name }), h('dd', { text: value })] : [])));
    const description = field({ label: 'Précisions', control: h('textarea', { attrs: { rows: '3' } }), value: topic.description ?? '' });
    description.control.addEventListener('change', () => save({ description: description.control.value.trim() || undefined }));

    return {
      title: nameOf(topic),
      note: present([topic.number > 0 ? numberOf(topic) : 'Numéro donné à l’envoi', topic.creationAuthor, topic.creationDate && dayText(topic.creationDate)]).join(', '),
      actions: team ? [menu({
        label: 'Actions sur l’observation', look: 'icon',
        items: [
          { label: 'Changer le titre…', icon: 'edit', run: () => void askText({
            title: 'Changer le titre', label: 'Ce que vous constatez', value: topic.title, action: 'Enregistrer le titre', missing: 'Écrivez un titre.', attrs: { maxlength: '500' },
          }).then((value) => (value === null ? undefined : this.edit(project.id, guid, (t, author, now) => touched(t, { title: value }, author, now), { rerender: true }))) },
          { label: 'Supprimer l’observation…', icon: 'trash', danger: true, run: () => void this.deleteObservation(project.id, topic) },
        ],
      })] : [],
      body: [
        store.account && queue.some((entry) => entry.id === guid || entry.fields.topic_id === guid) ? badge({ label: 'Pas encore envoyée', tone: 'info' }) : null,
        state,
        h('section', { class: 'ch-block' }, photos, h('div', { class: 'ch-buttons' }, pickers.choose, ...pickers.inputs)),
        h('div', { class: 'ch-block' }, who, late ? badge({ label: 'En retard', tone: 'danger' }) : null),
        team ? description : topic.description ? h('p', { class: 'ch-text', text: topic.description }) : null,
        team ? this.sorting(lists, topic, (changes) => save(changes)) : null,
        await this.placeBlock(project, topic, plans, lists, team),
        this.commentsBlock(project, topic),
        this.historyBlock(events),
        team ? null : h('p', { class: 'ch-hint', text: 'Vous êtes invité : vous changez l’état, vous commentez et vous ajoutez des photos.' }),
      ],
      foot: pickers.take,
    };
  }

  private async deleteObservation(projectId: string, topic: Observation): Promise<void> {
    if (!(await confirm({ title: 'Supprimer cette observation ?', text: `« ${nameOf(topic)} » disparaît de la liste pour tous les membres.`, action: 'Supprimer l’observation', danger: true }))) return;
    await this.run(async () => {
      await this.store.deleteObservation(projectId, topic.guid, await this.author());
      this.close();
    }, 'Observation supprimée.');
  }

  /** Où elle est : le niveau et le local, son repère sur un plan du projet, ou dans la maquette (posé dans le viewer). */
  private async placeBlock(project: ProjectRow, topic: Observation, plans: readonly PlanRow[], lists: ObservationLists, team: boolean): Promise<HTMLElement | null> {
    const pinned = topic.drawingPin ? plans.find((plan) => plan.id === topic.drawingPin!.plan) : undefined;
    const image = pinned ? await this.store.file(pinned.path) : undefined;
    const known = present([
      placeOf(topic), topic.drawingPin && !pinned && 'Placée sur un plan qui n’est pas sur cet appareil.',
      (topic.pin || topic.point) && `Placée dans la maquette${topic.pin ? `, sur le plan « ${topic.pin.plan} »` : ''}.`,
      topic.files?.length ? `Vue sur ${seenOn(topic)}.` : '',
    ]);
    const place = (plan: PlanRow) => this.go(`#/p/${project.id}/plans/${plan.id}/placer/${topic.guid}`);
    const label = topic.drawingPin ? 'Déplacer sur un plan' : 'Placer sur un plan';
    const move = !team || plans.length === 0 ? null : plans.length === 1 ? labelButton('pin', label, () => place(plans[0])) : menu({ label, icon: 'pin', items: plans.map((plan) => ({ label: plan.name, icon: 'plan' as const, run: () => place(plan) })) });
    if (known.length === 0 && !pinned && !move) {
      return team ? h('section', { class: 'ch-block' }, h('h3', { text: 'Emplacement' }), h('p', { class: 'ch-hint' }, 'Pour situer cette observation, ', link('ajoutez un plan au projet', `#/p/${project.id}/plans`), '.')) : null;
    }
    return h('section', { class: 'ch-block' }, h('h3', { text: 'Emplacement' }),
      ...known.map((text) => h('p', { text })),
      pinned ? h('a', { class: 'ch-mini', title: `Ouvrir « ${pinned.name} »`, attrs: { href: `#/p/${project.id}/plans/${pinned.id}` } },
        image ? h('span', { class: 'ch-mini-plan' }, h('img', { attrs: { src: this.url(image), alt: '' } }), h('span', { class: 'ch-dot', attrs: { style: `left:${topic.drawingPin!.x * 100}%;top:${topic.drawingPin!.y * 100}%;background:${statusColor(topic.status, lists)}` } })) : null,
        h('span', { text: pinned.name })) : null,
      move ? h('div', { class: 'ch-buttons' }, move) : null);
  }

  private commentsBlock(project: ProjectRow, topic: Observation): HTMLElement {
    const text = field({ label: 'Votre commentaire', control: h('textarea', { attrs: { rows: '2' } }), value: this.comments.get(topic.guid) ?? '' });
    text.control.addEventListener('input', () => { this.comments.set(topic.guid, text.control.value); });
    const send = () => {
      const value = text.control.value.trim();
      if (!value) {
        text.setError('Écrivez un commentaire.');
        return text.control.focus();
      }
      void this.edit(project.id, topic.guid, (t, author, now) => {
        this.comments.delete(topic.guid);
        return addComment(t, value, author, now);
      }, { rerender: true });
    };
    const list = [...topic.comments].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    return h('section', { class: 'ch-block' }, h('h3', { text: 'Commentaires' }),
      list.length > 0 ? h('ol', { class: 'ch-comments' }, ...list.map((item) => {
        // Un changement d'état s'écrit lui-même dans les commentaires (observations.ts) : une ligne, pas une parole.
        if (/^Statut : .+ → .+$/.test(item.text)) return h('li', { class: 'ch-change' }, `${item.author} : ${item.text.replace(/^Statut : /, '')}, `, h('time', { text: momentText(item.date) }));
        return h('li', {}, avatar({ name: item.author, size: 's' }), h('div', {}, h('p', { class: 'ch-by' }, h('strong', { text: item.author }), h('time', { text: momentText(item.date) })), h('p', { class: 'ch-text', text: item.text })));
      })) : null,
      text, h('div', { class: 'ch-buttons' }, button('Envoyer le commentaire', send)));
  }

  /** Ce que le serveur a noté de chaque modification : pour vérifier qui a changé quoi. */
  private historyBlock(events: Awaited<ReturnType<ChantierStore['events']>>): HTMLElement | null {
    const lines = events.flatMap((event) => {
      const fields = present((event.fields ?? []).map((name) => FIELD_LABELS[name]));
      return event.action === 'insert' || fields.length > 0 ? [{ at: event.at, text: `${event.actor_name || 'Quelqu’un'} : ${event.action === 'insert' ? 'création' : `modification (${fields.join(', ')})`}` }] : [];
    });
    if (lines.length === 0) return null;
    return this.fold('Historique', plural(lines.length, 'modification'), h('ol', { class: 'ch-comments' }, ...lines.map((line) => h('li', { class: 'ch-change' }, `${line.text}, `, h('time', { text: momentText(line.at) })))));
  }

  // ------------------------------------------------------------------ plans

  private async plansScreen(project: ProjectRow): Promise<Nodes> {
    const { store } = this;
    void store.openProject(project.id);
    const [plans, role, topics] = await Promise.all([store.plans(project.id), store.role(project.id), store.rows<TopicRow>('topics', project.id)]);
    const team = role !== 'guest';
    const add = fileInput('image/*,application/pdf,.pdf', ([file]) => void askText({
      title: 'Ajouter un plan', label: 'Nom du plan', value: file.name.replace(/\.[^.]+$/, ''), action: 'Ajouter le plan', missing: 'Donnez un nom au plan.',
      save: async (name) => this.go(`#/p/${project.id}/plans/${(await store.addPlan(project.id, name, await planImage(file))).id}`),
    }));
    const cards = await Promise.all(plans.map(async (plan) => {
      const blob = await store.file(plan.path);
      const pins = topics.filter((topic) => !topic.deleted_at && (topic.extra?.drawingPin as { plan?: string } | undefined)?.plan === plan.id).length;
      return h('div', { class: 'ch-plan-card' },
        h('a', { attrs: { href: `#/p/${project.id}/plans/${plan.id}` } }, h('span', { class: 'ch-thumb' }, blob ? h('img', { attrs: { src: this.url(blob), alt: '' } }) : icon('plan')),
          h('span', { class: 'ch-what' }, h('strong', { text: plan.name }), h('small', { text: !blob ? 'Pas encore reçu' : pins > 0 ? plural(pins, 'observation') : 'Aucune observation placée' }))),
        team ? menu({
          label: `Actions sur ${plan.name}`, title: 'Renommer, retirer', look: 'icon',
          items: [
            { label: 'Renommer…', icon: 'edit', run: () => void askText({ title: 'Renommer le plan', label: 'Nom du plan', value: plan.name, action: 'Enregistrer le nom', missing: 'Donnez un nom au plan.', save: (name) => store.savePlan({ ...plan, name }, ['name']) }) },
            { label: 'Retirer du projet…', icon: 'trash', danger: true, run: () => void confirm({ title: `Retirer « ${plan.name} » ?`, text: 'Les observations placées dessus restent dans la liste, sans leur repère.', action: 'Retirer le plan', danger: true })
              .then((yes) => { if (yes) void this.run(() => store.savePlan({ ...plan, deleted_at: new Date().toISOString() }, ['deleted_at']), 'Plan retiré.'); }) },
          ],
        }) : null);
    }));
    const pick = team ? labelButton('plus', 'Ajouter un plan…', () => add.click(), { class: 'primary' }) : null;
    return [
      ...await this.projectTop(project, 'plans', cards.length > 0 ? pick : null), add,
      cards.length > 0 ? h('div', { class: 'ch-plans' }, ...cards)
        : this.empty({ icon: 'plan', title: 'Aucun plan pour l’instant', text: team ? 'Ajoutez une image ou un PDF (sa première page) : vous placerez les observations dessus d’un toucher.' : 'Les plans ajoutés par l’équipe arriveront ici.' }, pick),
    ];
  }

  private async planScreen(project: ProjectRow, planId: string, placing?: string): Promise<Screen> {
    const { store } = this;
    const [plans, book, role] = await Promise.all([store.plans(project.id), this.book(project.id), store.role(project.id)]);
    const plan = plans.find((item) => item.id === planId);
    const back = { label: 'Plans', href: `#/p/${project.id}/plans` };
    if (!plan) return { back, title: 'Plan', nodes: [emptyState({ icon: 'plan', title: 'Plan introuvable', text: 'Il a été retiré du projet, ou il n’est pas encore arrivé sur cet appareil.' })] };
    const blob = await store.file(plan.path);
    if (!blob) return { back, title: plan.name, nodes: [this.top(plan.name, [], null), notice({ text: 'Ce plan n’est pas encore sur cet appareil : il arrive à la prochaine synchronisation.' })] };
    const target = placing && placing !== 'nouvelle' ? book.topics.find((topic) => topic.guid === placing) : undefined;
    const here = book.topics.filter((item) => item.drawingPin?.plan === plan.id);
    const board = h('div', { class: 'ch-board', attrs: { style: `--ratio:${plan.width / plan.height || 1.4};--zoom:${this.zoom}` } }, h('img', { attrs: { src: this.url(blob), alt: plan.name, draggable: 'false' } }),
      ...here.map((topic) => h('a', { class: 'ch-pin', text: topic.number > 0 ? String(topic.number) : '•', title: `${nameOf(topic)} (${topic.status})`,
        attrs: { href: `#/p/${project.id}/o/${topic.guid}`, 'aria-label': `${numberOf(topic)}, ${nameOf(topic)}, ${topic.status}`, style: `left:${topic.drawingPin!.x * 100}%;top:${topic.drawingPin!.y * 100}%;--c:${statusColor(topic.status, book.lists)};color:${inkOn(statusColor(topic.status, book.lists))}` } })));
    board.addEventListener('click', (event) => {
      if (!placing || (event.target as Element).closest('.ch-pin')) return;
      const rect = board.getBoundingClientRect();
      const drawingPin = { plan: plan.id, x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) };
      if (placing === 'nouvelle') {
        if (this.draft?.projectId !== project.id) this.draft = { projectId: project.id, topic: { documents: [] } };
        this.draft.topic.drawingPin = drawingPin;
        this.go(`#/p/${project.id}/nouvelle`, true);
      } else void this.edit(project.id, placing, (t, author, now) => touched(t, { drawingPin }, author, now), { done: 'Emplacement enregistré.' }).then(() => this.go(`#/p/${project.id}/o/${placing}`, true));
    });
    const view = h('div', { class: `ch-plan${placing ? ' placing' : ''}` }, board);
    // Le milieu de ce qu'on voit reste au milieu.
    const setZoom = (zoom: number) => {
      const at = [(view.scrollLeft + view.clientWidth / 2) / view.scrollWidth, (view.scrollTop + view.clientHeight / 2) / view.scrollHeight];
      this.zoom = Math.min(4, Math.max(1, zoom));
      board.style.setProperty('--zoom', String(this.zoom));
      view.scrollTo(at[0] * view.scrollWidth - view.clientWidth / 2, at[1] * view.scrollHeight - view.clientHeight / 2);
    };
    const zoomButton = (sign: string, name: string, factor: number) => button(sign, () => setZoom(this.zoom * factor), { class: 'ch-zoom', title: `${name} le plan`, attrs: { 'aria-label': `${name} le plan` } });
    return {
      back, title: plan.name,
      nodes: [
        this.top(plan.name, [], !placing && role !== 'guest' ? linkButton('plus', 'Nouvelle observation', `#/p/${project.id}/plans/${plan.id}/placer/nouvelle`, 'button-link primary') : null),
        h('div', { class: 'ch-plan-box' },
          placing ? h('div', { class: 'ch-placing', attrs: { role: 'status' } }, h('span', { text: target ? `Touchez l’endroit de « ${nameOf(target)} »` : 'Touchez l’endroit de la nouvelle observation' }),
            button('Annuler', () => this.go(target ? `#/p/${project.id}/o/${target.guid}` : `#/p/${project.id}/plans/${plan.id}`, true))) : null,
          view),
        h('div', { class: 'ch-plan-foot' }, h('div', { class: 'ch-legend' }, ...unique(here.map((topic) => topic.status)).map((status) => stateBadge(status, book.lists))), zoomButton('−', 'Réduire', 1 / 1.5), zoomButton('+', 'Agrandir', 1.5)),
      ],
    };
  }

  // ------------------------------------------------------------------ membres

  private async membersScreen(project: ProjectRow): Promise<Nodes> {
    const { store } = this;
    const [members, role] = await Promise.all([store.members(project.id), store.role(project.id)]);
    const admin = role === 'admin';
    const me = store.account?.email;
    const roles = (value: Role, label?: string) => select({ options: (Object.entries(ROLE_LABELS) as [Role, string][]).map(([key, text]) => ({ value: key, label: text })), value, label });
    const invite = () => {
      // Pas de type « email » : la bulle du navigateur passerait avant notre message, dans sa langue.
      const email = field({ label: 'Adresse e-mail', attrs: { autocomplete: 'off', autocapitalize: 'none', inputmode: 'email', spellcheck: 'false' } });
      const access = field({ label: 'Rôle', control: roles('guest'), hint: ROLE_HELP.guest });
      access.control.addEventListener('change', () => { access.querySelector('.field-hint')!.textContent = ROLE_HELP[access.control.value as Role]; });
      const company = field({ label: 'Entreprise', optional: true, attrs: { maxlength: '120' } });
      dialog({
        title: 'Inviter une personne', body: [email, access, company],
        actions: [{ label: 'Annuler' }, {
          label: 'Inviter', primary: true,
          run: async () => {
            const address = email.control.value.trim();
            if (!/^[^@\s]+@[^@\s]+$/.test(address)) {
              email.setError('Écrivez une adresse e-mail complète.');
              email.control.focus();
              return false;
            }
            await store.addMember(project.id, address, access.control.value as Role, company.control.value);
            this.toast(`${address} verra le projet en se connectant avec cette adresse.`);
            void this.render();
            return true;
          },
        }],
      });
    };
    const rows = members.map((member) => {
      const mine = member.email === me;
      const access = admin && !mine ? roles(member.role, `Rôle de ${member.email}`) : h('span', { class: 'ch-role', text: ROLE_LABELS[member.role] });
      if (access instanceof HTMLSelectElement) access.addEventListener('change', () => void this.run(() => store.updateMember({ ...member, role: access.value as Role }), 'Rôle enregistré.'));
      return h('div', { class: 'ch-item ch-member' }, avatar({ name: member.email }),
        h('span', { class: 'ch-what' }, h('strong', { text: member.email }), h('small', { text: present([mine && 'Vous', member.company]).join(', ') })), access,
        admin && !mine ? menu({
          label: `Actions sur ${member.email}`, title: 'Modifier, retirer', look: 'icon',
          items: [
            { label: member.company ? 'Changer l’entreprise…' : 'Indiquer l’entreprise…', icon: 'edit', run: () => void askText({ title: 'Entreprise de cette personne', label: 'Entreprise', value: member.company, action: 'Enregistrer l’entreprise', missing: '', save: (company) => store.updateMember({ ...member, company }) }) },
            { label: 'Retirer du projet…', icon: 'trash', danger: true, run: () => void confirm({ title: `Retirer ${member.email} ?`, text: 'Cette personne ne verra plus le projet.', action: 'Retirer du projet', danger: true })
              .then((yes) => { if (yes) void this.run(() => store.removeMember(member), 'Personne retirée du projet.'); }) },
          ],
        }) : null);
    });
    const canInvite = admin && (store.backend || this.options.example?.server);
    // Sans compte, le partage commence par la connexion ; l'invitation peut se préparer avant.
    const alone = !store.account && members.length === 0;
    const inviteButton = canInvite ? labelButton('plus', 'Inviter une personne…', invite, { class: alone ? '' : 'primary' }) : null;
    return [
      ...await this.projectTop(project, 'members', alone ? null : inviteButton),
      alone ? h('div', { class: 'ch-empty' }, emptyState({
        icon: 'team', title: 'Vous êtes seul sur ce projet',
        text: store.backend ? 'Connectez-vous pour le partager : chacun retrouve les observations, les photos et les plans sur son appareil.' : 'Ce site n’est relié à aucun serveur : le projet reste sur cet appareil. Pour le transmettre, exportez-le en .bcf.',
        actions: store.backend ? [linkButton('user', 'Se connecter', SIGN_IN, 'button-link primary'), ...(inviteButton ? [inviteButton] : [])] : [],
      })) : h('div', { class: 'ch-list ch-members' }, ...rows),
      alone ? null : h('details', { class: 'ch-fold' }, h('summary', {}, icon('chevron'), h('span', { text: 'Ce que permet chaque rôle' })),
        h('dl', { class: 'ch-roles' }, ...(Object.keys(ROLE_LABELS) as Role[]).flatMap((key) => [h('dt', { text: ROLE_LABELS[key] }), h('dd', { text: ROLE_HELP[key] })]))),
    ];
  }

  // ------------------------------------------------------------------ réglages du projet

  private async settingsScreen(project: ProjectRow): Promise<Screen> {
    const { store } = this;
    const back = { label: project.name, href: `#/p/${project.id}` };
    if (await store.role(project.id) !== 'admin') return { back, title: 'Réglages', nodes: [notice({ tone: 'warning', text: 'Seul un administrateur du projet peut le régler.' })] };
    const [photos, plans] = await Promise.all([store.rows<PhotoRow>('photos', project.id), store.rows<PlanRow>('plans', project.id)]);
    const bytes = [...photos, ...plans].filter((row) => !row.deleted_at).reduce((sum, row) => sum + Number(row.size), 0);

    const name = field({ label: 'Nom du projet', value: project.name, attrs: { maxlength: '200' } });
    const rename = h('form', { class: 'ch-card' }, name, h('div', { class: 'ch-buttons' }, h('button', { text: 'Enregistrer le nom', attrs: { type: 'submit' } })));
    rename.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!name.control.value.trim()) return name.setError('Donnez un nom au projet.');
      void this.run(() => store.saveProject({ ...project, name: name.control.value.trim() }, ['name']), 'Projet renommé.');
    });

    const lists = listsOf(project);
    const areas = (Object.keys(LIST_LABELS) as (keyof typeof LIST_LABELS)[]).map((key) => ({ key, area: field({ label: LIST_LABELS[key], control: h('textarea', { attrs: { rows: '4', spellcheck: 'false' } }), value: lists[key].join('\n') }) }));
    const save = () => {
      const next: ObservationLists = { ...lists };
      for (const { key, area } of areas) next[key] = unique(area.control.value.split('\n').map((line) => line.trim()));
      if (next.statuses.length === 0) next.statuses = lists.statuses;
      void this.run(() => store.saveProject({ ...project, lists: next }, ['lists']), 'Listes enregistrées.');
    };
    return {
      back, title: 'Réglages',
      nodes: [h('div', { class: 'ch-narrow' }, this.top('Réglages du projet', [], null), rename,
        h('section', { class: 'ch-card' }, h('h2', { text: 'Listes de choix' }), h('p', { class: 'ch-hint', text: 'Ce que proposent les champs d’une observation. Une valeur par ligne.' }),
          h('div', { class: 'ch-pair' }, ...areas.map(({ area }) => area)), h('div', { class: 'ch-buttons' }, button('Enregistrer les listes', save, { class: 'primary' }))),
        h('section', { class: 'ch-card' }, h('h2', { text: 'Supprimer le projet' }), h('p', { class: 'ch-hint', text: `Il disparaît pour tous ses membres, avec ses observations et ${bytes > 0 ? `${oneDecimal.format(bytes / 1e6)} Mo de photos et de plans` : 'ses plans'}.` }),
          h('div', { class: 'ch-buttons' }, button('Supprimer le projet…', () => void confirm({ title: `Supprimer « ${project.name} » ?`, text: 'Tous ses membres le perdent.', action: 'Supprimer le projet', danger: true }).then((yes) => (yes ? this.run(async () => {
            await store.saveProject({ ...project, deleted_at: new Date().toISOString() }, ['deleted_at']);
            this.go('#/');
          }, 'Projet supprimé.') : undefined)), { class: 'danger' }))))],
    };
  }

  // ------------------------------------------------------------------ compte

  private async accountScreen(first: 'in' | 'up'): Promise<Screen> {
    const { store } = this;
    const profile = await store.profile();
    const back = { label: 'Projets', href: '#/' };
    const legal = h('p', { class: 'ch-foot' }, link('Mentions et données personnelles', '#/mentions'));
    const page = (title: string, ...nodes: Nodes): Screen => ({ back, title, nodes: [h('div', { class: 'ch-narrow' }, this.top(title, [], null), ...nodes, legal)] });
    const clear = () => button('Effacer les données de cet appareil…', () => void this.clearDevice());
    const form = (fields: readonly Field[], action: string, submit: () => Promise<void> | void) => {
      const element = h('form', { class: 'ch-card' }, ...fields, h('div', { class: 'ch-buttons' }, h('button', { class: 'primary', text: action, attrs: { type: 'submit' } })));
      element.addEventListener('submit', (event) => {
        event.preventDefault();
        void submit();
      });
      return element;
    };
    const profileForm = () => {
      const name = field({ label: 'Nom affiché', value: profile.name, hint: 'Il signe vos observations et vos commentaires.', attrs: { autocomplete: 'name', maxlength: '120' } });
      const company = field({ label: 'Entreprise', value: profile.company, optional: true, attrs: { autocomplete: 'organization', maxlength: '120' } });
      return form([name, company], 'Enregistrer mon nom', () => this.run(() => store.saveProfile(name.control.value, company.control.value), 'Nom enregistré.'));
    };
    if (!store.backend) return page('Votre nom', profileForm());

    if (hasPlatform()) {
      return page('Cet appareil', h('section', { class: 'ch-card' },
        h('p', { text: store.held ? 'Pour envoyer ces modifications, déconnectez-vous puis connectez-vous avec cet autre compte. Pour travailler ici avec le vôtre, effacez les données de cet appareil : elles seront perdues.'
          : store.account ? `Connecté avec ${store.account.email}. Vos observations sont gardées sur cet appareil et envoyées au serveur.`
            : 'Sans compte, vos observations restent sur cet appareil. Connecté, vous les retrouvez ailleurs et les partagez avec votre équipe.' }),
        h('div', { class: 'ch-buttons' },
          store.account || store.held ? link('Ouvrir mon compte', 'compte.html#/compte', 'button-link') : link('Se connecter', SIGN_IN, 'button-link primary'), clear())));
    }

    if (store.account) {
      return page('Compte',
        h('p', { class: 'ch-me' }, avatar({ name: profile.name || store.account.email, size: 'l' }), h('span', {}, h('strong', { text: profile.name || store.account.email }), h('small', { text: store.account.email }))),
        profileForm(),
        h('section', { class: 'ch-card' }, h('h2', { text: 'Cet appareil' }), h('p', { class: 'ch-hint', text: 'Déconnecté, vos données restent ici. Sur un appareil partagé, effacez-les.' }), h('div', { class: 'ch-buttons' }, button('Se déconnecter', () => void this.signOut()), clear())),
        h('section', { class: 'ch-card' }, h('h2', { text: 'Supprimer mon compte' }),
          h('p', { class: 'ch-hint', text: 'Les projets dont vous êtes le seul membre sont supprimés. Dans les autres, votre nom est retiré de vos observations et de vos commentaires. C’est définitif.' }),
          h('div', { class: 'ch-buttons' }, button('Supprimer mon compte…', () => void this.deleteAccount(), { class: 'danger' }))));
    }

    const email = (value = '') => field({ label: 'Adresse e-mail', type: 'email', value, attrs: { autocomplete: 'email', required: '' } });
    const inEmail = email(), inPassword = field({ label: 'Mot de passe', type: 'password', attrs: { autocomplete: 'current-password', required: '' } });
    const signIn = form([inEmail, inPassword], 'Se connecter', () => this.run(async () => {
      await store.signIn(inEmail.control.value, inPassword.control.value);
      this.go('#/');
    }, 'Connecté.'));
    const newName = field({ label: 'Nom affiché', value: profile.name, hint: 'Il signe vos observations et vos commentaires.', attrs: { autocomplete: 'name', required: '', maxlength: '120' } });
    const newCompany = field({ label: 'Entreprise', value: profile.company, optional: true, attrs: { autocomplete: 'organization', maxlength: '120' } });
    const newEmail = email(), newPassword = field({ label: 'Mot de passe', type: 'password', hint: '8 caractères au moins.', attrs: { autocomplete: 'new-password', required: '', minlength: '8' } });
    const signUp = form([newName, newCompany, newEmail, newPassword], 'Créer le compte', () => this.run(async () => {
      const result = await store.signUp(newEmail.control.value, newPassword.control.value, newName.control.value, newCompany.control.value);
      if (result.confirmEmail) this.toast(`Ouvrez le lien envoyé à ${newEmail.control.value.trim()}, puis connectez-vous ici. S’il n’arrive pas, un compte existe peut-être déjà à cette adresse.`);
      else {
        this.toast('Compte créé, vous êtes connecté.');
        this.go('#/');
      }
    }));
    const show = (value: string) => {
      signIn.hidden = value !== 'in';
      signUp.hidden = value !== 'up';
    };
    show(first);
    return page('Compte',
      h('p', { class: 'ch-hint', text: 'Avec un compte, vous retrouvez vos observations sur vos autres appareils et vous les partagez avec votre équipe.' }),
      this.options.demo ? notice({ text: 'Démonstration : le serveur est simulé dans ce navigateur, aucun e-mail n’est envoyé.' }) : null,
      segmented({ label: 'Compte', value: first, options: [{ value: 'in', label: 'Se connecter' }, { value: 'up', label: 'Créer un compte' }], onChange: show }),
      signIn, signUp);
  }

  async signOut(): Promise<void> {
    const { waiting } = await this.store.pending();
    if (waiting > 0 && !(await confirm({
      title: 'Se déconnecter ?', text: `${plural(waiting, 'modification n’est', 'modifications ne sont')} pas encore envoyée${waiting > 1 ? 's' : ''}. Elle${waiting > 1 ? 's restent' : ' reste'} sur cet appareil et partir${waiting > 1 ? 'ont' : 'a'} à votre prochaine connexion.`, action: 'Se déconnecter',
    }))) return;
    await this.run(() => this.store.signOut(), 'Déconnecté. Vos données restent sur cet appareil.');
    await this.render();
  }

  private async clearDevice(): Promise<void> {
    const { waiting } = await this.store.pending();
    const lost = waiting > 0 ? `${plural(waiting, 'modification non envoyée sera perdue', 'modifications non envoyées seront perdues')}.` : this.store.account ? 'Ce qui est envoyé reste sur le serveur.' : 'Sans compte, elles sont perdues.';
    if (!(await confirm({ title: 'Effacer les données de cet appareil ?', text: `Les projets, les observations et les photos du suivi de chantier quittent cet appareil. ${lost}`, action: 'Effacer les données', danger: true }))) return;
    await this.run(() => this.store.clearDevice(), 'Données de cet appareil effacées.');
    await this.render();
  }

  private async deleteAccount(): Promise<void> {
    if (!(await confirm({ title: 'Supprimer votre compte ?', text: 'Les projets dont vous êtes le seul membre sont supprimés avec leurs photos. Cette action est définitive.', action: 'Supprimer mon compte', danger: true }))) return;
    await this.run(async () => {
      await this.store.deleteAccount();
      this.go('#/');
    }, 'Compte supprimé. Les données de cet appareil ont été effacées.');
  }

  // ------------------------------------------------------------------ mentions

  private legalScreen(): Screen {
    // Modèle de mentions : à relire par un juriste avant le premier client (09b, décision 9).
    const p = (text: string) => h('p', { text });
    return {
      back: { label: 'Projets', href: '#/' }, title: 'Mentions',
      nodes: [h('div', { class: 'ch-narrow ch-legal' }, this.top('Mentions et données personnelles', [], null),
        p('Contrairement au viewer, qui n’envoie rien, le suivi de chantier garde des données sur un serveur quand vous êtes connecté : votre nom, votre adresse e-mail, votre entreprise, les observations, commentaires, photos et plans des projets dont vous êtes membre.'),
        p('Sans compte, tout reste sur cet appareil (stockage du navigateur). Sur iPhone, installez la page sur l’écran d’accueil et connectez-vous : le navigateur peut effacer les données d’un site peu utilisé.'),
        p('Hébergement : Supabase, dans l’Union européenne (Paris). Chaque projet appartient à l’entreprise qui le crée : elle est responsable de ses données ; nous les hébergeons et les traitons pour elle.'),
        p('Vos droits : exportez un projet en .bcf ou en PDF depuis sa liste ; supprimez votre compte et vos données dans « Compte » ; pour toute autre demande, adressez-vous à l’administrateur du projet.'),
        p('Les photos de chantier peuvent montrer des personnes : prenez-les avec leur accord, ou évitez les visages.'))],
    };
  }
}
