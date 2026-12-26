# Installer Viewer BIM sur votre serveur

Tout tourne avec Docker : la page d'accueil, l'application, l'API, la base de données PostgreSQL et le stockage des fichiers.
Un seul conteneur est joignable de l'extérieur.

## Démarrer

Il faut Docker avec Compose 2.24.4 ou plus récent (Docker Desktop sous Windows et macOS), 2 Go de mémoire et de la place pour vos
fichiers.

```bash
docker compose up -d
```

La première fois, la construction prend quelques minutes. Ouvrez ensuite http://localhost. Pour créer le premier administrateur,
demandez le journal du serveur et ouvrez l'adresse qui contient « installation= ». Elle ne sert qu'une fois :

```bash
docker compose logs api
```

Rien d'autre n'est à régler : les mots de passe internes sont créés au premier démarrage et gardés dans un volume Docker.

Après un redémarrage de la machine, le site revient tout seul dès que Docker tourne. Avec Docker Desktop, cochez son démarrage
automatique dans ses réglages.

## Le mettre en ligne

Copiez `.env.example` en `.env`, puis réglez `DOMAIN` avec un nom qui pointe vers le serveur. Les ports 80 et 443 doivent être
ouverts sur Internet : l'organisme qui délivre le certificat vérifie le nom par là.

```
DOMAIN=maquettes.exemple.fr
```

Relancez `docker compose up -d`. Le certificat HTTPS est demandé et renouvelé automatiquement. Pour un site public en France,
remplissez aussi les mentions légales (`EDITEUR`, `EDITEUR_ADRESSE`…).

Sans `DOMAIN`, le site ne s'ouvre qu'à l'adresse `http://localhost`, sur la machine elle-même. Ailleurs, les mots de passe
voyageraient en clair et le navigateur bloquerait une partie de l'application. Le port reste visible des autres postes du réseau ;
pour le fermer aussi, mettez `ECOUTE=127.0.0.1`.

**Dans un bureau, sans nom de domaine public.** Mettez le nom de la machine dans `DOMAIN` et `HTTPS=interne`. Le serveur fabrique
alors son propre certificat, que chaque poste doit approuver une fois. Il se récupère ainsi :

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt certificat-viewer-bim.crt
```

Si les postes ne connaissent pas le nom de la machine, son adresse IP fixe convient aussi : `DOMAIN=192.168.1.20`.

Si votre service informatique fournit un certificat, mettez `HTTPS=fichier` et déposez `certificat.pem` et `cle.pem` dans
`deploy/certificats/`.

**Derrière un serveur web déjà en place** (Nginx, Traefik, celui de l'entreprise). Il garde les ports 80 et 443 et transmet les
visites au vôtre, en HTTPS :

```
DOMAIN=maquettes.exemple.fr
PUBLIC_URL=https://maquettes.exemple.fr
HTTPS=interne
ECOUTE=127.0.0.1
HTTP_PORT=8080
HTTPS_PORT=8443
PROXY_AMONT=private_ranges
```

`PROXY_AMONT` fait croire à Viewer BIM l'adresse du visiteur que ce serveur web transmet dans `X-Real-IP`. Sans lui, tous vos visiteurs semblent venir de
la même adresse et partagent la même limite d'essais de mot de passe. Ne le réglez qu'avec `ECOUTE=127.0.0.1` : sinon, un poste du réseau
pourrait s'inventer une adresse.

Avec Nginx, dans le bloc `server` de ce nom :

```nginx
client_max_body_size 0;
location / {
  proxy_pass https://127.0.0.1:8443;
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_ssl_server_name on;
  proxy_ssl_name $host;
  proxy_request_buffering off;
  proxy_buffering off;
  proxy_read_timeout 300s;
}
```

## Comptes

| Réglage `REGISTRATION` | Qui peut créer un compte |
| --- | --- |
| `approval` (par défaut sans e-mail) | Tout le monde demande ; l'administrateur du serveur valide dans « Serveur » |
| `open` (par défaut avec e-mail) | Tout le monde, après avoir confirmé son adresse |
| `invite` | Seulement les personnes invitées |

Avec `open`, chacun peut aussi créer une entreprise, avec les limites par défaut (`DEFAULT_STORAGE_GB`, `DEFAULT_TOKENS_MONTH`). Sur un
serveur visible de tous, préférez `approval` ou `invite` : après l'inscription, seul l'administrateur du serveur ajoute des entreprises.

Personne ne choisit de mot de passe avant que son adresse soit prouvée, ou validée par vous : une demande de compte faite avec
l'adresse d'un autre n'ouvre donc rien. L'envoi d'e-mails est facultatif (`SMTP_URL`, `MAIL_FROM`) :

- **avec e-mail**, le lien pour choisir son mot de passe et le lien d'invitation partent à la personne, et ne sont montrés à personne
  d'autre. Les ouvrir suffit ;
- **sans e-mail**, la personne qui invite copie le lien et le transmet. Elle a pu le lire : il ne prouve pas l'adresse, et chaque nouveau
  compte attend votre validation, quel que soit `REGISTRATION`. Quand vous validez, l'écran donne un lien pour choisir le mot de passe :
  transmettez-le à la personne elle-même. S'il se perd, le menu du compte en donne un autre.

Valider une demande revient à garantir que l'adresse appartient bien à cette personne et qu'elle a demandé ce compte : elle reçoit les
accès déjà ouverts pour cette adresse. L'écran les affiche avant de valider. En cas de doute, appelez-la.

## Profils

Dans « Entreprise », onglet « Profils », un administrateur de l'entreprise décide des outils de chaque personne : dans la barre, dans
« Plus d'outils », ou fermés. Il donne le profil dans « Personnes », ou en invitant quelqu'un ; la personne ne peut pas le changer.
Sept profils sont prêts au départ, aussi pour les entreprises créées avant cette version ; ils ne ferment rien. Sans profil, une personne
a tous les outils de l'entreprise. Un outil ajouté par une mise à jour reste fermé dans les profils existants jusqu'à ce qu'un
administrateur l'ouvre.

## Assistant IA

Il est facultatif. Donnez l'adresse d'une API au format OpenAI (`AI_URL`, `AI_KEY`, `AI_MODEL`), en ligne ou locale. L'administrateur
de chaque entreprise doit ensuite l'activer. Avec Ollama sous Linux, lancez-le avec `OLLAMA_HOST=0.0.0.0` : par défaut, il ne
répond qu'à la machine elle-même, pas à Docker. Les questions posées, et les propriétés qu'elles concernent, partent vers ce service.

Les demandes courantes (masquer, isoler, colorier, compter…) n'appellent aucun service : elles marchent aussi sans compte, et la page
d'accueil les fait essayer. Les autres demandent d'être connecté.

## Sauvegarder et restaurer

La sauvegarde contient la base et tous les fichiers. Elle s'écrit dans `sauvegardes/`, à côté de `compose.yaml` :

```bash
docker compose run --rm api sauvegarde
```

Copiez ce dossier ailleurs : une sauvegarde sur le même disque ne protège pas d'une panne de disque. Pour la programmer chaque
nuit, ajoutez cette commande au planificateur de la machine (cron, Planificateur de tâches). Sous Linux, le dossier appartient à
l'utilisateur 1000 et lui seul peut l'ouvrir : si ce n'est pas le vôtre, passez par `sudo`. Pour un autre dossier, réglez
`BACKUP_DIR` ; l'utilisateur 1000 doit pouvoir y écrire.

Sous Windows et macOS, les données vivent dans Docker Desktop : le réinitialiser ou le désinstaller les efface. Un fichier envoyé dans
les secondes avant une coupure de courant peut manquer : renvoyez-le.

Une sauvegarde qui porte une date est entière. Un dossier dont le nom finit par `.incomplet` ne l'est pas : la commande a été
interrompue, ou un fichier manquait déjà dans le stockage, et elle le dit. Il est inutile d'arrêter le serveur pendant ce temps.

Pour restaurer sur une nouvelle installation, copiez la sauvegarde dans `sauvegardes/`, puis donnez son nom :

```bash
docker compose run --rm api restaurer 2026-12-25-0230
```

Si le serveur a déjà des comptes, la commande dit ce qu'il contient et s'arrête là. Pour **remplacer** tout son contenu par celui de la
sauvegarde, ajoutez `--remplacer` :

```bash
docker compose run --rm api restaurer 2026-12-25-0230 --remplacer
```

La sauvegarde est vérifiée avant que quoi que ce soit change, et un échec en route laisse le serveur comme il était. Ensuite, chacun se
reconnecte, et les invitations en attente sont à refaire. Ce qui a été fait depuis la sauvegarde est perdu, y compris les accès retirés,
les comptes suspendus et les mots de passe changés depuis : relisez les accès, et si un mot de passe avait été volé, faites-le changer.

Les mots de passe internes ne sont pas dans la sauvegarde : une nouvelle installation crée les siens, puis on y restaure.

## Mettre à jour

Faites une sauvegarde, récupérez la nouvelle version, puis lancez ces trois commandes. Elles mettent aussi à jour PostgreSQL, Caddy
et Node :

```bash
docker compose pull --ignore-buildable
```

```bash
docker compose build --pull
```

```bash
docker compose up -d
```

La base est mise à niveau au démarrage. Pour revenir en arrière, reprenez l'ancienne version et restaurez la
sauvegarde avec `--remplacer`.

## Base de données et stockage hébergés ailleurs

Pour confier PostgreSQL (17 ou plus récent) et le stockage S3 à un hébergeur, réglez dans `.env` :

```
COMPOSE_FILE=compose.yaml:compose.externe.yaml
DATABASE_URL=postgres://…
S3_ENDPOINT=https://…
S3_PUBLIC_URL=https://…
S3_BUCKET=…
S3_ACCESS_KEY=…
S3_SECRET_KEY=…
```

Sous Windows, remplacez le `:` de `COMPOSE_FILE` par un `;`. Le compte de la base doit pouvoir créer des rôles. Le stockage doit
autoriser votre adresse (CORS) pour les méthodes `GET` et `PUT`.

L'API ne garde rien en mémoire entre deux requêtes : plusieurs exemplaires peuvent tourner en même temps
(`docker compose up -d --scale api=3`).

## En cas de problème

| Ce que vous voyez | Que faire |
| --- | --- |
| « ports are not available » ou « address already in use » au démarrage | Un autre programme utilise le port 80 ou 443. Réglez `HTTP_PORT=8080` et `HTTPS_PORT=8443` dans `.env`, puis ouvrez http://localhost:8080 |
| « ce serveur n'a pas encore d'adresse » | Réglez `DOMAIN` (voir plus haut). S'il l'est déjà, ouvrez le site par ce nom, pas par l'adresse IP |
| Le navigateur refuse le certificat | `docker compose logs web` dit pourquoi : nom qui ne pointe pas encore vers le serveur, ports 80 ou 443 fermés |
| La construction s'arrête sur `npm ci` | Elle télécharge des composants : il faut Internet, sans filtrage qui remplace les certificats |
| « Le serveur ne répond pas » | `docker compose ps`, puis `docker compose logs api` |
| Le lien d'installation ne marche plus | `docker compose restart api` en affiche un nouveau, tant qu'il n'y a pas d'administrateur |

Pour tout effacer, fichiers et comptes compris : `docker compose down --volumes`. Rien ne permet de revenir en arrière. Les
sauvegardes restent dans `sauvegardes/` : supprimez ce dossier aussi si plus rien ne doit rester.

Les réglages de `.env` (mots de passe d'e-mail, de base ou d'IA) se lisent sur la machine par qui a accès à Docker : réservez cet accès
aux administrateurs.

## Droits d'usage

Le fichier [LICENSE](../LICENSE) dit qui a le droit d'utiliser ce logiciel. Ce guide ne donne aucun droit supplémentaire.
