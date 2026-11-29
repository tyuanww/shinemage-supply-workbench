FROM node:24-bookworm AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.28.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY docker ./docker
COPY tsconfig.base.json tsconfig.json ./
RUN pnpm install --frozen-lockfile && pnpm build && pnpm --filter @sw/web build && node --experimental-strip-types docker/use-dist.ts

FROM node:24-bookworm
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.28.2 --activate
COPY --from=build /app /app
ARG DEBIAN_MIRROR_HOST
RUN if [ -n "$DEBIAN_MIRROR_HOST" ]; then \
      case "$DEBIAN_MIRROR_HOST" in *[!a-zA-Z0-9.-]*) echo 'DEBIAN_MIRROR_HOST must be a hostname' >&2; exit 2;; esac; \
      sed -i "s|http://deb.debian.org/|https://$DEBIAN_MIRROR_HOST/|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && pnpm --filter @sw/report-renderers exec playwright install --with-deps chromium
ENV NODE_ENV=production
ENV UPLOAD_DIR=/data/uploads
CMD ["node", "--experimental-strip-types", "--import", "./docker/register.mts", "docker/start.ts"]
