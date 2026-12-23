# Local Midnight network for the relay tests

`docker-compose.yml` starts a local Midnight network: one node, UmbraDB with its PostgreSQL, and one proof server.
There is no midnight-indexer: the relay and the tests read the chain from UmbraDB. The node is the release Midnight
Preprod runs (2.1.101) with its `dev` preset.

| Service | Image | Address on the host |
|---|---|---|
| Node | `midnightntwrk/midnight-node:2.1.101` | `ws://127.0.0.1:$AA00083_NODE_PORT` (JSON-RPC over HTTP on the same port) |
| PostgreSQL | `postgres:18-alpine` (UmbraDB's pin) | `127.0.0.1:$AA00083_PG_PORT` |
| UmbraDB | built by `umbradb/Dockerfile`, profile `umbradb` | `http://127.0.0.1:$AA00083_UMBRADB_PORT` |
| Proof server | `midnightntwrk/proof-server:9.0.2` | `http://127.0.0.1:$AA00083_PROOF_PORT` |

Each image is pinned by digest; UmbraDB is built from `midnightntwrk/umbradb` at a pinned commit
(`AA00083_UMBRADB_COMMIT`, default `07fe26334fddd88baa6bb0a751ab09736e22d6a8`), with the IPIR+SP add-on its Dust
module loads, built for the CPU. Its configuration, `umbradb/umbradb.config.ts`, runs on `undeployed` from block 0 with
the modules the relay and the tests read: `mod-chain` with `core-tx-identifiers`, `mod-unshielded`, `mod-dust` with
its four file modules, and `mod-contracts` (the counter's state, for the UmbraDB provider). There is no
`mod-shielded`, so every localnet test also shows that the relay starts and pays without it. The node runs runtime
`midnight` spec version 2001100 from genesis, transaction version 4, a block about every 6 seconds; the Dust era
starts at block 0.

## Set up for a shared host

- A bridge network, and each port is published on 127.0.0.1 only, on a port you choose. UmbraDB's admin listener stays
  inside its container.
- The node's p2p stays inside its container. The compose file gives the dev preset's arguments in full (arguments in
  `command:` replace the preset's list) without `--prometheus-external`, plus `--listen-addr /ip4/127.0.0.1/tcp/30333`
  and `--no-mdns`. The node has no bootnodes, and neither its p2p port nor its metrics port is published, so it never
  meets another network's peers.
- Every container has restart policy `no`: none of them comes back by itself after a host reboot, where it could take
  a port another service needs. Bring the stack down when the tests end.
- Node, PostgreSQL and UmbraDB data are bind mounts into a directory you create, and the containers run as your user.
  You can then delete the data without root.
- The node reports healthy once block 1 exists, not when its RPC first answers.
- Each proof server is limited to 6 CPUs and 20 GB of memory. A large contract's proof can use 14 to 17 GiB.

If the host also runs another Midnight node or UmbraDB, keep its ports out of the ones you choose here.

## Run

Choose six free ports above 10000. Run the commands from the repository root. (If Docker Desktop's context is empty on
your host, add `--context default` to each `docker` command.)

```sh
DATA=<a directory with room for the chain>                     # node, PostgreSQL and UmbraDB data
mkdir -p "$DATA/node" "$DATA/postgres" "$DATA/umbradb"         # the compose file refuses to create them
( umask 077; cat > "$DATA/run.env" <<EOF
AA00083_UID=$(id -u)
AA00083_GID=$(id -g)
AA00083_DATA_DIR=$DATA
AA00083_NODE_PORT=<free port>
AA00083_PG_PORT=<free port>
AA00083_UMBRADB_PORT=<free port>
AA00083_PROOF_PORT=<free port>
AA00083_USER_PROOF_PORT=<free port>
AA00083_PG_PASSWORD=$(openssl rand -hex 32)
EOF
)
docker compose --env-file "$DATA/run.env" -f test/localnet/docker-compose.yml \
  -f test/localnet/docker-compose.user-prover.yml --profile umbradb up -d --wait --build
```

The compose project is `aa00083-r`. The first `--build` builds UmbraDB's image (about 3 minutes on a 12-core machine,
the add-on included); from empty directories, `up --wait` then returns in about 20 seconds. UmbraDB follows the node's
finalized blocks, a few blocks behind its best block.

To run UmbraDB from a local build of the same commit instead of the container (`npm ci`, `npm run build`,
`npm run build:native` in a checkout of it), leave out `--profile umbradb` and run the same configuration with the
container's settings pointed at the host's ports:

```sh
mkdir -p "$DATA/host-umbradb/node_modules" && ln -s <the UmbraDB checkout> "$DATA/host-umbradb/node_modules/umbradb"
cp test/localnet/umbradb/umbradb.config.ts "$DATA/host-umbradb/"
( set -a; . "$DATA/run.env"; cd "$DATA/host-umbradb"; UMBRADB_DATA_DIR="$DATA/umbradb" \
  UMBRADB_NODE_URL="ws://127.0.0.1:$AA00083_NODE_PORT" UMBRADB_PG_HOST=127.0.0.1 UMBRADB_PG_PORT="$AA00083_PG_PORT" \
  PGPASSWORD="$AA00083_PG_PASSWORD" UMBRADB_API_LISTEN="127.0.0.1:$AA00083_UMBRADB_PORT" \
  UMBRADB_ADMIN_LISTEN=127.0.0.1:<free port> node node_modules/umbradb/dist/cli/main.js run --config umbradb.config.ts )
```

The base file's proof server is the relay's own: it proves only the DUST spend the relay adds.
`docker-compose.user-prover.yml` adds `proof-server-user` (the same release, port `AA00083_USER_PROOF_PORT`), the
proof server a dApp user runs on their own machine; the tests prove every contract circuit with it.

Check that the network works: the node's best block number grows, UmbraDB's head follows the node's finalized head,
and UmbraDB serves the Dust module.

```sh
curl -s -H 'Content-Type: application/json' \
  -d '{"id":1,"jsonrpc":"2.0","method":"chain_getFinalizedHead","params":[]}' http://127.0.0.1:<node port>
curl -s http://127.0.0.1:<UmbraDB port>/chain/head
curl -s http://127.0.0.1:<UmbraDB port>/dust/manifest
```

The dev chain's genesis-funded wallet has the seed
`0000000000000000000000000000000000000000000000000000000000000001`.

## Stop

```sh
docker compose --env-file "$DATA/run.env" -f test/localnet/docker-compose.yml \
  -f test/localnet/docker-compose.user-prover.yml --profile umbradb down
docker ps -a --filter label=com.docker.compose.project=aa00083-r   # prints only the header
```

`down` removes the containers and the network. The chain stays in `$DATA`; delete that directory for a new chain.
Never reuse the PostgreSQL or UmbraDB directories with a different node directory: UmbraDB would hold another chain's
blocks.
