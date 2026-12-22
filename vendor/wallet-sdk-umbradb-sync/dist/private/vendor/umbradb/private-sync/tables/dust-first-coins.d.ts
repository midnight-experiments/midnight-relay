/**
 * The formats of `mod-dust`'s first coins that a wallet and the server both read: pure functions of bytes.
 * `docs/private-sync/dust/first-coins.md` is the client document.
 *
 * **First coins.** Each Night output registered for Dust gives one first coin (its first Dust coin) and one generation
 * record (its Night record). Index i is the i-th first coin of the ledger era, which is also generation index i.
 *
 * **An entry of `file/first-coins`**, the map: 4 bytes per first coin, entry i for index i, append-only: bytes 0 to 3
 * of its owner's Dust public key as 32 bytes little-endian (the field element's low bytes). A wallet compares each
 * entry with each of its keys and collects every match ({@link firstCoinMatches}): a match is a candidate, its own first
 * coin or another's sharing the 4 bytes (about once in 2^32 an entry and key), settled by the record's commitment,
 * which the wallet computes with its own key.
 *
 * **A first-coin record**, 64 bytes, record i for index i, read by PIR from the table `first-coins`:
 *
 * | Bytes    | Field                                                                                        |
 * | -------- | -------------------------------------------------------------------------------------------- |
 * | 0 to 31  | The Night output's initial nonce (the coin's `backing_night`, the generation record's nonce) |
 * | 32 to 43 | The coin's initial value, u96 specks                                                         |
 * | 44 to 47 | The coin's creation time, u32 seconds since 2000-01-01                                       |
 * | 48 to 51 | The coin's position in the Dust commitment tree, u32                                         |
 * | 52 to 59 | The Night's value, u64 stars                                                                 |
 * | 60 to 63 | The time the Night was spent, u32 seconds since 2000-01-01; all ones while unspent           |
 *
 * Integers little-endian. Bytes 60 to 63 change in place when the Night is spent ({@link FIRST_COIN_SPENT_OFFSET}). The
 * coin's nonce, owner and commitment are not in it: a wallet computes them with its own key.
 *
 * **An entry of `file/first-coins-changes`**, the change log: 8 bytes per record changed in place, in chain order,
 * append-only: the record's index (u32) and its new spent time (u32 seconds since 2000-01-01), little-endian.
 *
 * **Times.** The stored rows and the ledger count seconds from 1970-01-01; the record and the change log from
 * 2000-01-01 (946,684,800 seconds later). {@link dustTime} and {@link unixTime} are that one conversion, each way. A time
 * the record cannot hold (before 2000-01-01, or past 2^32 − 2 seconds after it, all ones being the unspent mark), and a
 * value past its field, are refused: no wrong record is written.
 */
/** Bytes of a Dust public key: a field element, little-endian. */
export declare const DUST_KEY_BYTES = 32;
/** Bytes of an entry of `file/first-coins`: the low 4 bytes of the owner's key. */
export declare const FIRST_COIN_MAP_ENTRY_BYTES = 4;
/** Bytes of a first-coin record. */
export declare const FIRST_COIN_RECORD_BYTES = 64;
/** Where a record's spent time lies: bytes 60 to 63, rewritten in place when the Night is spent. */
export declare const FIRST_COIN_SPENT_OFFSET = 60;
/** Bytes of an entry of `file/first-coins-changes`. */
export declare const FIRST_COIN_CHANGE_BYTES = 8;
/** 2000-01-01T00:00:00Z in seconds since 1970-01-01: the epoch of the record's and the change log's times. */
export declare const DUST_EPOCH_UNIX_SECONDS = 946684800;
/** A record's spent time while its Night is unspent: all ones. */
export declare const UNSPENT_TIME = 4294967295;
/** The largest time the record holds, in seconds since 2000-01-01 (all ones is the unspent mark). */
export declare const MAX_DUST_TIME: number;
/** A first coin's values, as the stored rows hold them (times in seconds since 1970). */
export interface FirstCoinValues {
    /** The Night output's initial nonce, 32 bytes. */
    readonly initialNonce: Uint8Array;
    /** The coin's initial value, in specks: below 2^96. */
    readonly initialValue: bigint;
    /** The coin's creation time, seconds since 1970. */
    readonly creationTime: bigint;
    /** The coin's position in the Dust commitment tree: below 2^32. */
    readonly position: bigint;
    /** The Night's value, in stars: below 2^64. */
    readonly nightValue: bigint;
    /** The time the Night was spent, seconds since 1970; null while unspent. */
    readonly spentTime: bigint | null;
}
/** A record's fields, read back: the same values, the times in seconds since 1970. */
export type FirstCoinRecordParts = FirstCoinValues;
/** One entry of the change log. */
export interface FirstCoinChange {
    /** The record's index. */
    readonly index: number;
    /** Its new spent time, seconds since 1970. */
    readonly spentTime: bigint;
}
/** A value the record or a file entry cannot hold. */
export declare class FirstCoinRangeError extends RangeError {
    readonly name = "FirstCoinRangeError";
}
/**
 * A time in seconds since 1970 as the record's u32 since 2000-01-01. Throws a {@link FirstCoinRangeError} naming `what`
 * for a time before 2000-01-01 or past {@link MAX_DUST_TIME} seconds after it.
 */
export declare function dustTime(unixSeconds: bigint, what?: string): number;
/** A record's u32 time since 2000-01-01 as seconds since 1970; null for {@link UNSPENT_TIME}. */
export declare function unixTime(dust: number): bigint | null;
/** The 4 bytes a record's spent time takes at {@link FIRST_COIN_SPENT_OFFSET}: all ones for null (unspent). */
export declare function spentTimeBytes(spentTime: bigint | null): Uint8Array;
/** A first coin's 64-byte record (see the module comment). Throws for a value the record cannot hold. */
export declare function firstCoinRecord(values: FirstCoinValues): Uint8Array;
/** A record's fields (see the module comment). Throws for a record of another length than 64 bytes. */
export declare function firstCoinRecordParts(record: Uint8Array): FirstCoinRecordParts;
/** A Dust public key as the 32 bytes the map takes its entry from: the field element, little-endian. */
export declare function dustKeyBytes(key: bigint): Uint8Array;
/** The map's entry of a first coin: bytes 0 to 3 of its owner's key, 32 bytes little-endian. */
export declare function firstCoinMapEntry(owner: Uint8Array): Uint8Array;
/** One entry of the map that matches a key. */
export interface FirstCoinMatch {
    /** The entry's index: the first coin's and its record's. */
    readonly index: number;
    /** Which of the keys it matches (its position in the list given). */
    readonly key: number;
}
/**
 * Every entry of `map` (a range of `file/first-coins` whose first entry is index `first`) equal to a key's entry, in
 * index order: never only the first. Each is a candidate the record settles. Throws for a range that is not whole
 * entries.
 */
export declare function firstCoinMatches(map: Uint8Array, keys: readonly Uint8Array[], first?: number): FirstCoinMatch[];
/** The change log's entry of record `index` spent at `spentTime` (seconds since 1970). */
export declare function firstCoinChange(index: number, spentTime: bigint): Uint8Array;
/** The entries of a range of the change log, in chain order. Throws for a range that is not whole entries. */
export declare function firstCoinChanges(range: Uint8Array): FirstCoinChange[];
/**
 * A wallet's reading of a range of the change log (the entries since the count it held): the entries of its own
 * `indexes`, in chain order. Each sets the spent time of that record; the last one of an index is its current one.
 */
export declare function firstCoinChangesOf(range: Uint8Array, indexes: Iterable<number>): FirstCoinChange[];
/** `record` with its spent time set to `spentTime` (seconds since 1970; null for unspent): a copy. */
export declare function withSpentTime(record: Uint8Array, spentTime: bigint | null): Uint8Array;
