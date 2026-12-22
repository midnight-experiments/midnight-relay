/**
 * One pass of the Dust sync against `mod-dust`, at one target height T of the server's window. Ported from the web
 * wallet's `src/sync/dust.ts` (`updateOnce`, `readSpendsTail`, `readDustFiles`, `scanPhase`, `walk`,
 * `readGenerationRoots`, `masksToRead`, the spend columns), with storage, the update-versus-sync choices and the
 * sent-transaction bookkeeping removed.
 *
 * A pass, always in this order and always with the same four private calls:
 *
 * 1. The public files by their tails as of T, at the same time: the first-coins map, its change log (a returning wallet),
 *    the spend file from the start of the chunk holding its next entry (after that chunk's entry of `spends-chunks`),
 *    the group roots of the commitment tree; each copy held from byte 0 checked against T's `ETag`;
 * 2. The map scanned with the wallet's Dust public key (every match a candidate) and the change log's entries of its own
 *    Night records applied: on the device;
 * 3. The manifest of T (genesis and ledger era checked: a new era drops everything held), every file held from byte 0
 *    checked against its `etag`, and the generation tree's group roots read under the manifest's `etag`;
 * 4. The Dust parameters in force at every spend chunk's first height (`core-ledger-parameters`, a public read that names
 *    chunk boundaries only, the same for every wallet);
 * 5. The masks of `paths`, `first-coins` and `generation-paths`: the blocks `changesSince` lists (every block at a first
 *    pass);
 * 6. Call 1, `first-coins`: the candidates' first-coin records;
 * 7. The walk, with no request: from each chain's coin through the spend file, every entry whose 4 bytes are the coin's
 *    nullifier's opening a branch, and a branch for each distinct set of parameters the entry's chunk bounds give;
 * 8. Calls 2 and 3, both to `paths`: the group still filling (always) and the groups of every coin the walk reached whose
 *    full record is not held, in the walk's order; what the first call did not hold goes in the second. Each chain ends
 *    at the last coin whose slot holds the commitment the wallet computed;
 * 9. Call 4, `generation-paths`: the group still filling (always) and the groups of the chains' Night records.
 *
 * Rules stricter than, or added to, the web wallet's:
 *
 * - The filling group of each tree is read at every pass, so both trees can be built at their exact size;
 * - The four calls are sent at every pass with one fixed size (`../pir/reader.ts`), whatever was found;
 * - A full group's record of the commitment tree is kept once read and checked (the web wallet read each chain's last
 *   coin's group again at every sync; with calls of a fixed size, not reading it again shows nothing);
 * - Every confirmed spend is kept with what history needs (fee, declared time, its chunk's first height and the next
 *   chunk's, the follow-up coin's position);
 * - The parameters a follow-up coin is derived with are those of its spend's chunk bounds, not the manifest's.
 */
import type { DustGenerationInfo, QualifiedDustOutput } from '@midnightntwrk/ledger-v9';
import type { DustKeys } from '../keys.js';
import { type Manifest, type SpendChunk, type TreeId, UpperMemo } from '../lib/umbradb.js';
import { MovedOn } from '../net/http.js';
import { type MaskStore } from '../pir/reader.js';
import type { Ledger } from '../platform.js';
import type { DustPass, DustPassCoin, DustPassSpend } from '../types.js';
import { type SyncContext } from './common.js';
import { type GroupRecord } from './shielded.js';
/** A Dust coin of the wallet, as the ledger's `QualifiedDustOutput` without its owner (the wallet's key). */
export type DustCoin = DustPassCoin;
/** The three Dust parameters, as decimal strings (how the manifest and the parameters route give them). */
interface ParameterValues {
    readonly nightDustRatio: string;
    readonly generationDecayRate: string;
    readonly dustGracePeriodSeconds: string;
}
/** A chain of the wallet: a first coin and the coins its spends made. */
export interface DustChain {
    /** The first coin's map index, which is its generation index. */
    readonly index: number;
    /** The first-coin record, its spent time kept current from the change log. */
    record: Uint8Array;
    readonly first: DustCoin;
    /** The coin the chain ends at: the last one that passed the check. */
    last: DustCoin;
    /**
     * `checked`: every coin after `last` was read and failed (or there was none); `waiting`: a coin after it was not
     * read.
     */
    status: 'checked' | 'waiting';
    /** Every confirmed spend from the first coin to `last`. */
    spends: DustPassSpend[];
}
interface DustState {
    genesis: string;
    eraFirstHeight: number;
    manifest: Manifest | null;
    /** The first entry held of `spends` (a multiple of 4,096) and of `first-coins`. */
    start: [number, number];
    /** The byte of `file/spends` the bytes kept begin at: chunk `start[0] / 4,096`'s start (0 from the first entry). */
    spendsFrom: number;
    /** Entries of the map scanned, from the file's start. */
    scanned: number;
    /** Entries of the change log applied; undefined until the first read of the wallet's records. */
    changesHeld: number | undefined;
    /** Map indexes that matched the wallet's key and are not settled yet. */
    candidates: {
        index: number;
        tries: number;
    }[];
    chains: DustChain[];
    /** The height every file was read as of at the last pass. */
    filesHeight: number;
    /** For each pass that read new spend entries: its height and the file's entry count then, oldest first. */
    marks: {
        height: number;
        entries: number;
    }[];
}
/** The spend file's entries held, one column a value, from entry `first`. */
export interface SpendColumns {
    first: number;
    /** Each entry's 4-byte prefix as a little-endian word. */
    prefixes: Uint32Array;
    declaredTimes: Float64Array;
    positions: Float64Array;
    fees: bigint[];
}
/**
 * `held`'s first `count` entries, then `chunks`' entries from entry `count` of the file on (entries already held
 * skipped). The columns are allocated once, at their length.
 */
export declare function withChunks(held: SpendColumns, count: number, chunks: readonly SpendChunk[]): SpendColumns;
/** What the Dust half holds in memory, as `DustWallet.snapshot` takes it. */
export interface DustSnapshot {
    readonly state: DustState;
    readonly map: Uint8Array;
    readonly spendBytes: Uint8Array;
    readonly spendOffsets: number[];
    readonly spendsStored: number;
    readonly spends: SpendColumns;
    readonly chunkHeights: Map<number, number>;
    readonly parametersAt: Map<number, ParameterValues>;
    readonly roots: Uint8Array;
    readonly generationRoots: Uint8Array;
    readonly masks: MaskStore;
    readonly groups: Map<number, GroupRecord>;
}
/** The Dust half: what it holds, in memory only. */
export declare class DustWallet {
    #private;
    state: DustState;
    /** `file/first-coins` from entry `start[1]`. */
    map: Uint8Array;
    /** `file/spends` as read from the server, from byte `state.spendsFrom`. */
    spendBytes: Uint8Array;
    /** Where each chunk the bytes hold begins in them. */
    spendOffsets: number[];
    /** The file's entries the bytes hold (from the file's first). */
    spendsStored: number;
    /** The spend entries decoded. */
    spends: SpendColumns;
    /** The block height of each chunk's first entry, by chunk number: from each chunk's header. */
    chunkHeights: Map<number, number>;
    /** The Dust parameters in force after a height, as read from `core-ledger-parameters`: they never change for a height. */
    parametersAt: Map<number, ParameterValues>;
    /** `file/paths`: the Dust commitment tree's full groups' roots. */
    roots: Uint8Array;
    /** `file/generation-paths`: the generation tree's full groups' roots, as at the last pass's height. */
    generationRoots: Uint8Array;
    masks: MaskStore;
    /** The commitment tree's group records read and checked, by group. */
    groups: Map<number, GroupRecord>;
    get mapHeld(): number;
    get spendsHeld(): number;
    get tree(): TreeId;
    get generationTree(): TreeId;
    get memo(): UpperMemo;
    /** Drops everything held: a new chain, or a new ledger era. */
    reset(): void;
    /**
     * What the half holds, to put back if a pass fails: a copy of the state (its lists change in place) and of the maps,
     * and the files' arrays and the spend columns as they are (a pass replaces them, and never changes one in place).
     */
    snapshot(): DustSnapshot;
    /** Puts back what `snapshot` took. The tree memo stays: it keeps only nodes of full groups, which never change. */
    restore(held: DustSnapshot): void;
}
/** A chain's generation record as the ledger takes it. */
export declare function generationInfo(owner: bigint, record: Uint8Array): DustGenerationInfo;
/** A coin as the ledger's `QualifiedDustOutput`, with its owner. */
export declare const qualified: (coin: DustCoin, owner: bigint) => QualifiedDustOutput;
/** The first coin of a first-coin record for the wallet's key (`dust/first-coins.md`, "Settling a candidate"). */
export declare function firstCoinOf(ledger: Ledger, owner: bigint, record: Uint8Array): DustCoin;
/** One pass of the Dust half at T: again from nothing held after a new chain or era. */
export declare function passDust(ctx: SyncContext, wallet: DustWallet, keys: DustKeys, target: number): Promise<Omit<DustPass, 'cost' | 'calls' | 'log'>>;
/**
 * Whether `added` (the bytes one height added to the Dust public files) holds anything of the wallet's. Nothing of the
 * wallet changes.
 */
export declare function peekDust(ledger: Ledger, wallet: DustWallet, keys: DustKeys, added: {
    readonly spends: Uint8Array;
    readonly firstCoins: Uint8Array;
    readonly firstCoinsChanges: Uint8Array;
}): boolean;
/**
 * The public files read to `target` and compared as {@link peekDust} compares. It changes the wallet: the caller puts
 * back what it held before.
 */
export declare function probeDust(ctx: SyncContext, wallet: DustWallet, keys: DustKeys, target: number): Promise<boolean>;
/**
 * Brings the spend entries held to the file's end as of T: the entry of `spends-chunks` of the chunk holding the next
 * entry the bytes kept lack (chunk c, ⌊e / 4,096⌋), then `file/spends` from that chunk's start to the end, each further
 * range under the first answer's `ETag`. The bytes kept become those before chunk c and the bytes read; held from the
 * first entry, they are checked against the `ETag` of the answer that reached the file's end. Each chunk's first
 * height, from its header, is kept. Returns the entries the bytes gained.
 */
export declare function readSpendsTail(ctx: SyncContext, wallet: DustWallet, target: number, onWait?: (text: string) => void): Promise<{
    added: number;
    checked: boolean;
    height: number | undefined;
}>;
export { MovedOn };
