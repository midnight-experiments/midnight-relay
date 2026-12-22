/**
 * What changed since a wallet's copy: from the manifest it read last and the one it reads now, what it downloads again.
 * It depends on the two manifests alone, never on which records are the wallet's.
 *
 * - **Files.** From the count it holds to `entries` (a group-roots file: to the full groups). The Dust spend file from
 *   the start of the chunk holding its next entry. The date map, whose entries vary in size, whole when its `etag`
 *   changed. `generation-paths`, whose roots change in place, also gives back the roots of each changed unit: entries u
 *   × P × N to (u + 1) × P × N − 1, every table's records of unit u, cut at the full groups.
 * - **Masks of a table whose records are appended** (`commitments`, both `paths`): per table, the blocks holding the
 *   records that changed. For `commitments` those are the new records. For a group table, the halves of the groups
 *   holding the new leaves (`blocksOfLeaves`): a group's record is two blocks, leaves 0 to 127 in the first and 128 to
 *   255 in the second, so a group that was already in the copy is read again only in the half or halves that gained
 *   leaves. A block that was full and stayed so is not read again.
 * - **Masks of a table that carries `changed`** (`first-coins`, `generation-paths`): the blocks whose `changed` is above
 *   the copy's height. `changed` is the last height any cell of the block changed, appended records included, so a
 *   block that only gained records is read again by it.
 * - **Every block new to the wallet**, in every table it keeps masks of: the blocks served now past those it held, from
 *   the copy's `cols` / `ring` to `cols` / `ring` − 1 in every table (all of them when the copy's name held no record),
 *   though a record may have written none of them (a table behind table 0 serves its new blocks as zeros). A block it
 *   held already, written since, is among the blocks above; one written by nothing since keeps its masks. The wallet
 *   ends with the masks a fresh wallet downloads: every block served, in every table.
 * - **No masks of `nullifiers`**, whatever changed in it: a match on the nullifier file's 7 bytes is a spend, so the
 *   table is not read at a sync, and a wallet keeps none of its masks between reads. A wallet that shows where a coin
 *   was spent downloads them at the height it reads (`nullifierReadMasks`) and drops them after the read, so it never
 *   decodes a record with masks of a block written since.
 * - **Everything of a name again** when its `rows`, `tables` or the profile changed (a rebuild or a split moves every
 *   record), or when it serves fewer blocks than the copy did (a server never narrows a layout it serves, so the copy
 *   is of another layout), and **everything of the module** when `genesis` changed, or, for Dust, `eraFirstHeight` (a
 *   new chain or ledger era: the wallet drops its files). A name the copy did not have is read whole; a name gone is
 *   dropped.
 */
import { blocksOfLeaves, blocksToDownload, fileEntries, maskRoute, masksOf, spendEntry, tablesOf, treeSize, } from './derive.js';
import { manifestNames, servesTable, tableOfName } from './manifest.js';
import { fullGroups, recordsInTable } from './placement.js';
/** Ranges sorted and joined where they touch or overlap; empty ones left out. */
function merged(ranges) {
    const out = [];
    for (const [a, b] of [...ranges].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
        const last = out.at(-1);
        if (last !== undefined && a <= last[1])
            last[1] = Math.max(last[1], b);
        else
            out.push([a, b]);
    }
    return out;
}
function entriesRead(description, ranges, ifMatch) {
    const entries = merged(ranges);
    if (entries.length === 0)
        return undefined;
    const size = description.fileBytes;
    return { kind: 'entries', entries, bytes: entries.map(([a, b]) => [a * size, b * size]), ifMatch };
}
function grown(name, what, before, after) {
    if (after < before)
        throw new RangeError(`${name}: ${what} went from ${before} to ${after} with neither a new genesis nor a new era`);
    return after > before;
}
/** The read of a name's file from entry `from` (0 for a name read whole), or `undefined` when there is nothing new. */
function fileFrom(now, description, from, extra = []) {
    const entry = now.names[description.name];
    if (description.chunkEntries !== undefined) {
        if (entry.entries <= from)
            return undefined;
        const { chunk, indexBytes, skip } = spendEntry(now, from);
        return { kind: 'chunks', from, chunk, indexBytes, skip, ifMatch: entry.etag };
    }
    if (description.fileBytes === undefined)
        return { kind: 'whole', ifMatch: entry.etag };
    return entriesRead(description, [[from, fileEntries(now, description.name)], ...extra], entry.etag);
}
/**
 * Whether a wallet keeps the masks of a name's table at a sync: a name with a table read at a sync, or needed only to
 * spend (the shielded `paths`), whose table `manifest` serves.
 */
function syncedMasks(manifest, description) {
    return (tableOfName(description) !== undefined &&
        description.readAt !== 'history' &&
        servesTable(manifest, description.name));
}
/** Everything of a name: its file from the start and every mask it keeps at a sync. */
function everything(now, description) {
    const file = fileFrom(now, description, 0);
    const masks = syncedMasks(now, description) ? masksOf(now, description.name) : [];
    return { name: description.name, why: 'new', ...(file === undefined ? {} : { file }), masks };
}
/** Per table, the blocks holding the records of keys [first, end). */
function blocksOfKeys(now, name, [first, end]) {
    const t = tablesOf(now, name);
    const s = t.geometry.blocksPerRecord;
    const parts = [];
    for (let k = 0; k < t.tables; k++) {
        const l0 = recordsInTable(first, t.tables, k);
        const l1 = recordsInTable(end, t.tables, k);
        if (l1 <= l0)
            continue;
        for (let u = Math.floor(l0 / t.recordsPerBlock); u <= Math.floor((l1 - 1) / t.recordsPerBlock); u++) {
            for (let b = u * s; b < u * s + s; b++)
                parts.push({ name, table: k, block: b, route: maskRoute(now.height, name, k, b) });
        }
    }
    return parts;
}
/**
 * Per table, the blocks a wallet downloads now and held no mask of in the copy: blocks `blocksToDownload` of the copy
 * to `blocksToDownload` now − 1, the same in every table. A fresh wallet downloads every block served, both halves of a
 * group unit and a table's blocks that no record reached included.
 */
function blocksNewToWallet(copy, now, name) {
    const b0 = blocksToDownload(copy, name);
    const b1 = blocksToDownload(now, name);
    const parts = [];
    for (let k = 0; k < tablesOf(now, name).tables; k++) {
        for (let b = b0; b < b1; b++)
            parts.push({ name, table: k, block: b, route: maskRoute(now.height, name, k, b) });
    }
    return parts;
}
/** The parts of both lists, each once, by table and then block. */
function joined(a, b) {
    const byKey = new Map();
    for (const part of [...a, ...b])
        byKey.set(`${part.table}/${part.block}`, part);
    return [...byKey.values()].sort((x, y) => x.table - y.table || x.block - y.block);
}
/** The blocks a wallet downloads whose `changed` is above the copy's height. */
function changedBlocks(copy, now, name) {
    const changed = now.names[name].changed;
    return masksOf(now, name).filter((p) => changed[p.table][p.block] > copy.height);
}
/**
 * For a group table carrying `changed`, the file entries of every changed unit, across all tables, cut at the full
 * groups.
 */
function changedRoots(copy, now, name) {
    const t = tablesOf(now, name);
    const units = new Set(changedBlocks(copy, now, name).map((p) => Math.floor(p.block / t.geometry.blocksPerRecord)));
    const full = fullGroups(treeSize(now, name));
    const span = t.recordsPerBlock * t.tables;
    return [...units].map((u) => [u * span, Math.min((u + 1) * span, full)]);
}
function since(copy, now, description) {
    const { name } = description;
    const old = copy.names[name];
    const entry = now.names[name];
    const hasChanged = description.fields.includes('changed');
    let file;
    if (description.tree !== undefined) {
        const before = fullGroups(treeSize(copy, name));
        grown(name, "the tree's size", treeSize(copy, name), treeSize(now, name));
        file = fileFrom(now, description, before, hasChanged ? changedRoots(copy, now, name) : []);
    }
    else if (description.fileBytes === undefined && description.chunkEntries === undefined) {
        file = entry.etag === old.etag ? undefined : { kind: 'whole', ifMatch: entry.etag };
    }
    else {
        const before = fileEntries(copy, name);
        grown(name, 'entries', before, fileEntries(now, name));
        file = fileFrom(now, description, before);
    }
    let why = 'updated';
    let masks = [];
    if (syncedMasks(now, description) && !syncedMasks(copy, description)) {
        // The copy's table was not served: the wallet keeps no mask of it.
        why = 'rebuilt';
        masks = masksOf(now, name);
    }
    else if (syncedMasks(now, description)) {
        const t0 = tablesOf(copy, name);
        const t1 = tablesOf(now, name);
        if (t0.rows !== t1.rows ||
            t0.tables !== t1.tables ||
            copy.profile.name !== now.profile.name ||
            blocksToDownload(now, name) < blocksToDownload(copy, name)) {
            why = 'rebuilt';
            masks = masksOf(now, name);
        }
        else {
            let changed = [];
            if (hasChanged)
                changed = changedBlocks(copy, now, name);
            else if (description.tree !== undefined)
                changed = blocksOfLeaves(now, name, [treeSize(copy, name), treeSize(now, name)]);
            else if (entry.entries > old.entries)
                changed = blocksOfKeys(now, name, [old.entries, entry.entries]);
            masks = joined(changed, blocksNewToWallet(copy, now, name));
        }
    }
    if (file === undefined && masks.length === 0)
        return undefined;
    return { name, why, ...(file === undefined ? {} : { file }), masks };
}
/**
 * What a wallet whose copy is the manifest `copy` reads again now that the module serves `now`. Throws when the two are
 * of different modules, when `now` is older on the same chain, or when a count went down without a new genesis or era.
 */
export function changesSince(copy, now) {
    if (copy.module !== now.module)
        throw new RangeError(`a ${copy.module} copy and a ${now.module} manifest`);
    // A new chain starts its heights again; on one chain the manifest read now is never older than the copy.
    if (copy.genesis === now.genesis && now.height < copy.height)
        throw new RangeError(`the manifest at ${now.height} is older than the copy at ${copy.height}`);
    const restart = copy.genesis !== now.genesis
        ? 'genesis'
        : now.module === 'mod-dust' && copy.eraFirstHeight !== now.eraFirstHeight
            ? 'era'
            : undefined;
    const dropped = Object.keys(copy.names).filter((name) => restart !== undefined || now.names[name] === undefined);
    const names = [];
    for (const description of manifestNames(now.module)) {
        if (now.names[description.name] === undefined)
            continue;
        const kept = restart === undefined && copy.names[description.name] !== undefined;
        const change = kept ? since(copy, now, description) : everything(now, description);
        if (change !== undefined)
            names.push(change);
    }
    return { ...(restart === undefined ? {} : { restart }), dropped, names };
}
