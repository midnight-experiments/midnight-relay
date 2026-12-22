/**
 * What the package knows about transactions the wallet takes part in: block, outcome, and the Dust the wallet spent.
 *
 * The SDK writes a history entry by asking a `TransactionHistoryService` for a transaction's details by hash. Its
 * default asks the midnight-indexer, which would name the wallet's transactions to it. The services below answer from
 * this directory instead; the directory is filled only from UmbraDB reads.
 */
import { Effect } from 'effect';
import * as ShieldedV2 from '@midnightntwrk/wallet-sdk-shielded/v2';
import * as DustV2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import type { TransactionRef } from './blocks.js';

const normal = (hash: string): string => hash.replace(/^0x/, '').toLowerCase();

export class TransactionDirectory {
  readonly #byHash = new Map<string, TransactionRef>();
  /** The Dust the wallet's own confirmed spends took, by transaction hash. */
  readonly #dustSpent = new Map<string, bigint>();

  /** Keeps the first inclusion given for a hash; identifiers given later fill in when the first had none. */
  add(ref: TransactionRef): void {
    const key = normal(ref.hash);
    const held = this.#byHash.get(key);
    if (held === undefined) this.#byHash.set(key, { ...ref, hash: key });
    else if (held.identifiers.length === 0 && ref.identifiers.length > 0 && held.height === ref.height)
      this.#byHash.set(key, { ...held, identifiers: ref.identifiers });
  }

  get(hash: string): TransactionRef | undefined {
    return this.#byHash.get(normal(hash));
  }

  /** Sets the Dust the wallet spent in a transaction: the sum of its own confirmed spends there. */
  setDustSpent(hash: string, amount: bigint): void {
    this.#dustSpent.set(normal(hash), amount);
  }

  /** The Dust the wallet spent in a transaction, or `undefined` when it has no confirmed spend there. */
  dustSpent(hash: string): bigint | undefined {
    return this.#dustSpent.get(normal(hash));
  }

  get size(): number {
    return this.#byHash.size;
  }
}

const detailsOf = (ref: TransactionRef, identifiers: readonly string[]) => ({
  hash: ref.hash,
  block: { hash: ref.blockHash, height: ref.height, timestamp: ref.blockTime },
  status: ref.status,
  identifiers,
});

/**
 * A transaction's identifiers. UmbraDB's block route gives none; a transaction the wallet submitted has them in the
 * pending entry the facade wrote before sending it, and that entry is read here. A transaction of another sender gets
 * none.
 */
const identifiersOf = async (
  storage: { get(hash: string): Promise<{ readonly identifiers: readonly string[] } | undefined> },
  ref: TransactionRef,
): Promise<readonly string[]> => {
  if (ref.identifiers.length > 0) return ref.identifiers;
  return (await storage.get(ref.hash).catch(() => undefined))?.identifiers ?? [];
};

/** The shielded wallet's history service: the SDK's own writer, details from the directory. */
export const makeShieldedHistoryService =
  (directory: TransactionDirectory): typeof ShieldedV2.TransactionHistory.makeDefaultTransactionHistoryService =>
  (configuration, getContext) => {
    const inner = ShieldedV2.TransactionHistory.makeDefaultTransactionHistoryService(configuration, getContext);
    return {
      ...inner,
      getTransactionDetails: (hash) => {
        const ref = directory.get(hash);
        return ref === undefined
          ? Effect.fail(
              new ShieldedV2.WalletError.TransactionHistoryError({
                message: `no block is known yet for transaction ${hash}`,
              }),
            )
          : Effect.promise(async () => detailsOf(ref, await identifiersOf(configuration.txHistoryStorage, ref)));
      },
    };
  };

/** The Dust wallet's history service: as above, and `fees` is the Dust the wallet's own spends took. */
export const makeDustHistoryService =
  (directory: TransactionDirectory): typeof DustV2.TransactionHistory.makeDefaultTransactionHistoryService =>
  (configuration, getContext) => {
    const inner = DustV2.TransactionHistory.makeDefaultTransactionHistoryService(configuration, getContext);
    return {
      ...inner,
      getTransactionDetails: (hash) => {
        const ref = directory.get(hash);
        return ref === undefined
          ? Effect.fail(
              new DustV2.WalletError.TransactionHistoryError({
                message: `no block is known yet for transaction ${hash}`,
              }),
            )
          : Effect.promise(async () => ({
              ...detailsOf(ref, await identifiersOf(configuration.txHistoryStorage, ref)),
              fees: directory.dustSpent(hash) ?? null,
            }));
      },
    };
  };
