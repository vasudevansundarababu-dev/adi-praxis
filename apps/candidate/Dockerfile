# praxis-candidate (Next.js standalone). Build from the repository root: docker build -f apps/candidate/Dockerfile .
# Settings, including the bounded /api/v1 proxy target, are read at runtime.
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/candidate/package.json apps/candidate/
COPY packages/shared/package.json packages/shared/
COPY packages/screen-parts/package.json packages/screen-parts/
RUN pnpm install --frozen-lockfile --filter @praxis/candidate...
COPY packages/shared packages/shared
COPY packages/screen-parts packages/screen-parts
COPY apps/candidate apps/candidate
# Default /api/v1 upstream, available as a runtime override. Behind the load balancer (M8) /api is routed
# before it reaches Next, so the default is only used by the demo environment.
ARG API_BASE_URL=http://localhost:4000
ENV NEXT_TELEMETRY_DISABLED=1 API_BASE_URL=$API_BASE_URL
RUN pnpm --filter @praxis/candidate build

FROM node:22-slim AS runtime
ARG API_BASE_URL=http://localhost:4000
ENV API_BASE_URL=$API_BASE_URL
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/candidate/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/candidate/.next/static ./apps/candidate/.next/static
COPY --from=build --chown=node:node /repo/apps/candidate/public ./apps/candidate/public
USER node
EXPOSE 8080
CMD ["node", "apps/candidate/server.js"]
