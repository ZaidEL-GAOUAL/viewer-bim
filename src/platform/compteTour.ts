// La visite guidée des écrans de compte (guide.ts) : les projets et leurs fichiers, l'entreprise, le compte, le serveur. Chacun a les
// chapitres de ce qu'il peut faire : un membre voit ses collègues, un administrateur règle les profils et les limites.

import type { Chapter, Tip } from '../ui/guide.ts';
import type { CompanyRef } from './contract.ts';

export interface TourParts {
  main: HTMLElement;
  /** Montre l'écran de cette adresse ; tenu quand il est affiché. */
  go(hash: string): Promise<void>;
  /** Un projet à montrer, s'il y en a un, et ce que la personne y fait. */
  project: { id: string; editor: boolean; manage: boolean } | null;
  company: CompanyRef | null;
  /** Sans entreprise, elle peut créer la sienne. */
  mayCreate: boolean;
  /** Elle administre le serveur. */
  server: boolean;
}

const seen = (item: Element): boolean => item.checkVisibility?.() ?? true;

export function compteChapters({ main, go, project, company, mayCreate, server }: TourParts): Chapter[] {
  const find = (selector: string, says = '') => () => [...main.querySelectorAll(selector)].find((item) => seen(item) && (item.textContent ?? '').includes(says));
  const on = (hash: string, selector: string, title: string, text: string, { when = true, says = '', side }: { when?: boolean; says?: string; side?: Tip['side'] } = {}): Tip =>
    ({ target: find(selector, says), show: () => go(hash), when: () => when, title, text, side });
  const inProject = `#/projet/${project?.id}`, inCompany = `#/entreprise/${company?.id}`;
  const manager = company !== null && company.role !== 'member';
  /** La liste des profils et le profil l'un après l'autre (compte.css) : sur la liste, pas de réglage à montrer. */
  const narrow = window.matchMedia('(max-width: 1000px)').matches;
  const create = '.cp-head button.primary, .empty-state button.primary';
  return [
    {
      id: 'projets', title: 'Vos projets', summary: 'Ouvrir, créer',
      tips: () => [
        on('#/', 'table tbody tr', 'Vos projets', 'Ceux où l’on vous a ajouté, et les vôtres. Un clic ouvre le projet, avec ses fichiers et ses personnes.', { when: project !== null }),
        on('#/', create, 'Créez un projet', 'Il réunit maquettes, documents et observations, avec les personnes qui y travaillent.'),
        on('#/', '.empty-state', 'Vos projets arrivent ici', 'Dès qu’un collègue vous ajoute au sien, il apparaît dans cette liste.', { when: project === null && find(create)() === undefined }),
      ],
    },
    {
      id: 'projet', title: 'Dans un projet', summary: 'Fichiers, versions, personnes', when: () => project !== null,
      tips: () => [
        on(inProject, create, 'Déposez vos fichiers', 'Maquettes, plans, documents. Le même nom fait une nouvelle version ; l’ancienne est gardée.', { when: project!.editor }),
        on(inProject, 'table tbody tr', 'Ouvrez, reprenez', 'Une maquette s’ouvre d’un clic. Le menu de la ligne télécharge le fichier et montre ses versions.', { when: find('.cp-drop')() !== undefined }),
        on(inProject, '.cp-head a[href^="chantier.html"]', 'Le chantier de ce projet', 'Ses observations, ses photos et ses plans sont dans la page Chantier.'),
        project!.manage
          ? on(`${inProject}/personnes`, create, 'Choisissez qui y travaille', 'Ajoutez un collègue, ou une personne extérieure : elle ne verra que ce projet.')
          : on(`${inProject}/personnes`, 'table tbody tr', 'Qui voit ce projet', 'Les personnes, leur rôle, et d’où vient leur accès.'),
        on(`${inProject}/reglages`, '.cp-fold', 'Seulement les outils utiles', 'Un outil fermé ici disparaît pour tout le monde, quand ce projet est ouvert.', { when: project!.manage, says: 'Outils de ce projet' }),
      ],
    },
    {
      id: 'entreprise', title: 'Travailler à plusieurs', summary: 'Créer une entreprise', when: () => company === null && mayCreate,
      tips: () => [on('#/entreprise', '.empty-state button', 'Créez votre entreprise', 'Elle réunit vos collègues et leurs projets. Vous choisissez les outils de chacun.')],
    },
    {
      id: 'personnes', title: 'Vos collègues', summary: manager ? 'Inviter, donner un profil' : 'Qui travaille avec vous', when: () => company !== null,
      tips: () => (manager ? [
        on(`${inCompany}/personnes`, create, 'Invitez vos collègues', 'Chacun crée son compte avec un lien. Son profil se choisit dans l’invitation.'),
        on(`${inCompany}/personnes`, '.cp-people select', 'Changez un profil ici', 'Choisissez dans la ligne de la personne : c’est enregistré aussitôt.'),
      ] : [
        on(`${inCompany}/personnes`, 'table tbody tr', 'Qui travaille avec vous', 'Vos collègues, leur profil et leurs équipes. Votre administrateur les invite et choisit leurs outils.'),
        on(`${inCompany}/equipes`, 'table tbody tr', 'Vos équipes', 'Être dans une équipe donne accès à tous ses projets.'),
      ]),
    },
    {
      id: 'profils', title: 'Les profils', summary: 'Quels outils pour quel métier', when: () => manager,
      tips: () => [
        on(`${inCompany}/profils`, '.cp-picks, .cp-head button.primary', 'Un profil par métier', 'Architecte, conducteur de travaux… Chaque profil réunit les outils d’une sorte de personne.', { side: 'right' }),
        on(`${inCompany}/profils`, '.cp-editor .segmented', 'Dans la barre, ou à portée', '« Dans la barre » : l’outil est là au départ. « Disponible » : il attend dans « Plus d’outils ». « Fermé » : il n’existe pas.', { says: 'Disponible', when: !narrow }),
      ],
    },
    {
      id: 'equipes', title: 'Les équipes', summary: 'Un accès pour plusieurs personnes', when: () => manager,
      tips: () => [on(`${inCompany}/equipes`, create, 'Une équipe, plusieurs projets', 'Donnez accès à un projet à toute une équipe à la fois, au lieu d’ajouter chacun.')],
    },
    {
      id: 'suivi', title: 'Espace et activité', summary: 'Espace, jetons, qui a fait quoi', when: () => manager,
      tips: () => [
        on(`${inCompany}/consommation`, '.cp-meters', 'Où vous en êtes', 'L’espace des fichiers et les jetons de l’assistant, puis le détail par personne et par projet.'),
        on(`${inCompany}/activite`, '.cp-filters', 'Qui a fait quoi', 'Dépôts, invitations, changements de droits : les douze derniers mois, par personne et par projet.'),
      ],
    },
    {
      id: 'reglages', title: 'Régler l’entreprise', summary: 'Assistant IA, outils, limites', when: () => manager,
      tips: () => [
        on(`${inCompany}/reglages`, 'label', 'L’assistant IA', company?.aiEnabled ? 'Il est ouvert à vos collègues. Cet interrupteur le ferme pour toute l’entreprise.' : 'Il est fermé au départ, car les questions partent à un service d’IA. Cet interrupteur l’ouvre.', { says: 'Assistant IA' }),
        on(`${inCompany}/reglages`, '.cp-fold', 'Les outils de tous', 'Un outil fermé ici disparaît pour toute l’entreprise, quel que soit le profil.', { says: 'Outils de l’entreprise' }),
        on(`${inCompany}/reglages`, '.cp-fold', 'Gardez la main', 'Fixez un maximum de jetons et d’espace. Vous êtes prévenu à 80\u00a0%.', { says: 'Limites' }),
      ],
    },
    {
      id: 'compte', title: 'Votre compte', summary: 'Nom, consommation, mot de passe',
      tips: () => [
        on('#/compte', '.cp-card', 'Votre nom', 'Il signe vos observations, vos commentaires et vos dépôts.', { says: 'Vous' }),
        on('#/compte', '.cp-meters', 'Ce que vous utilisez', 'Vos jetons de l’assistant ce mois-ci, et la taille des fichiers que vous avez déposés.'),
        on('#/compte', '.cp-fold', 'Un appareil perdu ?', 'Changez le mot de passe ici : vos autres appareils sont déconnectés.', { says: 'Mot de passe' }),
      ],
    },
    {
      id: 'serveur', title: 'Le serveur', summary: 'Comptes à valider, maximums', when: () => server,
      tips: () => [
        on('#/serveur/comptes', 'table tbody tr', 'Les comptes du serveur', 'Validez une demande, suspendez un compte, ou refaites un lien de mot de passe.'),
        on('#/serveur/entreprises', 'table tbody tr', 'Les maximums', 'Pour chaque entreprise : l’espace et les jetons à ne pas dépasser. Vous ne voyez pas ses projets.'),
      ],
    },
  ];
}
