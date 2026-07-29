# Build multi-stage: compila o workspace inteiro e entrega apenas o runtime.
#
# O contexto de build e a raiz do repositorio (ver docker-compose.yml), porque
# `server` depende do workspace `@battle/shared`.

FROM node:24-alpine AS build
WORKDIR /app

# Manifests primeiro: mantem a camada de dependencias em cache enquanto so o
# codigo muda. `npm ci` exige que todos os workspaces do lockfile existam.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY frontend/package.json frontend/
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY server server

# `shared` antes de `server`: o segundo consome o `dist` do primeiro.
RUN npm run build --workspace @battle/shared \
 && npm run build --workspace @battle/server


FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY frontend/package.json frontend/

# Sem devDependencies: tsx, vitest e @colyseus/testing nao vao para producao.
RUN npm ci --omit=dev --workspace @battle/server --include-workspace-root \
 && npm cache clean --force

COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/server/dist server/dist

USER node
EXPOSE 2567

# As migracoes rodam no bootstrap, antes de aceitar trafego (PRD 19.3).
CMD ["node", "server/dist/index.js"]
