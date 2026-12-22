/**
 * What ties a Dust movement to its transaction with nothing but the wallet's own data and the blocks read while
 * following (hash, index, outcome and identifiers of each transaction: no Dust tree position).
 *
 * - A fee the wallet paid: the Dust spend is in a transaction this wallet built. `recordingTransacting` keeps, for each
 *   Dust spend the wallet builds, the commitment of the coin it creates and the identifiers of the transaction built.
 *   A confirmed spend whose created coin has that commitment is that spend; the transaction on chain is the one with
 *   one of those identifiers (a transaction merged with another party's keeps them and has another hash).
 * - New Dust from NIGHT received or registered: the ledger creates the first coin in the transaction that creates the
 *   NIGHT output behind it, and derives the coin's `backingNight` from that output (`dustInitialNonce`). The unshielded
 *   part gives its NIGHT rows to `NightOutputs`; the row names the height and the transaction's index.
 */
import * as ledger from '@midnightntwrk/ledger-v9';
import { Either } from 'effect';
import * as V2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';

const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();

/** Where a NIGHT output of the wallet was created. */
export interface NightOutput {
  readonly height: number;
  readonly txIndex: number;
}

/** The NIGHT outputs of the wallet's unshielded address, spent or not, by the Dust nonce the ledger derives from each. */
export class NightOutputs {
  readonly #byNonce = new Map<string, NightOutput>();
  readonly #seen = new Set<string>();

  add(row: { intentHash: string; outputNo: number; height: number; txIndex: number }): void {
    const key = `${bare(row.intentHash)}#${row.outputNo}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.#byNonce.set(bare(ledger.dustInitialNonce(BigInt(row.outputNo), bare(row.intentHash))), {
      height: row.height,
      txIndex: row.txIndex,
    });
  }

  /** The NIGHT output behind a Dust coin, by the coin's `backingNight`. */
  of(backingNight: string): NightOutput | undefined {
    return this.#byNonce.get(bare(backingNight));
  }

  get size(): number {
    return this.#byNonce.size;
  }
}

/** The Dust spends this wallet built in the session: the created coin's commitment, and the transaction's identifiers. */
export class OwnDustSpends {
  /** Spends kept. A spend not confirmed after this many later ones is no longer tied. */
  static readonly KEPT = 512;
  readonly #byCommitment = new Map<string, readonly string[]>();

  record(newCommitment: bigint, identifiers: readonly string[]): void {
    this.#byCommitment.set(String(newCommitment), identifiers.map(bare));
    while (this.#byCommitment.size > OwnDustSpends.KEPT)
      this.#byCommitment.delete(this.#byCommitment.keys().next().value!);
  }

  /** The identifiers of the transaction this wallet built that creates `coin`, when it built one. */
  of(coin: ledger.QualifiedDustOutput): readonly string[] | undefined {
    return this.#byCommitment.get(String(ledger.dustCommitment(coin)));
  }

  get size(): number {
    return this.#byCommitment.size;
  }
}

/**
 * The SDK's own Dust transacting capability, with every Dust spend it builds recorded in `spends`. Nothing else
 * changes: the capability's answers are returned as they are.
 */
export const recordingTransacting =
  (spends: OwnDustSpends): typeof V2.Transacting.makeDefaultTransactingCapability =>
  (config, getContext) => {
    const inner = V2.Transacting.makeDefaultTransactingCapability(config, getContext);
    return new Proxy(inner, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        if (property !== 'balanceTransactions') return value.bind(target);
        return (...args: Parameters<typeof inner.balanceTransactions>) => {
          const result = target.balanceTransactions(...args);
          if (Either.isRight(result)) {
            try {
              const [transaction] = result.right;
              const built = [...(transaction.intents?.values() ?? [])].flatMap(
                (intent) => intent.dustActions?.spends ?? [],
              );
              if (built.length > 0) {
                const identifiers = transaction.identifiers();
                for (const spend of built) spends.record(spend.newCommitment, identifiers);
              }
            } catch {
              // A transaction that cannot be read is not recorded: its fee then gets no history entry.
            }
          }
          return result;
        };
      },
    });
  };
