# Le design de Viewer BIM

Ce que tout écran suit. Les valeurs sont dans `src/styles/tokens.css`, les composants dans `src/ui/kit.ts` et `src/styles/components.css` ; la galerie `composants.html` les montre en clair et en sombre (`npm run dev`).

## L'idée

La maquette prend la place ; le reste n'arrive que s'il sert. Un écran répond à une question : où suis-je, qu'est-ce que je peux faire ici, quelle est l'action suivante.

Des gris neutres, l'encre noire pour agir, et l'orange pour une seule chose : **ce que vous avez choisi**, dans la 3D comme dans les listes. Pas d'orange pour décorer, pour un titre ou pour un bouton.

## Les boutons

- Trois niveaux, sans contour : `primary` (encre pleine), ordinaire (fond gris), `quiet` (sans fond). **Un seul `primary` par écran ou par panneau** : l'action qu'on est venu faire.
- 40 px de haut, 44 px au doigt et pour un bouton pleine largeur (`wide`). `small` (32 px) dans une ligne ou un message.
- Le texte dit le résultat, avec un verbe : « Enregistrer la vue », pas « OK » ni « Valider ». Une majuscule au début, pas de point. « … » si une fenêtre s'ouvre ensuite.
- Un outil a une icône **et** un nom. Une icône seule ne vaut que pour ce que tout le monde connaît : fermer, revenir, déplier, supprimer dans une ligne, et toujours avec sa bulle.
- Un bouton sans effet n'est pas grisé : il n'est pas là. Grisé, seulement s'il manque une étape visible juste au-dessus.
- Plus de trois actions secondaires : un menu.

## Le texte

- Rien sous 13 px. Le corps est à 15 px (16 au doigt), un titre de panneau à 20, un titre de page à 28.
- Une phrase d'aide au plus par bloc, et seulement si le champ ne se suffit pas. Les détails vont dans la bulle (`title`) ou dans un volet.
- Les mots du métier (niveau, lot, réservation, IFC, IDS), pas ceux du programme (métadonnées, JSON, instance, rendu, module). Un message dit ce qui s'est passé, puis quoi faire.
- Pas de tiret long, pas de capitales, pas d'émoji ; apostrophes typographiques (’).

## Les panneaux et les pages

- Un titre, une croix. Des blocs espacés de 20 px (`--space-5`), sans cadre ni trait autour de chacun ; un trait fin seulement entre deux sujets.
- Un champ sous son nom, sur toute la largeur. Ce qu'on règle rarement est dans un volet (`details`) fermé.
- Une liste est une liste : une ligne par chose, son nom en gras, ce qu'on en sait dessous en gris, ses actions sous la souris ou dans un menu.
- Vide, un écran dit ce qu'il contiendra et comment commencer (`emptyState`).
- Un état est une pastille et un mot (`badge`), jamais une couleur seule.

## La page Maquette

- À gauche la barre d'outils et le panneau de l'outil ouvert ; à droite la fiche, seulement quand un élément est choisi ; en bas de la maquette les gestes de vue. Les deux panneaux se tirent par leur bord (`src/ui/panelSize.ts`).
- La barre commence par l'essentiel du profil, l'assistant IA compris ; chacun ajoute et retire. « Plus d'outils » ne liste que ce qui n'y est pas ; sur un téléphone, qui montre quatre outils, la fin de la barre y vient aussi.
- Ce qui change l'affichage (vue ouverte, éléments masqués, coupe, carte) est écrit sur la maquette, avec de quoi en sortir.
- Moins de 1080 px : un panneau à la fois. Moins de 720 px : la barre passe en bas et le panneau est une feuille sous la maquette.

## La visite guidée

Une par page (`src/ui/guide.ts`), pour ce qu'on ne devine pas ; un écran qui n'a qu'une chose à faire n'en a pas.

- Proposée, jamais lancée d'office : une petite carte dans un coin libre, qui ne bloque rien. Sept conseils au plus, deux phrases courtes chacun, contre le vrai bouton.
- « Passer » et Échap la ferment ; passée ou finie, elle ne revient pas dans ce navigateur. « Menu », « Visite guidée » la relance.
- La page répond pendant la visite. Un conseil dont le bouton n'est pas là (outil fermé, retiré de la barre, droit manquant) n'est pas montré.
- Pendant un conseil, un voile léger (`--veil`, plus clair que celui d'un dialogue) couvre la page, sauf la carte et ce dont elle parle : le bouton, son panneau, la maquette.
- La carte a ses propres couleurs (`--tip`). En sombre elle est claire : de la couleur des panneaux, elle s'y perdait (1:1), et une ombre ne se voit pas sur du noir. `tests/tokens.test.ts` demande 3:1 avec tout ce qu'elle peut couvrir.

## Le « ? » d'un panneau

En haut de chaque outil et de chaque étape de l'étude, « Comment ça marche » montre de la même façon ce que l'outil a de moins évident, deux à quatre conseils, à la demande et autant de fois qu'on veut (`src/ui/toolTips.ts`, `src/site/stepTips.ts`).

- Y dire ce qu'un bouton ne dit pas de lui-même : un geste caché, une condition à remplir avant, ce que devient le résultat. Pas ce que son nom dit déjà.
- Un conseil se repère au mot qu'on lit à l'écran : renommer un bouton oblige à relire son conseil (`tests/toolTips.test.ts`).
- Un écran tactile n'a ni survol ni clavier : le conseil a son texte à lui, ou n'est pas montré.

## Le mouvement

Il montre d'où vient ce qui s'ouvre, rien d'autre : `--in` (0,2 s) à l'arrivée, `--out` (0,15 s) au départ, opacité et petit déplacement, avec `@starting-style` et `transition-behavior: allow-discrete`. Rien quand le système demande moins d'animations.

## À vérifier avant de livrer un écran

Clair et sombre ; 1440, 1100, 900, 760 et 390 px de large ; au clavier seul ; sans donnée, avec une, avec beaucoup ; un nom très long.
