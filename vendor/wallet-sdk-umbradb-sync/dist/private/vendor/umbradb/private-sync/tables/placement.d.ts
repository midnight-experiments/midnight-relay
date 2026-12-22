/**
 * Where a record lies: from its key to its table, row and columns, and back. The wallet runs it to know which row to
 * request and which columns of the answer to decode; the server to know which cells a record fills and which column
 * block a write changes.
 *
 * - **Key.** The tree position for a `commitments` record; the group, ⌊position / 256⌋, for a group record (`paths`,
 *   `generation-paths`), since the 256 leaves of a group move together; the map index for a first coin; for a
 *   nullifier, its entry's position in the nullifier file (chain order), so record i belongs to entry i.
 * - **Table and index.** With N balanced tables of a name, a record's table is k = key mod N and its index there l = ⌊key
 *   / N⌋: every table holds ⌈(entries − k) / N⌉ records, the same to one.
 * - **Block, row and slot.** With P records a unit of S blocks (`./shape.ts`): unit b = ⌊l / P⌋, r = l mod P, row = ⌊r /
 *   records per row⌋, slot = r mod records per row. Its first column is b × S × `ring` + slot × E, and it spans E
 *   columns inside blocks b × S to b × S + S − 1; the columns past the last whole record of a block's row are zeros,
 *   never part of a record.
 * - **Safe integers.** Places are JavaScript numbers. A key whose columns would pass 2^53 − 1, or a place whose key
 *   would, is refused with a `RangeError` naming it, never given inexactly. No key of the design comes near: a tree
 *   position is below 2^32.
 */
import { type Profile, type Shape } from './profile.js';
/** The leaves of a group, fixed by the manifest's format. */
export declare const GROUP_LEAVES = 256;
/** Bytes of one leaf (a commitment) in a group record. */
export declare const LEAF_BYTES = 32;
/** Bytes of a group record: its 256 commitments. */
export declare const GROUP_RECORD_BYTES: number;
/** What a name's placement depends on: the tables' rows and N, the number of tables. */
export interface Layout {
    readonly rows: number;
    readonly tables: number;
}
/** Where a record lies. */
export interface RecordPlace {
    readonly key: number;
    /** K: its table, key mod N. */
    readonly table: number;
    /** L: its index in that table, ⌊key / N⌋. */
    readonly index: number;
    /** B: its unit of S column blocks (its column block when S = 1). */
    readonly unit: number;
    readonly row: number;
    readonly slot: number;
    /** The column blocks it spans, b × S to b × S + S − 1. */
    readonly firstBlock: number;
    readonly lastBlock: number;
    /** The columns it spans, E of them. */
    readonly firstColumn: number;
    readonly lastColumn: number;
}
/** Where the record of `key` lies, for records of `recordBytes` bytes in a name of `layout`. */
export declare function placeRecord(profile: Profile, recordBytes: number, layout: Layout, key: number): RecordPlace;
/** The key of the record at a table's unit, row and slot: the inverse of `placeRecord`. */
export declare function keyOf(profile: Profile, recordBytes: number, layout: Layout, at: {
    readonly table: number;
    readonly unit: number;
    readonly row: number;
    readonly slot: number;
}): number;
/**
 * The key of the record holding the cell at `row` and `column` of table `table`, or `undefined` for a cell past the
 * last whole record of its block's row, which holds zeros.
 */
export declare function keyAtCell(profile: Profile, recordBytes: number, layout: Layout, table: number, row: number, column: number): number | undefined;
/** Records in table k of a name of `entries` records in `tables` tables: ⌈(entries − k) / N⌉. */
export declare function recordsInTable(entries: number, tables: number, table: number): number;
/**
 * The column blocks holding records in a table of `shape` with `records` records: ⌈records / P⌉ × S, at most the
 * shape's.
 */
export declare function blocksHoldingRecords(profile: Profile, recordBytes: number, shape: Shape, records: number): number;
/** Requests to each table of a name in one call: ⌈`callRequests` / N⌉. */
export declare function requestsPerTable(profile: Profile, tables: number): number;
/** A tree position's group: the key of its group record, and where its leaf lies in that record. */
export interface GroupPlace {
    readonly position: number;
    /** ⌊position / 256⌋. */
    readonly group: number;
    /** Position mod 256: the leaf's slot in the group. */
    readonly offset: number;
    /** The leaf's bytes in the group record, [firstByte, lastByte]. */
    readonly firstByte: number;
    readonly lastByte: number;
}
/** The group of a tree position, and its leaf's bytes in the 8 KB group record. */
export declare function groupOf(position: number): GroupPlace;
/** The group records of a tree of `treeSize` leaves: ⌈treeSize / 256⌉, the last one still filling unless it is full. */
export declare function groupCount(treeSize: number): number;
/** The full groups of a tree of `treeSize` leaves: ⌊treeSize / 256⌋. */
export declare function fullGroups(treeSize: number): number;
/** Whether `group` is the one still filling in a tree of `treeSize` leaves (its root is the manifest's `openRoot`). */
export declare function isOpenGroup(group: number, treeSize: number): boolean;
