# Build do frontend e entrega estatica via NGINX.
#
# O contexto de build e a raiz do repositorio (ver docker-compose.yml), porque
# `frontend` depende do workspace `@battle/shared`.

FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY frontend/package.json frontend/
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY frontend frontend

# `shared` primeiro: o frontend importa o `dist` dele.
RUN npm run build --workspace @battle/shared \
 && npm run build --workspace @battle/frontend


FROM nginx:1.27-alpine AS runtime

COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html

EXPOSE 80
