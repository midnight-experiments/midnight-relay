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
import { type MaskPart, type Range } from './derive.js';
import { type Manifest } from './manifest.js';
/** What a wallet reads of `file/<name>`; it reads with `If-Match` the name's `etag`. */
export type FileRead = 
/** Entries [first, end) of a file of fixed-size entries, and the same as bytes. */
{
    readonly kind: 'entries';
    readonly entries: readonly Range[];
    readonly bytes: readonly Range[];
    readonly ifMatch: string;
}
/**
 * The Dust spend file from entry `from`: index entry `chunk` (bytes `indexBytes` of `spends-chunks`) gives where that
 * chunk starts in `spends`; the wallet reads from there to the end and skips `skip` entries of the chunk.
 */
 | {
    readonly kind: 'chunks';
    readonly from: number;
    readonly chunk: number;
    readonly indexBytes: Range;
    readonly skip: number;
    readonly ifMatch: string;
}
/** The whole file. */
 | {
    readonly kind: 'whole';
    readonly ifMatch: string;
};
/** What a wallet reads again of one name. */
export interface NameChanges {
    readonly name: string;
    /**
     * `new`: the copy did not have it, or the module restarted; `rebuilt`: its rows, tables or profile changed;
     * `updated`: anything else.
     */
    readonly why: 'new' | 'rebuilt' | 'updated';
    /** What to read of its file; absent when nothing. */
    readonly file?: FileRead;
    /** The masks to download at the new height. */
    readonly masks: readonly MaskPart[];
}
/** What changed since a wallet's copy. */
export interface Changes {
    /** Why every name is read again from the start: a new genesis, or a new ledger era (Dust). */
    readonly restart?: 'genesis' | 'era';
    /** The copy's names the wallet drops: those gone from the manifest, or all of them at a restart. */
    readonly dropped: readonly string[];
    /** The names with something to read, and every new name, in the module's order. */
    readonly names: readonly NameChanges[];
}
/**
 * What a wallet whose copy is the manifest `copy` reads again now that the module serves `now`. Throws when the two are
 * of different modules, when `now` is older on the same chain, or when a count went down without a new genesis or era.
 */
export declare function changesSince(copy: Manifest, now: Manifest): Changes;
