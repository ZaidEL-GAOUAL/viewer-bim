// La visionneuse reliée aux projets du serveur : ouvrir une maquette d'un projet, l'enregistrer dans un projet, reprendre et
// enregistrer ses modifications. Chargé seulement sur une installation avec serveur (main.ts). Rien n'est envoyé sans une action
// de la personne : une maquette ouverte depuis son ordinateur y reste.

import './viewer.css';
import type { App } from '../ui/App.ts';
import { button, h, stored } from '../ui/dom.ts';
import { dialog, emptyState, field, notice, progress, select, table, type MenuEntry } from '../ui/kit.ts';
import { currentModules, onModulesChange } from '../ui/modules.ts';
import { PlatformError, api, seg } from './api.ts';
import type { FileVersion, ProjectFile, ProjectFileDetail, ProjectSummary } from './contract.ts';
import { extensionOf, opensInViewer, viewerHref } from './files.ts';
import { keepOpen, messageOf, need } from './forms.ts';
import { bytes, moment } from './format.ts';
import { connectAccount } from './header.ts';
import { openRows, when } from './screen.ts';
import { applyContext, chosenCompany, signInHref } from './session.ts';
import { openStored, saveChanges, saveFile } from './transfer.ts';
import { linkedProject } from '../chantier/viewerLink.ts';

/** D'où vient une maquette ouverte : sa version dans le projet, et les modifications sur lesquelles on travaille. */
interface Origin {
  file: File;
  project: ProjectSummary;
  fileId: string;
  versionId: string;
  /** Date des modifications relues ou enregistrées en dernier ; `null` : aucune. */
  basedOn: string | null;
}
/** Un enregistrement demandé : les fichiers sont ceux du moment de la demande, même repris plus tard (« Réessayer »). */
interface Job {
  project: ProjectSummary;
  model: App['model'];
  files: ReadonlyMap<string, File>;
}

/** Tout annulé depuis le dernier enregistrement : ce document remplace l'ancien, et ne s'ouvre pas (il n'a rien à dire). */
const NO_CHANGES = '{"version":1,"elements":{}}';

const LAST_PROJECT = 'viewer-bim.projet';
const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';
const editable = (project: ProjectSummary) => project.role !== 'guest';

export function connectViewer(app: App): void {
  const origins = new Map<string, Origin>();
  let opening = false;
  let saving = false;
  /** À qui sont ces origines : un autre compte n'a pas forcément droit à ces projets. */
  let owner: string | null = null;
  const account = connectAccount(app.header, { say: (message) => app.toast(message, true), project: () => home()?.project ?? null, onAccount: (me) => {
    if (me && owner && me.id !== owner) origins.clear();
    if (me) owner = me.id;
    context();
    syncHeader();
    app.accountChanged();
  } });

  // --------------------------------------------------------- la maquette ouverte

  const names = (): string[] => {
    const sources = app.model?.sources.filter((source) => source.role === 'model') ?? [];
    return sources.length > 1 ? sources.map((source) => source.name) : app.model ? [app.sourceName] : [];
  };
  /** L'origine ne vaut que pour ce fichier-là : un autre du même nom, ouvert ensuite, n'est pas celui du projet. */
  const originOf = (name: string): Origin | undefined => {
    const origin = origins.get(name);
    return origin && app.sourceFiles.get(name) === origin.file ? origin : undefined;
  };
  const home = (): Origin | undefined => names().map(originOf).find((origin) => origin !== undefined);
  /** Le projet ouvert dit quels outils existent et qui paie l'assistant. */
  const context = () => applyContext(account.me, home()?.project ?? null);
  /** Le projet du suivi de chantier de la maquette ouverte ; à lire une fois `context` à jour. */
  const siteProject = (project: ProjectSummary) => (currentModules().available.has('chantier') ? project.id : null);

  // ------------------------------------------------------------------- l'en-tête

  let added = 0;
  const syncHeader = () => {
    const on = account.me !== null && currentModules().available.has('fichiers');
    const project = home()?.project;
    const save = { label: project && editable(project) ? 'Enregistrer' : 'Enregistrer dans un projet…', title: project && editable(project) ? `Enregistrer dans « ${project.name} »` : 'Garder la maquette et ses modifications sur ce serveur', run: () => void askSave(), module: 'fichiers' as const };
    app.header.setActions(on && app.model ? [...app.headerActions, save] : app.headerActions);
    const entries: MenuEntry[] = on ? [{ label: 'Ouvrir depuis un projet…', summary: 'Une maquette gardée sur ce serveur', run: () => void askOpen() }]
      : account.me === null && app.model ? [{ label: 'Enregistrer dans un projet…', summary: 'Il faut un compte', run: () => void askSave() }] : [];
    app.headerMore.splice(0, added, ...entries);
    added = entries.length;
  };
  onModulesChange(syncHeader);
  app.on('model', () => {
    if (opening) return;
    // Une autre maquette, venue de l'ordinateur : l'adresse ne doit plus rouvrir celle du projet. Le fichier est noté juste après
    // l'événement : on regarde ensuite.
    setTimeout(() => {
      if (opening) return;
      if (!home() && location.search.includes('fichier=')) history.replaceState(null, '', location.pathname);
      context();
      syncHeader();
    });
  });

  // ---------------------------------------------------------------------- ouvrir

  async function open(fileId: string, versionId: string | null): Promise<void> {
    const stop = new AbortController();
    const cancel = () => stop.abort();
    const { signal } = stop;
    app.busy('Ouverture depuis le projet…', cancel);
    try {
      const detail = await api<ProjectFileDetail>('GET', `/files/${seg(fileId)}`, undefined, signal);
      const version = versionId ? detail.versions.find((item) => item.id === versionId) : detail.latest;
      if (!version) throw new Error('Cette version n’existe plus. Ouvrez le fichier depuis son projet.');
      const project = (await api<ProjectSummary[]>('GET', '/projects', undefined, signal)).find((item) => item.id === detail.projectId);
      if (!project) throw new Error('Vous n’avez plus accès à ce projet.');
      let shown = 0;
      const file = await openStored(version.id, 'file', { signal, onProgress: (done, total) => {
        const now = performance.now();
        if (now - shown < 200) return;
        shown = now;
        app.busy(`Téléchargement de « ${detail.name} » : ${bytes(done)} sur ${bytes(total)}`, cancel);
      } });
      const model = new File([file], detail.name, { lastModified: Date.parse(version.createdAt) });
      const inputs = [{ file: model, path: model.name }];
      if (version.changes) {
        const changes = await openStored(version.id, 'changes', { signal });
        const name = `${detail.name.replace(/\.[^.]+$/, '')}.modifications.json`;
        if (await changes.text() !== NO_CHANGES) inputs.push({ file: new File([changes], name, { type: 'application/json' }), path: name });
      }
      app.busy(null);
      const here = viewerHref(detail.id, version.id);
      app.noteFiles([inputs[0]], new URL(here, location.href).href);
      opening = true;
      // Pas encore de projet lié, mais déjà pas celui d'un autre fichier du même nom.
      app.setServerProject(model, null);
      await app.loadFiles(inputs);
      // Refusé (modifications non enregistrées) ou illisible : la maquette d'avant est toujours là.
      if (app.sourceFiles.get(app.sourceName) !== model) return;
      origins.clear();
      origins.set(app.sourceName, { file: model, project, fileId: detail.id, versionId: version.id, basedOn: version.changes?.updatedAt ?? null });
      stored.set(LAST_PROJECT, project.id);
      history.replaceState(null, '', here);
      if (!account.me) await account.refresh();
      owner = account.me?.id ?? null;
      context();
      app.setServerProject(model, siteProject(project));
      if (version.id !== detail.latest.id) app.toast(`Vous avez ouvert la version ${version.number} de « ${detail.name} ». La dernière est la version ${detail.latest.number}.`);
    } catch (error) {
      app.busy(null);
      if (isAbort(error)) return;
      if (error instanceof PlatformError && error.code === 'auth') return askSignIn(() => void open(fileId, versionId));
      app.toast(messageOf(error), true);
    } finally {
      opening = false;
      context();
      syncHeader();
    }
  }

  async function askOpen(): Promise<void> {
    const projects = await list();
    if (!projects) return;
    if (projects.length === 0) return void dialog({ title: 'Ouvrir depuis un projet', body: [emptyState({ icon: 'folder', title: 'Aucun projet', text: 'Créez un projet, puis déposez-y une maquette.', actions: [h('a', { class: 'button-link', text: 'Voir mes projets', attrs: { href: 'compte.html#/' } })] })] });
    const last = projects.find((project) => project.id === stored.get(LAST_PROJECT)) ?? projects[0];
    const files = openRows(table<ProjectFile>({
      label: 'Maquettes du projet', rows: null,
      columns: [
        { label: 'Maquette', width: '46%', cell: (file) => button(file.name, () => { box.close(); void open(file.id, null); }, { class: 'pf-open' }) },
        { label: 'Taille', cell: (file) => bytes(file.latest.size) },
        { label: 'Déposée par', cell: (file) => file.latest.createdBy },
        { label: 'Date', cell: (file) => when(file.latest.createdAt) },
      ],
      empty: emptyState({ icon: 'file', title: 'Aucune maquette dans ce projet', text: 'Enregistrez-y celle qui est ouverte, ou déposez un fichier depuis « Projets ».' }),
    }));
    const problem = h('div', { attrs: { role: 'alert' } });
    let asked = '';
    const show = async (id: string) => {
      asked = id;
      problem.replaceChildren();
      files.hidden = false;
      files.setRows(null);
      try {
        const rows = await api<ProjectFile[]>('GET', `/projects/${seg(id)}/files`);
        if (asked === id) files.setRows(rows.filter(opensInViewer));
      } catch (error) {
        if (asked !== id) return;
        files.hidden = true;
        problem.replaceChildren(notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void show(id))] }));
      }
    };
    const box = dialog({ title: 'Ouvrir depuis un projet', size: 'l', body: [field({ label: 'Projet', control: select({ options: projects.map(option), value: last.id, onChange: (id) => void show(id) }) }), problem, files] });
    void show(last.id);
  }

  // ----------------------------------------------------------------- enregistrer

  async function askSave(): Promise<void> {
    if (saving) return app.toast('Un enregistrement est déjà en cours.');
    if (!app.model) return app.toast('Ouvrez d’abord une maquette.');
    const wanted = names();
    const absent = wanted.find((name) => !app.sourceFiles.has(name));
    if (absent !== undefined) return app.toast(`« ${absent} » est un exemple : il ne s’enregistre pas. Ouvrez votre propre fichier.`, true);
    if (wanted.some((name) => extensionOf(name) === 'gltf')) return app.toast('Un .gltf dépend d’autres fichiers. Téléchargez la maquette en .glb, ouvrez ce .glb, puis enregistrez-le.', true);
    if (!account.me && !await account.refresh()) return askSignIn(() => void askSave());
    const job = (project: ProjectSummary, chosen: readonly string[]): Job => ({ project, model: app.model, files: new Map(chosen.map((name) => [name, app.sourceFiles.get(name)!])) });
    const observed = app.observations.topics.length > 0;
    const project = home()?.project;
    if (project && editable(project)) {
      // Une maquette ajoutée depuis l'ordinateur n'est pas envoyée sans le dire.
      const inside = wanted.filter((name) => originOf(name)?.project.id === project.id), extra = wanted.filter((name) => !inside.includes(name));
      if (extra.length === 0) return save(job(project, wanted));
      const quoted = (list: readonly string[]) => list.map((name) => `« ${name} »`).join(', ');
      return void dialog({
        title: `Enregistrer dans « ${project.name} »`,
        text: `${quoted(extra)} (${bytes(extra.reduce((sum, name) => sum + app.sourceFiles.get(name)!.size, 0))}) ${extra.length > 1 ? 'ne sont pas encore dans ce projet. Les envoyer aussi ? Les personnes du projet y auront accès.' : 'n’est pas encore dans ce projet. L’envoyer aussi ? Les personnes du projet y auront accès.'}`,
        actions: [{ label: 'Annuler' }, { label: `Seulement ${quoted(inside)}`, run: () => void save(job(project, inside)) }, { label: 'Tout enregistrer', primary: true, run: () => void save(job(project, wanted)) }],
      });
    }

    const projects = await list();
    if (!projects) return;
    const own = projects.filter(editable);
    const NEW = 'nouveau';
    const companies = account.me!.companies.filter((company) => !company.suspended && (company.role !== 'member' || company.memberProjects));
    const last = own.find((item) => item.id === stored.get(LAST_PROJECT)) ?? own[0];
    if (!last && companies.length === 0) return void dialog({ title: 'Enregistrer dans un projet', text: 'Vous n’avez pas encore de projet où enregistrer. Demandez à un administrateur de votre entreprise de vous ajouter à un projet.', actions: [{ label: 'Fermer' }] });
    const title = field({ label: 'Nom du projet', placeholder: 'Résidence des Tilleuls', attrs: { maxlength: '200' } });
    const company = field({ label: 'Entreprise', control: select({ options: companies.map((item) => ({ value: item.id, label: item.kind === 'personal' ? 'Mon espace personnel' : item.name })), value: chosenCompany(account.me!)?.id }) });
    const choice = field({ label: 'Projet', control: select({ options: [...own.map(option), ...(companies.length > 0 ? [{ value: NEW, label: 'Nouveau projet…' }] : [])], value: last?.id ?? NEW, onChange: () => sync() }) });
    const sync = () => { title.hidden = choice.control.value !== NEW; company.hidden = title.hidden || companies.length < 2; };
    choice.hidden = own.length === 0;
    sync();
    const opened = app.model;
    const size = wanted.reduce((sum, name) => sum + app.sourceFiles.get(name)!.size, 0);
    dialog({
      title: 'Enregistrer dans un projet',
      text: `${wanted.length > 1 ? `${wanted.length} maquettes` : `« ${wanted[0]} »`} (${bytes(size)}) et vos modifications${observed ? ', observations comprises,' : ''} sont copiées sur ce serveur. Les personnes du projet y ont accès.`,
      body: [choice, title, company, h('p', { class: 'pf-note', text: 'Le même nom fait une nouvelle version ; l’ancienne est gardée.' })],
      actions: [{ label: 'Annuler' }, { label: 'Enregistrer', primary: true, run: keepOpen(async () => {
        const target = choice.control.value === NEW
          ? await api<ProjectSummary>('POST', `/companies/${seg(company.control.value)}/projects`, { name: need(title, 'Écrivez le nom du projet.') })
          : own.find((item) => item.id === choice.control.value)!;
        if (app.model !== opened) throw new Error('La maquette ouverte a changé. Fermez cette fenêtre et recommencez.');
        void save(job(target, wanted));
      }) }],
    });
  }

  const transfers = h('div', { class: 'pf-transfers', attrs: { role: 'group', 'aria-label': 'Envois', hidden: '' } });
  document.body.append(transfers);

  /** Le nom du fichier dans le projet. Deux maquettes ouvertes du même nom : la seconde, « A.ifc (2) » ici, y est « A (2).ifc ». */
  const storedName = (name: string, file: File) => (name === file.name ? name : name.replace(/^(.*?)(\.[^.]+) \((\d+)\)$/, '$1 ($3)$2'));

  /** Envoie ce qui manque : les fichiers qui ne viennent pas de ce projet, puis les modifications de chacun. */
  async function save(job: Job): Promise<void> {
    const { project, model, files } = job;
    if (saving) return app.toast('Un enregistrement est déjà en cours.');
    saving = true;
    const stop = new AbortController();
    const { signal } = stop;
    const close = () => { row.remove(); transfers.hidden = transfers.childElementCount === 0; };
    const row = progress({
      label: `Enregistrement dans « ${project.name} »`, value: null, detail: 'Préparation…', onCancel: () => stop.abort(), onClose: close,
      onRetry: () => {
        if (saving) return app.toast('Un enregistrement est déjà en cours.');
        close();
        if (app.model === model) void save(job);
        else app.toast('Cette maquette n’est plus ouverte : rien n’a été envoyé.', true);
      },
    });
    transfers.append(row);
    transfers.hidden = false;
    const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', leaving);
    let sent = 0, written = false, older = '';
    let then: (() => void) | null = null;
    // Lu avant l'envoi : une modification faite pendant ce temps reste à enregistrer.
    const texts = new Map<string, string | null>();
    try {
      for (const [name, file] of files) {
        if (app.model !== model || app.sourceFiles.get(name) !== file) throw new Error('La maquette a changé pendant l’enregistrement. Recommencez.');
        const report = (done: number, total: number) => row.set({ value: total > 0 ? done / total : 1, detail: `${name} : ${bytes(done)} sur ${bytes(total)}` });
        const changes = app.changesBeside(name);
        texts.set(name, changes);
        let origin = originOf(name);
        if (origin?.project.id !== project.id) {
          const detail = await saveFile(project.id, file, { name: storedName(name, file), signal, onProgress: report });
          origin = { file, project, fileId: detail.id, versionId: detail.latest.id, basedOn: null };
          origins.set(name, origin);
          owner = account.me?.id ?? null;
          app.noteFiles([{ file, path: name }], new URL(viewerHref(detail.id, detail.latest.id), location.href).href);
          sent++;
        }
        const text = changes ?? (origin.basedOn ? NO_CHANGES : null);
        if (text !== null) {
          row.set({ value: null, detail: `${name} : modifications…` });
          const detail = await storeChanges(origin, text, signal);
          written = true;
          const mine = detail.versions.find((version) => version.id === origin.versionId);
          origin.basedOn = mine?.changes?.updatedAt ?? null;
          if (mine && detail.latest.id !== mine.id) older = ` Elles sont à côté de la version ${mine.number} de « ${detail.name} » : la version ${detail.latest.number}, plus récente, ne les a pas.`;
        }
      }
      close();
      stored.set(LAST_PROJECT, project.id);
      let left = '';
      if (app.model === model) {
        // Ce qui a changé pendant l'envoi, ou une maquette laissée de côté, reste à enregistrer.
        if (names().every((name) => app.changesBeside(name) === (texts.get(name) ?? null))) app.markSaved();
        const first = origins.get(names()[0]);
        if (first) history.replaceState(null, '', viewerHref(first.fileId, first.versionId));
        left = joinSite(project);
      }
      app.toast((sent > 0 ? `${sent > 1 ? `${sent} maquettes enregistrées` : 'Maquette enregistrée'} dans « ${project.name} ».` : written ? `Modifications enregistrées dans « ${project.name} ».` : `Rien à enregistrer : tout est déjà dans « ${project.name} ».`) + older + left, older + left !== '');
    } catch (error) {
      const code = error instanceof PlatformError ? error.code : null;
      if (isAbort(error)) {
        close();
        app.toast('Enregistrement annulé.');
      } else if (code === 'auth') {
        close();
        then = () => askSignIn(() => void askSave());
      } else if (code === 'forbidden' || code === 'not-found') {
        // Retirée du projet, ou fichier supprimé : l'enregistrer là n'est plus possible, la personne choisit où.
        close();
        for (const [name, origin] of origins) if (origin.project.id === project.id) origins.delete(name);
        app.toast(`Enregistrement impossible dans « ${project.name} » : ${messageOf(error)}`, true);
        then = () => void askSave();
      } else row.set({ state: 'error', detail: messageOf(error) });
    } finally {
      saving = false;
      window.removeEventListener('beforeunload', leaving);
      context();
      syncHeader();
    }
    then?.();
  }

  /** Enregistrée dans un projet, la maquette a ses observations dans le suivi de chantier de ce projet. Rend ce qui n'y va pas. */
  function joinSite(project: ProjectSummary): string {
    context();
    const file = app.sourceFiles.get(app.sourceName);
    // Déjà liée à un projet choisi à la main : ses observations y restent.
    if (!file || linkedProject(app)) return '';
    const target = home()?.project.id === project.id ? siteProject(project) : null;
    if (target) app.setServerProject(file, target);
    return target || app.observations.topics.length === 0 ? '' : ' Vos observations n’y sont pas : le suivi de chantier est fermé pour ce projet. Exportez-les en .bcf pour les garder.';
  }

  /** Enregistre les modifications ; si quelqu'un a enregistré entre-temps, la personne choisit. */
  async function storeChanges(origin: Origin, text: string, signal: AbortSignal): Promise<ProjectFileDetail> {
    const versionOf = (detail: ProjectFileDetail): FileVersion | undefined => detail.versions.find((version) => version.id === origin.versionId);
    const blob = new Blob([text], { type: 'application/json' });
    for (let basedOn = origin.basedOn; ;) {
      try {
        return await saveChanges(origin.versionId, blob, basedOn, { signal });
      } catch (error) {
        if (!(error instanceof PlatformError) || error.code !== 'conflict') throw error;
        const theirs = versionOf(await api<ProjectFileDetail>('GET', `/files/${seg(origin.fileId)}`, undefined, signal))?.changes;
        if (!theirs || theirs.updatedAt === basedOn) throw error;
        if (!await replaceTheirs(origin, theirs)) throw new DOMException('Gardé tel quel', 'AbortError');
        basedOn = theirs.updatedAt;
      }
    }
  }
  const replaceTheirs = (origin: Origin, theirs: NonNullable<FileVersion['changes']>) => new Promise<boolean>((resolve) => {
    let replace = false;
    dialog({
      title: `${theirs.updatedBy} a enregistré des modifications entre-temps`,
      text: `Elles datent du ${moment(theirs.updatedAt)} et ne sont pas dans votre page. Les remplacer les efface. Pour garder les deux, annulez, téléchargez les vôtres (« Enregistrer mes modifications »), rouvrez « ${origin.file.name} » depuis le projet, puis déposez votre fichier dessus.`,
      actions: [{ label: 'Annuler', primary: true }, { label: 'Remplacer par les miennes', danger: true, run: () => { replace = true; } }],
      onClose: () => resolve(replace),
    });
  });

  // ---------------------------------------------------------------------- compte

  const option = (project: ProjectSummary) => ({ value: project.id, label: `${project.name} (${project.companyName})` });
  /** Les projets de la personne ; `null` : l'erreur est déjà dite. */
  async function list(): Promise<ProjectSummary[] | null> {
    try {
      return await api<ProjectSummary[]>('GET', '/projects');
    } catch (error) {
      if (error instanceof PlatformError && error.code === 'auth') askSignIn();
      else app.toast(messageOf(error), true);
      return null;
    }
  }

  /** La connexion se fait dans un autre onglet : quitter cette page perdrait la maquette ouverte. */
  function askSignIn(then?: () => void): void {
    if (!app.model && then) return location.assign(signInHref());
    const box = dialog({
      title: 'Connectez-vous pour continuer', text: 'La connexion s’ouvre dans un autre onglet : la maquette et vos modifications restent ici. Revenez ensuite à cet onglet.',
      actions: [{ label: 'Annuler' }, { label: 'Se connecter', primary: true, run: () => { window.open('compte.html#connexion', '_blank', 'noopener'); return false; } }],
      onClose: () => window.removeEventListener('focus', back),
    });
    const back = () => void account.refresh().then((me) => {
      if (!me || !box.open) return;
      box.close();
      then?.();
    });
    window.addEventListener('focus', back);
  }

  syncHeader();

  // ------------------------------------------------------------ l'adresse demandée

  const query = new URLSearchParams(location.search);
  const file = query.get('fichier');
  if (file) void open(file, query.get('version'));
}
