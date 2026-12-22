/** What the Dust part needs from the private sync client. */
import type * as ledger from '@midnightntwrk/ledger-v9';
import type { UmbraConnection } from '../connection.js';
export interface DustCoinView {
    /** The coin as the ledger holds it (`QualifiedDustOutput`). */
    readonly coin: ledger.QualifiedDustOutput;
    readonly nullifier: ledger.DustNullifier;
    /** `spent` only when confirmed: the follow-up coin's commitment was found at the stated position by its path. */
    readonly spent: boolean;
}
/** One confirmed spend of a coin of the wallet. */
export interface DustSpendView {
    readonly spent: ledger.QualifiedDustOutput;
    readonly created: ledger.QualifiedDustOutput;
    /** The Dust this spend took (its declared fee). */
    readonly fee: bigint;
    /** The spend's declared time, milliseconds. */
    readonly declaredTimeMs: number;
    /** Heights that bound the spend: its chunk's first height, and the next chunk's (or the pass height + 1). */
    readonly fromHeight: number;
    readonly beforeHeight: number;
}
export interface DustPassView {
    readonly height: number;
    readonly blockHash: string;
    readonly blockTimeMs: number;
    readonly complete: boolean;
    /** How long the pass took, milliseconds. */
    readonly ms: number;
    readonly commitmentRoot: bigint;
    readonly generationRoot: bigint;
    /** The two trees' sizes (first free positions), from the manifest at `height`. */
    readonly commitmentSize: number;
    readonly generationSize: number;
    readonly coins: readonly DustCoinView[];
    readonly spends: readonly DustSpendView[];
}
export interface DustPendingView {
    readonly nullifier: ledger.DustNullifier;
    /** The coin stays unavailable until this time. */
    readonly pendingUntil: Date;
}
export interface DustPort {
    /**
     * Where the part's following stands, with no request: every height up to `clean` was compared on the device and holds
     * nothing the wallet has not applied (undefined while a match or an unsettled pass waits for its read), and `live`
     * while UmbraDB's messages still come.
     */
    following(): {
        readonly clean: number | undefined;
        readonly live: boolean;
    };
    /** Counters of the following, for a report. */
    readonly followStats: import('../follow.js').FollowStats;
    pass(): Promise<DustPassView>;
    /** Makes the next pass due at once (`PartFollow.force`). */
    force(): void;
    /**
     * The ledger state of a pass, synchronously: both roots equal to the manifest's, every unspent coin added, a coin
     * listed in `pending` added with its deadline. Throws when a root differs.
     */
    /**
     * `unknown` receives the nullifiers of `pending` that are no settled chain's current coin: either their spend is on
     * chain, or their chain is not settled in this pass.
     */
    build(pass: DustPassView, key: ledger.DustSecretKey, pending: readonly DustPendingView[], unknown?: (nullifiers: readonly ledger.DustNullifier[]) => void): ledger.DustLocalState;
    /** The last pass is not applied: what the private client holds goes back to before that pass. */
    reject(pass: DustPassView): Promise<void>;
    close(): Promise<void>;
}
export type DustPortFactory = (connection: UmbraConnection, key: ledger.DustSecretKey) => Promise<DustPort>;
