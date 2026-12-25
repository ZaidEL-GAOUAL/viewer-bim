#!/bin/sh
# Premier démarrage : les mots de passe internes, tirés au hasard et gardés dans le volume « secrets ».
# Un fichier déjà présent n'est jamais remplacé : la base et le stockage ont été créés avec lui.
set -eu
umask 022

secret() { # nom du fichier, longueur
  [ -s "/secrets/$1" ] && return
  head -c 256 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c "$2" > "/secrets/$1.part"
  # 256 octets donnent en moyenne 62 caractères utiles : on vérifie plutôt que de le supposer.
  [ "$(wc -c < "/secrets/$1.part")" -eq "$2" ] || { rm -f "/secrets/$1.part"; secret "$1" "$2"; return; }
  mv "/secrets/$1.part" "/secrets/$1"
}

secret base 40
secret base_api 40
secret stockage_cle 20
secret stockage_secret 40

# Une seule identité, limitée au dossier de l'application : pas d'accès anonyme.
cat > /secrets/stockage.json.part <<JSON
{"identities":[{"name":"viewer-bim","credentials":[{"accessKey":"$(cat /secrets/stockage_cle)","secretKey":"$(cat /secrets/stockage_secret)"}],"actions":["Read:$S3_BUCKET","Write:$S3_BUCKET","List:$S3_BUCKET","Tagging:$S3_BUCKET"]}]}
JSON
mv /secrets/stockage.json.part /secrets/stockage.json

# L'API écrit les sauvegardes avec l'utilisateur 1000. Seul un dossier que Docker vient de créer (vide, à root) lui est donné : les droits
# d'un dossier choisi par vous (BACKUP_DIR) restent les vôtres, et la sauvegarde dira si elle ne peut pas y écrire.
if [ "$(stat -c %u /sauvegardes)" = 0 ] && [ -z "$(ls -A /sauvegardes)" ]; then
  chown 1000:1000 /sauvegardes 2>/dev/null && chmod 700 /sauvegardes || true
fi
