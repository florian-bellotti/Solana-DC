# --- deps + build -------------------------------------------------------------
FROM node:22-bookworm-slim AS builder

# pnpm via npm rather than corepack since this repo doesn't pin a
# packageManager in package.json.
RUN npm install -g pnpm@10

WORKDIR /build

# pnpm-workspace.yaml here only carries `ignoredBuiltDependencies`, but pnpm 10
# parses it before reaching that field and requires `packages:` in workspaces.
# Pull it in alongside package.json + lockfile so install layer caching still
# works, and use --ignore-workspace to disable workspace handling for the
# single-package install.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-workspace

COPY . .
# Opt into next.config.ts's standalone branch — Vercel builds skip it.
ENV BUILD_STANDALONE=1
RUN pnpm --ignore-workspace build

# --- runtime ------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --uid 10001 vmap

WORKDIR /app

# Next.js standalone output: tiny self-contained Node server + static assets.
COPY --from=builder --chown=vmap:vmap /build/.next/standalone ./
COPY --from=builder --chown=vmap:vmap /build/.next/static ./.next/static
COPY --from=builder --chown=vmap:vmap /build/public ./public

USER vmap

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

EXPOSE 3000

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
