/**
 * Deriving the rest: every rule that turns a manifest into what a wallet reads, on top of the table layout
 * (`./placement.ts`, `./shape.ts`). The server and a wallet run the same functions, so they agree on every place, size
 * and route.
 *
 * - **Records of a name.** `commitments`, `nullifiers` and `first-coins`: `entries`, by key (a nullifier's key is its
 *   entry's position in `file/nullifiers`). A group table (`paths`, `generation-paths`): the groups of its tree, ⌈tree
 *   size / 256⌉, the tree size being the shielded `commitments.entries`, the Dust `paths.leaves` or
 *   `first-coins.entries`.
 * - **Masks.** At a sync a wallet downloads the masks of every block the masks route serves, blocks 0 to `cols` / `ring`
 *   − 1, in every table of every name it queries at a sync that holds records. Every table of a name serves the fullest
 *   table's blocks, a block no record reached holding zeros, and every answer is `cols` wide, so a client decodes a
 *   table's answers only with the masks of all of them: a table whose records stop a block short of table 0's still
 *   needs that block's masks. The list depends on the manifest alone, never on a key: asking only for the blocks its
 *   records are in would tell the server where they are. An empty name (no record) lists none. The nullifier table is
 *   not queried at a sync (the 7-byte file tells a spend); a wallet that shows where a coin was spent downloads then
 *   the masks of every block of its tables, at the height it reads, and keeps none of them after the read.
 * - **Halves of a group.** A group's 8,192-byte record spans two column blocks, its halves side by side: leaves 0 to 127
 *   in the first, 128 to 255 in the second. A new leaf at position p changes cells of one block, the first when p mod
 *   256 < 128 and the second otherwise, so leaves added to a group table change, per table, only the halves they fall
 *   in. Reading a record still takes both blocks: the lower path needs every leaf of the group.
 * - **Files.** Entry i of a file of fixed-size entries is bytes [i × `fileBytes`, (i + 1) × `fileBytes`). A group-roots
 *   file holds the full groups, ⌊tree size / 256⌋; the group still filling has its root in `openRoot`. The Dust spend
 *   file is read by chunk, from its start in `spends-chunks` (8 bytes, little-endian, per chunk).
 * - **A nullifier's entry and record.** Entry i of `file/nullifiers` is the nullifier's bytes 0 to 6; record i of its
 *   table, 33 bytes, is its bytes 7 to 31, the height it was spent at and the transaction's index in that block, both
 *   u32 little-endian. Two nullifiers can share their first 7 bytes: a wallet collects every entry its coin's nullifier
 *   matches, reads the records at all their positions, and keeps the one whose 25 bytes complete it; it shows the coin
 *   unspent only after two reads at different heights in which none does and none is unreadable.
 * - **Date map.** Pointer j is the sum of the pairs 0 to j, j = ⌊(date − T0) / 86,400⌋ kept within 0 and `entries` − 1,
 *   less a step back in days the wallet draws at each first sync (never below 0); a map with no pair gives the start,
 *   positions 0 and 0.
 */
import { type Manifest } from './manifest.js';
import { type RecordPlace } from './placement.js';
import { type Profile, type Shape } from './profile.js';
import { type RecordGeometry } from './shape.js';
/** Bytes of the seed and of the snapshot of every table: 32 zero bytes each. */
export declare const SETUP_SEED_BYTES = 32;
/** Seconds of one day of the date map. */
export declare const DAY_SECONDS = 86400;
/** Bytes of one entry of `spends-chunks`: where a chunk starts in `spends`, as a little-endian u64. */
export declare const SPEND_INDEX_ENTRY_BYTES = 8;
/** A range of bytes or entries, [first, end): the end is not in it. */
export type Range = readonly [number, number];
/**
 * The size of the tree behind a group table: the shielded `commitments.entries`, the Dust `paths.leaves` or
 * `first-coins.entries`.
 */
export declare function treeSize(manifest: Manifest, name: string): number;
/** A name's tables as the manifest publishes them, with its records' geometry. */
export interface NameTables extends Shape {
    readonly name: string;
    readonly recordBytes: number;
    readonly layout: 'records' | 'groups';
    /** N. */
    readonly tables: number;
    readonly geometry: RecordGeometry;
    /** P: the records of one unit of S column blocks. */
    readonly recordsPerBlock: number;
    /** The records by key in all tables: `entries`, or the tree's groups. */
    readonly records: number;
}
/** The tables of `name`; throws for a name with no table, or whose table the manifest does not serve. */
export declare function tablesOf(manifest: Manifest, name: string): NameTables;
/** Records in table k: ⌈(records − k) / N⌉. */
export declare function recordsIn(manifest: Manifest, name: string, table: number): number;
/** The column blocks holding records in table k: ⌈records / P⌉ × S, at most `cols` / `ring`. */
export declare function blocksHolding(manifest: Manifest, name: string, table: number): number;
/** One column block's masks to download. */
export interface MaskPart {
    readonly name: string;
    readonly table: number;
    readonly block: number;
    /** The route's parts after the module's prefix: `<height>/masks/<name>/<table>/<block>`. */
    readonly route: string;
}
/** The route of one column block's masks at `height`. */
export declare function maskRoute(height: number, name: string, table: number, block: number): string;
/**
 * The column blocks of each table of `name` whose masks a wallet downloads: every block the masks route serves, `cols`
 * / `ring`, the same in every table (each serves the fullest table's blocks, and each answer is `cols` wide); 0 for a
 * name with no record, whose table a wallet has nothing to decode in.
 */
export declare function blocksToDownload(manifest: Manifest, name: string): number;
/** The masks of every block a wallet downloads in every table of `name` ({@link blocksToDownload}), table by table. */
export declare function masksOf(manifest: Manifest, name: string): MaskPart[];
/** The names of the manifest whose table it serves, in the module's order: the names a wallet may query. */
export declare function queryNames(manifest: Manifest): string[];
/**
 * The names a wallet queries at a sync, in the module's order: every name with a table but `nullifiers`, read only to
 * show where a coin was spent, and the shielded `paths`, needed only to spend and read at a time of the wallet's own.
 */
export declare function syncNames(manifest: Manifest): string[];
/**
 * The masks a wallet downloads at the manifest's height: every block the route serves, in every table of every name it
 * queries that holds records (by default the names whose masks it keeps current at each sync: every name with a table
 * but `nullifiers`). It takes no key: the list is the same for every wallet.
 */
export declare function masksToDownload(manifest: Manifest, names?: readonly string[]): MaskPart[];
/**
 * The masks a wallet downloads to read where a coin was spent, at the height of the manifest it reads: every block the
 * route serves of every nullifier table (none while there is no nullifier). It takes no nullifier, so it tells nothing
 * of which one the wallet reads. The wallet keeps none of them after the read: a block's masks change when a record is
 * written to it, and `changesSince` lists none of this table's, so a later read downloads them again at its own
 * height.
 */
export declare function nullifierReadMasks(manifest: Manifest): MaskPart[];
/** Where the record of `key` lies in `name`'s tables; for `nullifiers` the key is the entry's position in its file. */
export declare function placeKey(manifest: Manifest, name: string, key: number): RecordPlace;
/** One padded call to a name: ⌈`callRequests` / N⌉ requests to each of its N tables. */
export interface Call {
    readonly tables: number;
    readonly requestsPerTable: number;
    readonly requests: number;
}
/** The call a wallet sends to `name`, whatever it reads. */
export declare function callOf(manifest: Manifest, name: string): Call;
/**
 * What identifies the setup of table k: the profile, the rows, the seed and the snapshot (the setup without the column
 * count). The identifier itself is the IPIR+SP library's.
 */
export interface SetupInputs {
    readonly profile: Profile;
    readonly rows: number;
    readonly seed: Uint8Array;
    readonly snapshot: Uint8Array;
}
/** The setup inputs of table k of `name`: the same for every table of a name, the seed and snapshot zeros. */
export declare function setupInputs(manifest: Manifest, name: string, table: number): SetupInputs;
/**
 * The leaves of a group one column block of its record holds: `ring` × `cellBytes` / 32 bytes a leaf, 128 under
 * `ipir-sp-1`, half a group.
 */
export declare function leavesPerBlock(profile: Profile): number;
/**
 * The column blocks holding leaves [first, end) of a group table's tree, per table, in order: for each group holding
 * some of them, only the half or halves they fall in (a leaf at position p is in its group record's first block when p
 * mod 256 < 128, the second otherwise). These are the blocks a server compiles again when those leaves arrive. A wallet
 * whose copy ended at `first` downloads their masks again, and every block served since its copy (`changesSince`): a
 * fresh wallet holds both blocks of every group unit served, in every table.
 */
export declare function blocksOfLeaves(manifest: Manifest, name: string, [first, end]: Range): MaskPart[];
/** A group table's tree: its groups, the full ones (the file's entries) and the one still filling. */
export interface Groups {
    readonly treeSize: number;
    /** ⌈tree size / 256⌉: the records of the table. */
    readonly groups: number;
    /** ⌊tree size / 256⌋: the group roots in the file. */
    readonly fullGroups: number;
    /** The group still filling, whose root is `openRoot`; `undefined` when every group is full. */
    readonly openGroup: number | undefined;
}
/** The groups of a group table. */
export declare function groupsOf(manifest: Manifest, name: string): Groups;
/** Where a tree position's path comes from: its group's record in the table, and the group roots above it. */
export interface PathPlace {
    readonly position: number;
    readonly group: number;
    /** Its leaf's slot in the group, and the leaf's bytes in the 8 KB record. */
    readonly offset: number;
    readonly leafBytes: Range;
    /** The group's record in the table. */
    readonly place: RecordPlace;
    /**
     * The column block holding its leaf: the record's first block for offsets 0 to 127, its second for 128 to 255. A read
     * takes both blocks' masks all the same.
     */
    readonly leafBlock: number;
    /** Whether its group is the one still filling, whose root is `openRoot` rather than a file entry. */
    readonly open: boolean;
    /** The upper siblings: group roots 0 to `fileEntries` − 1 of the file, and `openRoot` when a group is filling. */
    readonly fileEntries: number;
    readonly openGroup: number | undefined;
}
/** Where the path of tree position `position` comes from, in the group table `name`. */
export declare function pathOf(manifest: Manifest, name: string, position: number): PathPlace;
/** The entries of `file/<name>`: `entries`, or the full groups for a group-roots file. */
export declare function fileEntries(manifest: Manifest, name: string): number;
/** The bytes of `file/<name>`, a file of fixed-size entries. */
export declare function fileLength(manifest: Manifest, name: string): number;
/** Entry i of `file/<name>`: bytes [i × `fileBytes`, (i + 1) × `fileBytes`). */
export declare function entryRange(manifest: Manifest, name: string, i: number): Range;
/** Bytes of a nullifier. */
export declare const NULLIFIER_BYTES = 32;
/** Bytes of an entry of `file/nullifiers`: a nullifier's first 7. */
export declare const NULLIFIER_ENTRY_BYTES = 7;
/** Where a nullifier record's fields lie, as byte ranges of its 33 bytes. */
export declare const NULLIFIER_RECORD: Readonly<{
    /** Bytes 7 to 31 of the nullifier: its first 7 are its entry of `file/nullifiers`. */
    nullifier: Range;
    /** The height it was spent at, u32 little-endian. */
    height: Range;
    /** The transaction's index in that block, u32 little-endian. */
    transactionIndex: Range;
    bytes: 33;
    /** The bytes its cells hold under `ipir-sp-1`: 17 cells of 2 bytes, the 33 then a zero, the last cell's unused half. */
    cellsBytes: number;
}>;
/** The entry of `file/nullifiers` of a nullifier: its first 7 bytes, which a wallet compares with its coins'. */
export declare function nullifierEntry(nullifier: Uint8Array): Uint8Array;
/** The 33-byte record of a nullifier spent at `height`, in transaction `transactionIndex` of that block. */
export declare function nullifierRecord(nullifier: Uint8Array, height: number, transactionIndex: number): Uint8Array;
/** Where a nullifier was spent, from its record. */
export interface NullifierSpend {
    readonly height: number;
    readonly transactionIndex: number;
}
/**
 * Where `nullifier` was spent, from `record`: the record a wallet read at the position of one of the entries its
 * nullifier matched, as its 33 bytes or as the 34 bytes its 17 cells decode to, whose last byte is zero. `undefined`
 * when the record's first 25 bytes are not bytes 7 to 31 of the nullifier: that entry is another nullifier's with the
 * same first 7 bytes, and the record says nothing of this one. A wallet reads the records at every position its
 * nullifier matched and settles the coin from all of them ({@link settleNullifier}). Throws for a record of another
 * length, or whose 34th byte is not zero, which the format never writes.
 */
export declare function readNullifierRecord(record: Uint8Array, nullifier: Uint8Array): NullifierSpend | undefined;
/**
 * Every entry of a range of `file/nullifiers` equal to `nullifier`'s first 7 bytes: their positions, in order.
 * `entries` is the range's bytes, whole entries, its first being entry `first` of the file. Two nullifiers can share
 * their first 7 bytes, so a wallet collects every match, never only the first: a match is taken as a spend of its coin,
 * and the records at all the positions settle it ({@link settleNullifier}).
 */
export declare function nullifierMatches(entries: Uint8Array, nullifier: Uint8Array, first?: number): number[];
/** The record a wallet read at a position whose entry matched its nullifier: its 33 bytes, or the 34 of its cells. */
export interface NullifierRecordAt {
    readonly position: number;
    readonly record: Uint8Array;
}
/** Where a coin was spent: the position of its nullifier's entry, and its record's height and transaction. */
export interface NullifierSpendAt extends NullifierSpend {
    readonly position: number;
}
/**
 * A coin settled from the records at every position its nullifier's 7 bytes matched ({@link nullifierMatches}): the one
 * record whose 25 bytes complete the nullifier gives where it was spent. `undefined` when none does: this read places
 * no spend (no match at all gives the same).
 *
 * Cells that are no record (the 34th byte not zero: a stale or mixed answer, or masks of another height) count as a
 * record that does not complete the nullifier, and their position is given to `unread`. A read in which nothing
 * completes the nullifier and no position was given is clean: its matching entries were other nullifiers', or the
 * answer was wrong with a 34th byte of zero, which a wrong answer has about once in 256. So one clean read never shows
 * the coin unspent: the wallet shows it unspent only after two clean reads at different heights, each of every matching
 * position, and until then keeps it as the file shows it, spent. A wallet sends no call because of a read (a call made
 * after a failed read shows the server that it failed): the second read is its next read of the table, made when it
 * reads anyway, of every matching position again. Throws when two records complete the nullifier, which the ledger
 * never writes (a nullifier is spent once), for a position given twice, and for a record of another length.
 */
export declare function settleNullifier(nullifier: Uint8Array, records: readonly NullifierRecordAt[], unread?: (position: number) => void): NullifierSpendAt | undefined;
/** The Dust spend file's chunks and its index, `spends-chunks`. */
export interface SpendChunks {
    readonly entries: number;
    /** ⌈entries / 4,096⌉ chunks, the index's entries. */
    readonly chunks: number;
    readonly fullChunks: number;
    /** Entries in the chunk still filling; 0 when every chunk is full. */
    readonly openEntries: number;
    /** Bytes of `spends-chunks`: 8 per chunk. */
    readonly indexBytes: number;
}
/** The chunks of the Dust spend file at the manifest's height. */
export declare function spendChunks(manifest: Manifest): SpendChunks;
/** Where entry e of the Dust spend file is read from. */
export interface SpendEntry {
    readonly entry: number;
    /** K = ⌊e / 4,096⌋. */
    readonly chunk: number;
    /** Index entry k: bytes [8k, 8k + 8) of `spends-chunks`, the byte where chunk k starts in `spends`. */
    readonly indexBytes: Range;
    /** The entries of chunk k before e, decoded and skipped. */
    readonly skip: number;
}
/** How a wallet reads the Dust spend file from entry `e`: chunk k from its start, skipping the entries before e. */
export declare function spendEntry(manifest: Manifest, e: number): SpendEntry;
/** Where a wallet of a known date starts: the day's index in the date map, and the position in each of the two files. */
export interface DateStart {
    /** The day it starts from: its date's day, less the step back, never below 0. */
    readonly day: number;
    /**
     * The sum of the pairs 0 to `day`: shielded, the commitments file and the nullifier file; Dust, the spend file and
     * the first-coins map.
     */
    readonly positions: readonly [number, number];
}
/**
 * A step back of up to this many days is what the client document suggests a wallet draw at each first sync: a whole
 * number of days from 0 to it, uniformly, from a cryptographic source.
 */
export declare const SUGGESTED_STEP_BACK_DAYS = 30;
/**
 * Where a wallet of date `date` (seconds since 1970-01-01 UTC) starts, from the date map's T0 and its pairs, already
 * decoded: its date's day d = ⌊(date − T0) / 86,400⌋ kept within 0 and the pairs' count − 1, then j = d −
 * `stepBackDays`, at least 0, and the sum of the pairs 0 to j. A map with no pair gives the start, positions 0 and 0.
 *
 * `stepBackDays` is the caller's, drawn afresh at every first sync from a cryptographic source
 * (`SUGGESTED_STEP_BACK_DAYS`): the first byte a wallet reads of each file tells the server the day it starts from, and
 * the exact pointer of its date would give the server that date, the same at every first sync. This function draws
 * nothing, so the same inputs give the same start.
 */
export declare function dateStart(t0: number, pairs: readonly (readonly [number, number])[], date: number, stepBackDays: number): DateStart;
