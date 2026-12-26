// Les modules de l'interface, les profils de départ et les types d'entreprise : des données, lues par les écrans et par le serveur
// (server/), sans aucune dépendance. Trois étages, du plus large au plus étroit (voir la conception, « Modules and profiles ») :
// l'entreprise dit ce qui existe pour ses membres, le projet peut en fermer davantage, et le profil que l'entreprise donne à chaque
// personne dit ce qu'elle a dans la barre, ce qu'elle trouve dans « Plus d'outils », et ce qu'elle n'a pas.

/** Dans l'ordre de la barre. Un téléphone n'en montre que quatre : l'assistant et le contrôle avant livraison viennent juste après les vues. */
export const MODULES = [
  { id: 'consulter', label: 'Consulter', summary: 'Ouvrir, chercher, sélectionner, mesurer, couper', required: true, server: false },
  { id: 'vues', label: 'Vues', summary: 'Vues enregistrées et un plan par niveau', required: true, server: false },
  { id: 'assistant', label: 'Assistant IA', summary: 'Poser des questions sur la maquette', required: false, server: true },
  { id: 'livraison', label: 'Contrôle avant livraison', summary: 'Ce qui manque entre un fichier Revit et son export IFC', required: false, server: false },
  { id: 'couleurs', label: 'Couleurs et filtres', summary: 'Colorer et filtrer par propriété', required: false, server: false },
  { id: 'carte', label: 'Carte', summary: 'Poser la maquette sur le globe', required: false, server: false },
  { id: 'exigences', label: 'Propriétés requises', summary: 'Vérifier une liste ou un fichier IDS', required: false, server: false },
  { id: 'maquettes', label: 'Plusieurs maquettes', summary: 'Réunir plusieurs maquettes dans la même vue', required: false, server: false },
  { id: 'comparaison', label: 'Comparaison', summary: 'Comparer deux versions', required: false, server: false },
  { id: 'conflits', label: 'Conflits', summary: 'Chercher les éléments qui se croisent', required: false, server: false },
  { id: 'quantites', label: 'Quantités', summary: 'Calculer les quantités et les exporter vers Excel', required: false, server: false },
  { id: 'planning', label: 'Planning 4D', summary: 'Découper, ranger par zones, dérouler le planning', required: false, server: false },
  { id: 'chantier', label: 'Chantier', summary: 'Observations, photos, plans, suivi à plusieurs', required: false, server: true },
  { id: 'etude', label: 'Étude de site', summary: 'Lieu, voisins, volumes, soleil', required: false, server: false },
  { id: 'impression', label: 'PDF et DXF', summary: 'Imprimer à l’échelle, exporter les lignes de coupe', required: false, server: false },
  { id: 'export3d', label: 'Exports de la maquette', summary: 'GLB, USDZ, JSON, modifications', required: false, server: false },
  { id: 'fichiers', label: 'Fichiers de projet', summary: 'Enregistrer les maquettes et documents sur le serveur', required: false, server: true },
] as const;

export type ModuleId = (typeof MODULES)[number]['id'];
export const MODULE_IDS: readonly ModuleId[] = MODULES.map((module) => module.id);
export const isModuleId = (value: unknown): value is ModuleId => typeof value === 'string' && (MODULE_IDS as readonly string[]).includes(value);

/**
 * Ce qu'un profil dit des modules : dans la barre au départ, ou dans « Plus d'outils ». Un module dans aucune des deux listes est fermé,
 * sauf ceux qui sont toujours là (`required`), qu'un profil n'a pas à nommer.
 */
export interface ProfileTools { shown: readonly ModuleId[]; available: readonly ModuleId[] }

/** La barre de qui n'a pas de profil (le site public, un compte personnel) : l'essentiel. Le reste est dans « Plus d'outils ». */
export const ESSENTIALS: readonly ModuleId[] = ['consulter', 'vues', 'assistant', 'livraison', 'couleurs', 'export3d'];

const starter = (name: string, ...own: ModuleId[]): ProfileTools & { name: string } => {
  const shown: ModuleId[] = ['consulter', 'assistant', ...own];
  return { name, shown, available: MODULES.filter((module) => !module.required && !shown.includes(module.id)).map((module) => module.id) };
};
/**
 * Les profils d'une nouvelle entreprise, qui les change ensuite comme elle veut. Chacun commence par l'assistant et l'essentiel de son
 * métier, le reste à portée dans « Plus d'outils » ; rien n'y est fermé. Les corriger ici ne change pas les entreprises déjà créées : ceux
 * que personne n'a touchés suivent par une migration (server/migrations/220_assistant.sql).
 */
export const STARTER_PROFILES = [
  starter('BIM manager, coordinateur', 'couleurs', 'livraison', 'conflits', 'export3d', 'chantier', 'etude', 'fichiers'),
  starter('Architecte', 'couleurs', 'livraison', 'export3d', 'etude', 'fichiers'),
  starter('Ingénieur structure ou fluides', 'couleurs', 'maquettes', 'conflits', 'export3d', 'chantier', 'fichiers'),
  starter('Conducteur de travaux, entreprise', 'chantier', 'planning', 'impression', 'fichiers'),
  starter('Économiste', 'couleurs', 'quantites', 'export3d', 'fichiers'),
  starter('Maître d’ouvrage, AMO', 'livraison', 'exigences', 'chantier', 'impression', 'fichiers'),
  starter('Exploitant, maintenance', 'couleurs', 'exigences', 'export3d', 'fichiers'),
];

/** Le type d'entreprise remplit les modules à la création de l'entreprise ; un administrateur les change ensuite. */
export const COMPANY_TYPES = [
  { id: 'architecture', label: 'Agence d’architecture', off: ['conflits'] },
  { id: 'ingenierie', label: 'Bureau d’études, ingénierie', off: [] },
  { id: 'entreprise-generale', label: 'Entreprise générale', off: ['etude'] },
  { id: 'corps-etat', label: 'Entreprise de corps d’état', off: ['etude', 'carte'] },
  { id: 'maitrise-ouvrage', label: 'Maîtrise d’ouvrage, AMO', off: ['conflits', 'planning'] },
  { id: 'exploitation', label: 'Exploitation, maintenance, industrie', off: ['conflits', 'planning', 'etude'] },
  { id: 'autre', label: 'Autre', off: [] },
] as const satisfies readonly { id: string; label: string; off: readonly ModuleId[] }[];

export type CompanyTypeId = (typeof COMPANY_TYPES)[number]['id'];
export const isCompanyTypeId = (value: unknown): value is CompanyTypeId => COMPANY_TYPES.some((type) => type.id === value);

export interface ModuleChoice {
  /** Modules fermés par l'entreprise, puis par le projet ouvert. */
  companyOff?: readonly string[];
  projectOff?: readonly string[];
  /** Le profil de la personne dans l'entreprise ; sans lui, tout ce que l'entreprise permet, et l'essentiel dans la barre. */
  profile?: ProfileTools | null;
  /** Ce que la personne a ajouté à sa barre, dans l'ordre, et ce qu'elle en a retiré. */
  added?: readonly string[];
  removed?: readonly string[];
}

/** Dans la barre de tout le monde, sans pouvoir l'en retirer : c'est par là qu'on se repère. */
export const FIXED: ModuleId = 'consulter';

/**
 * Ce qui existe (`available`) et la barre de la personne : celle de son profil (`ESSENTIALS` sans profil), moins ce qu'elle en a retiré,
 * puis ce qu'elle y a ajouté. Le profil peut changer ensuite : ses choix à elle restent.
 */
export function resolveModules({ companyOff = [], projectOff = [], profile, added = [], removed = [] }: ModuleChoice): { available: Set<ModuleId>; bar: ModuleId[] } {
  const off = new Set<string>([...companyOff, ...projectOff]);
  const open: readonly string[] = profile ? [...profile.shown, ...profile.available] : MODULE_IDS;
  const available = new Set<ModuleId>(MODULES.filter((module) => module.required || (!off.has(module.id) && open.includes(module.id))).map((module) => module.id));
  const start: readonly string[] = profile ? [FIXED, 'vues', ...profile.shown] : ESSENTIALS;
  const bar = [...available].filter((id) => start.includes(id) && (id === FIXED || !removed.includes(id)));
  return { available, bar: [...bar, ...[...new Set(added)].filter((id): id is ModuleId => available.has(id as ModuleId) && !start.includes(id))] };
}
