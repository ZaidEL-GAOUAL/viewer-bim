// Le contrat entre les écrans (src/platform/) et le serveur (server/) : les formes échangées sous /api. Des types seulement, plus
// quelques constantes partagées. Toute erreur est `{ error, code }` : `error` est une phrase en français à montrer telle quelle,
// `code` une valeur de `ErrorCode`. Dates en ISO 8601 (UTC), tailles en octets, identifiants en UUID.
// La liste des routes est en bas de ce fichier.

import type { CompanyTypeId, ModuleId } from './modules.ts';

export type ErrorCode =
  | 'invalid' // requête mal formée ou valeur refusée (400)
  | 'auth' // session absente ou expirée, ou mauvais mot de passe (401)
  | 'forbidden' // connecté, mais pas ce droit (403)
  | 'not-found' // absent, ou invisible pour cette personne (404)
  | 'conflict' // existe déjà, ou l'état a changé (409)
  | 'limit' // limite d'espace ou de jetons atteinte (402)
  | 'module-off' // fonction fermée par l'entreprise, le projet ou le profil de la personne (403)
  | 'rate' // trop de tentatives (429)
  | 'unavailable' // service extérieur injoignable : IA, stockage, e-mail (503)
  | 'internal'; // (500)
export interface ApiError { error: string; code: ErrorCode }

export type CompanyRole = 'owner' | 'admin' | 'member';
export type ProjectRole = 'admin' | 'editor' | 'guest';
/** `open` : adresse confirmée par e-mail ; `approval` : l'administrateur du serveur valide ; `invite` : sur invitation seulement. */
export type RegistrationMode = 'open' | 'approval' | 'invite';

export interface Instance {
  name: 'viewer-bim';
  version: string;
  registration: RegistrationMode;
  /** Vrai tant que le serveur n'a pas d'administrateur : le lien de première installation est dans le journal de l'API. */
  needsSetup: boolean;
  email: boolean;
  ai: { available: boolean; provider: string; model: string };
}

/** Un profil d'entreprise : les outils montrés d'emblée, et ceux de « Plus d'outils ». Ce qui n'est dans aucune liste est fermé. */
export interface Profile { id: string; name: string; shown: ModuleId[]; available: ModuleId[] }

export interface CompanyRef {
  id: string;
  name: string;
  /** `personal` : l'espace personnel créé avec le compte ; il a un seul membre. */
  kind: 'personal' | 'company';
  type: CompanyTypeId | null;
  role: CompanyRole;
  modulesOff: ModuleId[];
  aiEnabled: boolean;
  /** Un membre simple peut-il créer un projet ? */
  memberProjects: boolean;
  suspended: boolean;
  /** Le profil que l'entreprise a donné à la personne ; `null` : tout ce que l'entreprise permet. */
  profile: Profile | null;
}

export interface Me {
  id: string;
  email: string;
  displayName: string;
  instanceAdmin: boolean;
  /** Les outils que la personne a ajoutés à la barre de son profil, et ceux qu'elle en a retirés. */
  revealed: ModuleId[];
  removed: ModuleId[];
  companies: CompanyRef[];
}

export interface Member {
  userId: string;
  email: string;
  displayName: string;
  role: CompanyRole;
  profileId: string | null;
  profileName: string | null;
  teams: string[];
  joinedAt: string;
  lastSeenAt: string | null;
}

export interface Invitation {
  id: string;
  email: string;
  role: CompanyRole | null;
  profileId: string | null;
  profileName: string | null;
  projectId: string | null;
  projectName: string | null;
  projectRole: ProjectRole | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  /** Acceptée, mais le compte attend encore la validation de l'administrateur du serveur. */
  accepted: boolean;
}
/**
 * `link` : null si l'invitation est partie par e-mail, car la recevoir prouve l'adresse. Sinon la personne qui invite le transmet
 * elle-même ; il n'est rendu qu'une fois, le serveur n'en garde que l'empreinte.
 */
export interface CreatedInvitation { invitation: Invitation; link: string | null; emailed: boolean }
/**
 * `hasAccount` : null si le lien n'est pas venu par e-mail. Le serveur ne dit alors pas si l'adresse a un compte, et un nouveau compte devra
 * être validé par son administrateur.
 */
export interface InvitationPreview { email: string; companyName: string | null; projectName: string | null; invitedBy: string; hasAccount: boolean | null }

/** `people` : combien de personnes l'ont. */
export interface CompanyProfile extends Profile { people: number }

export interface Team {
  id: string;
  name: string;
  members: string[];
  projects: { projectId: string; name: string; role: ProjectRole }[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  companyId: string;
  companyName: string;
  role: ProjectRole;
  modulesOff: ModuleId[];
  files: number;
  bytes: number;
  updatedAt: string;
}
export interface ProjectMember { id: string; email: string; displayName: string | null; role: ProjectRole; company: string; pending: boolean; via: 'direct' | 'team' | 'company' }

export interface FileVersion {
  id: string;
  number: number;
  size: number;
  sha256: string | null;
  createdBy: string;
  createdAt: string;
  /** Les modifications enregistrées à côté de cette version (JSON de l'application), s'il y en a. */
  changes: { size: number; updatedAt: string; updatedBy: string } | null;
}
export interface ProjectFile {
  id: string;
  projectId: string;
  name: string;
  extension: string;
  /** La dernière version prête. */
  latest: FileVersion;
  versions: number;
  /** Octets de toutes les versions. */
  bytes: number;
  updatedAt: string;
  deletedAt: string | null;
}
export interface ProjectFileDetail extends Omit<ProjectFile, 'versions'> { versions: FileVersion[] }

/**
 * Un envoi : le navigateur dépose chaque partie par un PUT sur son adresse signée, corps exact (`size` octets), sans autre
 * en-tête, puis appelle `complete`. Une seule partie pour un petit fichier. Une partie en échec se renvoie seule.
 */
export interface UploadTicket { versionId: string; fileId: string; parts: { url: string; start: number; size: number }[]; expiresAt: string }
export interface DownloadLink { url: string; name: string; size: number; sha256: string | null; expiresAt: string }

export interface Meter { used: number; limit: number | null }
export interface UsageReport {
  /** `AAAA-MM`, mois en cours par défaut. */
  month: string;
  tokens: Meter & { input: number; output: number; calls: number; estimated: number };
  storage: Meter & { trash: number };
  byUser: { userId: string | null; name: string; tokens: number; calls: number; storage: number; tokenLimit: number | null; storageLimit: number | null }[];
  byProject: { projectId: string | null; name: string; tokens: number; calls: number; storage: number; tokenLimit: number | null; storageLimit: number | null }[];
  byDay: { day: string; tokens: number; calls: number }[];
}
export interface CompanyDetail extends CompanyRef {
  createdAt: string;
  members: number;
  projects: number;
  limits: { tokens: number; storage: number; tokensMax: number; storageMax: number };
}

export interface ActivityEntry {
  id: string;
  at: string;
  actor: string;
  actorId: string | null;
  action: ActivityAction;
  projectId: string | null;
  projectName: string | null;
  /** Ce qui est concerné, en clair (nom du fichier, e-mail invité…). */
  subject: string;
  details: Record<string, string | number | boolean | null>;
}
/** Les actions enregistrées, et leur libellé dans l'écran d'activité. */
export const ACTIVITY_LABELS = {
  'sign-in': 'Connexion',
  'company.create': 'Entreprise créée',
  'company.update': 'Réglages changés',
  'member.invite': 'Personne invitée',
  'member.join': 'Personne arrivée',
  'member.role': 'Rôle changé',
  'member.profile': 'Profil attribué',
  'member.remove': 'Personne retirée',
  'profile.change': 'Profil changé',
  'team.change': 'Équipe changée',
  'project.create': 'Projet créé',
  'project.update': 'Projet changé',
  'project.delete': 'Projet supprimé',
  'project.member': 'Accès au projet changé',
  'file.save': 'Fichier enregistré',
  'file.open': 'Fichier ouvert',
  'file.changes': 'Modifications enregistrées',
  'file.rename': 'Fichier renommé',
  'file.trash': 'Fichier mis à la corbeille',
  'file.restore': 'Fichier restauré',
  'file.delete': 'Fichier supprimé définitivement',
  'limit.update': 'Limites changées',
  'limit.reached': 'Limite atteinte',
} as const;
export type ActivityAction = keyof typeof ACTIVITY_LABELS;

export interface InstanceUser {
  id: string;
  email: string;
  displayName: string;
  /** Compte en attente : l'entreprise demandée à l'inscription ; sinon, la première entreprise dont la personne est membre. */
  companyName: string | null;
  status: 'pending' | 'active' | 'suspended';
  /**
   * Compte en attente seulement : les projets qui attendent déjà cette adresse, chacun avec son entreprise (« Tour A (Dupont) »).
   * Valider le compte, c'est se porter garant de l'adresse : la personne y entre aussitôt. À montrer avant de valider.
   */
  waiting: string[];
  instanceAdmin: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}
/** `link` : pour choisir le mot de passe, à transmettre à la personne ; null s'il lui est parti par e-mail. */
export interface ApprovedUser { link: string | null }

export interface InstanceCompany { id: string; name: string; type: CompanyTypeId | null; members: number; projects: number; storage: Meter; tokens: Meter; tokensMax: number; storageMax: number; suspended: boolean; createdAt: string }

/** Extensions admises dans un projet (minuscules, sans point). */
export const FILE_EXTENSIONS: readonly string[] = ['ifc', 'rvt', 'rfa', 'rte', 'rft', 'glb', 'gltf', 'usdz', 'usda', 'usdc', 'usd', 'json', 'pdf', 'png', 'jpg', 'jpeg', 'webp', 'dwg', 'dxf', 'bcf', 'bcfzip', 'ids', 'xlsx', 'csv', 'zip', 'txt'];
export const GIB = 1024 ** 3;
export const DEFAULT_LIMITS = { tokens: 500_000, storage: 5 * GIB, file: 2 * GIB } as const;
/** L'espace personnel : de quoi essayer, sans jetons d'IA. */
export const PERSONAL_LIMITS = { tokens: 0, storage: 1 * GIB } as const;
/** Part d'une limite à partir de laquelle on prévient. */
export const WARN_SHARE = 0.8;
export const PASSWORD_MIN = 10;

/*
Routes (toutes sous /api ; corps et réponses en JSON sauf mention). Sans session sauf « connecté ».

GET    /health                                   { ok: true }
GET    /instance                                 Instance
POST   /auth/setup            { token, displayName, email, password, companyName, companyType }   → Me (session ouverte)
POST   /auth/register         { displayName, email, companyName?, companyType? } → { status: 'confirm-email' | 'pending-approval' }
       (sans mot de passe : il se choisit depuis un lien, une fois l'adresse prouvée ou le compte validé)
POST   /auth/confirm          { token, password }                             → Me (session ouverte)
POST   /auth/login            { email, password }                             → Me
POST   /auth/logout                                                           → { ok: true }
POST   /auth/forgot           { email }                                       → { ok: true } (toujours)
POST   /auth/reset            { token, password }                             → { ok: true }
POST   /invitations/preview   { token }                                       → InvitationPreview
POST   /invitations/accept    { token, displayName?, password }               → Me, ou { status: 'pending-approval' }
       (compte existant : `password`, le sien ; nouveau compte, lien reçu par e-mail : `displayName` et le `password` choisi ; nouveau
       compte, lien transmis à la main : `displayName` seul, et le compte attend d'être validé)

Connecté :
GET    /me                                       Me
PATCH  /me                    { displayName?, revealed?, removed? }           → Me
       (le profil n'y est pas : c'est l'entreprise qui le donne)
POST   /me/password           { current, next }                               → { ok: true } (ferme les autres sessions)
POST   /me/sessions/close                                                     → { ok: true } (ferme les autres sessions)
DELETE /me                    { password, deleteCompanies? }                  → { ok: true }
       (409 `conflict` : seul propriétaire d'une entreprise qui a d'autres membres, qui doit d'abord en nommer un autre ; ou
       seul membre d'une entreprise, supprimée avec le compte si `deleteCompanies` vaut true. Les projets d'une entreprise lui
       restent.)
GET    /me/usage                                 { tokens: Meter, storage: number }

POST   /companies             { name, type }                                  → CompanyDetail
       (403 si la personne a déjà une entreprise, sauf administrateur du serveur)
GET    /companies/:id                            CompanyDetail
PATCH  /companies/:id         { name?, type?, modulesOff?, aiEnabled?, memberProjects?, limits?: { tokens?, storage? } } → CompanyDetail
DELETE /companies/:id         { password }                                    → { ok: true }  (propriétaire)
GET    /companies/:id/members                    Member[]
PATCH  /companies/:id/members/:userId { role?, profileId?, tokenLimit?, storageLimit? } → { ok: true }
DELETE /companies/:id/members/:userId                                         → { ok: true }
GET    /companies/:id/invitations                Invitation[]
POST   /companies/:id/invitations { email, role?, projectId?, projectRole?, teamId?, profileId? } → CreatedInvitation
DELETE /companies/:id/invitations/:invitationId                               → { ok: true }
GET    /companies/:id/profiles                   CompanyProfile[]
POST   /companies/:id/profiles { name, shown, available }                     → CompanyProfile
PATCH  /profiles/:id          { name?, shown?, available? }                   → CompanyProfile  (listes entières)
DELETE /profiles/:id                                                          → { ok: true }
       (409 tant qu'une personne ou une invitation l'a)
GET    /companies/:id/teams                      Team[]
POST   /companies/:id/teams   { name }                                        → Team
PATCH  /teams/:id             { name?, members?: string[], projects?: { projectId, role }[] } → Team  (listes entières)
DELETE /teams/:id                                                             → { ok: true }
GET    /companies/:id/usage?month=AAAA-MM        UsageReport
GET    /companies/:id/activity?before=&limit=&projectId=&userId=&action=      ActivityEntry[]
GET    /companies/:id/activity.csv               text/csv

GET    /projects                                 ProjectSummary[]
POST   /companies/:id/projects { name }                                       → ProjectSummary
PATCH  /projects/:id          { name?, modulesOff?, tokenLimit?, storageLimit? } → ProjectSummary
DELETE /projects/:id                                                          → { ok: true }
GET    /projects/:id/members                     ProjectMember[]
POST   /projects/:id/members  { email, role, company? }                       → ProjectMember
PATCH  /projects/:id/members/:memberId { role?, company? }                    → ProjectMember
DELETE /projects/:id/members/:memberId                                        → { ok: true }

GET    /projects/:id/files?trash=1               ProjectFile[]
POST   /projects/:id/uploads  { name, size, sha256? }                         → UploadTicket
POST   /versions/:id/complete                                                 → ProjectFileDetail
POST   /versions/:id/abort                                                    → { ok: true }
POST   /versions/:id/link                                                     → DownloadLink
POST   /versions/:id/changes  { size, basedOn }                               → UploadTicket
       (un seul jeu de modifications par version, partagé, écrit par les éditeurs ; `basedOn` : le `changes.updatedAt` lu à
       l'ouverture, ou null s'il n'y en avait pas ; 409 si quelqu'un a enregistré depuis)
POST   /versions/:id/changes/complete                                         → ProjectFileDetail
POST   /versions/:id/changes/link                                             → DownloadLink
GET    /files/:id                                ProjectFileDetail
PATCH  /files/:id             { name }                                        → ProjectFileDetail
DELETE /files/:id                                (corbeille)                  → { ok: true }
POST   /files/:id/restore                                                     → ProjectFileDetail
DELETE /files/:id/forever                        (administrateur du projet)   → { ok: true }

GET    /ai                                       { ok, providers: { name, model }[] } (forme du relais existant)
POST   /ai/chat               { messages, provider?, api?, projectId?, companyId? } → réponse du relais existant (worker/src/index.ts)

GET    /chantier/:table?projectId=&since=&offset=                             Row[] (1000 au plus)
POST   /chantier/push         { table, id, op, fields }                       → { ok: true }
PUT    /chantier/objects/<chemin>                (corps : l'image)            → { ok: true }
GET    /chantier/objects/<chemin>                                             l'image
POST   /chantier/objects/remove { paths }                                     → { ok: true }

Administrateur du serveur :
GET    /instance/users                           InstanceUser[]
POST   /instance/users/:id/approve { waiting }                                → ApprovedUser
       (`waiting` : la liste montrée à l'administrateur ; 409 si elle a changé depuis)
POST   /instance/users/:id/reject | suspend | resume                          → { ok: true }
POST   /instance/users/:id/reset-link                                         → { link }
GET    /instance/companies                       InstanceCompany[]
PATCH  /instance/companies/:id { tokensMax?, storageMax?, suspended? }        → InstanceCompany

Liens envoyés ou affichés, le jeton dans le fragment (jamais dans un journal) :
/app/compte.html#installation=<jeton> · #confirmer=<jeton> · #invitation=<jeton> · #mot-de-passe=<jeton>
*/
