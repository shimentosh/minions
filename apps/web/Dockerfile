# Minions web app, served by nginx, which also proxies /api to the API
# container. Build context: the repository root.
#   docker build -f apps/web/Dockerfile .

FROM node:24-slim AS build
ENV CI=true
RUN npm install -g pnpm@11.5.3
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core packages/core
COPY apps/web apps/web
COPY apps/extension apps/extension
RUN pnpm install --frozen-lockfile --filter "@minions/web..." --filter "@minions/extension..."
# Same origin: the browser calls /api/..., nginx forwards it. The image then
# works on any domain.
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN pnpm --filter @minions/core build && pnpm --filter @minions/web build
# The Chrome extension, offered at /extension. It only talks to the address it
# is built for, so it needs this site's own; without it the download is left out.
ARG PUBLIC_WEB_URL=
RUN cd apps/extension && MINIONS_WEB_URL="$PUBLIC_WEB_URL" node scripts/pack.mjs ../web/dist/downloads

FROM nginx:1.28-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/web/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD wget -qO /dev/null http://127.0.0.1/ || exit 1
