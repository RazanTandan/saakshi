# One image for every role (MODE=cohosted | sequencer | witness). Node 24 runs the TypeScript
# sources directly (type stripping), so there is no build step.
# UNVERIFIED: Docker was not available on the development machine (see docs/runbook.md).
FROM node:24-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable

# Manifests first, so dependency layers are cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/tlog/package.json packages/tlog/
COPY packages/rules/package.json packages/rules/
COPY packages/shared/package.json packages/shared/
COPY packages/config/package.json packages/config/
COPY apps/api/package.json apps/api/
COPY apps/witness/package.json apps/witness/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --prod --filter @saakshi/api...

COPY packages packages
COPY apps/api apps/api
COPY apps/witness apps/witness

# Keys, genesis and network.json are mounted at run time, never baked into the image.
USER node
EXPOSE 3000 4100
CMD ["node", "apps/api/src/main.ts"]
