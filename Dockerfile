# syntax=docker/dockerfile:1.7
# One image for api + gateway + setup jobs (different CMD); the dashboard is a separate static stage.
FROM node:26-bookworm-slim AS build
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:26-bookworm-slim AS runtime
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 onemcp
WORKDIR /app
COPY --from=build --chown=onemcp:onemcp /app /app
USER onemcp
ENV NODE_ENV=production
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "apps/gateway/dist/main.js"]

FROM nginx:1.31-alpine AS web
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY infra/nginx/web.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=755 infra/nginx/40-onemcp-config.sh /docker-entrypoint.d/40-onemcp-config.sh
# config.js is rewritten at start; nginx workers run unprivileged but the entrypoint runs as root.
ENV ONEMCP_API_URL=http://localhost:4100 ONEMCP_GATEWAY_URL=http://localhost:4000 ONEMCP_WEB_URL=http://localhost:3000 ONEMCP_DEMO=false
EXPOSE 80
