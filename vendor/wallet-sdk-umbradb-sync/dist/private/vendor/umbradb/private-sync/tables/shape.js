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
import { checkCount, exchangeBytes } from './profile.js';
/** E, S and the records a row holds, for records of `recordBytes` bytes. */
export function recordGeometry(profile, recordBytes) {
    checkCount(recordBytes, "a record's size", 1);
    const cellsPerRecord = Math.ceil(recordBytes / profile.cellBytes);
    const blocksPerRecord = Math.ceil(cellsPerRecord / profile.ring);
    if (profile.ring * blocksPerRecord * profile.ring > profile.maxCells) {
        throw new RangeError(`a record of ${recordBytes} bytes is larger than one table of ${profile.maxCells} cells`);
    }
    const recordsPerRow = blocksPerRecord === 1 ? Math.floor(profile.ring / cellsPerRecord) : 1;
    return { recordBytes, cellsPerRecord, blocksPerRecord, recordsPerRow };
}
/**
 * The most column blocks a group table spans: 4 groups a row, each group's 8,192-byte record two blocks side by side
 * (leaves 0 to 127 in the first, 128 to 255 in the second).
 */
export const GROUP_TABLE_MAX_BLOCKS = 8;
/**
 * The most columns a table of these records may have: `GROUP_TABLE_MAX_BLOCKS` blocks for records that span several
 * blocks, the group records (one record wide for a record wider than that), and every width `maxCells` allows for
 * records one block wide.
 */
export function maxColsFor(profile, geometry) {
    if (geometry.blocksPerRecord === 1)
        return Math.floor(profile.maxCells / profile.ring);
    return Math.max(GROUP_TABLE_MAX_BLOCKS, geometry.blocksPerRecord) * profile.ring;
}
/** P: the records one block holds at `rows` rows (one unit of S blocks when a record spans several). */
export function recordsPerBlock(geometry, rows) {
    return rows * geometry.recordsPerRow;
}
/** The columns of `records` records at `rows` rows, column block first: whole units of S blocks, at least one. */
export function colsFor(profile, geometry, rows, records) {
    checkCount(records, 'records');
    return Math.max(1, Math.ceil(records / recordsPerBlock(geometry, rows))) * geometry.blocksPerRecord * profile.ring;
}
/** The whole units of S blocks in `cols` columns. */
export function unitsOf(profile, geometry, cols) {
    return Math.floor(cols / (geometry.blocksPerRecord * profile.ring));
}
/** The records a table of `shape` holds, column block first. */
export function capacityOf(profile, geometry, shape) {
    return unitsOf(profile, geometry, shape.cols) * recordsPerBlock(geometry, shape.rows);
}
/** The smallest table of records of `recordBytes` bytes: `ring` rows, one unit of S blocks. */
export function smallestShape(profile, recordBytes) {
    const geometry = recordGeometry(profile, recordBytes);
    return { rows: profile.ring, cols: geometry.blocksPerRecord * profile.ring };
}
/** The cheapest by the rule: fewest request plus answer bytes, then fewest cells; the first of equals. */
function cheapest(profile, candidates) {
    let best;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
        const cost = exchangeBytes(profile, c);
        if (best === undefined || cost < bestCost || (cost === bestCost && c.rows * c.cols < best.rows * best.cols)) {
            best = c;
            bestCost = cost;
        }
    }
    return best;
}
function* positional(profile, geometry, records) {
    const maxCols = maxColsFor(profile, geometry);
    for (let rows = profile.ring; rows <= profile.maxRows; rows += profile.ring) {
        const cols = colsFor(profile, geometry, rows, records);
        if (rows * cols <= profile.maxCells && cols <= maxCols)
            yield { rows, cols };
    }
}
/**
 * The shape of one table of `records` records of `recordBytes` bytes, by the rule; `undefined` when no shape within
 * `maxCells`, and for group records within `GROUP_TABLE_MAX_BLOCKS` blocks, holds them.
 */
export function shapeFor(profile, recordBytes, records) {
    checkCount(records, 'records');
    return cheapest(profile, positional(profile, recordGeometry(profile, recordBytes), records));
}
