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

import { bigIntToLe, concatBytes, fromHex, leToBigInt } from '../lib/bytes.js';
import { GROUP_DEPTH, GROUP_SIZE, groupLevels, NODE_BYTES, type TreeHash } from '../lib/umbradb.js';
import type { TreeMaterial } from '../types.js';

const PREFIX = new TextEncoder().encode('midnight:merkle-tree-collapsed-update[v1]:');

/** A whole number in SCALE compact form. */
export function scaleCompact(value: bigint): Uint8Array {
  if (value < 0n) throw new RangeError('a SCALE compact integer is not negative');
  if (value < 1n << 6n) return Uint8Array.of(Number(value) << 2);
  if (value < 1n << 14n) return bigIntToLe((value << 2n) | 1n, 2);
  if (value < 1n << 30n) return bigIntToLe((value << 2n) | 2n, 4);
  let length = 0;
  for (let v = value; v > 0n; v >>= 8n) length++;
  const out = new Uint8Array(1 + length);
  out[0] = ((length - 4) << 2) | 3;
  out.set(bigIntToLe(value, length), 1);
  return out;
}

export interface CollapsedUpdate {
  readonly start: bigint;
  /** Inclusive. */
  readonly end: bigint;
  readonly hashes: readonly bigint[];
}

export function serializeCollapsedUpdate(update: CollapsedUpdate): Uint8Array {
  return concatBytes([
    PREFIX,
    scaleCompact(update.start),
    scaleCompact(update.end),
    scaleCompact(BigInt(update.hashes.length)),
    ...update.hashes.map(scaleCompact),
  ]);
}

/** The material holds no record of a group whose leaves a block of the cover needs. */
export class MissingGroupError extends Error {
  override readonly name = 'MissingGroupError';
  readonly group: number;
  readonly start: number;
  readonly level: number;
  constructor(group: number, start: number, level: number) {
    super(
      `the tree material holds no record of group ${group}, needed for the block of ${2 ** level} positions at ${start}`,
    );
    this.group = group;
    this.start = start;
    this.level = level;
  }
}

/**
 * `hash` with its node results kept by their two children, for the process: the builders hash the same full groups and
 * upper nodes at every build (a tree grows at its end; a node over unchanged children never changes), and Poseidon in
 * the kernel takes about a quarter of a millisecond. Everything hashed is a node of a public tree. At most
 * {@link MEMO_NODES} results are kept; the oldest go first.
 */
export function memoized(hash: TreeHash): TreeHash {
  const kept = new Map<string, Uint8Array>();
  return {
    leaf: (value) => hash.leaf(value),
    node: (left, right) => {
      const key = Buffer.from(left).toString('latin1') + Buffer.from(right).toString('latin1');
      let node = kept.get(key);
      if (node === undefined) {
        node = hash.node(left, right);
        if (kept.size >= MEMO_NODES) kept.delete(kept.keys().next().value!);
        kept.set(key, node);
      }
      return node;
    },
  };
}
export const MEMO_NODES = 100_000;

/** The hashes of aligned blocks of a tree, from its material. */
export class BlockHashes {
  readonly #hash: TreeHash;
  readonly #material: TreeMaterial;
  /** The levels of each group used, from its record: level 0 its leaves, level 8 its root. */
  readonly #groups = new Map<number, Uint8Array[][]>();
  /** Nodes above the groups' roots, by `level/index`. */
  readonly #upper = new Map<string, Uint8Array>();
  readonly #fullGroups: number;

  constructor(hash: TreeHash, material: TreeMaterial) {
    this.#hash = hash;
    this.#material = material;
    this.#fullGroups = Math.floor(material.size / GROUP_SIZE);
    if (material.closedRoots.length < this.#fullGroups * NODE_BYTES) {
      throw new RangeError(
        `the tree material holds ${material.closedRoots.length / NODE_BYTES} group roots, the tree has ${this.#fullGroups} full groups`,
      );
    }
  }

  /** The hash of the block of 2^level positions starting at `start`: every position of it is below the tree's size. */
  of(start: number, level: number): Uint8Array {
    if (start % 2 ** level !== 0 || start + 2 ** level > this.#material.size)
      throw new RangeError(`no whole block of ${2 ** level} positions at ${start} in a tree of ${this.#material.size}`);
    if (level < GROUP_DEPTH) {
      const group = Math.floor(start / GROUP_SIZE);
      let levels = this.#groups.get(group);
      if (levels === undefined) {
        const record = this.#material.groups.get(group);
        if (record === undefined) throw new MissingGroupError(group, start, level);
        levels = groupLevels(this.#hash, record, Math.min(GROUP_SIZE, this.#material.size - group * GROUP_SIZE));
        this.#groups.set(group, levels);
      }
      return levels[level]![(start % GROUP_SIZE) / 2 ** level]!;
    }
    return this.#upperNode(level - GROUP_DEPTH, start / 2 ** level);
  }

  /** The node `level` levels above the groups' roots at `index`, every group under it full. */
  #upperNode(level: number, index: number): Uint8Array {
    if (level === 0) return this.#material.closedRoots.subarray(index * NODE_BYTES, (index + 1) * NODE_BYTES);
    const key = `${level}/${index}`;
    let node = this.#upper.get(key);
    if (node === undefined) {
      node = this.#hash.node(this.#upperNode(level - 1, 2 * index), this.#upperNode(level - 1, 2 * index + 1));
      this.#upper.set(key, node);
    }
    return node;
  }
}

/**
 * The update that covers the positions `from` (inclusive) to `to` (exclusive): one collapsed update whose hashes are
 * those of the maximal aligned blocks of the run, in position order (the order the ledger's own
 * `MerkleTreeCollapsedUpdate` lists them in). None for an empty run. `to` is at most the tree's size.
 *
 * One update a run, not one a block: the ledger rehashes the tree's path once for each update it applies (about 5 ms),
 * so the count of updates sets the build's time.
 */
export function cover(blocks: BlockHashes, from: number, to: number): Uint8Array[] {
  if (from >= to) return [];
  const hashes: bigint[] = [];
  for (let at = from; at < to;) {
    let level = 0;
    while (level < 32 && at % 2 ** (level + 1) === 0 && at + 2 ** (level + 1) <= to) level++;
    hashes.push(leToBigInt(blocks.of(at, level)));
    at += 2 ** level;
  }
  return [serializeCollapsedUpdate({ start: BigInt(from), end: BigInt(to - 1), hashes })];
}

/**
 * Builds a tree of `material.size` positions: `apply` is given each collapsed update's bytes, `insert` each item, in
 * position order. Returns the number of updates applied.
 */
export function buildExact<Item extends { readonly position: number }>(
  hash: TreeHash,
  material: TreeMaterial,
  items: readonly Item[],
  apply: (update: Uint8Array) => void,
  insert: (item: Item) => void,
): number {
  const blocks = new BlockHashes(hash, material);
  const sorted = [...items].sort((a, b) => a.position - b.position);
  let at = 0;
  let updates = 0;
  for (const item of sorted) {
    if (item.position < at) throw new RangeError(`two items at position ${item.position}`);
    if (item.position >= material.size)
      throw new RangeError(`an item at position ${item.position} of a tree of ${material.size}`);
    for (const update of cover(blocks, at, item.position)) {
      apply(update);
      updates++;
    }
    insert(item);
    at = item.position + 1;
  }
  for (const update of cover(blocks, at, material.size)) {
    apply(update);
    updates++;
  }
  return updates;
}

/** A root given as 32 little-endian bytes in hex, as the field element the ledger's states give (0 ≙ an empty tree). */
export const rootOf = (hex: string): bigint => leToBigInt(fromHex(hex, 32));
