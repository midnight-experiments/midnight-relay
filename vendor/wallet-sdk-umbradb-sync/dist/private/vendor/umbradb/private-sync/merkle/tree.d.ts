/**
 * The server's half: a ledger tree kept as groups of 256 positions, as the paths are served (layout C′). It takes the
 * values a block appends, and, for the generation tree, values rewritten in place, and gives at any moment:
 *
 * - Each group's record: its 256 stored values, 8,192 bytes, zero where a position is not filled yet (what the PIR table
 *   of groups holds);
 * - The roots of the full groups (the public file, 32 bytes a group) and the root of the group still filling (the
 *   manifest's `openRoot`; zero when the size is a multiple of 256, as an empty group's root is);
 * - The tree's size (its first free position) and its root.
 *
 * **What a block costs.** Changes are hashed when a root is next read, or at {@link GroupedTree.commit}: only the nodes
 * above a changed position, each once, inside its group (at most 255 for a group recomputed whole, 8 for one leaf) and
 * above the groups (at most 24 a changed group; changed groups share the nodes above them).
 *
 * **Groups kept.** Every group keeps its record (8 KB), unless the tree is made with `dropFullRecords`. A group's inner
 * nodes (511 of them, 16 KB) are kept for the open group and, in a tree whose leaves change in place (`inPlace`, the
 * generation tree), for every group changed since the tree was made; a full group of an append-only tree keeps only its
 * root and its record.
 *
 * **Dropping the full groups' records.** An append-only tree made with `dropFullRecords` drops a group's record once
 * the group is full and hashed: it then holds the full groups' roots (32 bytes a group) and the open group's record
 * only, whatever its size. For a server whose records are kept elsewhere (a table's source reads them from the stored
 * rows): without it a tree that grows while the process runs keeps 8 KB for every group it fills. A full group's
 * record, its values and a state with records are refused by such a tree, and so are records given to its restore or
 * loaded later.
 *
 * **Restoring without rehashing.** {@link GroupedTree.restore} takes the full groups' roots and the open group's values
 * ({@link GroupedTree.state} gives them). It hashes only the open group: at most 255 hashes plus the nodes above the
 * groups (one a group). The full groups' records are optional: without them a full group's record cannot be read and,
 * in an `inPlace` tree, its leaves cannot be changed, until {@link GroupedTree.loadRecord} gives it (checked against the
 * group's root). A full group of an `inPlace` tree restored with its record hashes it whole the first time one of its
 * leaves changes.
 *
 * **Records given to a restore** are taken as they are by default: nothing is rehashed, so a record that does not match
 * its group's root (a damaged file, records and roots written at different heights) is served as given, and found only
 * by the wallets that refuse it. `checkRecords` hashes each one (255 hashes a full group) and refuses the restore on
 * the first that does not hash to its root; an `inPlace` tree keeps the nodes the check made.
 */
import { type TreeHash } from './hash.js';
/** How a tree is kept. */
export interface GroupedTreeOptions {
    /** Leaves are rewritten in place (the generation tree): every changed group keeps its inner nodes. */
    readonly inPlace?: boolean;
    /**
     * A full group's record is dropped once the group is hashed, so the tree holds the full groups' roots and the open
     * group's record only. For an append-only tree; refused with `inPlace`.
     */
    readonly dropFullRecords?: boolean;
}
/** How a tree is restored. */
export interface RestoreOptions extends GroupedTreeOptions {
    /**
     * Hash each full group's record given in `closedRecords` and refuse the restore when one does not hash to its group's
     * root. Off by default: the records are trusted to match the roots.
     */
    readonly checkRecords?: boolean;
}
/** What a tree is restored from ({@link GroupedTree.state} gives it). */
export interface GroupedTreeState {
    /** The tree's size: its first free position. */
    readonly size: number;
    /** The roots of the full groups, 32 bytes each: ⌊size / 256⌋ of them. */
    readonly closedRoots: Uint8Array;
    /** The values of the open group, 32 bytes each: size mod 256 of them. */
    readonly openValues: Uint8Array;
    /** The records of the full groups, 8,192 bytes each, ⌊size / 256⌋ of them; optional. */
    readonly closedRecords?: Uint8Array;
}
/** What changed since the last {@link GroupedTree.commit}. */
export interface CommitResult {
    /** The groups whose record or root changed, in order. */
    readonly groups: readonly number[];
    /** The hashes made since the last commit. */
    readonly hashes: number;
}
export declare class GroupedTree {
    #private;
    constructor(hash: TreeHash, options?: GroupedTreeOptions);
    /**
     * A tree with the size, full groups' roots and open group's values of `state`, hashing only the open group (and, with
     * `checkRecords`, each full group's record given).
     */
    static restore(hash: TreeHash, state: GroupedTreeState, options?: RestoreOptions): GroupedTree;
    /** The tree's size: its first free position. */
    get size(): number;
    /** Groups holding at least one position: ⌈size / 256⌉. */
    get groups(): number;
    /** Full groups: ⌊size / 256⌋. */
    get fullGroups(): number;
    /** Whether leaves can be rewritten in place. */
    get inPlace(): boolean;
    /** Appends `value` at the first free position and returns that position. */
    append(value: Uint8Array): number;
    /** Rewrites the value at `position` (filled already) in a tree made `inPlace`. */
    set(position: number, value: Uint8Array): void;
    /**
     * Gives a full group restored without its record that record, after checking it hashes to the group's root (255
     * hashes): a server restored from roots alone loads a group's record when it is first needed, as an `inPlace` tree's
     * group is before one of its leaves changes.
     */
    loadRecord(group: number, record: Uint8Array): void;
    /** The value stored at `position`. */
    value(position: number): Uint8Array;
    /**
     * Whether group `group`'s record is held (a full group restored without it is not, until `loadRecord`; nor is a full
     * group of a tree made with `dropFullRecords`, once hashed).
     */
    hasRecord(group: number): boolean;
    /** Group `group`'s record: 8,192 bytes, its 256 values, zero where a position is not filled. A copy. */
    record(group: number): Uint8Array;
    /** Group `group`'s root (the open group's is {@link openRoot}). */
    groupRoot(group: number): Uint8Array;
    /** The full groups' roots from `from` to `to` (exclusive; the last full group by default), 32 bytes each. */
    closedRoots(from?: number, to?: number): Uint8Array;
    /** The root of the group still filling, group ⌊size / 256⌋: zero when it holds nothing. */
    openRoot(): Uint8Array;
    /** The tree's root: zero for a tree with nothing in it. */
    root(): Uint8Array;
    /** Hashes what changed and reports the groups changed since the last commit. */
    commit(): CommitResult;
    /** What restores the tree: its size, full groups' roots and open group's values (and records when `withRecords`). */
    state(withRecords?: boolean): GroupedTreeState;
}
