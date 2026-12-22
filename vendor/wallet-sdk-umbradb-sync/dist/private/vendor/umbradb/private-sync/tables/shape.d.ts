/**
 * The shape rule: the rows and columns of a table that holds a number of records, column block first.
 *
 * - **Records.** A record of B bytes takes E = ⌈B / `cellBytes`⌉ cells side by side in one row, and spans S = ⌈E /
 *   `ring`⌉ column blocks: 1 for every record but the groups of 256 commitments (E = 4,096, S = 2). A row of a block
 *   holds ⌊`ring` / E⌋ records when S = 1, and one record per S blocks otherwise; no record crosses the edge of a block
 *   it does not fill. With `rows` rows a block (a unit of S blocks) holds P = `rows` × that many.
 * - **Column block first.** Records fill one block, row by row, before the next block starts, so a table of n records has
 *   ⌈n / P⌉ units of S blocks, at least one, and a new record changes one block.
 * - **The rule.** Among the row counts the profile allows (multiples of `ring` up to `maxRows`), the shape whose columns
 *   hold the records and whose request plus answer is fewest bytes, at most `maxCells` cells. Ties go to fewer cells,
 *   then to fewer rows. No shape past `maxCells`: the name then gains a table (`./capacity.ts`).
 * - **Group tables** (`paths`, `generation-paths`), whose records span two blocks, are at most `GROUP_TABLE_MAX_BLOCKS`
 *   column blocks wide: 4 groups a row. The rule picks among the shapes within that width, for less packing memory and
 *   fewer masks than a wider table, with a request a little longer. So a group table holds at most `maxRows` × 4 groups
 *   (131,072 under `ipir-sp-1`, 33,554,432 leaves) before the name gains a table. A table of records one block wide has
 *   no such limit.
 */
import { type Profile, type Shape } from './profile.js';
/** How a record of some size lies in a table. */
export interface RecordGeometry {
    readonly recordBytes: number;
    /** E: the cells of one record. */
    readonly cellsPerRecord: number;
    /** S: the column blocks one record spans. */
    readonly blocksPerRecord: number;
    /** Records side by side in a row of one block, or 1 per S blocks when S > 1. */
    readonly recordsPerRow: number;
}
/** E, S and the records a row holds, for records of `recordBytes` bytes. */
export declare function recordGeometry(profile: Profile, recordBytes: number): RecordGeometry;
/**
 * The most column blocks a group table spans: 4 groups a row, each group's 8,192-byte record two blocks side by side
 * (leaves 0 to 127 in the first, 128 to 255 in the second).
 */
export declare const GROUP_TABLE_MAX_BLOCKS = 8;
/**
 * The most columns a table of these records may have: `GROUP_TABLE_MAX_BLOCKS` blocks for records that span several
 * blocks, the group records (one record wide for a record wider than that), and every width `maxCells` allows for
 * records one block wide.
 */
export declare function maxColsFor(profile: Profile, geometry: RecordGeometry): number;
/** P: the records one block holds at `rows` rows (one unit of S blocks when a record spans several). */
export declare function recordsPerBlock(geometry: RecordGeometry, rows: number): number;
/** The columns of `records` records at `rows` rows, column block first: whole units of S blocks, at least one. */
export declare function colsFor(profile: Profile, geometry: RecordGeometry, rows: number, records: number): number;
/** The whole units of S blocks in `cols` columns. */
export declare function unitsOf(profile: Profile, geometry: RecordGeometry, cols: number): number;
/** The records a table of `shape` holds, column block first. */
export declare function capacityOf(profile: Profile, geometry: RecordGeometry, shape: Shape): number;
/** The smallest table of records of `recordBytes` bytes: `ring` rows, one unit of S blocks. */
export declare function smallestShape(profile: Profile, recordBytes: number): Shape;
/**
 * The shape of one table of `records` records of `recordBytes` bytes, by the rule; `undefined` when no shape within
 * `maxCells`, and for group records within `GROUP_TABLE_MAX_BLOCKS` blocks, holds them.
 */
export declare function shapeFor(profile: Profile, recordBytes: number, records: number): Shape | undefined;
