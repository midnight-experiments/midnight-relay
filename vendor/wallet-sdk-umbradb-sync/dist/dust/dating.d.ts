/**
 * Dates every Dust spend the wallet builds at the block of its last applied Dust pass, and keeps Dust updates out while
 * one is dated and built.
 *
 * - The SDK dates a spend it is given no time for at the newest block when the wallet's trees hold that block's roots,
 *   else at the wallet's own block when that is at most 10 minutes behind the newest (`MAX_OWN_BLOCK_LAG`), else it
 *   waits and fails after 2 minutes. This Dust part reads only when something of the wallet's moves, so its own block
 *   is mostly further behind than that.
 * - Given a time, the SDK checks nothing. The time and the trees the proof comes from must then be of one pass, or the
 *   node refuses the spend (an invalid Dust spend proof, error 170). So while a spend is dated and built the gate holds
 *   back every Dust update, and before it takes the date it waits until every update already given to the SDK is
 *   applied. The SDK applies updates in order and builds the spend inside one update of the wallet state.
 * - A date whose grace period ends before the transaction's TTL, or Dust that does not cover the fee at the date while
 *   UmbraDB has a newer block, makes one pass now; the call is then made once more at the new date.
 */
import type { UmbraConnection } from '../connection.js';
export interface DustDatingStats {
    /** Fee estimates and balancings dated at the last pass. */
    dated: number;
    /** Passes made for a spend: its date was too old for the TTL, or its Dust fell short at the date. */
    passesForSpends: number;
    /** Milliseconds spends waited, in all, for the Dust updates already given to be applied before taking a date. */
    updateWaitMs: number;
}
interface AppliedPass {
    readonly height: number;
    readonly blockTimeMs: number;
    /** `Date.now()` when it was applied. */
    readonly appliedAt: number;
}
export declare class DustDatingError extends Error {
    constructor(message: string);
}
/** One wallet's gate between its Dust updates and the spends it builds. */
export declare class DustGate {
    #private;
    readonly stats: DustDatingStats;
    /** `onPass` is told the block time of each pass whose state was built. */
    constructor(connection: UmbraConnection, stats?: DustDatingStats, onPass?: (blockTimeMs: number) => void);
    /** The last applied pass. */
    get lastPass(): AppliedPass | undefined;
    /** Gives the gate the way to ask for a pass now. */
    setForce(force: () => void): void;
    /** Before the sync service gives an update: waits while a spend holds the gate, then numbers the update. */
    emit(): Promise<number>;
    /** The capability applied update `seq`; `pass` when it was a pass whose state was built. */
    applied(seq: number | undefined, pass?: {
        readonly height: number;
        readonly blockTimeMs: number;
    }): void;
    /**
     * Runs `call` with the date of the last applied pass, no Dust update applied meanwhile. `ttl` undefined: no check of
     * the date against a TTL. `isShort` says whether a failure is Dust that does not cover the fee.
     */
    dated<T>(ttl: Date | undefined, isShort: (error: unknown) => boolean, call: (date: Date) => Promise<T>): Promise<T>;
}
/** Whether an error of the Dust wallet is Dust that does not cover the fee. */
export declare const isShortOfDust: (error: unknown) => boolean;
/**
 * Dates the Dust wallet class's `estimateFee` and `balanceTransactions` through `gate` when the caller gives no time. A
 * caller's own time is used as the SDK uses it, unchecked.
 */
export declare function datedThroughGate<TClass extends {
    prototype: object;
}>(walletClass: TClass, gate: DustGate): TClass;
export {};
