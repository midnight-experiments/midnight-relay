/**
 * Where a shielded movement's transaction comes from: whole days of blocks read from UmbraDB.
 *
 * - The day of a movement comes from the date map (read whole by the sync): no request names the movement.
 * - The heights of a day come from a search over block times that depends only on the day.
 * - The day's block list is read whole (`/chain/blocks`, part `zswap`, with each transaction's identifiers); the match is
 *   local.
 * - A server build without the range route answers 404: `available()` is false and the caller falls back.
 */
import type { UmbraConnection } from '../connection.js';
export interface TransactionRef {
    readonly hash: string;
    readonly height: number;
    readonly txIndex: number;
    readonly blockHash: string;
    /** Milliseconds since 1970-01-01. */
    readonly blockTime: number;
    readonly protocolVersion: number;
    readonly status: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
    readonly identifiers: readonly string[];
}
export interface ListedBlock {
    readonly height: string;
    readonly hash: string;
    readonly blockTime: string;
    readonly protocolVersion: number;
    readonly transactions: readonly {
        hash: string;
        txIndex: number;
        outcome: 'success' | 'partial' | 'failure';
        /** Null below the height `core-tx-identifiers` was turned on at; empty for a system transaction. */
        identifiers: readonly string[] | null;
    }[];
    readonly zswap?: {
        readonly outputs: readonly {
            txIndex: number;
            treeIndex: string | number;
        }[];
        readonly inputs: readonly {
            txIndex: number;
            nullifier: string;
        }[];
    };
}
/**
 * The blocks `from` to `to` with their zswap part, from UmbraDB's block range route, every page. With `skipEmpty` a
 * block with no transaction is left out. `count` is told the bytes of each answer.
 */
export declare function listBlocks(connection: UmbraConnection, from: number, to: number, skipEmpty: boolean, count: (bytes: number) => void): Promise<ListedBlock[]>;
/** A listed block's transaction `txIndex`, as the history services take it. */
export declare function refOf(block: ListedBlock, txIndex: number): TransactionRef;
export interface DayIndex {
    /** Outputs by tree position, inputs by nullifier (bare hex), of one whole day. */
    readonly outputs: ReadonlyMap<number, TransactionRef>;
    readonly inputs: ReadonlyMap<string, TransactionRef>;
    readonly firstHeight: number;
    readonly lastHeight: number;
    readonly requests: number;
    readonly bytes: number;
}
export declare class DayBlocks {
    #private;
    /** Requests sent to UmbraDB, for measurements. */
    requests: number;
    bytes: number;
    constructor(connection: UmbraConnection);
    /** Whether this UmbraDB serves the block range route. Asked once, with a fixed request that names nothing. */
    available(): Promise<boolean>;
    /** The first height whose block time is on or after `seconds`, in [1, head + 1]. */
    firstHeightAt(seconds: number, head: number): Promise<number>;
    /**
     * Every shielded output and input of day `day` (days counted from the date map's `t0`, whole seconds), by position
     * and by nullifier. `head` bounds the search; a day that is still open is read up to `head` and not kept.
     */
    day(t0: number, day: number, head: number): Promise<DayIndex>;
}
/**
 * The day (counted from `t0`) whose counter range holds `counter`: `pointers[d]` is the counter at the start of day
 * `d`.
 */
export declare function dayOfCounter(pointers: readonly number[], counter: number): number;
