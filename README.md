# Midnight relay

The relay pays the network fee for transactions that a page builds and proves without a wallet. The page sends a
proved, unbalanced transaction. The relay adds the DUST spend from its own wallet, proves that spend with its own
proof server, signs, and submits the transaction. It never adds NIGHT or tokens, and it never proves the page's
circuits: the user's proof server does that.

It runs on wallet-sdk 2.0.1's packages: wallet-sdk-facade 5.0.1, dust-wallet 5.1.0 and ledger-v9 1.0.2. Its tests'
clients are on the same line: midnight-js 6.0.0, compact-runtime 0.22.0 and contracts compiled with Compact 0.37.0
(the counter fixture in `test/fixtures/`). Proof server 9.0.2 proves both the relay's DUST spends and the clients'
circuits. The relay does not depend on any contract: it balances whatever proved transaction it is given.

It reads the chain from [UmbraDB](https://github.com/midnightntwrk/umbradb), never from the midnight-indexer: its DUST
by UmbraDB's private sync, its NIGHT from UmbraDB's unshielded module, and the blocks and transaction results from its
chain module. It syncs no shielded coins. See [UmbraDB](#umbradb).

## Routes

All bodies are JSON. A transaction is hex-encoded bytes.

| Route | Request | Answer |
|---|---|---|
| `POST /balance` | `{ "tx": <proved, unbound transaction>, "ttl"?: <ISO time> }` | `{ "tx": <finalized transaction>, "txHash", "identifiers", "estimatedFeeSpecks", "declaredFeeSpecks", "feeMultiplier", "ttl" }` |
| `POST /submit` | `{ "tx": <finalized transaction> }` | `{ "txId", "txHash", "declaredFeeSpecks", "feeRetries" }`, and for a transaction this relay balanced also `"identifiers", "ttl", "estimatedFeeSpecks", "feeMultiplier"`; after refusals for the fee also `"feeAttempts"` |
| `POST /relay` | as `/balance` | as `/submit`, plus `"balanceMs", "totalMs"` |
| `GET /status` | none | Sync state and each wallet part's position (`progress`), addresses, NIGHT and DUST balances, coin counts, relay counters (with the fee retries), the fee policy (`feePolicy`), and UmbraDB's head, connection, Dust passes and request counts (`umbradb`). It never returns keys or URLs. |

- `/balance`, `/submit` and `/relay` take one transaction at a time, in arrival order. `/submit` and `/relay` answer
  after the node includes the transaction, which takes 15 to 20 seconds on a 6-second-block network.
- Fees: see [Fees](#fees). The `txId` and `txHash` of a `/submit` or `/relay` answer are those of the transaction the
  node accepted, which differs from the one posted when the relay balanced it again after a refusal for the fee.
- Each DUST spend is dated at the block of the last Dust pass the wallet applied, and no pass is applied while a spend
  is being built, so the spend's roots and its date always match (a mismatch is refused by the node as an invalid
  DUST spend, custom error 170). When that block is too old for the spend's TTL (its time plus the DUST grace period
  is before the TTL), or the wallet lacks DUST while UmbraDB holds a newer block, the relay runs one Dust pass first
  (2 to 4 seconds on Preprod; `dustPassMs` in the `balanced` log line). The TTL counts from after this wait.
- The DUST spend expires at `ttl`. The relay uses the caller's `ttl` if it is 15 seconds to `RELAY_TX_TTL_MS` ahead.
  Otherwise it uses `RELAY_TX_TTL_MS`. A balanced transaction must be submitted before then. If the transaction is not
  submitted through the relay, the relay releases its DUST 30 seconds after the TTL. When the node refuses a
  submitted transaction, the wallet gives its DUST back if the refusal proves that no block holds it; otherwise the
  DUST stays booked until the wallet's sync or the TTL settles it.
- The relay answers with these error codes:
  - `400`: the bytes are not a proved, unbound (or for `/submit`, finalized) ledger-9 transaction. Nothing is spent.
  - `401`: the bearer token is missing or wrong.
  - `403`: the `Origin` is not allowed by `RELAY_CORS_ORIGINS`.
  - `415`: the POST body is not `application/json`.
  - `422`: the wallet cannot balance the transaction.
  - `502`: the node refused the transaction. When the node said why, the answer's `node` field holds its answer: the
    JSON-RPC error's `code` (1010 for an invalid transaction), `message` and `data` (for example
    `Custom error: 104`), or `kind` and `message` for a refusal on the transaction's status stream. `error` repeats
    the code and message. After refusals for the fee, `feeAttempts` lists each refused submission (`txHash`,
    `feeMultiplier`, `declaredFeeSpecks`, `node`).
  - `503`: the wallet is not connected to UmbraDB, has been out of sync for longer than `RELAY_SYNC_WAIT_MS`, or its
    DUST is still pending. The answer includes `Retry-After`.

`client/relay-provider.ts` implements midnight-js's `walletProvider.balanceTx` and `midnightProvider.submitTx`
with these routes. It has no dependencies; a project copies it into its own source. A change to the routes must
reach every copy.

## Configuration

Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `RELAY_MNEMONIC` | — | The wallet: a BIP-39 English mnemonic (seed = `mnemonicToSeedSync(words, '')`) or a 32- or 64-byte hex seed |
| `RELAY_MNEMONIC_FILE` | — | A file that holds the mnemonic, used instead of `RELAY_MNEMONIC` |
| `RELAY_SECRETS_ENV_FILE` | — | An env file (`KEY=VALUE` lines) to read secrets from, so the file is never copied |
| `RELAY_MNEMONIC_VAR` | — | The name of the mnemonic in `RELAY_SECRETS_ENV_FILE` |
| `RELAY_UMBRADB_URL` | — | The UmbraDB API's base URL, `http` or `https`, with no credentials, query or fragment (required). Its topics socket is the same URL with `ws` or `wss`. |
| `RELAY_NODE` | — | Node WebSocket URL (required). Its JSON-RPC over HTTP is the same URL with `http` or `https`. |
| `RELAY_PROOF_SERVER` | — | The relay's own proof server, which proves only the DUST spend (required) |
| `RELAY_NETWORK_ID` | — | `undeployed`, `preprod`, … (required) |
| `RELAY_HOST` | `127.0.0.1` | `127.0.0.1`, `localhost` or `::1`. The relay does not start on any other address. |
| `RELAY_PORT` | `0` (any free port) | The port. The relay logs the port it listens on. |
| `RELAY_TOKEN`, `RELAY_TOKEN_FILE` | none | A bearer token, at least 16 characters. When a token is set, every route requires it. |
| `RELAY_CORS_ORIGINS` | none | Comma-separated page origins that may call the relay from a browser, for example `http://localhost:5173`. An entry `scheme://*.domain[:port]`, such as `https://*.umbradb.com`, allows every subdomain of the domain, at any depth, with that scheme and port, but not the domain itself. The domain needs two labels or more. |
| `RELAY_TX_TTL_MS` | `60000` | The longest TTL of a DUST spend |
| `RELAY_SYNC_WAIT_MS` | `60000` | How long the wallet may be out of sync before a request that needs its DUST (`/balance`, `/relay`) gets 503. Until then the request waits. |
| `RELAY_DUST_WAIT_MS` | `30000` | How long a request waits for pending DUST before it gets 503 |
| `RELAY_FEE_FLOOR_DUST` | `20` | The least fee a DUST spend declares, in DUST (0 or more, up to 15 decimals) |
| `RELAY_FEE_MULTIPLIER` | `1.8` | `m` of the first balance: the fee declared is `max(floor, m × estimate)`. Above 0 and at most the cap, up to 3 decimals. A value below 1 makes the first submission short of the fee, which tests use to exercise the fallback; see [Fees](#fees) for what it can balance. |
| `RELAY_FEE_MULTIPLIER_CAP` | `10` | The largest `m` a fallback reaches; above 0 and at most 10 |
| `RELAY_MAX_BODY_BYTES` | `8388608` | The largest request body |

The relay checks every setting at start and exits with code 2, naming the setting, when it refuses one. It also exits
with code 2 when one of `RELAY_INDEXER_HTTP`, `RELAY_INDEXER_WS`, `RELAY_BLOCKFROST_PROJECT_ID`, `RELAY_STATE_DIR` or
`RELAY_SAVE_INTERVAL_MS` is set, in the environment or in `RELAY_SECRETS_ENV_FILE`: it reads none of them.

The relay listens at once and syncs in the background. The wallet is not synced during the start, nor for a few seconds
after each of its transactions, while it reads its change. `/balance` and `/relay` wait for it, up to
`RELAY_SYNC_WAIT_MS`; `/submit` does not need it. While it is not synced, the relay logs each part's position once a
minute (`sync progress`). It keeps no wallet state on disk: every start syncs from nothing (one Dust pass and the
wallet's NIGHT), which takes 4 to 30 seconds on Preprod, depending on the connection to UmbraDB. While UmbraDB or the
node cannot be reached, or UmbraDB answers what the relay cannot read, the relay tries again every 30 seconds
(`umbradb.connect` in `/status` names the failure). It exits with code 2 when UmbraDB does not serve a module the
relay needs, when UmbraDB and the node name two different chains, or when the chain is below ledger 9. Once synced, it
follows UmbraDB's topics socket and runs a Dust pass on a new generation, before a spend that needs one, and about
every 1 h 45 min, before its DUST is too old to pay with (3 hours, the DUST grace period); each pass sends about 8 MB
of private queries on Preprod. If the chain moves to another protocol version, or UmbraDB to another chain, the relay
exits with code 1: the service that runs it has to start it again, and it syncs anew. On a host whose IPv6 addresses
change while the relay runs, start Node with `--dns-result-order=ipv4first`.

The logs are JSON lines on stdout. They never contain the mnemonic, a key, the token or the UmbraDB URL. The node and
proof server are logged by their scheme, host and port only. UmbraDB's own events (Dust passes, private calls) are
lines with `component: "umbradb"`; they carry heights, times and byte counts, never a key, a tree position, a
nullifier or a coin nonce. `/status` counts UmbraDB's requests by area (`chain`, `dust`, `unshielded`), the private
calls apart, with bytes up and down, the topics socket's frames, and any connection the relay refused
(`refusedElsewhere`, see [UmbraDB](#umbradb)).

## Fees

A DUST spend pays all the fee it declares. The relay declares `max(floor, m × estimate)`, where `estimate` is the
wallet SDK's fee for the transaction with the relay's DUST spend, at the price of the block the spend is dated at, with no
margin, and `m` starts at `RELAY_FEE_MULTIPLIER`. With the defaults: 20 DUST, or 1.8 times the estimate when that is
more. The wallet SDK prices the transaction with its proofs erased, so a transaction whose proofs are a large part of
its size gets less than `m` times its real fee.

If the node refuses a submission for its fee, the relay balances the same proved input again with `m` doubled, up to
`RELAY_FEE_MULTIPLIER_CAP`, and submits that, inside the same `/submit` or `/relay` request: 1.8, 3.6, 7.2, then 10,
at most three retries. The user's proofs are not made again; only the relay's DUST spend is proved again. A refusal is
for the fee when the node's transaction pool answers JSON-RPC 1010 with `Custom error: 138` (the ledger's balance
check) and no token other than DUST is overspent in the transaction. Every other refusal is answered at once with
502. The relay can balance again only a transaction it balanced itself and still holds: from `/balance` until it is
submitted or its DUST is released after the TTL, in the running process.

The wallet SDK declares its estimate times a margin in blocks (`feeBlocksMargin`) plus a fixed overhead
(`additionalFeeOverhead`), both read from the facade's configuration at each fee computation. The relay keeps the
margin at 0 and sets the overhead for each transaction to the fee it declares minus the estimate. The balanced
transaction's own fee can differ a little from the estimate: the price can change between the two, and the DUST spend
built for the fee to declare can differ in size from the one estimated (by about 0.00001 DUST on the localnet). The
relay reads the declared fee back from the balanced (not yet proved) transaction and keeps it when it is at least
`max(floor, m × that transaction's fee)`; otherwise it balances again from that fee, at most twice. The declared fee
can therefore exceed `max(floor, m × fee)` by less than `m` times that difference; `estimatedFeeSpecks` in the answers
and the log is the balanced transaction's own fee. Below `m` = 1 with the floor under the estimate the
overhead is negative, and the wallet SDK also adds it to the fee of the user's part alone: a transaction whose own
part pays less than the difference cannot be balanced, and `/balance` or `/relay` answers 422. A counter deploy can be
balanced at 0.5; a counter call cannot.

The log shows each step: `balanced` (`estimatedFeeSpecks`, `declaredFeeSpecks`, `feeMultiplier`, and `stepsMs`, the
time of each part of the balance: `dust` for the estimates and any wait for DUST, `balance`, `sign`, `finalize` for
the proof and binding), `refused for its fee` (the multiplier, the declared fee, the node's answer, the retries left),
`balanced again for the fee`, and `submitted` (`feeRetries`). `/status` counts `feeRefusals` (submissions refused for
their fee), `feeRetries` (transactions balanced again and submitted) and `acceptedAfterFeeRetry`, and reports the
policy (`feePolicy`: `floorDust`, `multiplier`, `multiplierCap`, `steps`).

## Run

Node 24 or later runs the TypeScript sources directly.

```sh
npm ci
RELAY_MNEMONIC_FILE=… RELAY_NETWORK_ID=… RELAY_NODE=… RELAY_UMBRADB_URL=… \
RELAY_PROOF_SERVER=… RELAY_PORT=… RELAY_CORS_ORIGINS=… npm start
```

## UmbraDB

The relay connects only to UmbraDB, the node and its proof server: `src/egress.ts` refuses any other host before a
connection is made, the midnight-indexer included, and logs it once (`egress refused`); no request follows a redirect.
At start the relay checks that the UmbraDB it reads serves, on the relay's network:

- `mod-chain` with `core-tx-identifiers`: the head, blocks, ledger parameters, and a transaction by identifier;
- `mod-unshielded`: the wallet's NIGHT;
- `mod-dust` with its four file modules (`mod-dust-spends`, `mod-dust-first-coins`, `mod-dust-paths`,
  `mod-dust-generation-paths`): the wallet's DUST, by private sync.

`mod-shielded` is not needed. The wallet's DUST and NIGHT are read through one package on top of the official wallet
SDK, `@midnightntwrk/wallet-sdk-umbradb-sync`. It is not on npm: `package.json` names its file in a release of
[midnight-wallet](https://github.com/midnight-experiments/midnight-wallet), where its source is, and
`package-lock.json` pins that file by its hash.

## Tests

`npm test` runs every `test/*.test.ts`, one file at a time, because the localnet suites share the genesis wallet. The
tests' clients take `midnight-js-contracts` and `midnight-js-types` from a release of
[midnight-js](https://github.com/midnight-experiments/midnight-js), whose finalized-transaction record has an optional
`tx`, as the UmbraDB provider needs; the other midnight-js packages come from npm.

- Without a network: `test/offline.test.ts` covers loopback-only binding, the mnemonic forms, the env file, the
  settings the relay refuses, the UmbraDB URL, a start against an unreachable UmbraDB and against one on another chain,
  redaction, origins, the fee policy and its settings, which refusals are for the fee, the fallback's steps, the node's
  refusal in a 502 answer, and that no indexer package is listed or imported. `test/egress.test.ts` covers the
  connection guard. The sync package's own tests cover the dates of its fees.
- The other suites need the localnet in `test/localnet/` (see its README): a node, UmbraDB with its PostgreSQL, and
  the two proof servers, the relay's and the user's. Give them the ports through `AA00083_RUN_ENV=<path to run.env>`.
  Inside a container on the compose network, use `TEST_NODE_URL`, `TEST_UMBRADB_URL`, `TEST_RELAY_PROOF_SERVER` and
  `TEST_USER_PROOF_SERVER`. Either way, `TEST_FIXTURES_DIR` must name the compiled counter
  (`test/fixtures/counter.compact`, compiled with Compact 0.37.0); `TEST_WORK_DIR` (default: a `midnight-relay-tests`
  directory in the system's temporary directory) holds the logs. Without a localnet, these suites are skipped.
  Every relay these suites start writes a log of its connection attempts (`test/helpers/connection-log.ts`), and each
  suite checks that none went anywhere but UmbraDB, the node and the relay's proof server.
  - `relay.test.ts`: the four relay scenarios (accepted, refused bytes, two at once, the token), `/status`, CORS, a
    restart, an unreachable UmbraDB, the node's refusal in a 502 answer, and the logs. It deploys and calls the counter.
  - `fee-policy.test.ts`: the fee declared with the default policy, read from the DUST spend in the node's block; the
    fallback (a relay started with floor 0 and `m` 0.5: the first submissions are refused for their fee, a later step
    is accepted, and a midnight-js call through the UmbraDB provider gets the accepted transaction's id and hash); a
    refusal for another reason answered at once.
  - `back-to-back.test.ts`: twenty transactions through `/relay`, each posted as soon as the one before is answered;
    none may be refused.
  - `umbradb-faults.test.ts`: a Dust read that fails while a fee is built is answered 503, and the relay stops with code 1
    when the chain moves to another protocol version.
  - `proof-server-browser.test.ts`: a page at `http://localhost:<port>` in headless Chromium sends midnight-js's
    proof requests to the user's proof server. It needs `TEST_CHROMIUM` or Playwright's cached headless shell. In a
    container, also set `TEST_CHROMIUM_NO_SANDBOX=1`.
- The tests read the chain through UmbraDB, never the midnight-indexer: a transaction's outcome and block from
  `GET /chain/transaction`, its bytes from the node's block (`test/helpers/umbradb.ts`), and contract states through
  the UmbraDB provider for midnight-js. `test/vendor/umbradb-provider/` holds a copy of that provider; its `SOURCE`
  names where it was copied from.

`test/preprod/contract-calls.ts` is not part of `npm test`, because it spends Preprod DUST (two transactions). Against
a running, synced relay, it deploys the counter fixture, waits for the relay to be restarted, and calls `increment`.
It records each transaction's outcome, block and block time from UmbraDB, the fee its DUST spend declares and the
ledger's fee for its bytes, each relay call's time, and each refusal with the relay's answer. The script header lists
its settings.

Tests of a particular project's contracts through a relay belong to that project, which runs them against a relay URL.
