/**
 * The ledger's `DustLocalState` from a Dust pass: the Dust commitment tree and the Dust generation tree at the pass's
 * exact sizes and roots, holding the current coin of every settled chain of the wallet.
 */
import { type DustGenerationInfo, DustLocalState, type DustSecretKey, type QualifiedDustOutput } from '@midnightntwrk/ledger-v9';
import type { DustPass, DustPassChain, PendingDust } from '../types.js';
/** What `buildDustState` did, for a caller that reports it. */
export interface DustBuildReport {
    /** Chains whose coin was added. */
    readonly coins: number;
    /** Of them, added with a deadline. */
    readonly pending: number;
    /** Nullifiers of `pending` that are no settled chain's current coin: skipped (the caller can drop them). */
    readonly unknownPending: readonly bigint[];
    /** Collapsed updates applied to the generation tree and to the commitment tree. */
    readonly generationUpdates: number;
    readonly commitmentUpdates: number;
}
/** A chain's current coin as the ledger's `QualifiedDustOutput`. */
export declare const dustOutputOf: (chain: DustPassChain, owner: bigint) => QualifiedDustOutput;
/** A chain's generation record as the ledger's `DustGenerationInfo`. */
export declare const dustGenerationOf: (chain: DustPassChain, owner: bigint) => DustGenerationInfo;
/**
 * Builds the state. Synchronous: the hash kernel was compiled when the sync object was created (`loadRuntime`).
 *
 * - For every chain of the pass whose status is `settled`: its generation record is inserted at its generation index
 *   (`insertGenerationInfo`), its current coin's commitment at the coin's position (`insertCommitment`, own), and the
 *   coin is added with `addUtxo(nullifier, coin)`.
 * - A coin whose nullifier is in `pending` is added with `addUtxo(nullifier, coin, pendingUntil)`: the ledger holds it as
 *   spent-and-waiting until that time, then gives it back (`processTtls`). A pending nullifier that is not a settled
 *   chain's current coin is skipped and listed in the report's `unknownPending`: its spend is on chain (the chain moved
 *   on to the follow-up coin) or the chain waits; nothing is thrown, so a caller's list may lag a pass.
 * - `generatingTreeRoot()` and `commitmentTreeRoot()` equal the pass's roots, and both first free positions equal the
 *   pass's sizes; a {@link StateMismatchError} is thrown otherwise.
 * - `syncTime` is the pass's block time.
 *
 * `waiting` chains are not added: their coin may be spent already.
 */
export declare function buildDustState(pass: DustPass, dustSecretKey: DustSecretKey, pending?: readonly PendingDust[], report?: (report: DustBuildReport) => void): DustLocalState;
