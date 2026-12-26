// Ce que chaque outil a de moins évident, en deux à quatre conseils : son « ? », en haut du panneau, les montre contre les vrais
// réglages (guide.ts). On y dit ce qu'un bouton ne dit pas de lui-même : un geste caché, une condition, une suite. Un conseil se repère au
// mot qu'on lit à l'écran ; un réglage absent (rien à montrer encore, outil fermé) n'a pas de conseil. tests/toolTips.test.ts vérifie
// que ces mots existent encore dans les panneaux.

import type { Side, Tip } from './guide.ts';

export interface ToolLine {
  /** Où : un sélecteur dans le panneau, et le texte qui s'y lit s'il ne suffit pas. */
  at: string;
  says?: string;
  title: string;
  text: string;
  /** Un geste de souris ou de clavier. Sur un écran tactile : rien à dire (`null`), ou ceci à la place. */
  touch?: string | null;
}

const FOLD = 'summary', FIELD = '.field, .tool-field';

/** Par entrée de la barre (son identifiant), ou par ligne d'une entrée (son nom). */
export const TOOL_LINES: Readonly<Record<string, readonly ToolLine[]>> = {
  explorer: [
    { at: '.tree-by', title: 'Rangez à votre façon', text: 'Par lot, par matériau, par phase : toute propriété peut ranger la liste, et vous pouvez en mettre plusieurs à la suite.' },
    { at: '.tree-list > .row', title: 'Un clic, deux clics', text: 'Un clic choisit tout le groupe, un double-clic le cadre dans la vue. Avec Ctrl, le clic s’ajoute au choix d’avant.', touch: null },
    { at: '.tree-list > .row .eye', title: 'L’œil masque', text: 'Il masque la ligne ou la fait revenir. Il n’apparaît que lorsque vous passez dessus.', touch: null },
    { at: '.grip', title: 'Élargissez le panneau', text: 'Tirez son bord. Un double-clic dessus lui rend sa largeur de départ.', touch: null },
  ],
  vues: [
    { at: 'button', says: 'Enregistrer cette vue', title: 'Une vue garde tout', text: 'La caméra, les coupes, les couleurs, et ce que vous avez masqué ou isolé. Un clic dessus y revient.' },
    { at: '.view-row .menu-wrap', title: 'Corrigez une vue', text: 'Ce menu la remplace par ce que vous voyez, la renomme ou change sa place.' },
    { at: '.views-list', title: 'Avant de fermer la page', text: 'Vos vues partent avec vos modifications : dans « Exporter », choisissez « Enregistrer mes modifications ».' },
  ],
  assistant: [
    { at: '.assistant-suggestions', title: 'Commencez par un exemple', text: 'Colorer, masquer, isoler, compter : il agit sur la maquette, et chaque action a son bouton « Annuler ».' },
    { at: '.assistant-input textarea', title: 'Parlez de ce que vous avez choisi', text: 'Choisissez des éléments dans la vue, puis écrivez « la sélection » : « colorie la sélection en bleu ».' },
    { at: '.assistant-foot', title: 'Ce qui part, ce qui reste', text: 'Vos questions partent au service d’IA, jamais le fichier entier. Une modification de beaucoup d’éléments vous est montrée avant.' },
  ],
  livraison: [
    { at: '.file-cards', title: 'Le Revit, puis son IFC', text: 'Ouvrez d’abord le fichier Revit, puis choisissez ici l’IFC que vous allez envoyer. Ils sont comparés élément par élément.' },
    { at: '.file-card', says: 'Valeurs demandées', title: 'Ce que le client demande', text: 'Une liste que vous pouvez modifier, ou son fichier IDS. Une valeur vide dans l’IFC est signalée.' },
    { at: FOLD, says: 'Noms différents entre Revit et l’IFC', title: 'Trop de valeurs manquantes ?', text: 'L’export IFC renomme parfois les propriétés. Dites ici laquelle correspond à laquelle, puis relancez.' },
    { at: 'button', says: 'Contrôler', title: 'Un résultat utile dans Revit', text: 'Il donne les numéros à coller dans Revit pour retrouver les éléments, et un rapport PDF à joindre à l’envoi.' },
  ],
  couleurs: [
    { at: FIELD, says: 'Selon la propriété', title: 'Tout part d’une propriété', text: 'Niveau, matériau, phase, coupe-feu : ses valeurs s’affichent dessous, avec leur nombre d’éléments.' },
    { at: '.check', says: 'Une couleur par valeur', title: 'Une couleur par valeur', text: 'Chaque valeur prend la sienne. Cliquez la pastille pour en changer, ou l’œil pour masquer.' },
    { at: FOLD, says: 'Règles sur mesure', title: 'Colorez selon une condition', text: 'Par exemple « Résistance au feu = REI 120 » en rouge. Si deux règles se contredisent, celle du bas l’emporte.' },
  ],
  exporter: [
    { at: '.dock-row', says: 'Plan PDF', title: 'Pour un plan à l’échelle', text: 'Passez d’abord en « Vue 2D », ou ouvrez un plan dans « Vues ». Une vue en perspective n’a pas d’échelle.' },
    { at: '.dock-row', says: 'Lignes DXF', title: 'Il faut un plan ou une coupe', text: 'Ouvrez d’abord un plan dans « Vues », ou une coupe vue de face : ce sont ses lignes qui partent en DXF.' },
    { at: 'button', says: 'Enregistrer mes modifications', title: 'Vos changements, à part', text: 'Le fichier d’origine n’est jamais touché. Rouvrez-le avec ce petit fichier pour tout retrouver.' },
  ],
  conflits: [
    { at: '.tool-field', says: 'Entre', title: 'Deux ensembles à croiser', text: 'Les gaines d’un côté, les poutres de l’autre, par exemple. Plus le choix est précis, plus la liste est courte.' },
    { at: FOLD, says: 'Réglages', title: 'Trop de résultats ?', text: 'Relevez la tolérance : un contact de quelques millimètres ne compte plus. Vous pouvez aussi écarter des éléments.' },
    { at: 'button', says: 'Chercher les conflits', title: 'Un clic mène au conflit', text: 'Chaque résultat cadre les deux éléments et coupe autour d’eux. Vous pouvez en faire des observations.' },
  ],
  quantites: [
    { at: FIELD, says: 'Éléments à mesurer', title: 'Mesurez une partie seulement', text: 'Choisissez d’abord des éléments dans la vue. Sinon, tout ce qui est affiché est mesuré.' },
    { at: 'button', says: 'Exporter vers Excel', title: 'Mesuré sur la forme', text: 'Portes et fenêtres sont déduites. Un écart avec Revit vient de là : ce ne sont pas ses paramètres.' },
    { at: FOLD, says: 'Écrire dans les propriétés', title: 'Gardez-les dans la maquette', text: 'Les quantités deviennent des propriétés, que les couleurs, les filtres et les exports peuvent lire.' },
  ],
  maquettes: [
    { at: 'button', says: 'Ajouter une maquette…', title: 'Elles se placent par leurs coordonnées', text: 'Si l’une arrive décalée, les fichiers n’ont pas le même point de base : corrigez-le à l’export.' },
    { at: '.view-row', title: 'Le nom et l’œil', text: 'Un clic sur le nom cadre cette maquette. L’œil la masque entière.' },
  ],
  comparaison: [
    { at: 'button', says: 'Choisir l’autre version…', title: 'Deux versions du même fichier', text: 'L’une est ouverte, choisissez l’autre ici. Ajouts, suppressions et modifications prennent chacun une couleur.' },
    { at: FOLD, says: 'Réglages', title: 'Trop de différences ?', text: 'Ignorez les propriétés qui changent à chaque export, comme les dates. « Date* » les prend toutes.' },
  ],
  exigences: [
    { at: FIELD, says: 'Règles', title: 'Comment écrire une règle', text: '« Catégorie = Mur -> Résistance au feu » : tous les murs doivent avoir cette propriété. « * » veut dire tous les éléments.' },
    { at: 'button', says: 'Ouvrir un fichier IDS…', title: 'Vous avez reçu un fichier IDS ?', text: 'C’est le format commun pour demander des propriétés. Il se vérifie tel quel, à la place des règles.' },
    { at: 'button', says: 'Vérifier', title: 'Corrigez sur place', text: 'Dans le résultat, « Remplir » écrit une valeur dans tous les éléments en défaut à la fois.' },
  ],
  'Découpage en pièces': [
    { at: '.split-card', title: 'Quatre étapes, sans risque', text: 'Quoi couper, comment, où, puis un aperçu en couleurs. Rien n’est créé avant le bouton « Découper ».' },
    { at: '.split-existing', title: 'Les pièces restent liées', text: 'Elles gardent les propriétés de l’original. Retirez le découpage : l’original revient.' },
  ],
  Zones: [
    { at: 'button', says: 'Dessiner une', title: 'Vu de dessus', text: 'La vue passe en plan le temps du tracé, puis revient. Fermez la zone en cliquant son premier point.' },
    { at: '.tool-block', says: 'Écrire le nom de la zone dans', title: 'La zone devient une propriété', text: 'Son nom s’écrit dans les éléments : vous pouvez ensuite colorer, filtrer ou compter par zone.' },
  ],
  planning: [
    { at: '.dock-row', says: 'Dérouler le planning', title: 'Il lui faut des dates', text: 'Un fichier de planning, ou deux propriétés de la maquette qui donnent le début et la fin.' },
    { at: '.dock-row', says: 'Découpage en pièces', title: 'Une dalle, plusieurs coulages', text: 'Coupez un élément en pièces : chacune a ses quantités, et sa place dans le planning.' },
    { at: '.dock-row', says: 'Zones', title: 'Le chantier par zones', text: 'Dessinez-les vues de dessus. Chaque élément prend le nom de la zone qui le couvre le plus.' },
  ],
  observations: [
    { at: 'button', says: 'Noter une observation', title: 'Elle garde ce que vous voyez', text: 'La vue, la coupe et une image. Qui l’ouvre se retrouve exactement au même endroit.' },
    { at: 'button', says: 'Ouvrir un BCF…', title: 'Avec les autres logiciels', text: 'Le BCF est leur format commun : ouvrez celui d’un collègue, ou envoyez le vôtre avec « Exporter ».' },
    { at: '.dock-row', says: 'Projet du suivi de chantier', title: 'Suivez-les sur place', text: 'Reliées à un projet, les observations se retrouvent dans la page Chantier, sur un téléphone aussi.' },
  ],
  carte: [
    { at: 'button', says: 'd’un clic', title: 'Deux gestes', text: 'Ce bouton, puis l’endroit sur la carte : la maquette s’y centre, posée au sol.' },
    { at: '.map-place .menu-wrap', title: 'Elle flotte, ou s’enfonce ?', text: 'Dans ce menu, « Poser au sol » lui donne l’altitude du terrain.' },
    { at: '.map-body', says: 'Fond de carte', title: 'La carte reste ouverte', text: 'Un autre outil peut s’ouvrir par-dessus. Pour la quitter, fermez ce panneau avec la croix.' },
  ],
  coupes: [
    { at: 'button', says: 'Couper sur une surface', title: 'Cliquez une surface', text: 'La coupe s’y pose et retire ce qui est devant. Tirez ensuite la flèche bleue dans la vue pour la déplacer.' },
    { at: '.menu-wrap', says: 'Autre coupe', title: 'Ou partez d’un niveau', text: 'Ce menu coupe aussi à la verticale, ou à travers les éléments choisis.' },
    { at: '.section-block', says: 'Boîte de coupe', title: 'Une boîte autour d’un élément', text: 'Choisissez-le, ouvrez la boîte, puis « Autour de la sélection » : le reste disparaît.' },
  ],
};

/** Ce que la fiche d'un élément a de moins évident. */
export const SHEET_LINES: readonly ToolLine[] = [
  { at: '.property-edit-cell', title: 'Une valeur se change ici', text: 'Cliquez-la et tapez. Avec plusieurs éléments choisis, elle s’écrit dans tous à la fois.' },
  { at: 'dt.locked', title: 'Une ligne sans champ', text: 'Elle vient du fichier et identifie l’élément : elle ne se modifie pas.' },
  { at: FOLD, says: 'Ajouter une propriété', title: 'Ajoutez les vôtres', text: 'Un nom et une valeur suffisent. « Chantier / Équipe » la range sous « Chantier ».' },
];

/** Les conseils de ces lignes, cherchés dans le panneau à chaque image ; le voile le laisse clair, la carte se pose à côté.
 * `around` : où chercher, quand un conseil porte aussi sur la vue. */
export function tipsIn(panel: HTMLElement, lines: readonly ToolLine[], side: Side = 'right', around = panel): Tip[] {
  const seen = (item: Element) => item.checkVisibility?.() ?? true;
  const fingers = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  return lines.filter((line) => !fingers || line.touch !== null).map(({ at, says = '', title, text, touch }) => ({
    target: () => [...around.querySelectorAll(at)].find((item) => seen(item) && (item.textContent ?? '').includes(says)), lit: () => panel, side, title, text: (fingers && touch) || text,
  }));
}
