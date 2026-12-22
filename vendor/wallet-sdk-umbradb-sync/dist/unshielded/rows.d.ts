/**
 * Unshielded rows of UmbraDB's `mod-unshielded`, and their conversion to the SDK's per-transaction updates.
 *
 * - A row is one output of the address: where it was created, where it was spent if it was, and its Dust registration
 *   flag (null when the server runs without `core-dust-generations`).
 * - The SDK takes one update per transaction, in chain order, each naming its transaction's hash, block and outcome. Rows
 *   carry no hash, so each transaction's hash, kind, outcome and identifiers are read from UmbraDB's block at the row's
 *   height.
 * - A block's changes from the topic `unshielded.changes` become the same rows: a created output takes the block's
 *   height and time, a spent one is the held row with where it was spent.
 */
import type { UmbraConnection } from '../connection.js';
import type { ChangeRow } from './changes.js';
export interface UnshieldedRow {
    readonly intentHash: string;
    readonly outputNo: number;
    readonly tokenType: string;
    readonly value: string;
    readonly height: string;
    readonly txIndex: number;
    /** RFC 3339, whole seconds. */
    readonly blockTime: string;
    readonly spentHeight: string | null;
    readonly spentTxIndex: number | null;
    readonly registeredForDustGeneration: boolean | null;
}
/** A transaction's position in the SDK's cursor: its height and its index in the block. */
export declare const POSITION_SHIFT: number;
export declare const positionOf: (height: number, txIndex: number) => number;
export interface UtxoWithMeta {
    readonly utxo: {
        readonly value: bigint;
        readonly owner: string;
        readonly type: string;
        readonly intentHash: string;
        readonly outputNo: number;
    };
    readonly meta: {
        readonly ctime: Date;
        readonly registeredForDustGeneration: boolean;
    };
}
/** The decoded shape of the SDK's `UnshieldedUpdate`, as its default capability takes it. */
export interface UnshieldedTransactionUpdate {
    readonly type: 'UnshieldedTransaction';
    readonly status: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
    readonly createdUtxos: readonly UtxoWithMeta[];
    readonly spentUtxos: readonly UtxoWithMeta[];
    readonly transaction: {
        readonly id: number;
        readonly hash: string;
        readonly type: 'RegularTransaction' | 'SystemTransaction';
        readonly protocolVersion: number;
        readonly identifiers?: readonly string[];
        readonly block: {
            readonly hash: string;
            readonly height: number;
            readonly timestamp: Date;
        };
        readonly transactionResult?: {
            readonly status: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
            readonly segments: readonly {
                id: number;
                success: boolean;
            }[] | null;
        };
    };
}
export declare class UnshieldedRows {
    #private;
    /** Requests sent to UmbraDB by this reader, for measurements. */
    requests: number;
    readonly connection: UmbraConnection;
    /** The address as UmbraDB's routes take it (Bech32m). */
    readonly address: string;
    constructor(connection: UmbraConnection, address: string);
    /** Every row of the address (`outputs`), or the rows changed above `since` (`changes`), and the height they are as of. */
    read(since: number | undefined): Promise<{
        rows: UnshieldedRow[];
        height: number;
    }>;
    /** Keeps what `rows` say of the outputs held: an unspent one is held, a spent one is not. */
    remember(rows: readonly UnshieldedRow[]): void;
    /**
     * A block's changes from the topic, as rows. Undefined when a spent output is not one this reader holds, or differs
     * from the one held: the block's changes are then read over HTTP, which gives every row whole.
     */
    fromBlock(height: number, created: readonly ChangeRow[], spent: readonly ChangeRow[]): Promise<UnshieldedRow[] | undefined>;
    /**
     * Rows as the SDK's updates above `after` (a position), in chain order. An output listed twice must agree with
     * itself; a transaction UmbraDB's block does not list fails the conversion: nothing is filled in.
     */
    toUpdates(rows: readonly UnshieldedRow[], after: number): Promise<UnshieldedTransactionUpdate[]>;
}
