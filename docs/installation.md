# Installer Viewer BIM sur votre serveur

Tout tourne avec Docker : la page d'accueil, l'application, l'API, la base de données PostgreSQL et le stockage des fichiers.
Un seul conteneur est joignable de l'extérieur.

## Démarrer

Il faut Docker avec Compose 2.24 ou plus récent (Docker Desktop sous Windows et macOS), 2 Go de mémoire et de la place pour vos
fichiers.

```bash
docker compose up -d
```

La première fois, la construction prend quelques minutes. Ouvrez ensuite http://localhost. Pour créer le premier administrateur,
demandez le lien qui ne sert qu'une fois :

```bash
docker compose logs api | grep installation
```

Rien d'autre n'est à régler : les mots de passe internes sont créés au premier démarrage et gardés dans un volume Docker.

## Le mettre en ligne

Copiez `.env.example` en `.env`, puis réglez `DOMAIN` avec un nom qui pointe vers le serveur (ports 80 et 443 ouverts) :

```
DOMAIN=maquettes.exemple.fr
```

Relancez `docker compose up -d`. Le certificat HTTPS est demandé et renouvelé automatiquement. Pour un site public en France,
remplissez aussi les mentions légales (`EDITEUR`, `EDITEUR_ADRESSE`…).

Sans `DOMAIN`, seul `http://localhost` répond. Ailleurs, les mots de passe voyageraient en clair et le navigateur bloquerait une
partie de l'application.

**Dans un bureau, sans nom de domaine public.** Mettez le nom de la machine dans `DOMAIN` et `HTTPS=interne`. Le serveur fabrique
alors son propre certificat, que chaque poste doit approuver une fois. Il se récupère ainsi :

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt certificat-viewer-bim.crt
```

Si votre service informatique fournit un certificat, mettez `HTTPS=fichier` et déposez `certificat.pem` et `cle.pem` dans
`deploy/certificats/`.

## Comptes

| Réglage `REGISTRATION` | Qui peut créer un compte |
| --- | --- |
| `approval` (par défaut sans e-mail) | Tout le monde demande ; l'administrateur du serveur valide dans « Serveur » |
| `open` (par défaut avec e-mail) | Tout le monde, après avoir confirmé son adresse |
| `invite` | Seulement les personnes invitées |

L'envoi d'e-mails est facultatif (`SMTP_URL`, `MAIL_FROM`). Sans lui, les liens d'invitation et de nouveau mot de passe se copient
depuis l'écran et s'envoient à la main.

Valider une demande revient à garantir que l'adresse appartient bien à cette personne : elle reçoit les accès déjà ouverts pour
cette adresse. L'écran les affiche avant de valider.

## Assistant IA

Il est facultatif. Donnez l'adresse d'une API au format OpenAI (`AI_URL`, `AI_KEY`, `AI_MODEL`), en ligne ou locale. L'administrateur
de chaque entreprise doit ensuite l'activer. Les questions posées, et les propriétés qu'elles concernent, partent vers ce service.

## Sauvegarder et restaurer

La sauvegarde contient la base et tous les fichiers. Elle s'écrit dans `sauvegardes/`, à côté de `compose.yaml` :

```bash
docker compose run --rm api sauvegarde
```

Copiez ce dossier ailleurs : une sauvegarde sur le même disque ne protège pas d'une panne de disque. Pour la programmer chaque
nuit, ajoutez cette commande au planificateur de la machine (cron, Planificateur de tâches).

Restaurer **remplace** tout ce qui est sur le serveur par le contenu de la sauvegarde :

```bash
docker compose run --rm api restaurer 2026-12-25-0230
```

Les mots de passe internes ne sont pas dans la sauvegarde : une nouvelle installation crée les siens, puis on y restaure.

## Mettre à jour

Faites une sauvegarde, récupérez la nouvelle version, puis :

```bash
docker compose up -d --build
```

La base est mise à niveau au démarrage. Pour revenir en arrière, reprenez l'ancienne version et restaurez la sauvegarde.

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
| « ports are not available » au démarrage | Un autre programme utilise le port 80. Réglez `HTTP_PORT=8080` dans `.env`, puis ouvrez http://localhost:8080 |
| « ce serveur n'a pas encore d'adresse » | Réglez `DOMAIN` (voir plus haut) |
| « Le serveur ne répond pas » | `docker compose ps`, puis `docker compose logs api` |
| Le lien d'installation ne marche plus | `docker compose restart api` en affiche un nouveau, tant qu'il n'y a pas d'administrateur |

Pour tout effacer, fichiers et comptes compris : `docker compose down --volumes`. Rien ne permet de revenir en arrière.

## Droits d'usage

Le fichier [LICENSE](../LICENSE) dit qui a le droit d'utiliser ce logiciel. Ce guide ne donne aucun droit supplémentaire.
