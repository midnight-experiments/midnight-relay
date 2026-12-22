# syntax=docker/dockerfile:1
# UmbraDB for the relay's localnet (../docker-compose.yml, profile `umbradb`): midnightntwrk/umbradb at UMBRADB_COMMIT,
# built with its IPIR+SP add-on (`npm run build:native`), which mod-dust loads, and the configuration of this folder.
# The add-on is built without its GPU backends (`--no-default-features`): it answers on the CPU.
#
# Base images are pinned by digest. The Rust image's toolchain is the one UmbraDB's native/ipir-sp/rust-toolchain.toml
# names (1.92.0); Node.js comes from the official image of the same Debian release.

FROM node:24.11.1-bookworm-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57 AS node

FROM rust:1.92.0-bookworm@sha256:e90e846de4124376164ddfbaab4b0774c7bdeef5e738866295e5a90a34a307a2 AS build
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
ARG UMBRADB_COMMIT
# The commit, fetched by its id and checked: a moved branch or tag cannot change what is built.
RUN test -n "$UMBRADB_COMMIT" \
 && git init -q /src && cd /src \
 && git fetch -q --depth 1 https://github.com/midnightntwrk/umbradb.git "$UMBRADB_COMMIT" \
 && git checkout -q FETCH_HEAD \
 && test "$(git rev-parse HEAD)" = "$UMBRADB_COMMIT"
WORKDIR /src
# UmbraDB's .npmrc keeps ignore-scripts=true: no dependency's install script runs.
RUN npm ci --no-audit --no-fund && npm run build && bash native/ipir-sp/build.sh native --no-default-features
COPY umbradb.config.ts /src/umbradb.config.ts
RUN UMBRADB_DATA_DIR=/data UMBRADB_NODE_URL=ws://node:9944 UMBRADB_PG_HOST=postgres UMBRADB_PG_PORT=5432 \
    UMBRADB_API_LISTEN=0.0.0.0:8080 UMBRADB_ADMIN_LISTEN=127.0.0.1:8081 \
    node dist/cli/main.js config check umbradb.config.ts

FROM node:24.11.1-bookworm-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57
# The checkout as built: the package, its dependencies, the add-on and the configuration, which imports "umbradb", the
# package's own name.
COPY --from=build /src /app
WORKDIR /app
CMD ["node", "dist/cli/main.js", "run", "--config", "/app/umbradb.config.ts"]
