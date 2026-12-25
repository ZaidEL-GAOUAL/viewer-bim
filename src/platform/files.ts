// Les fichiers d'un projet : déposer, suivre l'envoi, ouvrir, télécharger, versions, corbeille.

import { button, h } from '../ui/dom.ts';
import { labelButton } from '../ui/icons.ts';
import { confirm, dialog, emptyState, field, notice, progress, table, type MenuEntry } from '../ui/kit.ts';
import { api, seg } from './api.ts';
import { FILE_EXTENSIONS, type DownloadLink, type FileVersion, type ProjectFile, type ProjectFileDetail, type ProjectSummary } from './contract.ts';
import { keepOpen, link, messageOf, need } from './forms.ts';
import { bytes, moment } from './format.ts';
import { canManage, lines, openRows, when, type Panel, type Screen } from './screen.ts';
import { saveFile } from './transfer.ts';

/** Ce que la visionneuse sait ouvrir. */
export const MODEL_EXTENSIONS: readonly string[] = ['ifc', 'rvt', 'rfa', 'rte', 'rft', 'glb', 'usdz', 'usda', 'usdc', 'usd'];
export const opensInViewer = (file: Pick<ProjectFile, 'extension'>): boolean => MODEL_EXTENSIONS.includes(file.extension);
/** L'adresse d'une maquette du projet : sa dernière version, ou `version`. Elle se partage : les droits sont revus à l'ouverture. */
export const viewerHref = (fileId: string, version?: string): string => `index.html?fichier=${fileId}${version ? `&version=${version}` : ''}`;
export const extensionOf = (name: string): string => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

export async function filesPanel(screen: Screen, project: ProjectSummary): Promise<Panel> {
  const url = `/projects/${seg(project.id)}/files`;
  const editor = project.role !== 'guest';
  const uploads = h('div', { class: 'cp-uploads', attrs: { 'aria-label': 'Envois', role: 'group' } });
  const input = h('input', { attrs: { type: 'file', multiple: '', hidden: '', accept: FILE_EXTENSIONS.map((extension) => `.${extension}`).join(',') } });
  let trash = false;

  const list = openRows(table<ProjectFile>({
    label: 'Fichiers du projet', rows: null,
    columns: [
      { label: 'Fichier', width: '46%', cell: (file) => lines(opensInViewer(file) && !file.deletedAt ? link(file.name, viewerHref(file.id)) : file.name,
        h('span', { text: `Version ${file.latest.number}${file.latest.changes ? ', avec des modifications' : ''}`, title: file.latest.changes ? `Modifications enregistrées le ${moment(file.latest.changes.updatedAt)} par ${file.latest.changes.updatedBy}` : undefined })) },
      { label: 'Taille', cell: (file) => h('span', { class: 'cp-size', text: bytes(file.latest.size) }) },
      { label: 'Déposé par', cell: (file) => file.latest.createdBy },
      { label: 'Date', cell: (file) => when(file.latest.createdAt) },
    ],
    actions: (file): MenuEntry[] => (file.deletedAt ? [
      ...(editor ? [{ label: 'Restaurer', run: () => act(() => api('POST', `/files/${seg(file.id)}/restore`, {}), `« ${file.name} » est restauré.`) }] : []),
      ...(canManage(project) ? [{ label: 'Supprimer définitivement…', danger: true, run: () => void forever(file) }] : []),
    ] : [
      ...(opensInViewer(file) ? [{ label: 'Ouvrir la maquette', href: viewerHref(file.id) }] : []),
      { label: 'Télécharger', run: () => void download(file.latest.id, screen) },
      { label: 'Versions…', run: () => void versions(file, screen) },
      ...(editor ? [{ label: 'Renommer…', run: () => rename(file) }, { label: 'Mettre à la corbeille', danger: true, run: () => act(() => api('DELETE', `/files/${seg(file.id)}`), `« ${file.name} » est à la corbeille, pour 30 jours.`) }] : []),
    ]),
    empty: emptyState({
      icon: 'file', title: 'Aucun fichier dans ce projet', text: editor ? 'Déposez une maquette, un plan ou un document. Les personnes du projet les retrouvent ici.' : 'Les fichiers déposés par l’équipe apparaîtront ici.',
      actions: editor ? [labelButton('plus', 'Déposer des fichiers…', () => input.click(), { class: 'primary' })] : [],
    }),
  }));
  const trashEmpty = h('div', { class: 'cp-card' }, emptyState({ icon: 'file', title: 'La corbeille est vide', text: 'Un fichier supprimé y reste 30 jours, puis disparaît. Il compte dans l’espace utilisé jusque-là.' }));
  const problem = h('div', { attrs: { role: 'alert' } });
  const load = async () => {
    try {
      const rows = await api<ProjectFile[]>('GET', `${url}${trash ? '?trash=1' : ''}`);
      problem.replaceChildren();
      const none = trash && rows.length === 0;
      // Un projet vide porte déjà le bouton dans son message.
      deposit.hidden = trash || rows.length === 0;
      hint.hidden = trash || rows.length === 0 || !editor;
      list.hidden = none;
      trashEmpty.hidden = !none;
      list.setRows(rows);
    } catch (error) {
      list.setRows([]);
      list.hidden = true;
      problem.replaceChildren(notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void load())] }));
    }
  };
  const act = (run: () => Promise<unknown>, message: string) => void run().then(async () => { await load(); screen.say(message); }, (error: unknown) => screen.say(messageOf(error)));

  const send = (file: File) => {
    if (!FILE_EXTENSIONS.includes(extensionOf(file.name))) {
      const refused = progress({ label: file.name, value: 0, onClose: () => refused.remove() });
      refused.set({ state: 'error', value: 0, detail: 'Ce type de fichier n’est pas accepté dans un projet.' });
      uploads.append(refused);
      return;
    }
    const stop = new AbortController();
    let running = true;
    const row = progress({ label: file.name, value: null, detail: 'Préparation…', onCancel: () => { stop.abort(); row.remove(); }, onRetry: () => { row.remove(); send(file); }, onClose: () => row.remove() });
    uploads.append(row);
    const leaving = (event: BeforeUnloadEvent) => { if (running) event.preventDefault(); };
    window.addEventListener('beforeunload', leaving);
    void saveFile(project.id, file, { signal: stop.signal, onProgress: (done, total) => row.set({ value: total > 0 ? done / total : 1, detail: `${bytes(done)} sur ${bytes(total)}` }) })
      .then(async (saved) => {
        row.set({ state: 'done', value: 1, detail: saved.latest.number > 1 ? `Version ${saved.latest.number} enregistrée.` : 'Enregistré.' });
        await load();
        // Le fichier est dans la liste : l'envoi n'a plus rien à dire.
        setTimeout(() => row.remove(), 6000);
      }, (error: unknown) => {
        if (!stop.signal.aborted) row.set({ state: 'error', detail: messageOf(error) });
      })
      .finally(() => { running = false; window.removeEventListener('beforeunload', leaving); });
  };
  const sendAll = (files: FileList | null | undefined) => { for (const file of files ?? []) send(file); };
  input.addEventListener('change', () => { sendAll(input.files); input.value = ''; });

  const rename = (file: ProjectFile) => {
    const stem = file.extension ? file.name.slice(0, -file.extension.length - 1) : file.name;
    const name = field({ label: 'Nom', value: stem, hint: file.extension ? `L’extension .${file.extension} est gardée.` : undefined, attrs: { maxlength: '200' } });
    dialog({ title: 'Renommer le fichier', body: [name], actions: [{ label: 'Annuler' }, { label: 'Renommer', primary: true, run: keepOpen(async () => {
      await api('PATCH', `/files/${seg(file.id)}`, { name: `${need(name, 'Écrivez un nom.')}${file.extension ? `.${file.extension}` : ''}` });
      await load();
      screen.say('Fichier renommé.');
    }) }] });
  };
  const forever = async (file: ProjectFile) => {
    if (await confirm({ title: `Supprimer « ${file.name} » définitivement ?`, text: 'Toutes ses versions disparaissent. L’espace est rendu tout de suite.', action: 'Supprimer définitivement', danger: true })) act(() => api('DELETE', `/files/${seg(file.id)}/forever`), 'Fichier supprimé définitivement.');
  };

  const title = h('h2', { text: 'Corbeille', attrs: { hidden: '' } });
  const toggle = button('Voir la corbeille', () => {
    trash = !trash;
    toggle.textContent = trash ? 'Revenir aux fichiers' : 'Voir la corbeille';
    title.hidden = !trash;
    drop.classList.toggle('in-trash', trash);
    list.setRows(null);
    void load();
  }, { class: 'quiet' });
  const deposit = labelButton('plus', 'Déposer des fichiers…', () => input.click(), { class: 'primary' });
  const hint = h('p', { class: 'cp-note', text: 'Glissez aussi vos fichiers ici. Le même nom fait une nouvelle version ; l’ancienne est gardée.' });
  const drop = h('div', { class: 'cp-drop' }, input, uploads, problem, h('div', { class: 'cp-bar' }, title, hint, toggle), list, trashEmpty);
  trashEmpty.hidden = true;
  if (editor) {
    const over = (event: DragEvent, on: boolean) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      drop.classList.toggle('over', on);
    };
    drop.addEventListener('dragover', (event) => over(event, true));
    drop.addEventListener('dragleave', (event) => over(event, false));
    drop.addEventListener('drop', (event) => { over(event, false); sendAll(event.dataTransfer?.files); });
  }
  await load();
  return { actions: [editor ? deposit : null], content: [drop] };
}

/** Le navigateur va chercher le fichier au stockage lui-même : rien ne passe en mémoire. */
async function download(versionId: string, screen: Screen, what: '' | '/changes' = ''): Promise<void> {
  try {
    const { url } = await api<DownloadLink>('POST', `/versions/${seg(versionId)}${what}/link`, {});
    location.assign(url);
  } catch (error) {
    screen.say(messageOf(error));
  }
}

async function versions(file: ProjectFile, screen: Screen): Promise<void> {
  try {
    const detail = await api<ProjectFileDetail>('GET', `/files/${seg(file.id)}`);
    dialog({
      title: `Versions de « ${file.name} »`, size: 'l',
      body: [table<FileVersion>({
        label: 'Versions, de la plus récente à la plus ancienne', rows: [...detail.versions].sort((a, b) => b.number - a.number),
        columns: [
          { label: 'Version', width: '50%', cell: (version) => lines(`Version ${version.number}`, version.changes ? `Modifiée le ${moment(version.changes.updatedAt)} par ${version.changes.updatedBy}` : null) },
          { label: 'Déposée par', cell: (version) => version.createdBy },
          { label: 'Date', cell: (version) => when(version.createdAt) },
          { label: 'Taille', cell: (version) => h('span', { class: 'cp-size', text: bytes(version.size) }) },
        ],
        actions: (version) => [
          ...(opensInViewer(file) ? [{ label: 'Ouvrir cette version', href: viewerHref(file.id, version.id) }] : []),
          { label: 'Télécharger', run: () => void download(version.id, screen) },
          ...(version.changes ? [{ label: 'Télécharger les modifications', run: () => void download(version.id, screen, '/changes') }] : []),
        ],
      })],
      actions: [{ label: 'Fermer' }],
    });
  } catch (error) {
    screen.say(messageOf(error));
  }
}
