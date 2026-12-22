/**
 * UmbraDB's `unshielded.changes` topic for one address, on its own WebSocket.
 *
 * - The socket sends one frame per height UmbraDB commits, in order. A frame carries the address's message when the block
 *   created or spent one of its outputs, and no message otherwise.
 * - `gap` stands for heights that may have been missed: a new connection, or more events than the reader took. Nothing is
 *   replayed after a gap: the reader asks `getChanges` over HTTP from the height it holds.
 * - The subscription names the address. UmbraDB is given the same address by the HTTP reads of its rows.
 */
/** An output a block created or spent, with the index of the transaction that did. */
export interface ChangeRow {
    readonly intentHash: string;
    readonly outputNo: number;
    readonly tokenType: string;
    readonly value: string;
    readonly txIndex: number;
    /** Null when the server runs without `core-dust-generations`. */
    readonly registeredForDustGeneration: boolean | null;
}
export type ChangeEvent = {
    readonly kind: 'block';
    readonly height: number;
    /** Empty lists when the block did not touch the address. */
    readonly created: readonly ChangeRow[];
    readonly spent: readonly ChangeRow[];
    /** The block has more changes of the address than a message carries: its rows are read over HTTP. */
    readonly incomplete: boolean;
} | {
    readonly kind: 'gap';
};
export interface ChangesStats {
    /** Frames received, one a height. */
    frames: number;
    /** Frames that carried a change of the address. */
    messages: number;
    /** Bytes of the frames received. */
    bytesDown: number;
    /** Connections opened after the first. */
    reconnects: number;
    /** Gaps given to the reader. */
    gaps: number;
}
export declare const CHANGES_TOPIC = "unshielded.changes";
export declare class UnshieldedChanges {
    #private;
    readonly stats: ChangesStats;
    /** `umbradbUrl` is the API base (`http://…`); the socket is the same host with `ws` in place of `http`. */
    constructor(umbradbUrl: string, address: string, log?: (line: string) => void);
    /** A frame came within the last 30 s on an open socket. */
    get live(): boolean;
    /** The next event, in order; undefined when none came within `waitMs` or the listener is closed. One reader. */
    next(waitMs: number): Promise<ChangeEvent | undefined>;
    close(): void;
}
