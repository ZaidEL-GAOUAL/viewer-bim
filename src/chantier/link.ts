// Le lien entre la maquette ouverte dans le viewer et un projet du suivi de chantier, chargé à la demande (viewerLink.ts). Lié,
// le carnet d'observations du viewer est réuni à celui du projet (par GUID, comme un .bcf ouvert), puis chaque modification
// faite dans le viewer est écrite dans le magasin de l'appareil du suivi de chantier (même base que chantier.html) et envoyée
// avec lui quand un compte est connecté ; ce qui arrive du serveur revient dans le viewer. Le serveur (et son client) ne sont
// chargés qu'une fois la maquette liée.

import { mergeBooks, observationsToJson, type ObservationBook } from '../data/observations.ts';
import type { App } from '../ui/App.ts';
import { authorName } from '../ui/ObservationsPanel.ts';
import { button, clear, h } from '../ui/dom.ts';
import { connectBackend, localDatabase } from './backend/connect.ts';
import { openKv } from './kv.ts';
import type { TopicRow } from './rows.ts';
import { ChantierStore } from './store.ts';
import { linkProject, linkedProject } from './viewerLink.ts';

interface Link {
  /** La maquette liée, elle-même : une autre du même nom n'est pas celle-là. */
  model: App['model'];
  projectId: string;
  /** Le compte à qui sont ces observations ; `null` : l'appareil seul. */
  userId: string | null;
  /** Les observations du viewer à la dernière écriture : celle qui en disparaît est supprimée du projet. */
  known: Set<string>;
}

let local: Promise<ChantierStore> | null = null;
let synced: Promise<ChantierStore> | null = null;
let current: Link | null = null;
let listening = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Le magasin de l'appareil ; `withServer` : avec le serveur (seulement pour une maquette liée). */
function openStore(withServer: boolean): Promise<ChantierStore> {
  if (withServer) {
    synced ??= (async () => {
      const store = await ChantierStore.open(await openKv(localDatabase()), await connectBackend().catch(() => null));
      store.autoSync = true;
      return store;
    })();
    return synced;
  }
  local ??= openKv(localDatabase()).then((kv) => ChantierStore.open(kv, null));
  return synced ?? local;
}

/** L'appareil est passé à un autre compte : ce que montre la page n'est pas à lui, rien ne s'écrit plus par ce lien. */
const passed = (store: ChantierStore, link: Link) => store.account !== null && link.userId !== null && store.account.userId !== link.userId;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const textOf = (book: ObservationBook) => JSON.stringify(observationsToJson(book) ?? null);

/**
 * Réunit les observations du projet à celles du viewer ; les numéros sont ceux du projet. Celles que le projet garde
 * supprimées quittent le viewer (elles ne reviennent pas au projet) ; celles d'un autre projet y entrent sous de nouveaux
 * identifiants (`forProject`).
 */
async function pull(app: App, store: ChantierStore, link: Link): Promise<void> {
  if (current !== link || app.model !== link.model) return;
  const project = await store.book(link.projectId);
  const deleted = new Set((await store.rows<TopicRow>('topics', link.projectId)).filter((row) => row.deleted_at).map((row) => row.id));
  const viewer = await store.forProject(link.projectId, app.observations.topics.filter((topic) => !deleted.has(topic.guid)));
  const numbers = new Map(project.topics.filter((topic) => topic.number > 0).map((topic) => [topic.guid, topic.number]));
  if (current !== link || app.model !== link.model) return;
  const { book } = mergeBooks({ ...app.observations, topics: viewer }, project);
  const merged = { ...book, topics: book.topics.map((topic) => ({ ...topic, number: numbers.get(topic.guid) ?? topic.number })) };
  if (textOf(merged) !== textOf(app.observations)) app.setObservations(merged, false);
  link.known = new Set(merged.topics.map((topic) => topic.guid));
}

/** Écrit dans le projet ce que le viewer a changé ; une observation retirée dans le viewer est supprimée du projet. */
async function push(app: App, store: ChantierStore, link: Link): Promise<void> {
  if (current !== link || app.model !== link.model || passed(store, link)) return;
  const book = app.observations;
  // Une observation d'un autre projet (un .bcf ouvert dans le viewer lié) : le viewer prend ses nouveaux identifiants.
  const topics = await store.forProject(link.projectId, book.topics);
  if (topics.some((topic, i) => topic !== book.topics[i]) && app.observations === book) app.setObservations({ ...book, topics }, false);
  await store.saveObservations(link.projectId, topics);
  const present = new Set(topics.map((topic) => topic.guid));
  for (const guid of link.known) if (!present.has(guid)) await store.deleteObservation(link.projectId, guid, authorName());
  link.known = present;
  // Photos et images sont gardées sur l'appareil avec le projet : plus rien n'est seulement dans la page.
  app.observationsUnsaved = false;
}

/** La maquette ouverte est liée : ses observations et celles du projet sont réunies, puis suivies dans les deux sens. */
export async function attach(app: App): Promise<void> {
  const projectId = linkedProject(app), { model } = app;
  current = null;
  if (!projectId || !model) return;
  const store = await openStore(true);
  // Le magasin est gardé d'une maquette à l'autre : le compte a pu changer depuis.
  await store.rejoin().catch(() => undefined);
  if (store.held) return app.toast(`Observations du projet lié non reprises. ${store.held}`, true);
  // Un projet du serveur, jamais ouvert sur cet appareil : le chercher avant de le croire disparu.
  if (!(await store.project(projectId)) && store.account) await store.sync();
  if (app.model !== model || linkedProject(app) !== projectId) return;
  if (!(await store.project(projectId))) {
    // Sans compte ou sans réseau, on ne sait pas : le lien reste, pour la prochaine fois.
    if (store.backend && !(store.account && store.state.phase === 'done')) {
      return app.toast(store.account ? 'Projet lié injoignable pour le moment : ses observations ne sont pas reprises.' : 'Connectez-vous pour retrouver les observations du projet lié à cette maquette.', true);
    }
    app.toast('Le projet lié à cette maquette n’est plus accessible : lien retiré.', true);
    linkProject(app, null);
    return;
  }
  const link: Link = { model, projectId, userId: store.account?.userId ?? null, known: new Set() };
  current = link;
  await store.openProject(projectId);
  await pull(app, store, link);
  await push(app, store, link);
  if (listening) return;
  listening = true;
  app.on('observations', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const active = current;
      if (active) void push(app, store, active).catch((error) => app.toast(`Projet lié : enregistrement impossible : ${errorText(error)}`, true));
    }, 800);
  });
  store.onChange(() => {
    const active = current;
    if (!active) return;
    if (passed(store, active)) void attach(app).catch((error) => app.toast(`Projet lié : ${errorText(error)}`, true));
    else if (store.state.phase === 'done') {
      active.userId ??= store.account?.userId ?? null;
      void pull(app, store, active);
    }
  });
}

/** Le contenu de la carte : choisir un projet et lier, ou l'état du lien. */
export async function render(app: App, card: HTMLElement, openObservations: () => void): Promise<void> {
  const head = h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Projet du suivi de chantier' }),
    button('×', () => { card.hidden = true; }, { class: 'close-button', title: 'Fermer', attrs: { 'aria-label': 'Fermer' } }));
  const hint = (text: string) => h('p', { class: 'hint', text });
  if (!app.model) {
    clear(card);
    card.append(head, hint('Ouvrez d’abord une maquette.'));
    return;
  }
  const projectId = linkedProject(app);
  const store = await openStore(projectId !== null);
  const projects = await store.projects();
  const nodes: (Node | null)[] = [head];
  const linked = projectId ? projects.find((project) => project.id === projectId) : undefined;
  if (linked && current?.projectId === linked.id) {
    const { waiting } = await store.pending();
    nodes.push(
      hint(`« ${app.fileName} » est liée au projet « ${linked.name} » : ses observations sont celles du projet, gardées sur cet appareil.`),
      hint(!store.backend ? 'Aucun serveur configuré : elles restent sur cet appareil.'
        : !store.account ? 'Non synchronisé — connectez-vous dans le suivi de chantier pour les retrouver ailleurs.'
          : waiting > 0 ? `${waiting} modification${waiting > 1 ? 's' : ''} à envoyer.` : 'Synchronisé.'),
      h('div', { class: 'tool-row' },
        button('Observations de ce projet', openObservations, { class: 'primary', title: 'Ouvrir la liste des observations (celles du projet)' }),
        h('a', { text: 'Ouvrir le suivi de chantier', attrs: { href: `chantier.html#/p/${linked.id}`, target: '_blank', rel: 'noopener' } }),
        button('Délier', () => {
          current = null;
          linkProject(app, null);
          app.toast('Lien retiré : les observations restent dans le projet et dans cette page.');
          void render(app, card, openObservations);
        }, { title: 'Les observations faites ensuite ne vont plus dans le projet' })),
    );
  } else if (projects.length === 0) {
    nodes.push(hint('Aucun projet sur cet appareil.'), h('p', { class: 'hint' }, 'Créez-en un dans le ', h('a', { text: 'suivi de chantier', attrs: { href: 'chantier.html', target: '_blank', rel: 'noopener' } }), ', puis revenez ici.'));
  } else {
    const choice = h('select', { attrs: { 'aria-label': 'Projet' } }, ...projects.map((project) => h('option', { text: project.name, attrs: { value: project.id } })));
    nodes.push(
      hint('Lier la maquette à un projet : ses observations (photos et images comprises) rejoignent le projet et celles du projet viennent ici. Sans lien, elles restent dans les fichiers exportés, comme avant.'),
      h('div', { class: 'tool-row' }, choice, button('Lier à ce projet', () => {
        linkProject(app, choice.value);
        app.busy('Lien avec le projet…');
        void attach(app)
          .then(() => app.toast(`Maquette liée au projet « ${choice.selectedOptions[0]?.text ?? ''} ».`))
          .catch((error) => app.toast(`Lien impossible : ${errorText(error)}`, true))
          .finally(() => {
            app.busy(null);
            void render(app, card, openObservations);
          });
      }, { class: 'primary' })),
    );
  }
  clear(card);
  card.append(...nodes.filter((node): node is Node => node !== null));
}
