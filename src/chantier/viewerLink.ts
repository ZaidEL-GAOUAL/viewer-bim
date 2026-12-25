// Dans le viewer, menu « Chantier » : « Projet du suivi de chantier ». Lier la maquette ouverte à un projet du suivi de chantier
// (chantier.html) : ses observations deviennent celles du projet, gardées sur l'appareil et envoyées avec lui. Sans lien, rien
// ne change (observations en fichiers seulement). Tout le reste (magasin, serveur) est chargé à la demande, par link.ts : le
// bundle du viewer ne porte que ce petit module.

import type { App } from '../ui/App.ts';
import { h, stored } from '../ui/dom.ts';
import type { MenuCard } from '../ui/Shell.ts';

const linkKey = (fileName: string): string => `viewer-bim.chantier.projet.${fileName}`;

/**
 * Le projet où vont les observations de la maquette ouverte. Venue d'un projet du serveur, c'est celui-là et lui seul ; sinon,
 * celui choisi ici, gardé dans ce navigateur par le nom du fichier.
 */
export function linkedProject(app: Pick<App, 'fileName' | 'serverProject'>): string | null {
  const project = app.serverProject;
  return project === undefined ? stored.get(linkKey(app.fileName)) : project;
}
export function linkProject(app: App, projectId: string | null): void {
  const file = app.serverProject === undefined ? undefined : app.sourceFiles.get(app.sourceName);
  if (file) app.setServerProject(file, projectId);
  else stored.set(linkKey(app.fileName), projectId);
}

export function projectCard(app: App, openObservations: () => void): MenuCard {
  const el = h('section', { class: 'card tool-card', attrs: { hidden: '', 'aria-label': 'Projet du suivi de chantier' } });
  let loaded: Promise<typeof import('./link.ts')> | null = null;
  const load = () => (loaded ??= import('./link.ts'));
  const refresh = () => {
    if (!el.hidden) void load().then((module) => module.render(app, el, openObservations));
  };
  // Une maquette liée auparavant : ses observations reviennent avec celles du projet. Une maquette sans lien : celui de la
  // précédente s'arrête. Le fichier est noté juste après l'événement : on regarde ensuite.
  const follow = () => void setTimeout(() => {
    if (!loaded && !(app.model && linkedProject(app))) return;
    void load().then((module) => module.attach(app))
      .catch((error: unknown) => app.toast(`Projet lié : ${error instanceof Error ? error.message : String(error)}`, true))
      .then(refresh);
  });
  app.on('model', follow);
  app.on('project', follow);
  return {
    label: 'Projet du suivi de chantier',
    summary: 'Lier la maquette à un projet : ses observations deviennent celles du projet',
    el,
    toggle(open = el.hidden) {
      el.hidden = !open;
      refresh();
      return open;
    },
  };
}
