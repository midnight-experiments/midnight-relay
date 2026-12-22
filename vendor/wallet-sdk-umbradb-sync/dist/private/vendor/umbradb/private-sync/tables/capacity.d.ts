/**
 * Balanced tables, chunks and capacity: how many tables a name has, how much each allocates at a build, and what the
 * next record does to them.
 *
 * - **Balanced tables.** A name is one table while one shape within `maxCells` (and, for a group table,
 *   `GROUP_TABLE_MAX_BLOCKS` blocks) holds its records. Past that it gains tables: N is the fewest whose shape holds
 *   ⌈records / N⌉, and a record's table is key mod N (`./placement.ts`), so every table holds the same number of
 *   records, to one. A split gives every record its place again at key mod the new N; N never goes down. A group table,
 *   4 groups a row, gains its second table past 131,072 groups.
 * - **Capacity.** At a build (a start, a rebuild, a split) a name's capacity is its records at that moment plus one
 *   chunk, the chunk being an option of its sync module in records (`NAMED_TABLES`: about 6 months of growth). The
 *   server allocates the shape the rule gives for that capacity, rows and columns, and keeps it until the next build.
 *   It serves only the column blocks that hold records, one more when the records reach it: `cols` in the manifest.
 * - **The next record** fits in its block, opens the next block, or finds its table full. A full table is rebuilt with a
 *   new chunk; when no shape for that capacity is allowed (past `maxCells`, or a group table past `maxRows` rows of 8
 *   blocks), the name gains tables instead (a split).
 * - **The nullifier name** is a table of records like any other: its key is the entry's position in the nullifier file,
 *   so its records are appended in chain order and fill one column block before the next.
 */
import { type Profile, type Shape } from './profile.js';
/** A name's tables: N, and the shape each table allocates (`cols` is the allocation, not the served columns). */
export interface Allocation extends Shape {
    readonly tables: number;
}
/** An allocation made at a build for `capacity` records: the records then plus one chunk. */
export interface Build extends Allocation {
    readonly capacity: number;
}
/** What the next record does. `cols` is what the name serves once it is written. */
export type NextRecord = 
/** It fits in a block already holding records. */
{
    readonly kind: 'fits';
    readonly table: number;
    readonly unit: number;
    readonly cols: number;
}
/** It is the first record of its block (of its unit of S blocks). */
 | {
    readonly kind: 'opens-block';
    readonly table: number;
    readonly unit: number;
    readonly cols: number;
}
/** Its table is full: the name is rebuilt with a new chunk at `build`, N unchanged. */
 | {
    readonly kind: 'rebuild';
    readonly build: Build;
}
/** Its table is full and the new chunk passes `maxCells`: the name gains tables, to `build.tables`. */
 | {
    readonly kind: 'split';
    readonly build: Build;
};
/** The tables of a name, by module and name, with the record size and the default chunk the design gives them. */
export interface NamedTable {
    readonly module: 'mod-shielded' | 'mod-dust';
    readonly name: string;
    readonly recordBytes: number;
    /** Records by key (`records`) or groups of 256 leaves (`groups`). */
    readonly layout: 'records' | 'groups';
    /** About 6 months of growth, in records (groups for a group table), from Mainnet's rates. */
    readonly defaultChunk: number;
}
/**
 * The six tables of the two sync modules. A nullifier record is 33 bytes: bytes 7 to 31 of the nullifier (its first 7
 * are its entry of the public file), the height it was spent at and the transaction's index there; record i belongs to
 * entry i of the file.
 */
export declare const NAMED_TABLES: readonly NamedTable[];
/** The named table of a module; throws for a name the module does not have. */
export declare function namedTable(module: string, name: string): NamedTable;
/**
 * No table holds more records of `recordBytes` bytes than this, whatever its shape: the records of 2^30 cells of whole
 * units, and for a group table those of `maxRows` rows of `GROUP_TABLE_MAX_BLOCKS` blocks (131,072 groups).
 */
export declare function mostRecordsPerTable(profile: Profile, recordBytes: number): number;
/**
 * The fewest tables, at least `atLeast`, whose shape holds ⌈records / N⌉ records, and that shape: a name of `records`
 * records with no room to spare.
 */
export declare function tablesFor(profile: Profile, recordBytes: number, records: number, atLeast?: number): Allocation;
/** The allocation at a build: capacity = `entries` + `chunk`, at least the `tables` the name has. */
export declare function planBuild(profile: Profile, recordBytes: number, at: {
    readonly entries: number;
    readonly chunk: number;
    readonly tables?: number;
}): Build;
/**
 * The columns a name of `entries` records serves: the blocks holding records in its fullest table (table 0), at least
 * one unit. Throws when the allocation does not hold them, or is wider than a table of these records may be.
 */
export declare function servedCols(profile: Profile, recordBytes: number, allocation: Allocation, entries: number): number;
/**
 * What the next record of a name does, its key being `entries` (records are appended by key): it fits, it opens a
 * block, or its table is full and the name is rebuilt with a new `chunk` or split.
 */
export declare function nextRecord(profile: Profile, recordBytes: number, at: {
    readonly entries: number;
    readonly chunk: number;
    readonly allocation: Allocation;
}): NextRecord;
