/**
 * The shape of a ledger Merkle tree and the hash it is built with. The library takes the hash from its caller (a
 * {@link TreeHash}) and imports nothing to compute it, so the same code runs on the server, in a wallet and in tests
 * with a cheap stand-in.
 *
 * What the ledger does (`transient-crypto/src/merkle_tree.rs`), for the Zswap commitment tree, the Dust commitment tree
 * and the Dust generation tree alike:
 *
 * - The tree has height 32, and leaves fill its positions in order from 0;
 * - A position holds a 32-byte value (a `HashOutput`); its leaf is that value's bytes 0 to 30 read as a field element
 *   (`degrade_to_transient`): {@link TreeHash.leaf};
 * - An inner node is Poseidon of its two children (`transient_hash(&[left, right])`): {@link TreeHash.node};
 * - A subtree that holds no filled position is 0 at every height and is never hashed; a node with one such child is
 *   hashed with 0 in its place; so a blank tree's root is 0.
 *
 * Every node, leaf and root is a field element as 32 bytes, little-endian.
 */
/** Bytes of a node, a leaf, a root and a stored value. */
export declare const NODE_BYTES = 32;
/** The height of every ledger tree: 2^32 positions. */
export declare const TREE_DEPTH = 32;
/** The levels inside a group: a group holds 2^8 positions. */
export declare const GROUP_DEPTH = 8;
/** Positions in a group. */
export declare const GROUP_SIZE: number;
/** The levels above a group's root, up to the tree's root. */
export declare const UPPER_DEPTH: number;
/** Bytes of a group record: the 256 stored values of a group, zero where a position is not filled yet. */
export declare const GROUP_RECORD_BYTES: number;
/** The positions a tree can hold. */
export declare const TREE_CAPACITY: number;
/** The hash a tree is built with. Both functions take and give 32-byte little-endian field elements. */
export interface TreeHash {
    /** The leaf of a stored 32-byte value: in every ledger tree, its bytes 0 to 30 as a field element. */
    leaf(value: Uint8Array): Uint8Array;
    /** Poseidon of two field elements, `transient_hash(&[left, right])`. */
    node(left: Uint8Array, right: Uint8Array): Uint8Array;
}
/** A new zero node: the value of an empty subtree at every height. */
export declare function zeroNode(): Uint8Array;
/** The ledger's leaf rule without the ledger: a copy of `value` with its byte 31 cleared. */
export declare function degrade(value: Uint8Array): Uint8Array;
/** Whether two byte strings are equal. */
export declare function equalBytes(a: Uint8Array, b: Uint8Array): boolean;
/** Checks `position` is a whole number in [0, `limit`). */
export declare function checkIndex(what: string, index: number, limit: number): void;
/** Checks `bytes` is one node: 32 bytes. */
export declare function checkNode(what: string, bytes: Uint8Array): void;
