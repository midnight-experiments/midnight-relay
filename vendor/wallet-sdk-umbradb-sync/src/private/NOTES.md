# Private sync client for Node (`src/private`): notes

State on 2026-12-18. Server used: `http://127.0.0.1:10620` (Preprod, UmbraDB 0.10.0, heights 3,887,264 to 3,887,352).
Ledger package: `@midnightntwrk/ledger-v9` 1.0.2. Node 24.9.0, Apple M4 Max (16 cores).

## What is here

| Path | Content |
| --- | --- |
| `index.ts` | `createShieldedSync`, `createDustSync`, re-exports of the builders, types and errors |
| `types.ts` | options and pass results (`PrivateSyncOptions`, `ShieldedPass`, `DustPass`, `TreeMaterial`, …), every field documented |
| `sync/shielded.ts`, `sync/dust.ts` | one pass of each module |
| `sync/common.ts`, `sync/files.ts`, `sync/shielded-crypto.ts` | target height and restarts, file tails with etags, settling a coin from its read record |
| `net/http.ts`, `net/meter.ts` | routes, refusals, retries, the 20-height window; cost per phase |
| `pir/reader.ts`, `pir/masks.ts` | masks and one fixed-size private call |
| `scan/threads.ts` | the scan of `file/commitments` on worker threads with the WASM kernel |
| `state/collapsed.ts`, `state/zswap.ts`, `state/dust.ts`, `state/errors.ts` | exact-size tree build, `buildZswapState`, `buildDustState`, `StateMismatchError` |
| `runtime.ts`, `keys.ts`, `platform.ts`, `webassembly.d.ts` | loading the two WASM modules, keys from the SDK's key objects, ambient `WebAssembly` types |
| `lib/` | byte helpers, `etag`, one import point for the vendored UmbraDB files |
| `vendor/` | vendored TypeScript (UmbraDB client files, scan kernel wrapper) |
| `../../vendor/` | vendored binaries: `pss-kernel.wasm` (751,590 B), `ipir-sp-client.wasm` (184,031 B), their digests, `COMMIT`, `LICENSE` |
| `../../test/private/` | `verify.ts`, `passes.ts`, `nullifier-rule.ts`, and their output in `evidence/` |

4,487 lines outside `vendor/`; 30 vendored TypeScript files.

## The API as built

```ts
createShieldedSync(options: PrivateSyncOptions, keys: ledger.ZswapSecretKeys): Promise<ShieldedSync>
createDustSync(options: PrivateSyncOptions, key: ledger.DustSecretKey): Promise<DustSync>

interface ShieldedSync { pass(options?: PassOptions): Promise<ShieldedPass>; close(): Promise<void> }
interface DustSync     { pass(options?: PassOptions): Promise<DustPass>;     close(): Promise<void> }

buildZswapState(pass: ShieldedPass, zswapSecretKeys: ledger.ZswapSecretKeys,
                report?: (r: ZswapBuildReport) => void): ledger.ZswapLocalState            // synchronous
buildDustState(pass: DustPass, dustSecretKey: ledger.DustSecretKey, pending?: readonly PendingDust[],
               report?: (r: DustBuildReport) => void): ledger.DustLocalState               // synchronous

loadRuntime(): Promise<Runtime>   // what both create functions await; needed only to call a builder with no sync created
```

`PrivateSyncOptions`: `umbradbUrl`, `genesis` (64 hex digits, checked against every manifest), `network?` (label),
`threads?`, `fetch?`, `WebSocket?` (accepted, unused), `onCall?(call: CallReport)`, `onLog?(line)`, `startDate?`,
`stepBackDays?`, `requestsPerTable?`, `heightAheadMs?`. `PassOptions`: `waitForNewHeight?`.

`CallReport` (one for each private call): `module`, `table`, `purpose`, `height`, `requests`, `padding`, `waiting`
(rows left for the next pass), `bytesUp`, `bytesDown`, `ms`. It never names a row.

Errors: `StateMismatchError` (tree, `root` or `size`, expected, built), `MissingGroupError`, `TreeMaterialError`,
`WrongChainError`, `EtagMismatch`, `Refusal`, `ServerError`, `SyncClosedError`, `RuntimeNotLoadedError`.

Two answers asked for:

- **Held-back shielded coins are left out of `buildZswapState`.** Only coins whose status is `unspent` are inserted.
  `spent` and `held-back` coins sit inside collapsed blocks, so the root and `firstFree` are the manifest's whatever
  the coins' statuses.
- **`threads: 0`** runs the scan of `file/commitments` on the calling thread, with the kernel instance of that thread
  (it blocks the event loop for the scan). Without `threads`, the count is the machine's cores less one, at most 8. A
  scan of 2,048 entries or fewer runs on the calling thread whatever `threads` is. `createDustSync` ignores `threads`.

## Ported from the web wallet

Source: the working copy of the UmbraDB web wallet (`umbra-web-client`) that runs headless in Node, with UmbraDB client
files of commit `96998ed9` and universal client files of commit `d8284d4fb0a5f5990897cfbca9f1487872133dec`.

| Here | From | Change |
| --- | --- | --- |
| `lib/bytes.ts`, `lib/etag.ts`, `net/meter.ts`, `pir/masks.ts` | same paths under `src/` | none |
| `lib/umbradb.ts` | `src/lib/umbradb.ts` | import paths; re-exports `GROUP_DEPTH`, `groupLevels`, `groupRootOf`, `rootFromGroups`, `TREE_DEPTH` added |
| `net/http.ts` | `src/net/http.ts` | constructor parameter properties written as fields (`erasableSyntaxOnly`); `parameters(height?)` takes a height |
| `sync/files.ts` | `src/sync/files.ts` | `EtagMismatch` constructor written with fields |
| `sync/shielded-crypto.ts` | `src/sync/shielded-crypto.ts` | import paths |
| `sync/common.ts` | `src/sync/common.ts` | trimmed: `UpdateHow`, tails, delay and `privateRead` removed; `atServedHeight` added (from `Wallet.#run` of `src/wallet.ts`) |
| `pir/reader.ts` | `src/pir/reader.ts` | rewritten around one call of a fixed size: `planFixed`, `readRecords`, `CallReport` |
| `sync/shielded.ts` | `src/sync/shielded.ts` (`updateOnce`, `readShieldedFiles`, `scanPhase`, `spendsPhase`, `masksToRead`, `readSpendPlaces`) | see "Changed" |
| `sync/dust.ts` | `src/sync/dust.ts` (`updateOnce`, `readSpendsTail`, `readDustFiles`, `scanPhase`, `walk`, `readGenerationRoots`, `masksToRead`, `withChunks`) | see "Changed" |
| `scan/threads.ts` | `src/platform/node.ts` (`SCAN_WORKER`, the piece loop of 4,096 entries) | a factory with `close()`; no platform object |
| `state/collapsed.ts` | `src/send/updates.ts` (`serializeCollapsedUpdate`), `src/keys.ts` (`scaleCompact`), spike `exact-tree-spike.ts` (`exact`) | cover by runs, block hashes from tree material |
| `state/dust.ts` | spikes `dust-spike.ts`, `dust-pending2.ts` | exact cover in place of sibling lists |
| `keys.ts` | `src/keys.ts` (the scan secret only) | keys come from `ZswapSecretKeys` / `DustSecretKey`; no mnemonic, no seed |
| `vendor/umbradb/**` | `vendor/umbradb/src/**` | see next section |
| `vendor/universal-client/scan/web/{kernel,secret-key}.ts` | same | none |

Not ported: IndexedDB/OPFS/localStorage, the UI, the connector, the prover, sending, the unshielded part, topic
following over WebSocket, `--padding` choices, the history read (`readSpendPlaces` on demand), WebGPU scan.

The copied files keep the web wallet's double quotes; files written here use the monorepo's single quotes. A line diff
of `sync/dust.ts` against its source therefore shows most lines changed.

## Vendored files and strict checks

- Vendored TypeScript is under `src/private/vendor/`, not `packages/umbradb-sync/vendor/`: `tsconfig.build.json` has
  `rootDir: ./src`, and a file outside it fails the build. The binaries, `COMMIT` and `LICENSE` stay in
  `packages/umbradb-sync/vendor/`; `runtime.ts` resolves `../../vendor/universal-client/<name>` from `src/private/` and
  from `dist/private/` alike.
- 27 of the 30 vendored files are byte-identical to their source and pass the monorepo's strict flags.
- Three files have ONE added first line, `// @ts-nocheck …`, and are otherwise byte-identical:
  `vendor/umbradb/private-sync/tables/manifest.ts` and `derive.ts` (24 × TS4111, `noPropertyAccessFromIndexSignature`)
  and `refusals.ts` (1 × TS2375, `exactOptionalPropertyTypes`). The flags of the package are unchanged.
- `webassembly.d.ts` declares the part of the `WebAssembly` namespace the vendored files use: the package compiles
  without the DOM library and `@types/node` 24.19.4 has no such namespace.
- The package's `files` is `["dist/"]`: a published package would not carry `vendor/*.wasm`. Left as it is (not this
  part's field to change).
- Dependencies added to `package.json`: `zod` 4.6.7 (the vendored manifest parser), and dev dependencies
  `@scure/bip39` and `tsx` for the test scripts.

## Changed against the web wallet, and why

1. **Every pass is a full pass at one height.** The web wallet had updates (file tails only, calls only when the scan
   found something) and syncs. Here each `pass()` takes the server's height T (`ModuleClient.serverHeight`), reads
   every file's tail as of T, the manifest of T, the masks, and sends the fixed calls at T. The module's state is
   snapshotted before the pass and put back if it fails; a T that left the window or whose bytes changed
   (`410`, `412`, bytes moved between two answers) is replaced by a newer T, at most 5 times (`atServedHeight`).
2. **Fixed private calls.** Shielded: `commitments`, `nullifiers`, `paths`. Dust: `first-coins`, `paths`, `paths`,
   `generation-paths`. Each call sends `requestsPerTable` requests to each table (default R = 32, the full call),
   the wallet's rows first and dummy rows after, whatever the wallet has to read. Rows beyond a call wait for the next
   pass in the order given (oldest first) and are counted in `CallReport.waiting`.
3. **The nullifier table is read at every pass.** `applyNullifierRead` (in `sync/shielded.ts`) settles each coin that
   has a 7-byte match: a completing record → `spent { height, transactionIndex, entry }`; no completing record and a
   matching position not read → nothing concluded; every matching position read and none completing → a clean read;
   two clean reads at different heights → available again. A new matching entry resets the clean reads
   (`addNullifierMatches`). Until settled the coin is `held-back (nullifier-match)`. The masks of every block of the
   nullifier table are downloaded at every pass and kept for that pass only (`nullifierReadMasks`): `changesSince`
   lists none of them (1 block, 14.5 KiB a pass on Preprod today).
4. **The filling group of each tree is read at every pass** (Zswap commitments, Dust commitments, Dust generations),
   first in its call, and must hash to the manifest's `openRoot`; a pass that cannot read it throws
   `TreeMaterialError`. When the size is a multiple of 256 there is no filling group and the call is all padding.
5. **Tree material in the pass.** `TreeMaterial { size, root, openRoot, closedRoots, groups }`: the full groups' roots
   (the public file), and the 8,192-byte records of the filling group and of each group holding an item the builder
   inserts. Each record kept was checked against its group's root, and the roots against the manifest's root
   (`rootFromGroups`).
6. **A full group's record is kept once read and checked** (shielded and Dust). The web wallet read a Dust chain's
   last group again at every sync; with calls of a fixed size, not reading it again shows nothing.
7. **Dust spend history.** Each confirmed spend is kept on its chain: `entry`, `nullifier`, `fee`, `declaredTime`
   (whole seconds), `spentPosition`, `position` (the follow-up coin's), `spent` and `created` (both coins),
   `chunkFirstHeight`, `nextChunkFirstHeight`, `nextIsPassHeight`. Each chunk's first height comes from its header
   (`decodeSpendChunks`). For a spend of the chunk still filling, `nextChunkFirstHeight` is the height of the pass
   that first read the entry.
8. **Dust parameters of a spend.** `GET /core-ledger-parameters/v1/parameters?height=<h>` at every held chunk's first
   height, once (cached). A follow-up coin is derived with the parameters of its chunk's first height and, when they
   differ, also with those of the next chunk's first height (the manifest's for the filling chunk): each is a branch,
   and the commitment found in the tree decides. The web wallet used the manifest's parameters for every spend.
9. **Keys.** `shieldedKeysOf` takes the scan scalar from `zswap.encryptionSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize()`
   and checks it against `zswap.encryptionPublicKey` with the kernel. `close()` zeroes the scalar; the caller's key
   objects are never cleared here.
10. **The date map is read at every pass** (`file/date-map`, by its tail, checked against the manifest's `etag`) and
    given decoded as `ShieldedPass.dateMap { t0, commitments[], nullifiers[] }`. Only the shielded pass gives one.
11. **`buildDustState` skips a pending entry that names no settled chain's coin** and lists it in the report's
    `unknownPending`; it does not throw (the spend landed and the chain moved on).

Kept from the web wallet: a candidate of the scan is dropped after 3 reads that did not settle it; a wallet with a
start date reads each file from the day's pointer less a step back and cannot check those files' etags; every 4-byte
match of the Dust spend file is a branch; the generation tree's roots are read under the manifest's etag.

## Where the spec's description did not match what the code or the server needed

1. **Order of the shielded calls.** The spec lists `commitments`, `paths`, `nullifiers`. Built: `commitments`,
   `nullifiers`, `paths`, so a coin found spent in this pass asks for no group.
2. **"`paths` (twice)" of `mod-dust`.** Taken as two calls to `paths` at every pass: the filling group and the groups
   of every coin the walk reached, in walk order; what the first call did not hold goes in the second. 64 rows a pass.
   Wallet A's first pass wanted 45 groups (289 coins reached): 32 in the first call, 13 in the second.
3. **A request reads a row, not a record.** Several records of the wallet can share a row: wallet A's 42 coin records
   were 13 rows, its 31 nullifier positions 7 rows. `requests` and `padding` in `onCall` count rows.
4. **The parameters route takes the height as a query** (`?height=`); `/parameters/<height>` answers 404. A first Dust
   pass makes 82 such reads (one a chunk boundary, 155 KiB in all). They name chunk boundaries only and are the same
   for every wallet. Preprod has one set of Dust parameters over the whole era, so the two-set branch never ran on
   real data.
5. **Exact size needs no more than the spec's reads**: a block under 256 positions only occurs in the group of an
   inserted item or in the filling group. Blocks of 256 or more are hashed up from `file/paths`.
6. **One collapsed update a run.** The ledger rehashes a path for every update applied (about 5 ms each in 1.0.2).
   A run between two inserted items is ONE update holding each block's hash in position order; the ledger accepts it
   and the roots match. One update a block (73 for wallet A) took 640 ms, one a run (11) takes 310 ms cold, 170 ms
   after (node hashes are kept by content for the process, `memoized`).
7. **`merkleTreeRoot`, `generatingTreeRoot()`, `commitmentTreeRoot()` give `undefined` for an empty tree**; the
   manifest gives zero. The builders compare `undefined` as 0.
8. **`insertGenerationInfo(index, info, initialNonce)`**: the third argument is the backing Night's initial nonce,
   which is `info.nonce` and the coin's `backingNight`.
9. **Dust walk checks.** Only the record of a chain's current coin (and the filling group) is checked to hash to its
   group's root. Records of coins passed on the way are used for the slot comparison only, as in the web wallet:
   checking all 45 groups of wallet A would add an estimated 3 s (255 hashes a group at about 0.25 ms).
10. **A second pass at the same height** sends the same calls again at that height (the server sees two calls to a
    name at one height). `pass({ waitForNewHeight: true })` waits for a new block first (asks the height every 2 s).
    A pass that restarts (`not-ready`, a newer T) also sends calls again.
11. **A second reason to hold a coin back**: `held-back (path-pending)`, when the coin's group record did not fit the
    pass's call to `paths` or failed its check. The spec names only the nullifier match.
12. **`nextChunkFirstHeight` is an inclusive bound**: the next chunk's first entry can be in the same block as this
    chunk's last. `declaredTime` is whole seconds, as the spend file gives it.
13. **Cost of the fixed calls.** Every shielded pass uploads 3,771 KiB and every Dust pass 8,165 KiB, with nothing to
    read (a `paths` request of `mod-dust` is 90,404 B: 10,240 rows). The web wallet's incremental sync of the same
    wallets uploaded 3,022 KiB (A) and 550 KiB (B) for both modules.
14. **`WebSocket` option**: accepted and unused. A pass opens no socket.
15. **`yarn workspace @midnightntwrk/wallet-sdk-umbradb-sync typecheck` answers "command not found: tsc"** in this
    checkout (the same for `packages/unshielded-wallet`): the script was run as
    `PATH="$PWD/../../node_modules/.bin:$PATH" tsc -b ./tsconfig.json --noEmit --force` in the package folder.

## Measurements (2026-12-18, local server, 8 scan threads)

Sizes at the time: Zswap tree 77,649 positions (303 full groups), nullifier file 61,105 entries, Dust commitment tree
about 340,770 (1,331 full groups), generation tree 7,359 (28 full groups), spend file about 333,430 entries (82 chunks).

| | Wallet A | Wallet B |
| --- | --- | --- |
| Shielded coins | 42: 11 unspent, 31 spent, 0 held-back | 21: 20 unspent, 1 spent, 0 held-back |
| Shielded pass 1 | 10.60 s (scan 9.28 s); 13 requests; 3,771 KiB up, 3,928 KiB down | 9.78 s (scan 8.46 s); 13 requests; 3,771 KiB up, 3,928 KiB down |
| Shielded pass 2 | 0.93 s; 10 requests; 3,771 KiB up, 726 KiB down | 1.04 s; 10 requests; 3,771 KiB up, 726 KiB down |
| `buildZswapState` | 318 ms (11 coins, 11 updates), then 171 ms; 9,495 B serialized | 440 ms (20 coins, 20 updates), then 341 ms; 12,663 B |
| Root equal / `firstFree` equal | true / true (77,649) | true / true (77,649) |
| Dust chains | 3 settled (214, 72, 0 spends) | 3 settled (1, 0, 0 spends) |
| Dust pass 1 | 2.44 s; 98 requests (82 parameter reads); 8,165 KiB up, 4,602 KiB down | 2.45 s; 98 requests; 8,165 KiB up, 4,602 KiB down |
| Dust pass 2 | 2.15 s; 11 requests; 8,165 KiB up, 1,257 KiB down | 1.87 s; 11 requests; 8,165 KiB up, 1,257 KiB down |
| `buildDustState` | 297 ms (3 + 4 updates), then 108 ms; 9,265 B | 317 ms, then 197 ms; 10,734 B |
| Both Dust roots / both sizes equal | true / true | true / true |
| Web wallet, same minute | 42 coins (31 spent), same positions, same 5 balances, same 3 chains, same Dust balance at its time | 21 coins (1 spent), same positions, same 5 balances, same 3 chains, same Dust balance at its time |
| Web wallet headless, first / incremental | 10.70 s, 3,925 KiB up, 7,007 KiB down / 1.83 s, 3,022 KiB up | 9.37 s, 1,139 KiB up, 6,623 KiB down / 0.83 s, 550 KiB up |

Private calls of every pass (the same for both wallets and for a pass with nothing to read):

| Call | Requests | Up | Down |
| --- | --- | --- | --- |
| `mod-shielded/commitments` | 32 × 40,228 B | 1,257 KiB | 178 KiB |
| `mod-shielded/nullifiers` | 32 × 40,228 B | 1,257 KiB | 178 KiB |
| `mod-shielded/paths` | 32 × 40,228 B | 1,257 KiB | 354 KiB |
| `mod-dust/first-coins` | 32 × 40,228 B | 1,257 KiB | 178 KiB |
| `mod-dust/paths` (twice) | 32 × 90,404 B each | 2,825 KiB each | 354 KiB each |
| `mod-dust/generation-paths` | 32 × 40,228 B | 1,257 KiB | 354 KiB |

Padding seen, wallet A: pass 1 shielded 19 / 25 / 25 of 32, Dust 30 / 0 / 19 / 29; pass 2 shielded 32 / 32 / 31,
Dust 32 / 31 / 32 / 29. A call takes 280 to 740 ms on the local server.

Small calls (`passes.ts --requests-per-table 4`, wallet A): the shielded part was complete after 4 passes, the Dust
part after 7; every pass sent the same calls, and both states built from every pass had the manifest's roots and
sizes, holding only the coins settled so far.

Start date (`passes.ts --start-date 2026-12-10 --step-back 3`, wallet A): 1,276 entries scanned, 6 coins (2 unspent),
1 Dust chain; roots and sizes equal; shielded pass 1.9 s, 830 KiB down.

Held-back rule on made-up records (`nullifier-rule.ts`): 24 checks pass.

The built Zswap state spends: `state.spend(keys, coin, 0)` on one unspent coin of each wallet returned an input whose
nullifier is the pass's for that coin. The built Dust state spends too (`state.spend(key, utxo, 1n, blockTime)`), and
a coin given in `pending` is out of the balance until its deadline and back after `processTtls`.

## Not done, not run

- No real coin was ever held back by a nullifier match of another nullifier: the rule ran on made-up records only.
- No reorganisation, new genesis, new era, `410 height-gone` or `412` was provoked; those paths are the web wallet's
  code and were not exercised here.
- The two-parameter-set branch of a Dust spend did not run on real data (one set on Preprod).
- A change-log entry of the wallet's own Night record (`first-coins-changes`) was not seen between two passes of one
  sync object; wallet A's spent Night was read already spent.
- A real pending Dust spend (a transaction in flight) was not tried; `pending` was tested with a coin of the pass and
  a deadline.
- No Dust date map in `DustPass`.
- The Dust commitment group records kept (`DustWallet.groups`: the filling group and the group of each chain's
  current coin, 8,192 B each) are never dropped when a chain moves on.
- No vitest tests: the three scripts under `test/private/` are run by hand. ESLint ignores this package.
- Nothing was built into `dist/`; the scripts run from source with `tsx`.
- The public midnight-indexer was not called. Nothing was committed.

## Running the checks

```
cd packages/umbradb-sync
node --env-file=<secrets file> --import tsx test/private/verify.ts --wallet A [--compare <web wallet headless JSON>]
node --env-file=<secrets file> --import tsx test/private/passes.ts --wallet A --requests-per-table 4
node --import tsx test/private/nullifier-rule.ts
```

Output of the runs described above: `test/private/evidence/` (`verify-A.log`, `verify-B.log`,
`passes-A-4-requests.log`, `passes-A-start-date.log`, `nullifier-rule.log`). They hold coin positions, token types,
balances and public tree values; no mnemonic, seed or key.
