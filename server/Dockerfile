# L'API. À construire depuis la racine du dépôt : elle partage quelques fichiers avec l'application (contrat, modules, relais IA).
# Node exécute le TypeScript directement : pas d'étape de compilation.
FROM node:24-alpine AS dependances
WORKDIR /viewer/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# La même image que la base : pg_dump et pg_restore y sont, toujours à sa version (« docker compose run --rm api sauvegarde »).
FROM postgres:18-alpine
COPY --from=dependances /usr/local/bin/node /usr/local/bin/node
RUN adduser -D -H -u 1000 viewer
ENV NODE_ENV=production NODE_NO_WARNINGS=1
WORKDIR /viewer
COPY package.json ./
COPY src/platform ./src/platform
COPY src/assistant ./src/assistant
COPY worker/src ./worker/src
COPY supabase/migrations ./supabase/migrations
COPY server ./server
COPY --from=dependances /viewer/server/node_modules ./server/node_modules
WORKDIR /viewer/server
USER viewer
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:3000/api/health
ENTRYPOINT ["node", "src/main.ts"]
CMD []
