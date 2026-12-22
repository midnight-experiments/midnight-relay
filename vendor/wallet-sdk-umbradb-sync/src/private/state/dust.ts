/**
 * The ledger's `DustLocalState` from a Dust pass: the Dust commitment tree and the Dust generation tree at the pass's
 * exact sizes and roots, holding the current coin of every settled chain of the wallet.
 */

import {
  type DustGenerationInfo,
  DustLocalState,
  DustParameters,
  type DustSecretKey,
  DustStateMerkleTreeCollapsedUpdate,
  type QualifiedDustOutput,
} from '@midnightntwrk/ledger-v9';

import { builderHash } from '../runtime.js';
import type { DustPass, DustPassChain, PendingDust } from '../types.js';
import { buildExact, memoized, rootOf } from './collapsed.js';
import { StateMismatchError } from './errors.js';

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
export const dustOutputOf = (chain: DustPassChain, owner: bigint): QualifiedDustOutput => ({
  initialValue: chain.last.initialValue,
  owner,
  nonce: chain.last.nonce,
  seq: chain.last.seq,
  ctime: new Date(chain.last.ctime),
  backingNight: chain.last.backingNight,
  mtIndex: BigInt(chain.last.mtIndex),
});

/** A chain's generation record as the ledger's `DustGenerationInfo`. */
export const dustGenerationOf = (chain: DustPassChain, owner: bigint): DustGenerationInfo => ({
  value: chain.generation.value,
  owner,
  nonce: chain.generation.nonce,
  dtime: chain.generation.dtime === null ? undefined : new Date(chain.generation.dtime * 1000),
});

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
export function buildDustState(
  pass: DustPass,
  dustSecretKey: DustSecretKey,
  pending: readonly PendingDust[] = [],
  report?: (report: DustBuildReport) => void,
): DustLocalState {
  const hash = builderHash(memoized);
  const owner = dustSecretKey.publicKey;
  const settled = pass.chains.filter((chain) => chain.status === 'settled');
  const deadlines = new Map(pending.map((p) => [p.nullifier, p.pendingUntil]));
  // A pending entry that names no settled chain's current coin is skipped: its spend is on chain (the chain moved on).
  const unknownPending = [...deadlines.keys()].filter(
    (nullifier) => !settled.some((chain) => chain.lastNullifier === nullifier),
  );

  let state = new DustLocalState(
    new DustParameters(
      pass.parameters.nightDustRatio,
      pass.parameters.generationDecayRate,
      pass.parameters.dustGracePeriodSeconds,
    ),
  );
  const generationUpdates = buildExact(
    hash,
    pass.generationTree,
    settled.map((chain) => ({ position: chain.index, chain })),
    (update) => {
      state = state.applyGenerationCollapsedUpdate(DustStateMerkleTreeCollapsedUpdate.deserialize(update));
    },
    ({ chain }) => {
      state = state.insertGenerationInfo(BigInt(chain.index), dustGenerationOf(chain, owner), chain.last.backingNight);
    },
  );
  const commitmentUpdates = buildExact(
    hash,
    pass.commitmentTree,
    settled.map((chain) => ({ position: chain.last.mtIndex, chain })),
    (update) => {
      state = state.applyCommitmentCollapsedUpdate(DustStateMerkleTreeCollapsedUpdate.deserialize(update));
    },
    ({ chain }) => {
      state = state.insertCommitment(BigInt(chain.last.mtIndex), dustOutputOf(chain, owner), true);
    },
  );
  let held = 0;
  for (const chain of settled) {
    const until = deadlines.get(chain.lastNullifier);
    state =
      until === undefined
        ? state.addUtxo(chain.lastNullifier, dustOutputOf(chain, owner))
        : state.addUtxo(chain.lastNullifier, dustOutputOf(chain, owner), until);
    if (until !== undefined) held++;
  }
  state.syncTime = new Date(pass.blockTime);

  const generationRoot = state.generatingTreeRoot() ?? 0n;
  if (generationRoot !== rootOf(pass.generationRoot))
    throw new StateMismatchError('dust-generations', 'root', pass.height, rootOf(pass.generationRoot), generationRoot);
  const commitmentRoot = state.commitmentTreeRoot() ?? 0n;
  if (commitmentRoot !== rootOf(pass.commitmentRoot))
    throw new StateMismatchError('dust-commitments', 'root', pass.height, rootOf(pass.commitmentRoot), commitmentRoot);
  if (state.generatingTreeFirstFree !== BigInt(pass.generationTreeSize))
    throw new StateMismatchError(
      'dust-generations',
      'size',
      pass.height,
      BigInt(pass.generationTreeSize),
      state.generatingTreeFirstFree,
    );
  if (state.commitmentTreeFirstFree !== BigInt(pass.commitmentTreeSize))
    throw new StateMismatchError(
      'dust-commitments',
      'size',
      pass.height,
      BigInt(pass.commitmentTreeSize),
      state.commitmentTreeFirstFree,
    );
  report?.({ coins: settled.length, pending: held, unknownPending, generationUpdates, commitmentUpdates });
  return state;
}
