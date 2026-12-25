# One image for every role (MODE=cohosted | sequencer | witness), and the $0 public demo
# (MODE=cohosted DEMO_MODE=true on Render, ADR-0017). Node 24 runs the TypeScript sources
# directly (type stripping), so only the web app has a build step.
# CI builds this image and smoke-tests it against Postgres under Render's free-plan limits on every
# push (.github/workflows/ci.yml, job "container"); infra/smoke-local.sh runs the same test locally.

FROM node:24-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
# Workspace manifests first, so dependency layers are cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/tlog/package.json packages/tlog/
COPY packages/rules/package.json packages/rules/
COPY packages/shared/package.json packages/shared/
COPY packages/config/package.json packages/config/
COPY apps/api/package.json apps/api/
COPY apps/witness/package.json apps/witness/
COPY apps/web/package.json apps/web/
COPY eval/package.json eval/

# Build stage: the staff app, oversight app and member portal (needs dev dependencies).
FROM base AS web
RUN pnpm install --frozen-lockfile --filter "@saakshi/web..."
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @saakshi/web build

# Runtime: production dependencies of the API (which includes the witness) and the built apps.
FROM base AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0
RUN pnpm install --frozen-lockfile --prod --filter "@saakshi/api..."
COPY packages packages
COPY apps/api apps/api
COPY apps/witness apps/witness
COPY --from=web /app/apps/web/dist apps/web/dist
COPY --from=web /app/apps/web/dist-portal apps/web/dist-portal

# Keys and databases come from the environment (or files mounted at run time), never the image.
USER node
EXPOSE 3000 4100
CMD ["node", "apps/api/src/main.ts"]
