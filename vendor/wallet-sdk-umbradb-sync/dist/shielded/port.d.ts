/**
 * What the shielded part needs from the private sync client. The client (under `src/private`) implements it; the SDK
 * wiring in `wallet.ts` knows nothing else about private sync.
 */
import type * as ledger from '@midnightntwrk/ledger-v9';
import type { UmbraConnection } from '../connection.js';
export type ShieldedCoinStatus = {
    readonly kind: 'unspent';
}
/** Confirmed by its nullifier record: the full nullifier matched. `entry` is its index in the nullifier file. */
 | {
    readonly kind: 'spent';
    readonly height: number;
    readonly transactionIndex: number;
    readonly entry?: number;
}
/** A prefix of its nullifier is in the nullifier file and no record has settled it yet. Not available. */
 | {
    readonly kind: 'held-back';
};
export interface ShieldedCoinView {
    /** Its position in the commitment tree. */
    readonly position: number;
    readonly nonce: string;
    /** The coin's full nullifier, as the wallet computes it. */
    readonly nullifier: string;
    readonly type: string;
    readonly value: bigint;
    readonly status: ShieldedCoinStatus;
}
export interface ShieldedPassView {
    readonly height: number;
    readonly blockHash: string;
    /** Milliseconds since 1970-01-01. */
    readonly blockTimeMs: number;
    /** False while a scan, a held-back coin or a refused read still waits for a later pass. */
    readonly complete: boolean;
    /** How long the pass took, milliseconds. */
    readonly ms: number;
    /** The root as a number and the size of the commitment tree, from the manifest at `height`. */
    readonly root: bigint;
    readonly size: number;
    readonly coins: readonly ShieldedCoinView[];
    /** The date map: `t0` in whole seconds; the commitment and nullifier-entry counters at the start of each day. */
    readonly dateMap: {
        readonly t0: number;
        readonly commitments: readonly number[];
        readonly nullifiers: readonly number[];
    };
}
export interface ShieldedPort {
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
    /** One pass at one height of UmbraDB's window. Sends the same padded private calls whatever matched. */
    pass(): Promise<ShieldedPassView>;
    /**
     * The ledger state of a pass, synchronously: exact size, root equal to the manifest's, every unspent and held-back
     * coin inserted. Throws when the root or the size differs.
     */
    build(pass: ShieldedPassView, keys: ledger.ZswapSecretKeys): ledger.ZswapLocalState;
    /**
     * The last pass is not applied (a root check refused it, or it did not build): what the private client holds goes
     * back to before that pass, so nothing of it carries into the next one.
     */
    reject(pass: ShieldedPassView): Promise<void>;
    close(): Promise<void>;
}
export type ShieldedPortFactory = (connection: UmbraConnection, keys: ledger.ZswapSecretKeys) => Promise<ShieldedPort>;
