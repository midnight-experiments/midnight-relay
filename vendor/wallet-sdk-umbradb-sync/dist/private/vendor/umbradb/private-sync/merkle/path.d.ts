/**
 * The wallet's half: a position's Merkle path, from what layout C′ serves, with no hash but the one given.
 *
 * A path is the leaf and 32 siblings, each with a direction bit: the sibling at level l is the root of the 2^l
 * positions next to the path's node there (the neighbouring leaf at level 0), and `goesLeft[l]` says the path's node is
 * the left child (bit l of the position is 0). Hashing the leaf up through the siblings gives the root.
 *
 * Where each part comes from:
 *
 * - The lower 8 siblings, from the position's group record (256 values, zero where a position is not filled), hashed with
 *   the tree's size, which says which positions are filled;
 * - The upper 24, from the groups' roots: the full groups' roots (the public file), the open group's root (`openRoot`)
 *   where the open group is, and 0 for an empty subtree;
 * - The root, which the wallet checks against the root the server published for that height.
 *
 * In the two commitment trees a sibling to the left of the path is a subtree of full groups, whose root never changes:
 * {@link UpperMemo} keeps those between calls, so a wallet that refreshes a path hashes again only what lies to its
 * right. A memo belongs to one such tree of one chain and era, named when it is made; a call names its tree
 * ({@link TreeId}) and is refused when the memo is another tree's. In the generation tree a full group's root changes
 * when one of its leaves is rewritten, so every upper sibling, left or right, can change: that tree takes no memo, and
 * its paths are computed from the roots given. A memo keeps only the nodes of a path (or root) that led to the expected
 * root; a call with no expected root reads it and adds nothing.
 */
import { type TreeHash } from './hash.js';
/** What the server publishes for a height, besides a group's record. */
export interface GroupRoots {
    /** The tree's size: its first free position. */
    readonly size: number;
    /** The full groups' roots, 32 bytes each: at least ⌊size / 256⌋ of them (more are not read). */
    readonly closedRoots: Uint8Array;
    /** The root of the group still filling, group ⌊size / 256⌋ (zero when the size is a multiple of 256). */
    readonly openRoot: Uint8Array;
}
/** A position's path. */
export interface MerklePath {
    readonly position: number;
    /** The position's leaf (the leaf of its stored value). */
    readonly leaf: Uint8Array;
    /** The 32 siblings, from the leaf's level up. */
    readonly siblings: readonly Uint8Array[];
    /** `goesLeft[l]`: the path's node at level l is a left child (bit l of the position is 0). */
    readonly goesLeft: readonly boolean[];
    /** The root the path leads to. */
    readonly root: Uint8Array;
}
/** The tree a call is for, as a wallet tells its trees apart. */
export interface TreeId {
    /** A name for the tree, its chain and its era (for example `preprod/era-3348434/dust-commitments`), compared as given. */
    readonly name: string;
    /** The tree's leaves are rewritten in place (the generation tree), so its full groups' roots change: it takes no memo. */
    readonly inPlace?: boolean;
}
/** What a call of the wallet's half takes besides the roots. */
export interface PathOptions {
    /** The root the path, the siblings or the groups' roots must lead to: the root published for the height. */
    readonly expectedRoot?: Uint8Array;
    /** Nodes kept from earlier calls for this tree; needs {@link PathOptions.tree}. */
    readonly memo?: UpperMemo;
    /** The tree this call is for: needed with a memo, which must be this tree's. */
    readonly tree?: TreeId;
}
/**
 * Roots of subtrees of full groups of one append-only tree (the Zswap or the Dust commitment tree) of one chain and
 * era, by level and index, kept between calls: they never change there. Made for its tree, and refused by a call for
 * any other; it cannot be made for a tree whose leaves change in place. It keeps only nodes of a path that led to the
 * expected root.
 */
export declare class UpperMemo {
    /** The name of the tree it belongs to. */
    readonly tree: string;
    constructor(tree: TreeId);
    /** How many nodes it keeps. */
    get size(): number;
    /** The subtrees it keeps, as `level:index` (level 1 is two groups). */
    keys(): IterableIterator<string>;
}
/** The direction bits of `position`: true where the path's node is a left child. */
export declare function directions(position: number): boolean[];
/** The root `leaf` at `position` leads to through `siblings` (32 of them, leaf level first). */
export declare function rootFromPath(hash: TreeHash, leaf: Uint8Array, position: number, siblings: readonly Uint8Array[]): Uint8Array;
/**
 * The levels of a group from its record, `filled` of its positions filled: level 0 its 256 leaves (zero where not
 * filled), level 8 its root. `filled` leaves and at most 255 node hashes; {@link siblingsInGroup} reads any slot's lower
 * siblings from them. Every node is a new array.
 */
export declare function groupLevels(hash: TreeHash, record: Uint8Array, filled: number): Uint8Array[][];
/** The root of a group from its record, `filled` of its positions filled (an empty group's root is zero). */
export declare function groupRootOf(hash: TreeHash, record: Uint8Array, filled: number): Uint8Array;
/** The lower 8 siblings of slot `slot`, from its group's levels ({@link groupLevels}). */
export declare function siblingsInGroup(levels: readonly (readonly Uint8Array[])[], slot: number): Uint8Array[];
/** The lower 8 siblings of slot `slot` of a group from its record, `filled` of its positions filled, and its root. */
export declare function lowerSiblings(hash: TreeHash, record: Uint8Array, slot: number, filled: number): {
    siblings: Uint8Array[];
    root: Uint8Array;
};
/**
 * The upper 24 siblings of group `group` (levels 8 to 31 of its positions' paths), from the groups' roots. With
 * `expectedRoot`, the group's root hashed up through them must lead to it. Copies.
 */
export declare function upperSiblings(hash: TreeHash, roots: GroupRoots, group: number, options?: PathOptions): Uint8Array[];
/**
 * The tree's root from the groups' roots alone (zero for an empty tree), checked against `expectedRoot` if given. A
 * copy.
 */
export declare function rootFromGroups(hash: TreeHash, roots: GroupRoots, options?: PathOptions): Uint8Array;
/**
 * The path of `position`, from its group's record and the groups' roots. Refuses a record that does not hash to its
 * group's published root, and, when `expectedRoot` is given, a path that does not lead to it.
 */
export declare function merklePath(hash: TreeHash, roots: GroupRoots, position: number, record: Uint8Array, options?: PathOptions): MerklePath;
