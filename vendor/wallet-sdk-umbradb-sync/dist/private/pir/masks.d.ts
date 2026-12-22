/**
 * A table's masks as the IPIR+SP client loads them (`ipir-sp/request-and-answer.md`, "The masks"): the magic `RNP3`,
 * the table's setup identifier, every served block's first mask in block order, then every block's second mask. The
 * server publishes one block's masks at a time, with no header, so the wallet computes the identifier itself
 * (`ipir-sp/setup-identifier.md`): the SHA-256 of 283 bytes that depend on the profile and the rows alone.
 */
/** Bytes of one column block's masks under `ipir-sp-1`: two masks of 2,048 words of 29 bits. */
export declare const BLOCK_MASKS_BYTES = 14848;
/** The setup identifier of an `ipir-sp-1` table of `rows` rows, without the column count: 32 bytes. */
export declare function setupIdentifier(rows: number): Promise<Uint8Array>;
/** The masks file of a table of `rows` rows from its served blocks' masks, block 0 first. */
export declare function masksFile(rows: number, blocks: readonly Uint8Array[]): Promise<Uint8Array>;
