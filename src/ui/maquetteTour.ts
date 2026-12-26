// La visite guidée de la page Maquette (guide.ts) : chaque outil que cette personne a, un conseil chacun, puis la vue, la fiche et ce
// qu'on emporte. Le détail d'un outil est dans son « ? » (toolTips.ts). Un réglage se repère, comme là-bas, au mot qu'on lit à l'écran.

import type { App } from './App.ts';
import type { Chapter, Side, Tip } from './guide.ts';
import type { Shell } from './Shell.ts';
import type { ViewTools } from './ViewTools.ts';

/** Un outil, et le conseil posé dans son panneau. `aside` : l'ouvrir changerait la vue, on le montre à sa place dans la liste. */
export interface TourTool { tool: string; at?: string; says?: string; title: string; text: string; aside?: true }

export const TOUR_TOOLS: Readonly<Record<'presenter' | 'controler' | 'chiffrer' | 'garder', readonly TourTool[]>> = {
  presenter: [
    { tool: 'vues', at: 'button', says: 'Enregistrer cette vue', title: 'Vues : gardez un point de vue', text: 'La caméra, les coupes, les couleurs et ce qui est masqué. Un clic y revient, en réunion par exemple.' },
    { tool: 'couleurs', at: '.field, .tool-field', says: 'Selon la propriété', title: 'Couleurs et filtres', text: 'Colorez par niveau, matériau ou phase. Vous ne montrez que ce qui vous intéresse.' },
    { tool: 'carte', title: 'Carte : le vrai terrain', text: 'La maquette se pose à son adresse, au milieu des bâtiments voisins.', aside: true },
  ],
  controler: [
    { tool: 'livraison', at: '.file-cards', title: 'Contrôle avant livraison', text: 'Comparez le fichier Revit et son export IFC : ce qui manque, et où le corriger. Le rapport part en PDF.' },
    { tool: 'exigences', at: '.field, .tool-field', says: 'Règles', title: 'Exigences du client', text: 'Une liste de propriétés à avoir, ou un fichier IDS : les éléments en défaut sont montrés dans la vue.' },
    { tool: 'conflits', at: 'button', says: 'Chercher les conflits', title: 'Conflits', text: 'Trouvez ce qui se croise, une gaine et une poutre par exemple. Un clic mène à l’endroit.' },
    { tool: 'comparaison', at: 'button', says: 'Choisir l’autre version…', title: 'Comparer deux versions', text: 'Ajouts, suppressions et modifications prennent chacun une couleur.' },
  ],
  chiffrer: [
    { tool: 'quantites', at: 'button', says: 'Exporter vers Excel', title: 'Quantités', text: 'Longueurs, surfaces et volumes, mesurés sur la forme. Le tableau part vers Excel.' },
    { tool: 'planning', at: '.dock-row', says: 'Dérouler le planning', title: 'Planning 4D', text: 'Le chantier avance sous vos yeux, d’après vos dates. Vous pouvez aussi découper une dalle, ou dessiner des zones.' },
    { tool: 'maquettes', at: 'button', says: 'Ajouter une maquette…', title: 'Plusieurs maquettes', text: 'Réunissez l’architecture, la structure et les fluides. Chacune se masque d’un clic.' },
  ],
  garder: [
    { tool: 'observations', at: 'button', says: 'Noter une observation', title: 'Observations', text: 'Notez un problème à l’endroit exact, avec une image. Il se suit ensuite dans la page Chantier.' },
    { tool: 'exporter', at: '.dock-row', title: 'Exporter', text: 'Un plan PDF à l’échelle, des lignes DXF, la maquette 3D ou ses propriétés.' },
  ],
};

interface TourParts {
  app: App;
  shell: Shell;
  viewTools: ViewTools;
  walk: HTMLElement;
  viewport: HTMLElement;
  /** La fiche de l'élément choisi. */
  sheet: HTMLElement;
  header: HTMLElement;
  /** Téléphone : le panneau couvre la maquette, et la fiche prend sa place. */
  phone(): boolean;
  /** Montre la fiche de l'élément choisi, quand la fenêtre étroite ne la montre pas d'office. */
  showSheet(): void;
}

const seen = (item: Element): boolean => item.checkVisibility?.() ?? true;

export function maquetteChapters({ app, shell, viewTools, walk, viewport, sheet, header, phone, showSheet }: TourParts): Chapter[] {
  const touch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const inDock = (at: string, says = '') => [...shell.dock.querySelectorAll(at)].find((item) => seen(item) && (item.textContent ?? '').includes(says));
  const dock = () => shell.dock, view = () => viewport, always = () => true;
  const has = (id: string) => () => shell.has(id);
  /** La vue seule : sur un téléphone, le panneau se replie. */
  const showView = () => { if (phone()) shell.setVisible(false); };
  const label = (id: string) => shell.labelOf(id);
  /** Un outil à sa place : son bouton dans la barre, sinon sa ligne dans « Plus d'outils ». */
  const place = (id: string) => [shell.button(id), inDock('.more-line', label(id))].find((item) => item && seen(item));

  const toolTip = ({ tool, at = '', says, title, text, aside }: TourTool): Tip => (aside
    ? { target: () => place(tool), lit: () => (shell.shown === 'plus' ? shell.dock : null), show: () => { const own = shell.button(tool); if (!own || !seen(own)) shell.open('plus'); }, when: has(tool), side: 'right', title, text }
    : { target: () => inDock(at, says), lit: dock, show: () => shell.open(tool), when: has(tool), side: 'right', title, text });
  const tools = (id: keyof typeof TOUR_TOOLS) => TOUR_TOOLS[id].filter(({ tool }) => shell.has(tool)).map(toolTip);
  const some = (id: keyof typeof TOUR_TOOLS) => () => TOUR_TOOLS[id].some(({ tool }) => shell.has(tool));
  /** Ce que le sommaire annonce : les outils de ce chapitre que cette personne a. */
  const names = (id: keyof typeof TOUR_TOOLS) => TOUR_TOOLS[id].filter(({ tool }) => shell.has(tool)).map(({ tool }) => shell.shortOf(tool)).join(', ');

  /** L'élément que la visite choisit pour montrer sa fiche ; elle le relâche en passant à la suite. */
  let picked = false;
  const pick = () => {
    if (app.selection.size === 0) {
      const index = app.exampleElement();
      if (index === null) return;
      picked = true;
      app.select([index], 'panel');
    }
    showSheet();
  };
  const release = () => {
    if (picked) app.select([], 'panel');
    picked = false;
  };
  const above = (target: () => Element | null, title: string, text: string): Tip => ({ target, lit: view, side: 'above' as Side, show: () => { release(); showView(); }, when: always, title, text });

  return [
    {
      id: 'outils', title: 'Vos outils', summary: 'La barre, l’épingle et l’aide', open: release,
      tips: () => [
        { target: () => [...shell.rail.querySelectorAll('.rail-item')], side: 'right', show: showView, title: 'Vos outils', text: 'Un clic ouvre un outil, un autre clic le referme.' },
        { target: () => inDock('.more-line .icon-button') ?? inDock('.dock-intro'), lit: dock, side: 'right', show: () => shell.open('plus'), when: always, title: 'Choisissez les vôtres', text: 'L’épingle ajoute un outil à votre barre. La croix, sur son bouton, le retire.' },
        { target: () => shell.help, lit: dock, side: 'right', show: () => shell.open('explorer'), when: always, title: 'Un doute sur un outil ?', text: 'Ce bouton montre, sur place, ce que l’outil a de moins évident.' },
      ],
    },
    {
      id: 'assistant', title: 'L’assistant IA', summary: 'Demander en français', when: has('assistant'), open: release,
      tips: () => [
        { target: () => [...shell.dock.querySelectorAll('.assistant-input > *')], lit: dock, side: 'right', show: () => shell.open('assistant'), when: always, title: 'Demandez-le en français', text: '« Masque les murs », « combien de portes au niveau 1 ? » : l’assistant répond, ou le fait dans la maquette.' },
        { target: () => inDock('.assistant-suggestions') ?? inDock('.assistant-foot'), lit: dock, side: 'right', show: () => shell.open('assistant'), when: always, title: 'Rien n’est définitif', text: 'Commencez par un exemple. Chaque action de l’assistant a son bouton « Annuler ».' },
      ],
    },
    {
      id: 'elements', title: 'Trouver un élément', summary: 'La liste, la fiche, isoler, masquer', open: release,
      tips: () => [
        { target: () => inDock('.tree-by'), lit: dock, side: 'right', show: () => { release(); shell.open('explorer'); }, when: always, title: 'Cherchez dans la liste', text: 'Elle se range par niveau, par type, ou par toute propriété de la maquette. Un clic choisit, l’œil masque.' },
        above(() => viewTools.choose, touch ? 'Ou touchez-le dans la vue' : 'Ou cliquez-le dans la vue', `Sa fiche s’ouvre. ${touch ? 'Touchez à côté pour la fermer.' : 'Échap la ferme.'}`),
        { target: () => sheet.querySelector('.property-edit-cell') ?? sheet.querySelector('.key-facts'), lit: () => sheet, side: 'left', show: pick, when: () => app.selection.size > 0 || app.exampleElement() !== null, title: 'La fiche de l’élément', text: 'Type, niveau, dimensions, matériaux. Une valeur se corrige ici ; le fichier d’origine n’est pas touché.' },
        { target: () => viewTools.actions, lit: () => [viewport, sheet], side: 'above', show: pick, when: () => app.selection.size > 0 || app.exampleElement() !== null, title: 'Isolez, masquez', text: `« Isoler » ne garde que lui. « Masquer » montre ce qu’il y a derrière.${shell.has('observations') ? ' « Observation » y note un problème.' : ''}` },
      ],
    },
    {
      id: 'vue', title: 'Dans la vue 3D', summary: 'Mesurer, couper, vue 2D, visite à pied', open: release,
      tips: () => [
        above(() => viewTools.frame, 'Tournez, approchez', touch ? 'Un doigt tourne, deux doigts déplacent ou approchent. « Recentrer » ramène toute la maquette.' : 'Clic gauche pour tourner, clic droit pour déplacer, molette pour approcher. « Recentrer » ramène toute la maquette.'),
        above(() => viewTools.measure, 'Mesurez', 'Une distance, une surface, un volume, ou toutes les cotes d’un élément.'),
        above(() => viewTools.cut, 'Coupez', 'Choisissez une surface : la coupe s’y pose. Tirez sa flèche bleue pour la déplacer.'),
        { ...above(() => viewTools.flat, 'Passez en plan', 'La vue 2D montre une face, un côté ou le dessus, sans perspective : idéal pour un plan à l’échelle.'), when: () => !viewTools.flat.hidden },
        above(() => walk, 'Visitez à pied', 'Marchez dans la maquette, à hauteur d’yeux, comme sur place.'),
      ],
    },
    { id: 'presenter', title: 'Présenter', summary: names('presenter'), when: some('presenter'), open: release, tips: () => tools('presenter') },
    { id: 'controler', title: 'Contrôler', summary: names('controler'), when: some('controler'), open: release, tips: () => tools('controler') },
    { id: 'chiffrer', title: 'Chiffrer et planifier', summary: names('chiffrer'), when: some('chiffrer'), open: release, tips: () => tools('chiffrer') },
    {
      id: 'garder', title: 'Garder et partager', summary: 'Observations, exports, enregistrer', open: release,
      tips: () => [
        ...tools('garder'),
        // Sur une installation, avec un compte.
        { target: () => header.querySelector('[data-module="fichiers"]'), side: 'below', title: 'Gardez-la dans un projet', text: 'La maquette et vos modifications y restent, pour vous et pour les personnes du projet.' },
        { target: () => header.querySelector('.header-more .menu-trigger'), side: 'below', show: showView, title: 'Le menu du fichier', text: 'Ouvrir, ajouter une maquette, enregistrer vos modifications, revenir au fichier d’origine, changer de thème.' },
      ],
    },
  ];
}
