// Le « ? » de l'étude de site : ce que chaque étape a de moins évident (même règle que ui/toolTips.ts, vérifiée par le même test).

import type { ToolLine } from '../ui/toolTips.ts';
import type { StepId } from './steps.ts';

export const STEP_LINES: Readonly<Record<StepId | 'depart', readonly ToolLine[]>> = {
  depart: [
    { at: '.field', says: 'Adresse du projet', title: 'Une adresse, ou un clic', text: 'Cherchez l’adresse, ou cliquez votre terrain sur la carte. Un repère montre le lieu avant de commencer.' },
    { at: 'summary', says: 'Entrer des coordonnées', title: 'Un terrain sans adresse ?', text: 'Donnez sa latitude et sa longitude ici, en degrés avec des décimales.' },
    { at: '.site-block', says: 'Vos études', title: 'Elles restent dans ce navigateur', text: 'Un autre ordinateur ne les voit pas. Pour en partager une, « Enregistrer l’étude » en fait un fichier.' },
  ],
  lieu: [
    { at: 'summary', says: 'Coordonnées et altitude', title: 'Le lieu exact', text: 'Votre terrain, ses voisins et le soleil partent de ce point. Corrigez-le ici s’il est à côté.' },
    { at: 'summary', says: 'Heure du site', title: 'L’heure des ombres', text: 'Elle est trouvée d’après le lieu, heure d’été comprise. À changer seulement si l’heure légale est différente.' },
  ],
  terrain: [
    { at: 'button', says: 'Tracer le terrain', title: 'Un clic par sommet', text: 'Entrée ferme le contour, Retour arrière enlève le dernier point, et Maj trace droit.', touch: 'Un point de trop ? « Enlever le point » est posé sur la vue. « Fermer » termine le contour.' },
    { at: 'button', says: 'Retracer', title: 'Recommencez quand vous voulez', text: 'Entrée ferme le contour, Retour arrière enlève le dernier point, et Maj trace droit.', touch: 'Un point de trop ? « Enlever le point » est posé sur la vue. « Fermer » termine le contour.' },
    { at: 'button', says: 'Prendre la parcelle du cadastre', title: 'En France, un seul clic', text: 'Cliquez votre parcelle dans la vue : sa limite est lue au cadastre, sans rien tracer.' },
  ],
  voisinage: [
    { at: '.site-block', says: 'Hauteur supposée', title: 'Deux couleurs, deux sûretés', text: 'Personne n’a noté les hauteurs supposées. Cliquez ces bâtiments dans la vue pour les corriger : leur ombre en dépend.' },
    { at: '.site-block', says: 'Maquettes autour du projet', title: 'Un voisin déjà en maquette ?', text: 'Ajoutez son fichier Revit ou IFC : son ombre sera plus juste qu’un simple bloc.' },
    { at: 'summary', says: 'Rayon et sources', title: 'Regardez plus loin', text: 'En hiver, un immeuble éloigné peut faire de l’ombre. Augmentez le rayon, puis relisez les voisins.' },
  ],
  volumes: [
    { at: '.site-block', says: 'Volumes', title: 'Un volume s’ouvre d’un clic', text: 'Niveaux, hauteur d’étage, usage : les surfaces suivent aussitôt. Dans la vue, vous le déplacez en le tirant.' },
    { at: '.site-shapes', title: 'Trois façons de dessiner', text: 'La barre se trace par ses deux bouts, avec une largeur fixe. Le polygone prend un clic par sommet.' },
    { at: '.site-block', says: 'Maquettes du projet', title: 'Votre maquette sur le terrain', text: 'Elle fait de l’ombre, mais ses surfaces ne comptent pas dans les chiffres : seuls les volumes dessinés y sont.' },
    { at: '.site-proposals', title: 'Comparez deux idées', text: 'Dans ce menu, dupliquez la proposition et changez la copie. Vous passez ensuite de l’une à l’autre d’un clic.' },
  ],
  analyses: [
    { at: '.field', says: 'Jour', title: 'Les jours qui comptent', text: 'Les solstices et les équinoxes sont déjà dans la liste. En France, celui de décembre donne les ombres les plus longues.' },
    { at: '.tab', says: 'Soleil et ciel', title: 'Lisez chaque point', text: 'Lancez un calcul, puis passez sur la vue : la valeur du point s’affiche. Le seuil compte les points assez éclairés.' },
    { at: '.tab', says: 'Chiffres', title: 'Le tableau des surfaces', text: 'Il se copie vers Excel. La taille d’un logement, le rendement et les usages se changent dans « Réglages du calcul ».' },
    { at: 'button', says: 'Enregistrer l’étude', title: 'Gardez-en un fichier', text: 'L’étude n’est gardée que dans ce navigateur. Le fichier se rouvre ailleurs, ou se partage.' },
  ],
};
