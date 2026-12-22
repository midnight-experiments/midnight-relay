/**
 * The public types of the private sync client: the options of a sync, and what one pass returns.
 *
 * A pass result is plain data (numbers, strings, bigints, byte arrays, maps): it holds no function, no key object and
 * no handle, so it can be kept, compared and given to the state builders later. It holds nothing secret beyond the
 * wallet's own coins.
 */
import type { PhaseCost } from './net/meter.js';
import type { CallReport } from './pir/reader.js';
export type { PhaseCost } from './net/meter.js';
export type { CallReport } from './pir/reader.js';
/** The options of `createShieldedSync` and `createDustSync`. */
export interface PrivateSyncOptions {
    /** The UmbraDB server, for example `http://127.0.0.1:10620`. */
    readonly umbradbUrl: string;
    /**
     * The genesis hash of the chain the caller expects, 64 lower-case hex digits. A server whose manifest names another
     * genesis is refused ({@link WrongChainError} of `./sync/common.ts`) and nothing of it is used.
     */
    readonly genesis: string;
    /** The network's name (`preprod`, …): a label for logs only; the genesis is what is checked. */
    readonly network?: string;
    /**
     * Worker threads for the scan of `file/commitments` (shielded only). Default: the machine's cores less one, at most
     * 8. With 0, the scan runs on the calling thread.
     */
    readonly threads?: number;
    /** The `fetch` every HTTP request goes through. Default: the global one. Give a wrapper to log every request. */
    readonly fetch?: typeof fetch;
    /**
     * Accepted so one options object serves the whole package; NOT used here. A pass reads the public files by HTTP range
     * and opens no socket. Following the `*.generations` topics is the package's (`src/topics.ts`, `src/follow.ts`),
     * which compares each message through `peek` and fills a gap through `probe`.
     */
    readonly WebSocket?: unknown;
    /**
     * Called once for each PRIVATE call (a PIR query) as it completes: the table, how many requests it sent and how many
     * of them were padding. Never which rows.
     */
    readonly onCall?: (call: CallReport) => void;
    /** Called with each log line of a pass (restarts, refused records, waits). Nothing secret. */
    readonly onLog?: (line: string) => void;
    /**
     * The wallet's start date: the files are read from the day's pointer of the module's date map instead of from entry
     * 0. The server learns the day the wallet downloads from (after {@link stepBackDays}). A wallet with a start date
     * cannot check its copies of `commitments`, `nullifiers`, `first-coins` and `spends` against their `etag`s (it does
     * not hold them from byte 0).
     */
    readonly startDate?: Date;
    /** Days stepped back from {@link startDate}. Default: drawn uniformly from 0 to 30 when a start date is given. */
    readonly stepBackDays?: number;
    /**
     * The requests each private call sends to each table of its name, the same at every pass: the wallet's rows first,
     * dummies after. Default: the full call, R = ⌈32 / tables⌉ (32 today, every name having one table). A smaller number
     * makes every call smaller and lets fewer rows be read a pass; it never depends on what the wallet reads.
     */
    readonly requestsPerTable?: number;
    /** The first wait before asking again for a height the server has not reached (`409 height-ahead`), ms. Default 1000. */
    readonly heightAheadMs?: number;
}
/** What a pass cost. */
export interface PassCost {
    /** Wall time of the pass, ms. */
    readonly ms: number;
    /** HTTP requests of any kind. */
    readonly requests: number;
    /** PIR calls among them. */
    readonly calls: number;
    /** Bytes of request and answer bodies. */
    readonly bytesUp: number;
    readonly bytesDown: number;
    /** Each phase, in order, with its note. */
    readonly phases: readonly PhaseCost[];
}
/** Material to rebuild one ledger Merkle tree (height 32, groups of 256 positions) at its exact size. */
export interface TreeMaterial {
    /** The tree's size at the pass's height: its first free position. */
    readonly size: number;
    /** The tree's root at the pass's height: 32 bytes little-endian, lower-case hex (the manifest's `root`). */
    readonly root: string;
    /** The root of the group still filling, hex; 64 zeros when the size is a multiple of 256. */
    readonly openRoot: string;
    /** The full groups' roots, 32 bytes each, ⌊size / 256⌋ of them: the public file `paths` (or `generation-paths`). */
    readonly closedRoots: Uint8Array;
    /**
     * The 8,192-byte records (256 stored values) of the groups the state needs leaves of, by group number: every group
     * that holds an item the builder inserts, and the group still filling. Each was read privately and checked: it hashes
     * to its group's root, and the roots lead to {@link root}.
     */
    readonly groups: ReadonlyMap<number, Uint8Array>;
}
/**
 * Whether a shielded coin can be spent.
 *
 * - `unspent`: no entry of `file/nullifiers` matches its nullifier's first 7 bytes (or every match was shown to be
 *   another nullifier's by two clean reads at different heights), and its group record is held: it is in the tree
 *   material and `buildZswapState` inserts it.
 * - `spent`: a record of the nullifier table completed its nullifier; where it was spent, and the nullifier's entry
 *   number in `file/nullifiers`.
 * - `held-back`: not spendable and not counted as available.
 *
 *   - `nullifier-match`: an entry of `file/nullifiers` matches its 7 bytes and no record has settled it yet;
 *   - `path-pending`: its group's record did not fit this pass's call to `paths` (or failed its check).
 */
export type ShieldedCoinStatus = {
    readonly kind: 'unspent';
} | {
    readonly kind: 'spent';
    readonly height: number;
    readonly transactionIndex: number;
    /** The entry of `file/nullifiers` that is this coin's nullifier (the position of the record that completed it). */
    readonly entry?: number;
} | {
    readonly kind: 'held-back';
    readonly reason: 'nullifier-match' | 'path-pending';
};
/** A shielded coin of the wallet, confirmed by its read record (decrypted, its commitment recomputed). */
export interface ShieldedPassCoin {
    /** Its position in the Zswap commitment tree. */
    readonly position: number;
    /** 32 bytes, hex. */
    readonly commitment: string;
    /** 32 bytes, hex. */
    readonly nullifier: string;
    /** 32 bytes, hex. */
    readonly nonce: string;
    /** The token type, 32 bytes, hex. */
    readonly type: string;
    readonly value: bigint;
    /** The height of the pass that confirmed it (not the block that created it). */
    readonly foundAt: number;
    readonly status: ShieldedCoinStatus;
}
/** What still waits for a later pass. Every count is 0 in a complete pass. */
export interface ShieldedWaiting {
    /** Matches of the scan whose read record this pass did not settle (rows beyond the call, or a failed check). */
    readonly candidates: number;
    /** Coins held back by a nullifier match. */
    readonly nullifierMatches: number;
    /** Coins held back because their group record is not held. */
    readonly paths: number;
}
/**
 * The module's date map, decoded: for each UTC day from `t0`, how many entries each file held before the day's first
 * block. Day d covers the seconds `t0 + 86,400 × d` to `t0 + 86,400 × (d + 1) − 1`; an entry (a tree position, or an
 * entry of the nullifier file) numbered n was written on the last day d with `pointer[d] ≤ n`.
 */
export interface ShieldedDateMap {
    /** The time of the chain's first block the map counts from, whole seconds since 1970. */
    readonly t0: number;
    /** For each day, entries of `file/commitments` (positions of the Zswap commitment tree) before it. */
    readonly commitments: readonly number[];
    /** For each day, entries of `file/nullifiers` before it. */
    readonly nullifiers: readonly number[];
}
/** One pass of the shielded sync, at one height of the server's window. */
export interface ShieldedPass {
    readonly module: 'mod-shielded';
    readonly genesis: string;
    /** The height every file, mask and call of the pass is of. */
    readonly height: number;
    readonly blockHash: string;
    /** The block's time, ISO 8601 (the manifest's `blockTime`). */
    readonly blockTime: string;
    /** The Zswap commitment tree's root at the height, hex (little-endian bytes). */
    readonly root: string;
    /** The Zswap commitment tree's size at the height: `ZswapLocalState.firstFree` of the state built. */
    readonly treeSize: number;
    /** Entries of `file/nullifiers` at the height. */
    readonly nullifiers: number;
    /**
     * The date map as of the height (the public file `date-map`, read by its tail at every pass and checked against the
     * manifest's `etag`). `{ t0: 0, commitments: [], nullifiers: [] }` from a server that serves none.
     */
    readonly dateMap: ShieldedDateMap;
    /** Every coin the wallet has confirmed so far, by position. */
    readonly coins: readonly ShieldedPassCoin[];
    /** Nothing waits for a later pass: every match is settled, every held-back coin resolved, every path held. */
    readonly complete: boolean;
    readonly waiting: ShieldedWaiting;
    /** The Zswap commitment tree's material. */
    readonly tree: TreeMaterial;
    /** The private calls sent, in order: `commitments`, `nullifiers`, `paths`. */
    readonly calls: readonly CallReport[];
    readonly cost: PassCost;
    /** Whether this was the first pass of the sync object. */
    readonly first: boolean;
    /** Entries of `file/commitments` this pass scanned. */
    readonly scanned: number;
    /** Log lines of the pass. */
    readonly log: readonly string[];
}
/** A Dust coin as the ledger's `QualifiedDustOutput`, without its owner (the wallet's Dust public key). */
export interface DustPassCoin {
    readonly initialValue: bigint;
    readonly nonce: bigint;
    readonly seq: number;
    /** Creation time, milliseconds since 1970. */
    readonly ctime: number;
    /** The backing Night output's initial nonce, hex. */
    readonly backingNight: string;
    /** Its position in the Dust commitment tree. */
    readonly mtIndex: number;
}
/** One spend of a chain, confirmed by its follow-up coin's commitment found in the tree: what history needs. */
export interface DustPassSpend {
    /** The spend's entry number in `file/spends` (from the era's first spend). */
    readonly entry: number;
    /** The nullifier of the coin spent, a field element. */
    readonly nullifier: bigint;
    /** The position of the coin spent. */
    readonly spentPosition: number;
    /** The coin the spend consumed (with the wallet's Dust public key as owner, the ledger's `QualifiedDustOutput`). */
    readonly spent: DustPassCoin;
    /** The follow-up coin the spend created, at {@link position}. */
    readonly created: DustPassCoin;
    /** The fee the spend declared, specks. */
    readonly fee: bigint;
    /** The time the spend declared, whole seconds since 1970. */
    readonly declaredTime: number;
    /** The follow-up coin's position in the Dust commitment tree. */
    readonly position: number;
    /** The block height of the first entry of the spend's chunk: the spend's block is at or after it. */
    readonly chunkFirstHeight: number;
    /**
     * The block height of the next chunk's first entry: the spend's block is at or before it. For a spend of the chunk
     * still filling, the height of the pass that read it.
     */
    readonly nextChunkFirstHeight: number;
    /** Whether {@link nextChunkFirstHeight} is a pass height (the chunk was still filling) rather than a chunk's. */
    readonly nextIsPassHeight: boolean;
}
/** A chain of the wallet: a Night output's first Dust coin and the coins its spends made. */
export interface DustPassChain {
    /** The first coin's index in the first-coins map, which is its index in the generation tree. */
    readonly index: number;
    /** The generation record, as the ledger's `DustGenerationInfo` without its owner. */
    readonly generation: {
        /** The Night output's value, stars. */
        readonly value: bigint;
        /** The Night output's initial nonce, hex. */
        readonly nonce: string;
        /** When the Night output was spent, seconds since 1970; null while it is unspent. */
        readonly dtime: number | null;
    };
    readonly first: DustPassCoin;
    /** The coin the chain is at: the last one whose commitment was found at its position. */
    readonly last: DustPassCoin;
    /** The nullifier of {@link last}, a field element: what `addUtxo` and a pending entry name. */
    readonly lastNullifier: bigint;
    /**
     * - `settled`: every coin derived from `last` was read and none is in the tree: `last` is the chain's coin at the
     *   height; `buildDustState` adds it.
     * - `waiting`: a coin derived from `last` (or `last` itself) did not fit this pass's calls; `last` may be spent.
     *   `buildDustState` leaves the chain out.
     */
    readonly status: 'settled' | 'waiting';
    /** Every confirmed spend of the chain since its first coin, in order. */
    readonly spends: readonly DustPassSpend[];
}
export interface DustWaiting {
    /** Matches of the first-coins scan not settled yet. */
    readonly candidates: number;
    /** Chains whose walk did not fit this pass's calls. */
    readonly chains: number;
    /** Chains whose generation record's group is not held. */
    readonly generationPaths: number;
}
/** One pass of the Dust sync, at one height of the server's window. */
export interface DustPass {
    readonly module: 'mod-dust';
    readonly genesis: string;
    readonly height: number;
    readonly blockHash: string;
    /** The block's time, ISO 8601. */
    readonly blockTime: string;
    /** The first height of the ledger era the Dust trees belong to. */
    readonly eraFirstHeight: number;
    /** The Dust parameters in force at the height (the manifest's), as the ledger's `DustParameters` takes them. */
    readonly parameters: {
        readonly nightDustRatio: bigint;
        readonly generationDecayRate: bigint;
        readonly dustGracePeriodSeconds: bigint;
    };
    /** The Dust commitment tree's root, hex, and size (`commitmentTreeFirstFree`). */
    readonly commitmentRoot: string;
    readonly commitmentTreeSize: number;
    /** The Dust generation tree's root, hex, and size (`generatingTreeFirstFree`). */
    readonly generationRoot: string;
    readonly generationTreeSize: number;
    /** Entries of `file/spends` at the height. */
    readonly spends: number;
    readonly chains: readonly DustPassChain[];
    readonly complete: boolean;
    readonly waiting: DustWaiting;
    readonly commitmentTree: TreeMaterial;
    readonly generationTree: TreeMaterial;
    /** The private calls sent, in order: `first-coins`, `paths`, `paths`, `generation-paths`. */
    readonly calls: readonly CallReport[];
    readonly cost: PassCost;
    readonly first: boolean;
    readonly log: readonly string[];
}
/** A Dust coin the SDK has spent in a transaction not on chain yet: `buildDustState` adds it with its deadline. */
export interface PendingDust {
    /** The coin's nullifier (the ledger's `dustNullifier`). */
    readonly nullifier: bigint;
    /** When the lock ends: the spend's declared time plus the grace period. */
    readonly pendingUntil: Date;
}
/** Options of a pass. */
export interface PassOptions {
    /**
     * Wait until the server's height is above the last pass's before reading. Default false: a pass made at the height of
     * the one before it sends its calls again at that height, which shows the server two calls to a name at one height
     * (that the wallet had more to read than a call holds, or simply asked twice).
     */
    readonly waitForNewHeight?: boolean;
}
/** The bytes one height added to the shielded public files, as its `shielded.generations` message gives them. */
export interface ShieldedAdded {
    /** Entries of `file/commitments`, 36 bytes each. */
    readonly commitments: Uint8Array;
    /** Entries of `file/nullifiers`, 7 bytes each. */
    readonly nullifiers: Uint8Array;
}
/** The bytes one height added to the Dust public files, as its `dust.generations` message gives them. */
export interface DustAdded {
    /** One chunk in the spend file's format holding the height's entries; empty without a spend. */
    readonly spends: Uint8Array;
    /** Entries of the first-coins map, 4 bytes each. */
    readonly firstCoins: Uint8Array;
    /** Entries of the first-coins change log, 8 bytes each. */
    readonly firstCoinsChanges: Uint8Array;
}
/** What a read of the public files up to the server's height found, with nothing of it kept. */
export interface Probe {
    /** The height the files were read as of. */
    readonly height: number;
    /** Whether the bytes added since the last pass hold anything of the wallet's. */
    readonly matched: boolean;
}
/** The shielded sync of one wallet. In memory only: closing it, or the process ending, forgets everything. */
export interface ShieldedSync {
    /** One pass at one height of the window. Passes do not overlap: a second call waits for the first. */
    pass(options?: PassOptions): Promise<ShieldedPass>;
    /**
     * Whether the bytes a height added hold anything of the wallet's: a commitment entry its scan key matches, or the 7
     * bytes of the nullifier of a coin it holds unspent. On the device: no request, nothing kept.
     */
    peek(added: ShieldedAdded): Promise<boolean>;
    /**
     * After a gap in the messages: the public files read by HTTP range from what the last pass held to the server's
     * height, and compared on the device as `peek` compares. No private call; what was read is not kept (the next pass
     * reads it again). Refused before the first pass.
     */
    probe(): Promise<Probe>;
    /** Puts back what the sync held before its last pass, once: the caller did not accept that pass. */
    rejectLast(): Promise<void>;
    /** Stops scan threads, zeroes the scan secret, and refuses further passes. */
    close(): Promise<void>;
    /** Measurement only (test/pass-state-check.ts): the state held between passes, and putting it back. */
    saveState?(): Promise<unknown>;
    loadState?(held: unknown): Promise<void>;
}
/** The Dust sync of one wallet. In memory only. */
export interface DustSync {
    pass(options?: PassOptions): Promise<DustPass>;
    /**
     * Whether the bytes a height added hold anything of the wallet's: a first-coins entry of its key, a change to one of
     * its Night records, or a spend entry with the 4 bytes of the nullifier of a coin one of its chains ends at. On the
     * device: no request, nothing kept.
     */
    peek(added: DustAdded): Promise<boolean>;
    /** As the shielded sync's: the public files by HTTP range, compared on the device, nothing kept. */
    probe(): Promise<Probe>;
    /** Puts back what the sync held before its last pass, once: the caller did not accept that pass. */
    rejectLast(): Promise<void>;
    close(): Promise<void>;
    /** Measurement only (test/pass-state-check.ts): the state held between passes, and putting it back. */
    saveState?(): Promise<unknown>;
    loadState?(held: unknown): Promise<void>;
}
