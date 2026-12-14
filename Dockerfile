# HOLOMAP — image unique : le serveur sert l'API et l'interface compilée.
FROM node:24-bookworm-slim

# Outils de compilation, au cas où better-sqlite3 n'a pas de binaire prêt.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --foreground-scripts

COPY . .
RUN npm run build

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    API_PORT=8787 \
    DB_PATH=/app/data/holomap.db

VOLUME ["/app/data"]
EXPOSE 8787

CMD ["npm", "start"]
