/**
 * Between two private passes a part makes no request of its own: its follower compares each height's message on the
 * device. This gives the wallet where that stands, so its progress moves with the chain and a lost socket shows.
 */
import type { UmbraConnection } from './connection.js';
/** Seconds between two looks at where a part's following stands. */
export declare const ADVANCE_SECONDS = 15;
export interface Advanced {
    /** Every height up to this one holds nothing the wallet has not applied. */
    readonly height: number;
    readonly nodeHeight: number | undefined;
    /**
     * A chain time not later than the block time of `height`, milliseconds: the time of the latest head UmbraDB gave at
     * or below it. Undefined when no time was asked for, or none is known yet.
     */
    readonly blockTimeMs: number | undefined;
}
/**
 * Where the following of `port` stands past `given`: `stale` when UmbraDB's messages stopped, undefined when there is
 * nothing new to give (no later height, or a match waits for its read). Reads the node's finalized head and, with
 * `withTime`, UmbraDB's head; neither request says anything of the wallet.
 */
export declare function advanceOf(connection: UmbraConnection, port: {
    following(): {
        readonly clean: number | undefined;
        readonly live: boolean;
    };
}, given: number, withTime?: boolean): Promise<Advanced | 'stale' | undefined>;
