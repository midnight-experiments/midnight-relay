/**
 * Reading records by PIR: the masks a wallet keeps of a module's tables, and one call to a name at the height of a
 * manifest. Ported from the web wallet's `src/pir/reader.ts`.
 *
 * What changed: the web wallet chose a padding policy for each call (`full`, `pad8`, `pad4`, `pow2`, `none`), most of
 * which make a call's size depend on how many rows the wallet reads, and sent more calls when one did not hold its
 * rows. Here every call has one fixed size: the same number of requests to each table at every pass, the wallet's rows
 * first and dummies after them, and one call a name ({@link planFixed}). Rows beyond the call are not read: their keys
 * are absent from the result and wait for the next pass. So nothing in a request, in the route, in the number or size
 * of the calls or in the list of masks downloaded depends on which records, or how many, the wallet reads.
 */
import { type Manifest, type MaskPart, type PlannedCall, type SyncModule } from '../lib/umbradb.js';
import type { ModuleClient } from '../net/http.js';
import type { Platform } from '../platform.js';
/** The masks a wallet holds of one module's tables, by name, table and block. */
export type MaskStore = Map<string, Uint8Array>;
export declare const maskKey: (name: string, table: number, block: number) => string;
/** Runs `tasks` with at most `limit` running at once, keeping their order. */
export declare function pooled<T>(tasks: readonly (() => Promise<T>)[], limit?: number): Promise<T[]>;
/** Downloads the masks of `parts` at the manifest's height into `store`. */
export declare function downloadMasks(client: ModuleClient, manifest: Manifest, parts: readonly MaskPart[], store: MaskStore): Promise<void>;
/**
 * What the caller's `onCall` hook is told of one private call: enough to show what a server sees of it, and how much of
 * it was padding. Never which rows, keys or positions.
 */
export interface CallReport {
    /** `mod-shielded` or `mod-dust`. */
    readonly module: SyncModule;
    /** The name whose tables the call read: `commitments`, `nullifiers`, `paths`, `first-coins`, `generation-paths`. */
    readonly table: string;
    /** What the pass reads with it, for a log line (`coin records`, `nullifier records`, `groups`, …). */
    readonly purpose: string;
    /** The height the call named. */
    readonly height: number;
    /** Requests sent, the dummies included: what the server sees. */
    readonly requests: number;
    /** Requests among them that were dummies (rows drawn at random, never decoded). */
    readonly padding: number;
    /** Rows the wallet wanted that did not fit the call and wait for the next pass. The server cannot see this. */
    readonly waiting: number;
    /** The call's body and its answer, in bytes. */
    readonly bytesUp: number;
    readonly bytesDown: number;
    /** From building the requests to the decoded answer, in milliseconds. */
    readonly ms: number;
}
/**
 * The one call that reads `rows` (each `{ table, row }`, in the caller's order of priority) with a fixed number of
 * requests to each table: `perTable`, or the full call's R when undefined. Each table's share holds the wallet's rows
 * first, as many as fit, then dummies, each a row drawn uniformly by the platform's cryptographic source and built as a
 * request for a row is. Returns the plan and how many of the wallet's distinct rows did not fit.
 */
export declare function planFixed(manifest: Manifest, name: string, rows: readonly {
    readonly table: number;
    readonly row: number;
}[], perTable?: number): {
    plan: PlannedCall;
    left: number;
};
/** The records one call read. */
export interface ReadResult {
    /** The records, by key. A key whose row did not fit the call (left for the next pass) is absent. */
    readonly records: Map<number, Uint8Array>;
    /** Requests sent, the dummies included. */
    readonly requests: number;
    /** The wallet's own rows among the requests sent. */
    readonly rows: number;
    /** The wallet's rows that did not fit. */
    readonly left: number;
}
export interface ReadOptions {
    /** The requests to each table; undefined for the full call. */
    readonly requestsPerTable?: number | undefined;
    /** What the call reads, for {@link CallReport.purpose}. */
    readonly purpose: string;
    readonly onCall: (call: CallReport) => void;
}
/** "32 requests, 3 the wallet's", for a phase's note. */
export declare const describeCall: (read: ReadResult) => string;
/**
 * Reads the records of `keys` of `name` at the manifest's height in ONE call of fixed size. Each record is
 * `recordBytes` long and lies where `placeKey` puts its key. `keys` are in the caller's order of priority: the rows of
 * the first keys are taken first. The call is sent also with nothing to read.
 */
export declare function readRecords(platform: Platform, client: ModuleClient, manifest: Manifest, masks: MaskStore, name: string, keys: readonly number[], recordBytes: number, options: ReadOptions): Promise<ReadResult>;
