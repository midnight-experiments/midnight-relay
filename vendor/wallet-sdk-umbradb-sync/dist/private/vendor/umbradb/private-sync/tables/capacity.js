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
import { checkCount, checkShape } from './profile.js';
import { capacityOf, colsFor, maxColsFor, recordGeometry, recordsPerBlock, shapeFor } from './shape.js';
import { recordsInTable } from './placement.js';
/**
 * The six tables of the two sync modules. A nullifier record is 33 bytes: bytes 7 to 31 of the nullifier (its first 7
 * are its entry of the public file), the height it was spent at and the transaction's index there; record i belongs to
 * entry i of the file.
 */
export const NAMED_TABLES = Object.freeze([
    { module: 'mod-shielded', name: 'commitments', recordBytes: 98, layout: 'records', defaultChunk: 28_000 },
    { module: 'mod-shielded', name: 'nullifiers', recordBytes: 33, layout: 'records', defaultChunk: 28_000 },
    { module: 'mod-shielded', name: 'paths', recordBytes: 8192, layout: 'groups', defaultChunk: 110 },
    { module: 'mod-dust', name: 'paths', recordBytes: 8192, layout: 'groups', defaultChunk: 38_000 },
    { module: 'mod-dust', name: 'first-coins', recordBytes: 64, layout: 'records', defaultChunk: 110_000 },
    { module: 'mod-dust', name: 'generation-paths', recordBytes: 8192, layout: 'groups', defaultChunk: 420 },
]);
/** The named table of a module; throws for a name the module does not have. */
export function namedTable(module, name) {
    const found = NAMED_TABLES.find((t) => t.module === module && t.name === name);
    if (found === undefined)
        throw new RangeError(`${module} has no table ${name}`);
    return found;
}
/**
 * No table holds more records of `recordBytes` bytes than this, whatever its shape: the records of 2^30 cells of whole
 * units, and for a group table those of `maxRows` rows of `GROUP_TABLE_MAX_BLOCKS` blocks (131,072 groups).
 */
export function mostRecordsPerTable(profile, recordBytes) {
    const g = recordGeometry(profile, recordBytes);
    const unitCols = g.blocksPerRecord * profile.ring;
    const byCells = Math.floor((profile.maxCells / unitCols) * g.recordsPerRow);
    const byWidth = profile.maxRows * Math.floor(maxColsFor(profile, g) / unitCols) * g.recordsPerRow;
    return Math.min(byCells, byWidth);
}
/**
 * The fewest tables, at least `atLeast`, whose shape holds ⌈records / N⌉ records, and that shape: a name of `records`
 * records with no room to spare.
 */
export function tablesFor(profile, recordBytes, records, atLeast = 1) {
    checkCount(records, 'records');
    checkCount(atLeast, 'tables', 1);
    for (let tables = Math.max(atLeast, Math.ceil(records / mostRecordsPerTable(profile, recordBytes)));; tables++) {
        const shape = shapeFor(profile, recordBytes, Math.ceil(records / tables));
        if (shape !== undefined)
            return { tables, ...shape };
    }
}
function checkChunk(chunk) {
    checkCount(chunk, 'a chunk', 1);
}
/** The allocation at a build: capacity = `entries` + `chunk`, at least the `tables` the name has. */
export function planBuild(profile, recordBytes, at) {
    checkCount(at.entries, 'entries');
    checkChunk(at.chunk);
    const capacity = at.entries + at.chunk;
    return { ...tablesFor(profile, recordBytes, capacity, at.tables ?? 1), capacity };
}
function checkAllocation(profile, allocation) {
    checkShape(profile, allocation);
    checkCount(allocation.tables, 'tables', 1);
}
/**
 * The columns a name of `entries` records serves: the blocks holding records in its fullest table (table 0), at least
 * one unit. Throws when the allocation does not hold them, or is wider than a table of these records may be.
 */
export function servedCols(profile, recordBytes, allocation, entries) {
    checkAllocation(profile, allocation);
    const g = recordGeometry(profile, recordBytes);
    const maxCols = maxColsFor(profile, g);
    if (allocation.cols > maxCols) {
        throw new RangeError(`a table of ${recordBytes}-byte records is at most ${maxCols} columns wide, got ${allocation.rows} × ${allocation.cols}`);
    }
    const records = recordsInTable(entries, allocation.tables, 0);
    const cols = colsFor(profile, g, allocation.rows, records);
    if (cols > allocation.cols)
        throw new RangeError(`${entries} records do not fit ${allocation.tables} tables of ${allocation.rows} × ${allocation.cols}`);
    return cols;
}
/**
 * What the next record of a name does, its key being `entries` (records are appended by key): it fits, it opens a
 * block, or its table is full and the name is rebuilt with a new `chunk` or split.
 */
export function nextRecord(profile, recordBytes, at) {
    const { entries, chunk, allocation } = at;
    checkChunk(chunk);
    const g = recordGeometry(profile, recordBytes);
    const perTable = capacityOf(profile, g, allocation);
    servedCols(profile, recordBytes, allocation, entries);
    const table = entries % allocation.tables;
    const index = Math.floor(entries / allocation.tables);
    if (index >= perTable) {
        const build = planBuild(profile, recordBytes, { entries, chunk, tables: allocation.tables });
        return build.tables > allocation.tables ? { kind: 'split', build } : { kind: 'rebuild', build };
    }
    const p = recordsPerBlock(g, allocation.rows);
    const unit = Math.floor(index / p);
    const cols = servedCols(profile, recordBytes, allocation, entries + 1);
    return { kind: index % p === 0 ? 'opens-block' : 'fits', table, unit, cols };
}
