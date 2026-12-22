/**
 * The blocks read while following, shared by the shielded and Dust parts of one connection.
 *
 * Every new block is read whole, once, whatever the wallet holds, from UmbraDB's block range route with its zswap part:
 * each transaction's identifiers, outcome and the zswap positions it added. The reads follow one cursor for the
 * connection: a height is asked again until it was read, with or without a movement of the wallet, so no request depends
 * on what the wallet holds. Everything that ties a movement to a transaction looks only into the blocks already read and
 * sends nothing.
 */
import type { UmbraConnection } from '../connection.js';
import { type TransactionRef } from './blocks.js';
/** A transaction of a block read while following, with the zswap positions it added (first, one past the last). */
export interface FollowedTransaction extends TransactionRef {
    readonly zswap?: readonly [number, number];
}
export declare class FollowedBlocks {
    #private;
    /** After a longer gap than this the older blocks are not read: the wallet was not following. */
    static readonly MAX_WINDOW = 200;
    /** Blocks kept. A movement is tied from these only. */
    static readonly KEPT = 512;
    requests: number;
    bytes: number;
    constructor(connection: UmbraConnection);
    /**
     * Reads every block not read yet up to `upTo`, from the connection's cursor (or from `after` the first time). Called
     * by each part on each of its rounds, with or without a movement. Fails when a block could not be read: the cursor
     * stays, and the next call asks for the same heights again.
     */
    upTo(after: number, upTo: number): Promise<void>;
    /** A transaction by height and index, from a block already read: no request. */
    read(height: number, txIndex: number): FollowedTransaction | undefined;
    /**
     * The transaction, in the blocks after `after` up to `upTo` already read, that added a zswap position. No request.
     */
    adding(position: number, after: number, upTo: number): FollowedTransaction | undefined;
    /**
     * The transaction, in the blocks after `after` up to `upTo` already read, that carries one of `identifiers`. No
     * request. A transaction merged with another party's keeps its identifiers and has another hash.
     */
    withIdentifier(identifiers: readonly string[], after: number, upTo: number): FollowedTransaction | undefined;
    /** Whether every block after `after` up to `upTo` is held: a movement not found in them is in none of them. */
    holds(after: number, upTo: number): boolean;
}
