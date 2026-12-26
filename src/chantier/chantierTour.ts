// La visite guidée du suivi de chantier (guide.ts) : du projet au rapport, dans le projet ouvert s'il contient une observation, sinon dans
// le projet d'exemple (exampleProject.ts). Un invité n'a que les chapitres de ce qu'il peut faire.

import type { Chapter, Tip } from '../ui/guide.ts';
import type { Role } from './rows.ts';

interface TourParts {
  main: HTMLElement;
  sheet: HTMLElement;
  /** La ligne qui dit où en est l'envoi. */
  status: HTMLElement;
  /** Le projet visité, une observation et un plan à montrer. */
  project: string;
  observation: string;
  plan: string | null;
  role: Role;
  /** Relié à un serveur : il y a un envoi, et une équipe à inviter. */
  server: boolean;
  /** Montre cet écran ; tenu quand il est affiché. */
  go(hash: string): Promise<void>;
  report(): HTMLElement | null;
  more(): HTMLElement | null;
}

const seen = (item: Element): boolean => item.checkVisibility?.() ?? true;

export function chantierChapters({ main, sheet, status, project, observation, plan, role, server, go, report, more }: TourParts): Chapter[] {
  const base = `#/p/${project}`, team = role !== 'guest', admin = role === 'admin', always = () => true;
  const find = (root: HTMLElement, selector: string, says = '') => () => [...root.querySelectorAll(selector)].find((item) => seen(item) && (item.textContent ?? '').includes(says));
  /** Un conseil sur un écran : il s'y rend, d'où qu'on arrive. */
  const on = (hash: string, tip: Omit<Tip, 'show' | 'when'>, when: () => boolean = always): Tip => ({ ...tip, show: () => go(hash), when });
  const sheetTip = (hash: string, target: Tip['target'], title: string, text: string, when = always): Tip => on(hash, { target, lit: () => sheet, side: 'left', title, text }, when);
  /** Les listes de choix ; l'une sous l'autre sur un téléphone, la première suffit. */
  const lists = () => {
    const all = find(main, '.ch-card .ch-pair')();
    return all && all.clientHeight > window.innerHeight * 0.6 ? all.firstElementChild : all;
  };
  const fresh = `${base}/nouvelle`, one = `${base}/o/${observation}`, plans = `${base}/plans`, members = `${base}/membres`;
  return [
    {
      id: 'projets', title: 'Vos projets', summary: 'Le créer, le retrouver',
      tips: () => [
        on('#/', { target: find(main, '.ch-project'), side: 'below', title: 'Un projet par chantier', text: 'Il réunit les observations, les photos et les plans. Ce qui est en retard se voit d’ici.' }),
        on('#/', { target: find(main, '.ch-primary button'), title: 'Créez le vôtre', text: 'Il suffit d’un nom. Vous en serez l’administrateur.' }),
      ],
    },
    {
      id: 'observations', title: 'Les observations', summary: 'Ce qui presse, trier, chercher',
      tips: () => [
        on(base, { target: find(main, '.ch-tools .segmented'), title: 'Ce qui presse d’abord', text: '« À traiter » cache ce qui est terminé. « En retard » montre les échéances dépassées.' }),
        on(base, { target: find(main, '.ch-tools .menu-trigger'), title: 'Triez la liste', text: 'Par état, par personne, par niveau, par lot ou par phase. Le champ à côté cherche un mot.' }),
      ],
    },
    {
      id: 'noter', title: 'Noter un défaut', summary: 'Titre, photo, responsable, échéance', when: () => team,
      tips: () => [
        on(base, { target: find(main, '.ch-primary a'), title: 'Notez ce qui est à reprendre', text: 'Sur place, avec un téléphone, ou au bureau.' }),
        sheetTip(fresh, find(sheet, '.field'), 'Une phrase suffit', 'Dites ce que vous constatez. Le reste peut attendre le retour au bureau.'),
        sheetTip(fresh, find(sheet, '.ch-shoot, .ch-block .ch-buttons'), 'Ajoutez des photos', 'Prises sur place, ou choisies dans vos fichiers. Elles sont réduites pour partir vite.'),
        sheetTip(fresh, find(sheet, '.ch-pair'), 'À qui, et pour quand', 'Une entreprise ou une personne, et une date. Passée cette date, l’observation est « En retard ».'),
      ],
    },
    {
      id: 'suivre', title: 'Suivre un défaut', summary: 'État, commentaires, emplacement',
      tips: () => [
        sheetTip(one, find(sheet, '.ch-state-field'), 'Faites-la avancer', 'De « Ouverte » à « Clôturée ». Chaque changement garde son auteur et sa date.'),
        sheetTip(one, find(sheet, '.ch-block .ch-buttons'), 'Montrez la reprise', 'Une photo de plus, une fois le travail fait : l’avant et l’après restent ensemble.'),
        sheetTip(one, find(sheet, '.ch-block', 'Emplacement'), 'Où elle se trouve', 'Son niveau, son local, et son repère sur un plan. Un clic ouvre le plan.', () => team),
        sheetTip(one, find(sheet, '.ch-block', 'Votre commentaire'), 'Parlez-en ici', 'Questions et réponses restent avec l’observation, pas dans des messages épars.'),
      ],
    },
    {
      id: 'plans', title: 'Les plans', summary: 'Placer les observations', when: () => team || plan !== null,
      tips: () => [
        on(plans, { target: find(main, '.ch-primary button'), title: 'Ajoutez un plan', text: 'Une image, ou la première page d’un PDF. Une photo du plan affiché sur place convient aussi.' }, () => team),
        ...(plan === null ? [] : [
          on(`${plans}/${plan}`, { target: find(main, '.ch-pin'), lit: () => main.querySelector('.ch-plan-box'), title: 'Un numéro, une observation', text: 'Sa couleur est celle de son état. Un clic l’ouvre.' }),
          on(`${plans}/${plan}`, { target: find(main, '.ch-primary a'), title: 'Notez depuis le plan', text: 'Touchez l’endroit, puis écrivez : l’observation est déjà placée.' }, () => team),
        ]),
      ],
    },
    {
      id: 'equipe', title: 'L’équipe', summary: 'Inviter, choisir les rôles', when: () => server && admin,
      tips: () => [
        on(members, { target: find(main, '.ch-primary button, .ch-empty a.primary'), title: 'Invitez par adresse e-mail', text: 'La personne retrouve le projet en se connectant avec cette adresse.' }),
        on(members, { target: find(main, '.ch-members select, .ch-members .ch-role'), title: 'À chacun son rôle', text: 'Un invité ne voit que ce qui lui est attribué, à lui ou à son entreprise. Le détail des rôles est en bas de page.' }),
      ],
    },
    {
      id: 'garder', title: 'Rapport et export', summary: team ? 'PDF, maquette, réglages, sans réseau' : 'PDF, export, sans réseau', open: () => go(base),
      // Sur un téléphone, le rapport est dans le menu : un conseil pour les deux.
      tips: () => [
        ...(find(main, 'button', 'Rapport PDF')() ? [
          on(base, { target: report, title: 'Un rapport par entreprise', text: 'Le PDF ne contient que les observations affichées : filtrez d’abord, puis créez-le.' }),
          on(base, { target: more, title: team ? 'Reliez-le à la maquette' : 'Emportez la liste', text: team ? 'Ce menu importe les observations notées dans la page Maquette, et les échange en .bcf avec les autres logiciels.' : 'Ce menu enregistre vos observations en .bcf, le format que lisent les logiciels BIM.' }),
        ] : [
          on(base, { target: more, title: 'Rapport et échanges', text: team ? 'Ce menu crée le rapport PDF des observations affichées, importe celles de la maquette, et les échange en .bcf.' : 'Ce menu crée le rapport PDF, et enregistre vos observations en .bcf, le format des logiciels BIM.' }),
        ]),
        on(`${base}/reglages`, { target: lists, title: 'Vos mots, vos listes', text: 'Types, états, lots, entreprises : écrivez les vôtres, une valeur par ligne.' }, () => admin),
        on(base, server
          ? { target: () => status, title: 'Même sans réseau', text: 'Tout est gardé sur cet appareil, puis part au retour du réseau. Cette ligne dit où en est l’envoi.' }
          : { target: () => status, title: 'Tout reste sur cet appareil', text: 'Rien n’est envoyé. Pour changer d’appareil, exportez le projet.' }),
      ],
    },
  ];
}
