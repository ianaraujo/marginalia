FROM oven/bun:1.5.0 AS base
WORKDIR /app

FROM postgres:17-bookworm AS backup
COPY --from=base /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY src/server/storage.ts src/server/storage.ts
COPY scripts/backup.ts scripts/backup.ts
USER postgres
ENTRYPOINT ["bun", "scripts/backup.ts"]

FROM base AS build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY src src
COPY public public
COPY index.html vite.config.ts tsconfig.json ./
RUN bun --bun run build

FROM base AS runtime
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile && mkdir -p data /run/archive && chown bun data /run/archive
COPY --from=build /app/dist dist
COPY src/server src/server
COPY src/shared src/shared
COPY drizzle drizzle
USER bun
EXPOSE 3000
CMD ["bun", "src/server/app.ts"]
