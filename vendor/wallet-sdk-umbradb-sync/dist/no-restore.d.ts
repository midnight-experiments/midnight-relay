/**
 * Save and restore are not built for the UmbraDB-synced parts: every entry point fails before it reads its input. A
 * snapshot holds a sync position; an indexer-synced position is an event or transaction id, an UmbraDB-synced one is a
 * height, and restoring one as the other would silently skip or replay.
 */
export declare class NotYetImplementedError extends Error {
    constructor(what: string);
}
/** The wallet class with `restore`, `tryRestore` and `serializeState` failing. Returns the same class. */
export declare function refuseSaveAndRestore<TClass extends {
    prototype: object;
}>(walletClass: TClass, part: string): TClass;
/**
 * Fails unless the connection's protocol version is in the wallet's ledger 9 range, so the ledger 8 variant never
 * starts.
 */
export declare function assertLedger9(protocolVersion: bigint, forks: {
    readonly v9: bigint;
}, part: string): void;
