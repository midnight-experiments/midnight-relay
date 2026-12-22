// @ts-nocheck -- vendored unchanged below this line; see ../../../../NOTES.md ("Vendored files and strict checks")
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
import { describeName, servesTable, tableOfName, } from './manifest.js';
import { blocksHoldingRecords, fullGroups, GROUP_LEAVES, groupCount, groupOf, isOpenGroup, LEAF_BYTES, placeRecord, recordsInTable, requestsPerTable, } from './placement.js';
import { checkCount, IPIR_SP_1 } from './profile.js';
import { recordGeometry, recordsPerBlock } from './shape.js';
/** Bytes of the seed and of the snapshot of every table: 32 zero bytes each. */
export const SETUP_SEED_BYTES = 32;
/** Seconds of one day of the date map. */
export const DAY_SECONDS = 86_400;
/** Bytes of one entry of `spends-chunks`: where a chunk starts in `spends`, as a little-endian u64. */
export const SPEND_INDEX_ENTRY_BYTES = 8;
function entryOf(manifest, name) {
    const entry = manifest.names[name];
    if (entry === undefined)
        throw new RangeError(`the ${manifest.module} manifest at ${manifest.height} has no name ${name}`);
    return { description: describeName(manifest.module, name), entry };
}
/**
 * The size of the tree behind a group table: the shielded `commitments.entries`, the Dust `paths.leaves` or
 * `first-coins.entries`.
 */
export function treeSize(manifest, name) {
    const { description } = entryOf(manifest, name);
    const tree = description.tree;
    if (tree === undefined)
        throw new RangeError(`${name} is not a group table`);
    return entryOf(manifest, tree.name).entry[tree.field];
}
/** The tables of `name`; throws for a name with no table, or whose table the manifest does not serve. */
export function tablesOf(manifest, name) {
    const { description, entry } = entryOf(manifest, name);
    const table = tableOfName(description);
    if (table === undefined)
        throw new RangeError(`${name} has no table`);
    if (!servesTable(manifest, name))
        throw new RangeError(`${name}'s table is not served at height ${manifest.height}`);
    const geometry = recordGeometry(manifest.profile, table.recordBytes);
    const records = table.layout === 'groups' ? groupCount(treeSize(manifest, name)) : entry.entries;
    return {
        name,
        recordBytes: table.recordBytes,
        layout: table.layout,
        tables: entry.tables,
        rows: entry.rows,
        cols: entry.cols,
        geometry,
        recordsPerBlock: recordsPerBlock(geometry, entry.rows),
        records,
    };
}
function checkTable(t, table) {
    if (!Number.isSafeInteger(table) || table < 0 || table >= t.tables)
        throw new RangeError(`${t.name} has no table ${table} of ${t.tables}`);
}
/** Records in table k: ⌈(records − k) / N⌉. */
export function recordsIn(manifest, name, table) {
    const t = tablesOf(manifest, name);
    checkTable(t, table);
    return recordsInTable(t.records, t.tables, table);
}
/** The column blocks holding records in table k: ⌈records / P⌉ × S, at most `cols` / `ring`. */
export function blocksHolding(manifest, name, table) {
    const t = tablesOf(manifest, name);
    checkTable(t, table);
    return blocksHoldingRecords(manifest.profile, t.recordBytes, t, recordsInTable(t.records, t.tables, table));
}
/** The route of one column block's masks at `height`. */
export function maskRoute(height, name, table, block) {
    return `${height}/masks/${name}/${table}/${block}`;
}
const maskPart = (height, name, table, block) => ({
    name,
    table,
    block,
    route: maskRoute(height, name, table, block),
});
/**
 * The column blocks of each table of `name` whose masks a wallet downloads: every block the masks route serves, `cols`
 * / `ring`, the same in every table (each serves the fullest table's blocks, and each answer is `cols` wide); 0 for a
 * name with no record, whose table a wallet has nothing to decode in.
 */
export function blocksToDownload(manifest, name) {
    const t = tablesOf(manifest, name);
    return t.records === 0 ? 0 : t.cols / manifest.profile.ring;
}
/** The masks of every block a wallet downloads in every table of `name` ({@link blocksToDownload}), table by table. */
export function masksOf(manifest, name) {
    const t = tablesOf(manifest, name);
    const blocks = blocksToDownload(manifest, name);
    const parts = [];
    for (let k = 0; k < t.tables; k++) {
        for (let b = 0; b < blocks; b++)
            parts.push(maskPart(manifest.height, name, k, b));
    }
    return parts;
}
/** The names of the manifest whose table it serves, in the module's order: the names a wallet may query. */
export function queryNames(manifest) {
    return Object.keys(manifest.names).filter((name) => servesTable(manifest, name));
}
/**
 * The names a wallet queries at a sync, in the module's order: every name with a table but `nullifiers`, read only to
 * show where a coin was spent, and the shielded `paths`, needed only to spend and read at a time of the wallet's own.
 */
export function syncNames(manifest) {
    return queryNames(manifest).filter((name) => describeName(manifest.module, name).readAt === 'sync');
}
/**
 * The names whose masks a wallet keeps current at each sync, in the module's order: those it queries at a sync and the
 * shielded `paths`, so a read of it at a time of the wallet's own needs no masks of its own.
 */
function maskedNames(manifest) {
    return queryNames(manifest).filter((name) => describeName(manifest.module, name).readAt !== 'history');
}
/**
 * The masks a wallet downloads at the manifest's height: every block the route serves, in every table of every name it
 * queries that holds records (by default the names whose masks it keeps current at each sync: every name with a table
 * but `nullifiers`). It takes no key: the list is the same for every wallet.
 */
export function masksToDownload(manifest, names = maskedNames(manifest)) {
    return names.flatMap((name) => masksOf(manifest, name));
}
/**
 * The masks a wallet downloads to read where a coin was spent, at the height of the manifest it reads: every block the
 * route serves of every nullifier table (none while there is no nullifier). It takes no nullifier, so it tells nothing
 * of which one the wallet reads. The wallet keeps none of them after the read: a block's masks change when a record is
 * written to it, and `changesSince` lists none of this table's, so a later read downloads them again at its own
 * height.
 */
export function nullifierReadMasks(manifest) {
    return masksOf(manifest, 'nullifiers');
}
/** Where the record of `key` lies in `name`'s tables; for `nullifiers` the key is the entry's position in its file. */
export function placeKey(manifest, name, key) {
    const t = tablesOf(manifest, name);
    checkCount(key, 'a key');
    if (key >= t.records)
        throw new RangeError(`${name} has ${t.records} records at height ${manifest.height}, no key ${key}`);
    return placeRecord(manifest.profile, t.recordBytes, t, key);
}
/** The call a wallet sends to `name`, whatever it reads. */
export function callOf(manifest, name) {
    const { tables } = tablesOf(manifest, name);
    const perTable = requestsPerTable(manifest.profile, tables);
    return { tables, requestsPerTable: perTable, requests: tables * perTable };
}
/** The setup inputs of table k of `name`: the same for every table of a name, the seed and snapshot zeros. */
export function setupInputs(manifest, name, table) {
    const t = tablesOf(manifest, name);
    checkTable(t, table);
    return {
        profile: manifest.profile,
        rows: t.rows,
        seed: new Uint8Array(SETUP_SEED_BYTES),
        snapshot: new Uint8Array(SETUP_SEED_BYTES),
    };
}
/**
 * The leaves of a group one column block of its record holds: `ring` × `cellBytes` / 32 bytes a leaf, 128 under
 * `ipir-sp-1`, half a group.
 */
export function leavesPerBlock(profile) {
    const leaves = (profile.ring * profile.cellBytes) / LEAF_BYTES;
    if (!Number.isInteger(leaves))
        throw new RangeError(`a column block of ${profile.ring * profile.cellBytes} bytes does not hold whole leaves`);
    return leaves;
}
/**
 * The column blocks holding leaves [first, end) of a group table's tree, per table, in order: for each group holding
 * some of them, only the half or halves they fall in (a leaf at position p is in its group record's first block when p
 * mod 256 < 128, the second otherwise). These are the blocks a server compiles again when those leaves arrive. A wallet
 * whose copy ended at `first` downloads their masks again, and every block served since its copy (`changesSince`): a
 * fresh wallet holds both blocks of every group unit served, in every table.
 */
export function blocksOfLeaves(manifest, name, [first, end]) {
    const size = treeSize(manifest, name);
    checkCount(first, 'a position');
    checkCount(end, 'a position');
    if (first > end || end > size)
        throw new RangeError(`${name}'s tree has ${size} leaves at height ${manifest.height}, no leaves [${first}, ${end})`);
    const t = tablesOf(manifest, name);
    const perBlock = leavesPerBlock(manifest.profile);
    const s = t.geometry.blocksPerRecord;
    const every = Array.from({ length: s }, (_, h) => h);
    /** The halves (blocks of the record) of group g that hold some of the leaves. */
    const halves = (g) => every.filter((h) => {
        const from = g * GROUP_LEAVES + h * perBlock;
        return from < end && from + perBlock > first;
    });
    const parts = [];
    if (end === first)
        return parts;
    const g0 = Math.floor(first / GROUP_LEAVES);
    const g1 = Math.ceil(end / GROUP_LEAVES);
    for (let k = 0; k < t.tables; k++) {
        // Table k's groups among [g0, g1) are its indexes [l0, l1); every group but the first and the last of the range
        // holds whole groups' leaves, so a unit with three of them or more has every half changed.
        const l0 = recordsInTable(g0, t.tables, k);
        const l1 = recordsInTable(g1, t.tables, k);
        if (l1 <= l0)
            continue;
        for (let u = Math.floor(l0 / t.recordsPerBlock); u <= Math.floor((l1 - 1) / t.recordsPerBlock); u++) {
            const a = Math.max(l0, u * t.recordsPerBlock);
            const b = Math.min(l1, (u + 1) * t.recordsPerBlock);
            const touched = b - a > 2 ? every : [...new Set([a, b - 1].flatMap((l) => halves(l * t.tables + k)))].sort((x, y) => x - y);
            for (const h of touched)
                parts.push(maskPart(manifest.height, name, k, u * s + h));
        }
    }
    return parts;
}
/** The groups of a group table. */
export function groupsOf(manifest, name) {
    const size = treeSize(manifest, name);
    const full = fullGroups(size);
    return {
        treeSize: size,
        groups: groupCount(size),
        fullGroups: full,
        openGroup: isOpenGroup(full, size) ? full : undefined,
    };
}
/** Where the path of tree position `position` comes from, in the group table `name`. */
export function pathOf(manifest, name, position) {
    const groups = groupsOf(manifest, name);
    checkCount(position, 'a position');
    if (position >= groups.treeSize)
        throw new RangeError(`${name}'s tree has ${groups.treeSize} leaves, no position ${position}`);
    const g = groupOf(position);
    const place = placeKey(manifest, name, g.group);
    return {
        position,
        group: g.group,
        offset: g.offset,
        leafBytes: [g.firstByte, g.lastByte + 1],
        place,
        leafBlock: place.firstBlock + Math.floor(g.offset / leavesPerBlock(manifest.profile)),
        open: g.group === groups.openGroup,
        fileEntries: groups.fullGroups,
        openGroup: groups.openGroup,
    };
}
/** The entries of `file/<name>`: `entries`, or the full groups for a group-roots file. */
export function fileEntries(manifest, name) {
    const { description, entry } = entryOf(manifest, name);
    if (description.tree !== undefined)
        return fullGroups(treeSize(manifest, name));
    return entry.entries;
}
function fixedSize(manifest, name) {
    const { description } = entryOf(manifest, name);
    if (description.fileBytes === undefined)
        throw new RangeError(`file/${name}'s entries have no fixed size`);
    return description.fileBytes;
}
/** The bytes of `file/<name>`, a file of fixed-size entries. */
export function fileLength(manifest, name) {
    return fileEntries(manifest, name) * fixedSize(manifest, name);
}
/** Entry i of `file/<name>`: bytes [i × `fileBytes`, (i + 1) × `fileBytes`). */
export function entryRange(manifest, name, i) {
    const size = fixedSize(manifest, name);
    checkCount(i, 'an entry');
    const n = fileEntries(manifest, name);
    if (i >= n)
        throw new RangeError(`file/${name} has ${n} entries at height ${manifest.height}, no entry ${i}`);
    return [i * size, (i + 1) * size];
}
/** Bytes of a nullifier. */
export const NULLIFIER_BYTES = 32;
/** Bytes of an entry of `file/nullifiers`: a nullifier's first 7. */
export const NULLIFIER_ENTRY_BYTES = 7;
/** Where a nullifier record's fields lie, as byte ranges of its 33 bytes. */
export const NULLIFIER_RECORD = Object.freeze({
    /** Bytes 7 to 31 of the nullifier: its first 7 are its entry of `file/nullifiers`. */
    nullifier: [0, 25],
    /** The height it was spent at, u32 little-endian. */
    height: [25, 29],
    /** The transaction's index in that block, u32 little-endian. */
    transactionIndex: [29, 33],
    bytes: 33,
    /** The bytes its cells hold under `ipir-sp-1`: 17 cells of 2 bytes, the 33 then a zero, the last cell's unused half. */
    cellsBytes: recordGeometry(IPIR_SP_1, 33).cellsPerRecord * IPIR_SP_1.cellBytes,
});
/** The nullifier's bytes a record keeps: 7 to 31. */
const NULLIFIER_KEPT = [NULLIFIER_ENTRY_BYTES, NULLIFIER_BYTES];
function checkNullifier(nullifier) {
    if (nullifier.length !== NULLIFIER_BYTES)
        throw new RangeError(`a nullifier is ${NULLIFIER_BYTES} bytes, got ${nullifier.length}`);
}
function checkU32(value, what) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff)
        throw new RangeError(`${what} is a 32-bit unsigned integer, got ${value}`);
}
/** The entry of `file/nullifiers` of a nullifier: its first 7 bytes, which a wallet compares with its coins'. */
export function nullifierEntry(nullifier) {
    checkNullifier(nullifier);
    return nullifier.slice(0, NULLIFIER_ENTRY_BYTES);
}
/** The 33-byte record of a nullifier spent at `height`, in transaction `transactionIndex` of that block. */
export function nullifierRecord(nullifier, height, transactionIndex) {
    checkNullifier(nullifier);
    checkU32(height, 'a height');
    checkU32(transactionIndex, 'a transaction index');
    const record = new Uint8Array(NULLIFIER_RECORD.bytes);
    record.set(nullifier.subarray(...NULLIFIER_KEPT), NULLIFIER_RECORD.nullifier[0]);
    const view = new DataView(record.buffer);
    view.setUint32(NULLIFIER_RECORD.height[0], height, true);
    view.setUint32(NULLIFIER_RECORD.transactionIndex[0], transactionIndex, true);
    return record;
}
/**
 * Where `nullifier` was spent, from `record`: the record a wallet read at the position of one of the entries its
 * nullifier matched, as its 33 bytes or as the 34 bytes its 17 cells decode to, whose last byte is zero. `undefined`
 * when the record's first 25 bytes are not bytes 7 to 31 of the nullifier: that entry is another nullifier's with the
 * same first 7 bytes, and the record says nothing of this one. A wallet reads the records at every position its
 * nullifier matched and settles the coin from all of them ({@link settleNullifier}). Throws for a record of another
 * length, or whose 34th byte is not zero, which the format never writes.
 */
export function readNullifierRecord(record, nullifier) {
    checkNullifier(nullifier);
    const { bytes: size, cellsBytes } = NULLIFIER_RECORD;
    if (record.length !== size && record.length !== cellsBytes) {
        throw new RangeError(`a nullifier record is ${size} bytes, or the ${cellsBytes} of its cells, got ${record.length}`);
    }
    if (record.subarray(size).some((b) => b !== 0))
        throw new RangeError(`the bytes of a nullifier record's last cell past its ${size} are zero`);
    const kept = nullifier.subarray(...NULLIFIER_KEPT);
    const [first, end] = NULLIFIER_RECORD.nullifier;
    if (!record.subarray(first, end).every((b, i) => b === kept[i]))
        return undefined;
    const view = new DataView(record.buffer, record.byteOffset, size);
    return {
        height: view.getUint32(NULLIFIER_RECORD.height[0], true),
        transactionIndex: view.getUint32(NULLIFIER_RECORD.transactionIndex[0], true),
    };
}
/**
 * Every entry of a range of `file/nullifiers` equal to `nullifier`'s first 7 bytes: their positions, in order.
 * `entries` is the range's bytes, whole entries, its first being entry `first` of the file. Two nullifiers can share
 * their first 7 bytes, so a wallet collects every match, never only the first: a match is taken as a spend of its coin,
 * and the records at all the positions settle it ({@link settleNullifier}).
 */
export function nullifierMatches(entries, nullifier, first = 0) {
    checkNullifier(nullifier);
    checkCount(first, 'an entry');
    if (entries.length % NULLIFIER_ENTRY_BYTES !== 0) {
        throw new RangeError(`a range of file/nullifiers is whole entries of ${NULLIFIER_ENTRY_BYTES} bytes, got ${entries.length} bytes`);
    }
    const matches = [];
    for (let at = 0, i = first; at < entries.length; at += NULLIFIER_ENTRY_BYTES, i++) {
        let equal = true;
        for (let b = 0; b < NULLIFIER_ENTRY_BYTES && equal; b++)
            equal = entries[at + b] === nullifier[b];
        if (equal)
            matches.push(i);
    }
    return matches;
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
export function settleNullifier(nullifier, records, unread) {
    checkNullifier(nullifier);
    const seen = new Set();
    let spent;
    for (const { position, record } of records) {
        checkCount(position, 'a position');
        if (seen.has(position))
            throw new RangeError(`the record at position ${position} is given twice`);
        seen.add(position);
        if (record.length === NULLIFIER_RECORD.cellsBytes && record.subarray(NULLIFIER_RECORD.bytes).some((b) => b !== 0)) {
            unread?.(position);
            continue;
        }
        const spend = readNullifierRecord(record, nullifier);
        if (spend === undefined)
            continue;
        if (spent !== undefined) {
            throw new RangeError(`the records at positions ${spent.position} and ${position} both complete the nullifier, which is spent once`);
        }
        spent = { position, ...spend };
    }
    return spent;
}
/** The chunks of the Dust spend file at the manifest's height. */
export function spendChunks(manifest) {
    const { entry } = entryOf(manifest, 'spends');
    const entries = entry.entries;
    const per = entry.chunkEntries;
    const chunks = Math.ceil(entries / per);
    return {
        entries,
        chunks,
        fullChunks: Math.floor(entries / per),
        openEntries: entries % per,
        indexBytes: chunks * SPEND_INDEX_ENTRY_BYTES,
    };
}
/** How a wallet reads the Dust spend file from entry `e`: chunk k from its start, skipping the entries before e. */
export function spendEntry(manifest, e) {
    const { entries } = spendChunks(manifest);
    checkCount(e, 'an entry');
    if (e >= entries)
        throw new RangeError(`the spend file has ${entries} entries at height ${manifest.height}, no entry ${e}`);
    const per = manifest.names.spends.chunkEntries;
    const chunk = Math.floor(e / per);
    return {
        entry: e,
        chunk,
        indexBytes: [chunk * SPEND_INDEX_ENTRY_BYTES, (chunk + 1) * SPEND_INDEX_ENTRY_BYTES],
        skip: e - chunk * per,
    };
}
/**
 * A step back of up to this many days is what the client document suggests a wallet draw at each first sync: a whole
 * number of days from 0 to it, uniformly, from a cryptographic source.
 */
export const SUGGESTED_STEP_BACK_DAYS = 30;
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
export function dateStart(t0, pairs, date, stepBackDays) {
    checkCount(t0, 'T0');
    checkCount(date, 'a date');
    checkCount(stepBackDays, 'a step back in days');
    if (pairs.length === 0)
        return { day: 0, positions: [0, 0] };
    const dated = Math.min(pairs.length - 1, Math.max(0, Math.floor((date - t0) / DAY_SECONDS)));
    const day = Math.max(0, dated - stepBackDays);
    let a = 0;
    let b = 0;
    for (let j = 0; j <= day; j++) {
        const [x, y] = pairs[j];
        checkCount(x, "a pair's value");
        checkCount(y, "a pair's value");
        a += x;
        b += y;
    }
    return { day, positions: [a, b] };
}
