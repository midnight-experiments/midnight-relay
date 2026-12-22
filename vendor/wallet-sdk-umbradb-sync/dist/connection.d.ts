/**
 * The connection every UmbraDB-synced part of a wallet shares. `connect` runs before any wallet is built and fails
 * closed: no wallet starts unless UmbraDB answers, is of the node's chain, and is at ledger 9 or later.
 *
 * Nothing here or in the parts asks the midnight-indexer: a read UmbraDB cannot answer fails.
 */
import { DayBlocks } from './history/blocks.js';
import { FollowedBlocks } from './history/follow.js';
import { TransactionDirectory } from './history/directory.js';
import { type PrivacyBlocks } from './follow.js';
import { GenerationTopics } from './topics.js';
import { NightOutputs, OwnDustSpends } from './dust/ties.js';
/** A failure of `connect`, or of a check a part makes against the connection. `code` is stable; `message` is for people. */
export type UmbraConnectErrorCode = 'umbradb-unreachable' | 'module-not-served' | 'wrong-chain' | 'before-ledger-9' | 'node-unreachable' | 'bad-response';
export declare class UmbraConnectError extends Error {
    readonly code: UmbraConnectErrorCode;
    constructor(code: UmbraConnectErrorCode, message: string);
}
export interface ConnectOptions {
    /** UmbraDB's API base, e.g. `http://127.0.0.1:10620`. */
    readonly umbradbUrl: string;
    /** The node's JSON-RPC endpoint over HTTP(S): the genesis check and the finalized head. */
    readonly nodeRpcUrl: string;
    /** The wallet's network identifier, as the SDK's configuration has it. */
    readonly networkId: string;
    /** The first protocol version of ledger 9 (the SDK's `forks.v9`). */
    readonly ledger9From: bigint;
    /** How far behind the node's finalized head a part may be and still read synced. */
    readonly maxBehindBlocks?: number;
    /** Seconds between two passes of a part when nothing wakes it sooner. */
    readonly pollSeconds?: number;
    /** Worker threads of the scan. */
    readonly threads?: number;
    /**
     * Write history entries for shielded tokens and Dust. A movement whose transaction UmbraDB cannot give gets no entry.
     */
    readonly history?: boolean;
    /**
     * Sync the shielded part from UmbraDB (default true). False: `mod-shielded` is not read or required, and the wallet's
     * shielded part is the stand-in of `shielded/stand-in.ts`, which holds no coin and makes no request.
     */
    readonly shielded?: boolean;
    /**
     * Seconds before a failed private pass is tried again, and the least time before the pass that follows one which left
     * something unsettled. Default 30. A synced part makes no pass on a clock: it follows UmbraDB's `generations` topics
     * and reads by PIR when a message holds something of the wallet's.
     */
    readonly followSeconds?: number;
    /**
     * How many blocks a private read waits after the message that made it due: `[blocks, spread]`, a whole number drawn
     * evenly from blocks − spread to blocks + spread. Default: the environment variable `PRIVACY_BLOCKS` (`"2 1"`), else
     * `[0, 0]`, at once. With `[0, 0]` UmbraDB sees a private call right after the height of every movement of the
     * wallet.
     */
    readonly privacyBlocks?: PrivacyBlocks;
    /**
     * Seconds after which a part reads again with or without a match, so the roots it holds stay usable for a spend.
     * Default: half of `global_ttl` for shielded (7 days where it is 14) and a third of the Dust grace period for Dust (1
     * hour where it is 3), both from the server's manifests.
     */
    readonly refreshSeconds?: {
        readonly shielded?: number;
        readonly dust?: number;
    };
    /** Injected so a caller can log every call. */
    readonly fetch?: typeof fetch;
    /** Called once for every private (PIR) call of the shielded and Dust sync: table, purpose, requests, padding, bytes. */
    readonly onPrivateCall?: (call: import('./private/pir/reader.js').CallReport) => void;
    /** Progress lines of the private sync. */
    readonly onLog?: (line: string) => void;
}
export interface NodeHead {
    readonly height: number;
    readonly hash: string;
}
export interface UmbraHead {
    readonly height: number;
    readonly hash: string;
    readonly blockTime: string;
    readonly protocolVersion: number;
}
export interface UmbraConnection {
    readonly options: Required<Omit<ConnectOptions, 'fetch' | 'onPrivateCall' | 'onLog' | 'refreshSeconds'>> & Pick<ConnectOptions, 'onPrivateCall' | 'onLog'>;
    readonly fetch: typeof fetch;
    /** The chain's genesis block hash, bare lowercase hex, equal at UmbraDB's modules and the node. */
    readonly genesis: string;
    /** The protocol version at UmbraDB's head when `connect` ran. The parts start at this version. */
    readonly protocolVersion: bigint;
    /** The first height of the current Dust era (ledger 9), from `mod-dust`. */
    readonly eraFirstHeight: number;
    /** The Dust grace period, from `mod-dust`'s manifest: how long after its date a Dust spend stays valid. */
    readonly dustGraceSeconds: number;
    /** UmbraDB's head when `connect` ran. */
    readonly startHead: UmbraHead;
    /** UmbraDB's `generations` topics: one WebSocket for the shielded and the Dust part. */
    readonly topics: GenerationTopics;
    /** Seconds after which each part reads again with or without a match. */
    readonly refreshSeconds: {
        readonly shielded: number;
        readonly dust: number;
    };
    /** Whole days of blocks from UmbraDB, for history. */
    readonly dayBlocks: DayBlocks;
    /** New blocks read while following, to tie a movement to a transaction the wallet submitted. */
    readonly followed: FollowedBlocks;
    /** Block, outcome and Dust spent of the wallet's transactions, as the history services answer them. */
    readonly directory: TransactionDirectory;
    /** The NIGHT outputs of the wallet's unshielded address, given by the unshielded part: what ties new Dust. */
    readonly nightOutputs: NightOutputs;
    /** The Dust spends this wallet built in the session, given by the Dust part: what ties a fee it paid. */
    readonly ownDustSpends: OwnDustSpends;
    /** Runs `release` when the connection closes. */
    onClose(release: () => Promise<void> | void): void;
    /** Stops what the parts started on this connection (workers, sockets). The wallets are stopped by their owner. */
    close(): Promise<void>;
    /** GET a JSON answer of UmbraDB; a refusal or a transport failure throws. */
    getJson<T>(path: string): Promise<T>;
    /** UmbraDB's committed head. */
    head(): Promise<UmbraHead>;
    /** The node's finalized head, read at most once every few seconds. */
    nodeFinalized(): Promise<NodeHead>;
    /** What UmbraDB gave each part's last applied pass: the block data of an older height reads the Dust one. */
    readonly lastPasses: {
        shielded?: LastShieldedPass;
        dust?: LastDustPass;
    };
}
/** What UmbraDB gave the shielded part's last applied pass. */
export interface LastShieldedPass {
    readonly height: number;
    readonly blockHash: string;
    readonly root: bigint;
    readonly size: number;
}
/** What UmbraDB gave the Dust part's last applied pass. */
export interface LastDustPass {
    readonly height: number;
    readonly blockHash: string;
    readonly commitmentRoot: bigint;
    readonly generationRoot: bigint;
    readonly commitmentSize: number;
    readonly generationSize: number;
}
export declare function connect(options: ConnectOptions): Promise<UmbraConnection>;
