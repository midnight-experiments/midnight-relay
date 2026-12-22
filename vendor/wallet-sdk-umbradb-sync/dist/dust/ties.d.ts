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
import * as V2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
/** Where a NIGHT output of the wallet was created. */
export interface NightOutput {
    readonly height: number;
    readonly txIndex: number;
}
/** The NIGHT outputs of the wallet's unshielded address, spent or not, by the Dust nonce the ledger derives from each. */
export declare class NightOutputs {
    #private;
    add(row: {
        intentHash: string;
        outputNo: number;
        height: number;
        txIndex: number;
    }): void;
    /** The NIGHT output behind a Dust coin, by the coin's `backingNight`. */
    of(backingNight: string): NightOutput | undefined;
    get size(): number;
}
/** The Dust spends this wallet built in the session: the created coin's commitment, and the transaction's identifiers. */
export declare class OwnDustSpends {
    #private;
    /** Spends kept. A spend not confirmed after this many later ones is no longer tied. */
    static readonly KEPT = 512;
    record(newCommitment: bigint, identifiers: readonly string[]): void;
    /** The identifiers of the transaction this wallet built that creates `coin`, when it built one. */
    of(coin: ledger.QualifiedDustOutput): readonly string[] | undefined;
    get size(): number;
}
/**
 * The SDK's own Dust transacting capability, with every Dust spend it builds recorded in `spends`. Nothing else
 * changes: the capability's answers are returned as they are.
 */
export declare const recordingTransacting: (spends: OwnDustSpends) => typeof V2.Transacting.makeDefaultTransactingCapability;
