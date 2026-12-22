/**
 * A record's bytes as a table's cells, and the cells a change writes. The server places records with it; a wallet reads
 * a record back from the cells of its answer's row with the inverse.
 *
 * - **Cells.** A record of B bytes is E = ⌈B / 2⌉ cells of 16 bits: cell j is byte 2j (its low 8 bits) and byte 2j + 1
 *   (its high 8 bits), little-endian; the last cell of an odd-length record has a zero high byte. Its E cells lie side
 *   by side in one row, from its first column (`placeRecord`).
 * - **Runs.** A change writes a run of cells along one row of one table, inside one column block: the run of a record
 *   appended (a nullifier's record among them, at its entry's position), of whole cells of a record rewritten in place,
 *   of a leaf of a group. A record wider than a block (a group's, two blocks under `ipir-sp-1`) gives one run a block.
 * - **A leaf of a group.** The leaf at tree position p is bytes 32 × (p mod 256) to 32 × (p mod 256) + 31 of its group's
 *   record, so its 16 cells start at cell 16 × (p mod 256) of the record: in the record's first block when p mod 256 <
 *   128, in the second otherwise (under `ipir-sp-1`; a block holds `leavesPerBlock` leaves).
 * - **A rewrite covers whole cells**: its offset is even, and its length is even or reaches the record's end, so its
 *   cells are written without reading the record's other bytes.
 */
import { type Layout } from './placement.js';
import { type Profile } from './profile.js';
/** A run of cells along one row of one table, inside one column block: cell i at column `col + i`. */
export interface CellRun {
    readonly table: number;
    /** The column block holding it. */
    readonly block: number;
    readonly row: number;
    /** The table's column of its first cell. */
    readonly col: number;
    readonly cells: Uint16Array;
}
/** The cells of `bytes`, little-endian (cell j is bytes 2j and 2j + 1), `cells` of them (zeros after the bytes). */
export declare function recordCells(bytes: Uint8Array, cells?: number): Uint16Array;
/** The first `length` bytes the cells hold, little-endian: the inverse of {@link recordCells}. */
export declare function bytesOfCells(cells: ArrayLike<number>, length?: number): Uint8Array;
/**
 * The record of `key` from the cells of its row as an answer gives them (`rowCells[c]` the cell at column c of the
 * table): its E cells from its first column, as bytes.
 */
export declare function recordOfRow(profile: Profile, recordBytes: number, layout: Layout, key: number, rowCells: ArrayLike<number>): Uint8Array;
/** The runs that write the whole record of `key` (one a block it spans). */
export declare function recordRuns(profile: Profile, recordBytes: number, layout: Layout, key: number, bytes: Uint8Array): CellRun[];
/**
 * The runs that write `bytes` over bytes [offset, offset + length) of the record of `key`, in place: whole cells (an
 * even offset, and an even length or one that reaches the record's end).
 */
export declare function rewriteRuns(profile: Profile, recordBytes: number, layout: Layout, key: number, offset: number, bytes: Uint8Array): CellRun[];
/**
 * The runs that write `bytes` over bytes [offset, offset + length) of the leaf at tree position `position` of a group
 * table (its 32 bytes, from `offset` 0, for a leaf appended): whole cells of the leaf, in the block of the record that
 * holds the leaf.
 */
export declare function leafRuns(profile: Profile, layout: Layout, position: number, bytes: Uint8Array, offset?: number): CellRun[];
/**
 * The runs joined where one continues the one before it along the same row of the same table and block, in their order:
 * a later run over the same cells still writes after an earlier one.
 */
export declare function joinedRuns(runs: readonly CellRun[]): CellRun[];
