/**
 * One pass of the shielded sync against `mod-shielded`, at one target height T of the server's window. Ported from the
 * web wallet's `src/sync/shielded.ts` (`updateOnce`, `readShieldedFiles`, `scanPhase`, `spendsPhase`, `masksToRead`,
 * `readSpendPlaces`), with storage, the update-versus-sync choices and the sent-transaction bookkeeping removed.
 *
 * A pass, always in this order and always with the same three private calls:
 *
 * 1. `file/commitments`, `file/nullifiers`, the group roots `file/paths` and `file/date-map` by their tails as of T, at
 *    the same time (`Range: bytes=<held>-`); each copy held from byte 0 checked against T's `ETag`;
 * 2. The scan of the new commitment entries on worker threads: every match is a candidate;
 * 3. The manifest of T, and every file held from byte 0 checked against its `etag`;
 * 4. The masks at T: of `commitments` and `paths`, the blocks `changesSince` lists (every block at a first pass); of
 *    `nullifiers`, every block, at every pass (none of them is kept);
 * 5. Call 1, `commitments`: the candidates' read records, each settled by decrypting the coin and recomputing its
 *    commitment;
 * 6. Every coin's nullifier compared with the nullifier file's new entries (7 bytes), with no request;
 * 7. Call 2, `nullifiers`: the records at every position a not-yet-settled coin matched. A record that completes the
 *    nullifier is a spend; two clean reads at different heights make the coin available again;
 * 8. Call 3, `paths`: the group still filling (always, with or without a coin of the wallet in it) and the groups of the
 *    coins not spent whose full record is not held; each record checked against its group's root, and the roots against
 *    the manifest's root.
 *
 * Three rules are stricter than the web wallet's:
 *
 * - The nullifier table is read at every pass, not on demand (`readSpendPlaces` there), and a coin with a prefix match is
 *   held back until a record settles it;
 * - The filling group is read at every pass, so the tree can be built at its exact size;
 * - The three calls are sent at every pass with one fixed size (`../pir/reader.ts`), whatever was found.
 */
import { type Manifest, type TreeId, UpperMemo } from '../lib/umbradb.js';
import type { ShieldedKeys } from '../keys.js';
import { type CallReport, type MaskStore } from '../pir/reader.js';
import type { ShieldedPass } from '../types.js';
import { type SyncContext } from './common.js';
/** A candidate of the scan not settled yet: its tree position and its 36-byte entry. */
export interface ShieldedCandidate {
    readonly position: number;
    readonly entry: Uint8Array;
    /** Passes whose read did not settle it. */
    tries: number;
}
/** A coin of the wallet, as the sync holds it. */
export interface ShieldedCoin {
    readonly position: number;
    readonly commitment: string;
    readonly nonce: string;
    readonly type: string;
    readonly value: bigint;
    readonly nullifier: string;
    /** The height of the pass that settled it. */
    readonly foundAt: number;
    /** The entries of `file/nullifiers` whose 7 bytes are its nullifier's. */
    matches: number[];
    /** The height of the pass that saw its first match not settled yet: the oldest is read first. */
    matchedAt?: number;
    /** Where it was spent: the record of the nullifier table that completed its nullifier. */
    spend?: {
        readonly height: number;
        readonly transactionIndex: number;
        readonly entry: number;
    };
    /** Heights of the reads that read every matching position and found no completing record, since the last new match. */
    cleanReads: number[];
    /** Two clean reads at different heights: every matching entry is another nullifier's, and the coin is available. */
    cleared: boolean;
}
/** A group's record as read by PIR, and whether the group was full at the read. */
export interface GroupRecord {
    readonly record: Uint8Array;
    readonly full: boolean;
    readonly height: number;
}
interface ShieldedState {
    genesis: string;
    /** The manifest of the last pass: what `changesSince` starts from. */
    manifest: Manifest | null;
    /** The first entry held of `commitments` and of `nullifiers`: 0, or the date's pointer. */
    start: [number, number];
    /** Entries of `commitments` scanned, from the file's start. */
    scanned: number;
    candidates: ShieldedCandidate[];
    coins: ShieldedCoin[];
    /** The height every file was read as of at the last pass. */
    filesHeight: number;
}
/** What the shielded half holds in memory, as `ShieldedWallet.snapshot` takes it. */
export interface ShieldedSnapshot {
    readonly state: ShieldedState;
    readonly commitments: Uint8Array;
    readonly nullifiers: Uint8Array;
    readonly roots: Uint8Array;
    readonly dateMap: Uint8Array;
    readonly masks: MaskStore;
    readonly groups: Map<number, GroupRecord>;
    readonly served: ReadonlySet<string> | undefined;
}
/**
 * One read of the nullifier table applied to a coin held back by a 7-byte match (`shielded/nullifier-record.md`).
 * `records` holds the 34-byte cells read at this pass, by position; `limit` is the table's entry count at `height`.
 *
 * - `spent`: a record completes the coin's nullifier; where it was spent is kept. This holds even when other matching
 *   positions were not read.
 * - `unread`: no record completes it, and a matching position was not read (it did not fit the call, is beyond the table
 *   at this height, or its cells are no record): the read says nothing, the coin stays held back.
 * - `clean`: every matching position was read and none completes the nullifier. One clean read does not free the coin (a
 *   wrong answer passes as a record about once in 256): it stays held back.
 * - `cleared`: the second clean read at a different height: every match is another nullifier's, the coin is available.
 *
 * Throws when two records complete the nullifier (`settleNullifier`): the caller drops the read.
 */
export declare function applyNullifierRead(coin: ShieldedCoin, records: ReadonlyMap<number, Uint8Array>, limit: number, height: number): 'spent' | 'unread' | 'clean' | 'cleared';
/**
 * New matching entries of the nullifier file for a coin: the question is put again, so the coin is held back until a
 * record settles it, whatever earlier reads showed. Returns whether any position was new.
 */
export declare function addNullifierMatches(coin: ShieldedCoin, matches: readonly number[], height: number): boolean;
/** Whether a coin's nullifier match is not settled yet. */
export declare const heldBack: (coin: ShieldedCoin) => boolean;
/** The shielded half: what it holds, in memory only. */
export declare class ShieldedWallet {
    #private;
    state: ShieldedState;
    /** `file/commitments` from entry `start[0]`. */
    commitments: Uint8Array;
    /** `file/nullifiers` from entry `start[1]`. */
    nullifiers: Uint8Array;
    /** `file/paths`: the full groups' roots. */
    roots: Uint8Array;
    /** `file/date-map`, whole; empty from a server that serves none. */
    dateMap: Uint8Array;
    /** The masks of `commitments` and `paths`, kept current by `changesSince`. */
    masks: MaskStore;
    /** The group records read, by group. */
    groups: Map<number, GroupRecord>;
    /** Set when the nullifier file was read again from its start: the pass compares every coin with all of it. */
    recompare: boolean;
    /** The names the latest manifest read served. */
    served: ReadonlySet<string> | undefined;
    get commitmentsHeld(): number;
    get nullifiersHeld(): number;
    get rootsHeld(): number;
    get tree(): TreeId;
    get memo(): UpperMemo;
    /** Drops everything held: a new chain. */
    reset(): void;
    /**
     * What the half holds, to put back if a pass fails: a copy of the state (its lists change in place) and of the two
     * maps, and the files' arrays as they are (a pass replaces them, and never changes one in place).
     */
    snapshot(): ShieldedSnapshot;
    /** Puts back what `snapshot` took. The tree memo stays: it keeps only nodes of full groups, which never change. */
    restore(held: ShieldedSnapshot): void;
}
/** A root, a group or a size the server gave does not fit the manifest's root: nothing of the pass is used. */
export declare class TreeMaterialError extends Error {
    readonly name = "TreeMaterialError";
    readonly module: 'mod-shielded' | 'mod-dust';
    readonly tree: string;
    readonly height: number;
    constructor(module: 'mod-shielded' | 'mod-dust', tree: string, height: number, message: string);
}
/** One pass of the shielded half at T: again from nothing held after a new chain. */
export declare function passShielded(ctx: SyncContext, wallet: ShieldedWallet, keys: ShieldedKeys, target: number): Promise<Omit<ShieldedPass, 'cost' | 'calls' | 'log'>>;
/**
 * Whether `added` (the bytes one height added to `file/commitments` and `file/nullifiers`) holds anything of the
 * wallet's. Nothing of the wallet changes.
 */
export declare function peekShielded(platform: SyncContext['platform'], wallet: ShieldedWallet, keys: ShieldedKeys, added: {
    readonly commitments: Uint8Array;
    readonly nullifiers: Uint8Array;
}): Promise<boolean>;
/**
 * The public files read to `target` and compared as {@link peekShielded} compares: the scan of the new commitment
 * entries, and the new nullifier entries against the coins held unspent. It changes the wallet: the caller puts back
 * what it held before.
 */
export declare function probeShielded(ctx: SyncContext, wallet: ShieldedWallet, keys: ShieldedKeys, target: number): Promise<boolean>;
export type { CallReport };
