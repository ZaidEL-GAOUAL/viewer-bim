// Les modules de l'interface, les profils de départ et les types d'entreprise : des données, lues par les écrans et par le serveur
// (server/), sans aucune dépendance. Trois étages, du plus large au plus étroit (voir la conception, « Modules and profiles ») :
// l'entreprise dit ce qui existe pour ses membres, le projet peut en fermer davantage, et le profil que l'entreprise donne à chaque
// personne dit ce qu'elle a dans la barre, ce qu'elle trouve dans « Plus d'outils », et ce qu'elle n'a pas.

export const MODULES = [
  { id: 'consulter', label: 'Consulter', summary: 'Ouvrir, chercher, sélectionner, mesurer, couper', required: true, server: false },
  { id: 'couleurs', label: 'Couleurs et filtres', summary: 'Colorer et filtrer par propriété', required: false, server: false },
  { id: 'carte', label: 'Carte', summary: 'Poser la maquette sur le globe', required: false, server: false },
  { id: 'livraison', label: 'Contrôle avant livraison', summary: 'Ce qui manque entre un fichier Revit et son export IFC', required: false, server: false },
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
  { id: 'assistant', label: 'Assistant IA', summary: 'Poser des questions sur la maquette', required: false, server: true },
] as const;

export type ModuleId = (typeof MODULES)[number]['id'];
export const MODULE_IDS: readonly ModuleId[] = MODULES.map((module) => module.id);
export const isModuleId = (value: unknown): value is ModuleId => typeof value === 'string' && (MODULE_IDS as readonly string[]).includes(value);

/** Ce qu'un profil dit des modules : montrés d'emblée, ou derrière « Plus d'outils ». Un module dans aucune des deux listes est fermé. */
export interface ProfileTools { shown: readonly ModuleId[]; available: readonly ModuleId[] }

const starter = (name: string, ...shown: ModuleId[]): ProfileTools & { name: string } => ({ name, shown, available: MODULE_IDS.filter((id) => !shown.includes(id)) });
/**
 * Les profils d'une nouvelle entreprise, qui les change ensuite comme elle veut. Rien n'y est fermé. Les corriger ici ne change pas les
 * entreprises déjà créées.
 */
export const STARTER_PROFILES = [
  starter('BIM manager, coordinateur', ...MODULE_IDS),
  starter('Architecte', 'consulter', 'couleurs', 'carte', 'livraison', 'comparaison', 'impression', 'etude', 'export3d', 'fichiers'),
  starter('Ingénieur structure ou fluides', 'consulter', 'couleurs', 'livraison', 'exigences', 'maquettes', 'comparaison', 'conflits', 'quantites', 'chantier', 'impression', 'export3d', 'fichiers'),
  starter('Conducteur de travaux, entreprise', 'consulter', 'chantier', 'planning', 'impression', 'fichiers'),
  starter('Économiste', 'consulter', 'couleurs', 'quantites', 'exigences', 'comparaison', 'export3d', 'fichiers'),
  starter('Maître d’ouvrage, AMO', 'consulter', 'livraison', 'exigences', 'chantier', 'impression', 'fichiers'),
  starter('Exploitant, maintenance', 'consulter', 'couleurs', 'exigences', 'quantites', 'export3d', 'fichiers'),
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
  /** Le profil de la personne dans l'entreprise ; sans lui, tout ce que l'entreprise permet est dans la barre. */
  profile?: ProfileTools | null;
  /** Ce que la personne a épinglé elle-même (« Plus d'outils »). */
  revealed?: readonly string[];
}

/**
 * Ce qui existe (`available`) et ce qui est montré d'emblée (`shown`, toujours compris dans `available`). Sans profil ni
 * entreprise, tout est montré : c'est le site public. `pinned` : ce que la personne a épinglé parmi ce que son profil laisse disponible.
 */
export function resolveModules({ companyOff = [], projectOff = [], profile, revealed = [] }: ModuleChoice): { available: Set<ModuleId>; shown: Set<ModuleId>; pinned: Set<ModuleId> } {
  const off = new Set<string>([...companyOff, ...projectOff]);
  const inBar: readonly string[] = profile?.shown ?? MODULE_IDS;
  const open: readonly string[] = profile ? [...profile.shown, ...profile.available] : MODULE_IDS;
  const available = new Set<ModuleId>(MODULES.filter((module) => module.required || (!off.has(module.id) && open.includes(module.id))).map((module) => module.id));
  const pinned = new Set<ModuleId>(revealed.filter((id): id is ModuleId => available.has(id as ModuleId) && id !== 'consulter' && !inBar.includes(id)));
  const shown = new Set<ModuleId>([...available].filter((id) => id === 'consulter' || inBar.includes(id) || pinned.has(id)));
  return { available, shown, pinned };
}
