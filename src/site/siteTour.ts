// La visite guidée de l'étude de site (guide.ts) : un chapitre par étape, puis la vue et ce qu'on garde. Le détail d'une étape est dans
// son « ? » (stepTips.ts). Chaque réglage se repère au mot qu'on lit à l'écran ; sans étude ouverte, elle se fait sur l'exemple.

import type { Chapter, Tip } from '../ui/guide.ts';
import type { AnalysisTab } from './SitePage.ts';
import type { StepId } from './steps.ts';

/** `tab` : l'onglet où il est. `open` : le repli s'ouvre. `french` : seulement pour un terrain en France. */
interface TourLine { at: string; says?: string; title: string; text: string; tab?: AnalysisTab; open?: true; french?: true }

/** Par étape : ce qu'elle fait, montré sur son numéro, puis ses réglages. */
export const SITE_TOUR: Readonly<Record<StepId, { title: string; summary: string; what: string; lines: readonly TourLine[] }>> = {
  lieu: {
    title: 'Le lieu', summary: 'Une adresse, ou un clic sur la carte', what: 'Tout part du lieu : le soleil, le relief et les bâtiments voisins sont lus là.',
    lines: [{ at: 'details', says: 'Changer de lieu', open: true, title: 'Une adresse, ou un clic', text: 'Cherchez l’adresse, ou choisissez le terrain sur la carte. Sans adresse, entrez ses coordonnées.' }],
  },
  terrain: {
    title: 'Le terrain', summary: 'Son contour, ou la parcelle du cadastre', what: 'Tracez son contour dans la vue. Sa surface sert à tous les calculs.',
    lines: [{ at: 'button', says: 'Prendre la parcelle du cadastre', french: true, title: 'En France, un seul clic', text: 'Cliquez votre parcelle dans la vue : sa limite est lue au cadastre, sans rien tracer.' }],
  },
  voisinage: {
    title: 'Les voisins', summary: 'Leurs hauteurs, pour leurs ombres', what: 'Les bâtiments autour sont lus tout seuls, avec leur hauteur.',
    lines: [
      { at: '.site-block', says: 'Hauteur supposée', title: 'Vérifiez les hauteurs', text: 'Une couleur pour les hauteurs connues, une autre pour les supposées. Un clic sur un bâtiment corrige la sienne.' },
      { at: 'button', says: 'Ajouter une maquette…', title: 'Une maquette pour voisin', text: 'Ajoutez un fichier Revit ou IFC autour du projet : son ombre compte aussi.' },
    ],
  },
  volumes: {
    title: 'Vos volumes', summary: 'Dessiner, régler, comparer deux idées', what: 'Dessinez vos bâtiments sur le terrain. Surfaces, hauteur et logements suivent aussitôt.',
    lines: [
      { at: '.site-shapes', title: 'Trois façons de dessiner', text: 'Un rectangle en deux clics, un polygone sommet par sommet, ou une barre entre deux points.' },
      { at: '.site-proposals', title: 'Comparez deux idées', text: 'Une proposition par idée : vous passez de l’une à l’autre d’un clic, et le menu en crée d’autres.' },
    ],
  },
  analyses: {
    title: 'Soleil et chiffres', summary: 'Ombres, heures de soleil, surfaces', what: 'Le résultat, en trois onglets.',
    lines: [
      { tab: 'ombres', at: 'button', says: 'Dérouler la journée', title: 'Les ombres, heure par heure', text: 'Choisissez un jour, puis laissez passer la journée. Les solstices sont déjà dans la liste.' },
      { tab: 'soleil', at: '.site-block', says: 'Choisissez un calcul', title: 'Combien de soleil ?', text: 'Les heures de soleil et la lumière du ciel, en couleurs sur les façades et le sol.' },
      { tab: 'chiffres', at: '.site-table', title: 'Les surfaces, côte à côte', text: 'Une colonne par proposition : plancher, emprise, logements. Le tableau se copie vers Excel.' },
    ],
  },
};

interface TourParts {
  /** Le panneau des étapes, la fiche d'un volume, la page entière et son en-tête. */
  panel: HTMLElement;
  sheet: HTMLElement;
  root: HTMLElement;
  viewport: HTMLElement;
  header: HTMLElement;
  steps: HTMLElement;
  help: HTMLElement;
  /** Le fond de carte et la vue 2D, sous la vue. */
  background: HTMLElement;
  flat: HTMLElement;
  goTo(step: StepId): void;
  showTab(tab: AnalysisTab): void;
  /** Choisit le premier volume, ou plus rien : sa fiche s'ouvre ou se ferme. */
  pickVolume(on: boolean): void;
  hasVolume(): boolean;
  /** Ce qui précède cette étape est fait : ses réglages sont là. */
  ready(step: StepId): boolean;
  french(): boolean;
}

const seen = (item: Element): boolean => item.checkVisibility?.() ?? true;

export function siteChapters({ panel, sheet, root, viewport, header, steps, help, background, flat, goTo, showTab, pickVolume, hasVolume, ready, french }: TourParts): Chapter[] {
  const always = () => true;
  const chapter = (step: StepId): Chapter => {
    const { title, summary, what, lines } = SITE_TOUR[step];
    const at = (then?: () => void) => () => { pickVolume(false); goTo(step); then?.(); };
    const tips: Tip[] = [
      { target: () => steps.querySelector('.site-step[aria-current]'), lit: () => panel, side: 'right', show: at(), when: always, title, text: what },
      ...lines.map(({ at: selector, says = '', title: name, text, tab, open, french: only }): Tip => {
        const target = () => [...root.querySelectorAll(selector)].find((item) => seen(item) && (item.textContent ?? '').includes(says));
        return {
          target, lit: () => (selector === '.site-proposals' ? [panel, viewport] : panel), side: 'right', title: name, text,
          when: () => ready(step) && (!only || french()),
          show: at(() => {
            if (tab) showTab(tab);
            const fold = target();
            if (open && fold instanceof HTMLDetailsElement) fold.open = true;
          }),
        };
      }),
    ];
    if (step === 'volumes') {
      tips.splice(2, 0, { target: () => sheet.querySelector('.site-pair'), lit: () => [sheet, viewport], side: 'left', show: () => { goTo(step); pickVolume(true); }, when: hasVolume, title: 'Un volume, sa fiche', text: 'Niveaux, hauteur d’étage, usage. Dans la vue, vous le déplacez en le tirant.' });
    }
    return { id: step, title, summary, tips: () => tips };
  };
  const leave = () => pickVolume(false);
  return [
    {
      id: 'etapes', title: 'Les étapes', summary: 'Du lieu jusqu’au soleil', open: () => { leave(); goTo('lieu'); },
      tips: () => [
        { target: () => steps, side: 'right', show: leave, title: 'Cinq étapes, dans l’ordre', text: 'Le lieu, le terrain, les voisins, vos volumes, puis le soleil et les ombres. Cliquez une étape pour y revenir.' },
        { target: () => help, lit: () => panel, side: 'right', show: leave, title: 'Un doute à une étape ?', text: 'Ce bouton montre, sur place, ce que l’étape a de moins évident.' },
      ],
    },
    chapter('lieu'), chapter('terrain'), chapter('voisinage'), chapter('volumes'), chapter('analyses'),
    {
      id: 'garder', title: 'La vue et le fichier', summary: 'Fond de carte, vue 2D, enregistrer', open: () => { leave(); goTo('volumes'); },
      tips: () => [
        { target: () => background, lit: () => viewport, side: 'above', title: 'Changez le fond', text: 'Une photo, un plan, ou rien, pour ne voir que les volumes et les ombres.' },
        { target: () => flat, lit: () => viewport, side: 'above', title: 'Vu de dessus', text: 'Le plan, nord en haut. Un autre clic revient en 3D.' },
        { target: () => header.querySelector('.header-more .menu-trigger'), side: 'below', title: 'Enregistrer, exporter', text: 'Ce menu enregistre l’étude dans un fichier, et exporte la proposition en 3D pour l’ouvrir dans la page Maquette.' },
      ],
    },
  ];
}
