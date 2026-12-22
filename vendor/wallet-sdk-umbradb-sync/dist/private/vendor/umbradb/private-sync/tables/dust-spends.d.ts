/**
 * The Dust spend file's format, which a wallet and the server both read: pure functions of bytes.
 *
 * **An entry** is one Dust spend of the ledger era, in chain order: the first 4 bytes of the spent coin's nullifier
 * (its 32-byte little-endian encoding), and the three values a wallet derives the next coin from: the time the spend
 * declared (seconds since 1970-01-01), the fee it paid (specks, below 2^128) and the position of the new coin's
 * commitment in the Dust commitment tree. Positions rise from entry to entry.
 *
 * **A chunk** holds up to 4,096 entries (`SPEND_CHUNK_ENTRIES`): chunk k of `file/spends` holds entries 4,096 k to
 * 4,096 (k + 1) − 1. Integers are unsigned LEB128 in their shortest form unless said otherwise:
 *
 * | Part      | Holds                                                                                                                                             |
 * | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
 * | Magic     | `PSSDUST1`, 8 bytes                                                                                                                               |
 * | Header    | the first entry's number in the file, the entry count, the prefix width (one byte, 4), the first entry's block height, declared time and position |
 * | Prefixes  | count × 4 bytes, so a wallet searches them without decoding the rest                                                                              |
 * | Fee list  | its length, then the fees that occur more than once in the chunk, most frequent first, ties by the smaller fee                                    |
 * | Times     | its byte length, then per entry the difference from the entry before, zigzag (0 for the first)                                                    |
 * | Fees      | its byte length, then per entry its place in the fee list plus one, or 0 followed by the fee in full                                              |
 * | Positions | its byte length, then per entry the difference from the entry before minus one (0 for the first)                                                  |
 *
 * A chunk is a function of its entries, its first entry's number and its first entry's height alone, so a full chunk
 * never changes once the file has grown past it. The decoder refuses bytes that are not exactly one chunk; the decoder
 * of chunks one after another ({@link decodeSpendChunks}) refuses a chunk of fewer than 4,096 entries followed by
 * another, and, for a range of the file read from chunk k, a first chunk that does not begin at entry 4,096 k.
 *
 * **A prefix match is a candidate.** Nothing in an entry proves it is a coin's spend: another nullifier can share the 4
 * bytes. A wallet collects every entry that matches its coin's prefix ({@link findSpendPrefix}), derives the next coin
 * from each, and keeps the one whose chain the Dust commitment check confirms.
 *
 * **The index** `file/spends-chunks` is 8 bytes a chunk, the byte where it starts in `file/spends`, little-endian.
 * {@link spendIndexStarts} reads it whole, or from entry k as a returning wallet reads it.
 *
 * `docs/private-sync/dust/spend-file.md` is the client document. The bytes are the proof of concept's
 * (`shared/dust-file.ts`) for the prefix width 4.
 */
/** The first 8 bytes of every chunk. */
export declare const SPEND_MAGIC = "PSSDUST1";
/** Bytes of a nullifier an entry keeps: its first 4, little-endian. */
export declare const SPEND_PREFIX_BYTES = 4;
/** Bytes of a Dust nullifier: the field element, little-endian. */
export declare const DUST_NULLIFIER_BYTES = 32;
/** The largest fee an entry holds: 2^128 − 1 specks. */
export declare const SPEND_MAX_FEE: bigint;
/** One entry of the spend file. */
export interface SpendFileEntry {
    /** The first 4 bytes of the spent coin's nullifier, its 32-byte little-endian encoding. */
    readonly prefix: Uint8Array;
    /** The time the spend declared, whole seconds since 1970-01-01T00:00:00Z. */
    readonly declaredTime: number;
    /** The fee it paid, in specks. */
    readonly fee: bigint;
    /** The new coin's position in the Dust commitment tree. */
    readonly position: number;
}
/** A decoded chunk, one column per value. */
export interface SpendChunk {
    /** The number of its first entry in the file (0 for the file's first). */
    readonly first: number;
    readonly count: number;
    /** The block height of its first entry. */
    readonly firstHeight: number;
    /** `count` × 4 bytes. */
    readonly prefixes: Uint8Array;
    readonly declaredTimes: readonly number[];
    readonly fees: readonly bigint[];
    readonly positions: readonly number[];
}
/** How many bytes each part of an encoded chunk takes (a column with its length in front). */
export interface SpendChunkLayout {
    readonly magicAndHeader: number;
    readonly prefixes: number;
    readonly feeList: number;
    readonly times: number;
    readonly fees: number;
    readonly positions: number;
    readonly total: number;
    /** Fees the fee list holds. */
    readonly listedFees: number;
    /** Entries whose fee is given by its place in the list. */
    readonly feesByPlace: number;
}
/** The first 4 bytes of a Dust nullifier given as its 32-byte little-endian encoding. */
export declare function spendPrefixOf(nullifier: Uint8Array): Uint8Array;
/** The first 4 bytes of a Dust nullifier given as its field element (the ledger package's `dustNullifier`). */
export declare function spendPrefixOfElement(nullifier: bigint): Uint8Array;
/**
 * The entry of a spend from its stored values: the nullifier (32 bytes, little-endian), the declared time (whole
 * seconds), the fee (specks) and the new coin's position. Throws for a value outside its range.
 */
export declare function spendEntryOf(nullifier: Uint8Array, declaredTime: number | bigint, fee: bigint, position: number | bigint): SpendFileEntry;
/**
 * Encodes the chunk of `entries`, the first of which is entry `first` of the file, in the block at `firstHeight`.
 * Throws for no entry, a prefix of another width, a position that does not rise, and a time or fee outside its range.
 */
export declare function encodeSpendChunk(first: number, firstHeight: number, entries: readonly SpendFileEntry[]): Uint8Array;
/** Decodes one chunk. Throws for bytes that are not exactly one chunk (see {@link parse}). */
export declare function decodeSpendChunk(bytes: Uint8Array): SpendChunk;
/** The bytes each part of an encoded chunk takes. */
export declare function spendChunkLayout(bytes: Uint8Array): SpendChunkLayout;
/**
 * Where the chunk that starts at byte `at` of `bytes` ends, with its header, without decoding its columns: a chunk
 * gives its own length. Throws when the bytes from `at` do not hold a whole chunk's header, prefixes, fee list and
 * columns' lengths, or are not a chunk.
 */
export declare function spendChunkEnd(bytes: Uint8Array, at: number): {
    readonly first: number;
    readonly count: number;
    readonly firstHeight: number;
    readonly end: number;
};
/**
 * Decodes chunks written one after another: each chunk's first entry follows the one before it, every chunk but the
 * last holds 4,096 entries, and the positions keep rising. With `chunk` k the bytes are a range of `file/spends` read
 * from chunk k's start (its entry in `spends-chunks`), and the first chunk must begin at entry 4,096 k: bytes that do
 * not are not the file the index was read for. Without it (a `generations` message's chunks), the first chunk may begin
 * at any entry. Throws for bytes that are not whole chunks.
 */
export declare function decodeSpendChunks(bytes: Uint8Array, chunk?: number): SpendChunk[];
/** Entry `i` of a chunk (0 is its first). */
export declare function spendChunkEntry(chunk: SpendChunk, i: number): SpendFileEntry;
/**
 * Every entry of `chunk` at or after its entry `from` whose prefix is `prefix`, as indexes in the chunk (add
 * `chunk.first` for the entry's number in the file). Each is a candidate: a wallet derives the next coin from every one
 * and keeps the one the check confirms, never the first alone. Compares the fixed-width prefixes only.
 */
export declare function findSpendPrefix(chunk: SpendChunk, prefix: Uint8Array, from?: number): number[];
/** An entry of `file/spends-chunks`: where a chunk starts in `file/spends`, a little-endian u64. */
export declare function spendIndexEntry(start: number): Uint8Array;
/**
 * The chunk starts `file/spends-chunks` holds, from its entry `firstChunk`: the whole index with 0, or the part a
 * returning wallet reads from entry k (bytes 8 k on) with k, as {@link decodeSpendChunks} takes a range of the file.
 * Chunk 0 starts at 0 and every other chunk after the one before it, so a part from k > 0 begins above 0. Throws for
 * bytes that are not whole entries, or starts that do not rise.
 */
export declare function spendIndexStarts(bytes: Uint8Array, firstChunk?: number): number[];
