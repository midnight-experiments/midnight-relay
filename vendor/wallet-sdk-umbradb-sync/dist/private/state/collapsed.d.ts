/**
 * A ledger Merkle tree rebuilt at its exact size from a pass's tree material.
 *
 * The ledger's local states take two kinds of step: an item of the wallet inserted at the next free position, and a
 * "collapsed update", which stands for a run of positions by the hashes of the subtrees that cover it. A tree of `size`
 * positions holding the wallet's items at positions p1 < p2 < … is built by walking the positions from 0:
 *
 * - Before each item, the run up to it is covered by maximal aligned blocks (a block of 2^l positions starts at a
 *   multiple of 2^l): one update for the run, holding each block's hash in position order;
 * - The item is inserted;
 * - After the last item, the run up to `size` is covered the same way, so the state's first free position is `size`.
 *
 * A block's hash comes from the material alone: a block of 256 positions or more is whole groups, all full, so it is
 * the full groups' roots (the public file `paths`) hashed up; a smaller block lies inside one group, the group of an
 * item or the group still filling, whose record the pass read privately. ({@link cover} throws {@link MissingGroupError}
 * naming the group when a record it needs is not in the material.)
 *
 * An update is `"midnight:merkle-tree-collapsed-update[v1]:" compact(start) compact(end) compact(count) compact(hash)…`
 * with `end` inclusive and every integer in SCALE compact form (ported from the web wallet's `src/send/updates.ts`,
 * `serializeCollapsedUpdate`, and `src/keys.ts`, `scaleCompact`). The Zswap tree's `MerkleTreeCollapsedUpdate` and the
 * Dust trees' `DustStateMerkleTreeCollapsedUpdate` deserialize the same bytes.
 */
import { type TreeHash } from '../lib/umbradb.js';
import type { TreeMaterial } from '../types.js';
/** A whole number in SCALE compact form. */
export declare function scaleCompact(value: bigint): Uint8Array;
export interface CollapsedUpdate {
    readonly start: bigint;
    /** Inclusive. */
    readonly end: bigint;
    readonly hashes: readonly bigint[];
}
export declare function serializeCollapsedUpdate(update: CollapsedUpdate): Uint8Array;
/** The material holds no record of a group whose leaves a block of the cover needs. */
export declare class MissingGroupError extends Error {
    readonly name = "MissingGroupError";
    readonly group: number;
    readonly start: number;
    readonly level: number;
    constructor(group: number, start: number, level: number);
}
/**
 * `hash` with its node results kept by their two children, for the process: the builders hash the same full groups and
 * upper nodes at every build (a tree grows at its end; a node over unchanged children never changes), and Poseidon in
 * the kernel takes about a quarter of a millisecond. Everything hashed is a node of a public tree. At most
 * {@link MEMO_NODES} results are kept; the oldest go first.
 */
export declare function memoized(hash: TreeHash): TreeHash;
export declare const MEMO_NODES = 100000;
/** The hashes of aligned blocks of a tree, from its material. */
export declare class BlockHashes {
    #private;
    constructor(hash: TreeHash, material: TreeMaterial);
    /** The hash of the block of 2^level positions starting at `start`: every position of it is below the tree's size. */
    of(start: number, level: number): Uint8Array;
}
/**
 * The update that covers the positions `from` (inclusive) to `to` (exclusive): one collapsed update whose hashes are
 * those of the maximal aligned blocks of the run, in position order (the order the ledger's own
 * `MerkleTreeCollapsedUpdate` lists them in). None for an empty run. `to` is at most the tree's size.
 *
 * One update a run, not one a block: the ledger rehashes the tree's path once for each update it applies (about 5 ms),
 * so the count of updates sets the build's time.
 */
export declare function cover(blocks: BlockHashes, from: number, to: number): Uint8Array[];
/**
 * Builds a tree of `material.size` positions: `apply` is given each collapsed update's bytes, `insert` each item, in
 * position order. Returns the number of updates applied.
 */
export declare function buildExact<Item extends {
    readonly position: number;
}>(hash: TreeHash, material: TreeMaterial, items: readonly Item[], apply: (update: Uint8Array) => void, insert: (item: Item) => void): number;
/** A root given as 32 little-endian bytes in hex, as the field element the ledger's states give (0 ≙ an empty tree). */
export declare const rootOf: (hex: string) => bigint;
