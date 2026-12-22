/**
 * The private sync client of the wallet SDK on an UmbraDB server, for Node, in memory only.
 *
 * ```ts
 * const shielded = await createShieldedSync({ umbradbUrl, genesis }, zswapSecretKeys);
 * const pass = await shielded.pass(); // one pass at one height of the server's window
 * const state = buildZswapState(pass, zswapSecretKeys); // synchronous: root and size as the manifest's
 *
 * const dust = await createDustSync({ umbradbUrl, genesis }, dustSecretKey);
 * const dustPass = await dust.pass();
 * const dustState = buildDustState(dustPass, dustSecretKey, pending);
 * ```
 *
 * What the server sees of a pass: range reads of the module's public files (the same bytes for every wallet at that
 * point of the files), the manifest of one height, mask downloads by block, and a fixed list of private calls whose
 * size never depends on the wallet (`onCall` reports each). It never sees a key, an address, a position, a nullifier or
 * a commitment of the wallet.
 */
import type { DustSecretKey, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import type { DustSync, PrivateSyncOptions, ShieldedSync } from './types.js';
export { buildDustState, type DustBuildReport, dustGenerationOf, dustOutputOf } from './state/dust.js';
export { StateMismatchError } from './state/errors.js';
export { MissingGroupError } from './state/collapsed.js';
export { buildZswapState, coinsOf, type ZswapBuildReport } from './state/zswap.js';
export { loadRuntime, RuntimeNotLoadedError } from './runtime.js';
export { WrongChainError } from './sync/common.js';
export { EtagMismatch } from './sync/files.js';
export { TreeMaterialError } from './sync/shielded.js';
export { Refusal, ServerError } from './net/http.js';
export type * from './types.js';
/** A sync object was used after its `close()`. */
export declare class SyncClosedError extends Error {
    readonly name = "SyncClosedError";
    constructor();
}
/**
 * The shielded sync of the wallet of `keys`, against `mod-shielded` of the server.
 *
 * Asynchronous because it loads the two WebAssembly modules (once a process) and takes the scan secret from `keys`; it
 * sends nothing. `keys` is the SDK's own `ZswapSecretKeys` (`ZswapSecretKeys.fromSeed(seeds.shielded)`); it stays the
 * caller's and is not cleared by `close()`.
 */
export declare function createShieldedSync(options: PrivateSyncOptions, keys: ZswapSecretKeys): Promise<ShieldedSync>;
/**
 * The Dust sync of the wallet of `key`, against `mod-dust` of the server.
 *
 * `key` is the SDK's own `DustSecretKey` (`DustSecretKey.fromSeed(seeds.dust)`); it stays the caller's and is not
 * cleared by `close()`. The Dust scan is a comparison of 32-byte keys and runs on the calling thread: `threads` is not
 * used.
 */
export declare function createDustSync(options: PrivateSyncOptions, key: DustSecretKey): Promise<DustSync>;
