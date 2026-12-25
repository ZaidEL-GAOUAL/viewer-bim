# La page d'accueil et l'application, servies par Caddy. À construire depuis la racine du dépôt.
FROM node:24-alpine AS construction
WORKDIR /viewer
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Le site public se construit sans cela : l'écran des comptes n'existe que sur une installation avec serveur.
ENV VITE_PLATFORM=1
# Les adresses du site public (.env.production) n'ont rien à faire ici : tout passe par l'API de ce serveur.
ENV VITE_ASSISTANT_URL= VITE_SUPABASE_URL= VITE_SUPABASE_KEY=
RUN npm run build:platform

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY landing /site/accueil
COPY --from=construction /viewer/dist /site/app
COPY --from=construction /viewer/node_modules/@fontsource/barlow/files/barlow-latin-400-normal.woff2 /viewer/node_modules/@fontsource/barlow/files/barlow-latin-500-normal.woff2 /viewer/node_modules/@fontsource/barlow/files/barlow-latin-600-normal.woff2 /viewer/node_modules/@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-500-normal.woff2 /site/accueil/polices/
