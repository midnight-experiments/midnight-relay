/**
 * The ledger's `ZswapLocalState` from a shielded pass: the Zswap commitment tree at the pass's exact size and root,
 * holding every unspent coin of the wallet as spendable.
 */
import { type QualifiedShieldedCoinInfo, ZswapLocalState, type ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import type { ShieldedPass } from '../types.js';
/** What `buildZswapState` did, for a caller that reports it. */
export interface ZswapBuildReport {
    /** Coins inserted (the pass's `unspent` coins). */
    readonly coins: number;
    /** Collapsed updates applied. */
    readonly updates: number;
}
/**
 * Builds the state. Synchronous: the hash kernel was compiled when the sync object was created (`loadRuntime`).
 *
 * - `merkleTreeRoot` equals the pass's `root` and `firstFree` equals its `treeSize`; a {@link StateMismatchError} is
 *   thrown otherwise.
 * - Every coin of the pass whose status is `unspent` is inserted with `insertCoin` at its own position, so `state.coins`
 *   holds it with its `mt_index` and `state.spend` gives an input for it.
 * - `spent` and `held-back` coins are not inserted: their positions are inside collapsed blocks.
 *
 * `report`, when given, receives the counts.
 */
export declare function buildZswapState(pass: ShieldedPass, zswapSecretKeys: ZswapSecretKeys, report?: (report: ZswapBuildReport) => void): ZswapLocalState;
/** The coins of a built state as the ledger holds them, by position: for a caller that spends one. */
export declare function coinsOf(state: ZswapLocalState): QualifiedShieldedCoinInfo[];
