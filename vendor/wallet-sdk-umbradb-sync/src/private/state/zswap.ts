/**
 * The ledger's `ZswapLocalState` from a shielded pass: the Zswap commitment tree at the pass's exact size and root,
 * holding every unspent coin of the wallet as spendable.
 */

import {
  MerkleTreeCollapsedUpdate,
  type QualifiedShieldedCoinInfo,
  ZswapLocalState,
  type ZswapSecretKeys,
} from '@midnightntwrk/ledger-v9';

import { builderHash } from '../runtime.js';
import type { ShieldedPass, ShieldedPassCoin } from '../types.js';
import { buildExact, memoized, rootOf } from './collapsed.js';
import { StateMismatchError } from './errors.js';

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
export function buildZswapState(
  pass: ShieldedPass,
  zswapSecretKeys: ZswapSecretKeys,
  report?: (report: ZswapBuildReport) => void,
): ZswapLocalState {
  const hash = builderHash(memoized);
  let state = new ZswapLocalState();
  const unspent = pass.coins.filter((coin) => coin.status.kind === 'unspent');
  const updates = buildExact<ShieldedPassCoin>(
    hash,
    pass.tree,
    unspent,
    (update) => {
      state = state.applyCollapsedUpdate(MerkleTreeCollapsedUpdate.deserialize(update));
    },
    (coin) => {
      if (state.firstFree !== BigInt(coin.position))
        throw new StateMismatchError('zswap-commitments', 'size', pass.height, BigInt(coin.position), state.firstFree);
      state = state.insertCoin(zswapSecretKeys, { type: coin.type, nonce: coin.nonce, value: coin.value });
    },
  );
  if (state.firstFree !== BigInt(pass.treeSize))
    throw new StateMismatchError('zswap-commitments', 'size', pass.height, BigInt(pass.treeSize), state.firstFree);
  // The state gives no root for an empty tree; the manifest gives zero.
  const built = state.merkleTreeRoot ?? 0n;
  const expected = rootOf(pass.root);
  if (built !== expected) throw new StateMismatchError('zswap-commitments', 'root', pass.height, expected, built);
  report?.({ coins: unspent.length, updates });
  return state;
}

/** The coins of a built state as the ledger holds them, by position: for a caller that spends one. */
export function coinsOf(state: ZswapLocalState): QualifiedShieldedCoinInfo[] {
  return [...state.coins].sort((a, b) => Number(a.mt_index - b.mt_index));
}
