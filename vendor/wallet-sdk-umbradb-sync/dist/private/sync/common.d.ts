/**
 * What both modules' passes share: the context, the loops around a moving server, and the choice of the pass's height.
 * Ported from the web wallet's `src/sync/common.ts`; the update-versus-sync choices (`UpdateHow`: tails, delay,
 * `privateRead`) are gone, because here every pass is what the web wallet calls a sync: the files as of one target
 * height T, then the manifest of T, the masks and the fixed private calls at T, whatever the scan found.
 */
import { type DateMap, type Manifest } from '../lib/umbradb.js';
import { type ModuleClient } from '../net/http.js';
import type { Meter } from '../net/meter.js';
import type { CallReport } from '../pir/reader.js';
import type { Platform } from '../platform.js';
/** The options of a pass, as the ported code reads them. */
export interface SyncOptions {
    /** The genesis the wallet expects; a manifest of another chain is refused. */
    readonly expectedGenesis?: string | undefined;
    /** The wallet's start date, seconds since 1970-01-01 UTC; absent for a wallet with no date, read from entry 0. */
    readonly startDate?: number | undefined;
    /** The step back in days drawn for the first pass, one for every file of the module. */
    readonly stepBackDays: number;
    /**
     * The requests every private call sends to each table of its name: the wallet's rows first, then dummies. Undefined
     * for the full call (R = ⌈32 / tables⌉). The same number at every pass, whatever the wallet reads.
     */
    readonly requestsPerTable?: number | undefined;
    /** The first wait before asking again for a read of a height the server has not reached (`409`), in ms. */
    readonly heightAheadMs?: number | undefined;
}
export interface SyncContext {
    readonly platform: Platform;
    readonly client: ModuleClient;
    readonly meter: Meter;
    readonly options: SyncOptions;
    /** A line for the pass's log: never a key, a position's secret or anything a server could not see. */
    readonly log: (text: string) => void;
    /** Called once for each private call sent. */
    readonly onCall: (call: CallReport) => void;
}
/**
 * The target height T is no longer served as the pass needs it: it left the server's window (`410 height-gone`), or a
 * file's bytes of T are gone (`spends`, `generation-paths` changed since: `410 file-changed`, `412`). The whole pass
 * starts again at a newer T, every file read as of it; nothing of the failed attempt is kept.
 */
export declare class TargetGone extends Error {
    readonly name = "TargetGone";
    readonly target: number;
    /** The latest height the refusal named, when it named one: for `ahead`, the server's committed height. */
    readonly latest: number | undefined;
    /** T was above the server's committed height ({@link TargetAhead}): the pass takes the server's height instead. */
    readonly ahead: boolean;
    constructor(target: number, latest: number | undefined, message: string, ahead?: boolean);
}
/** Whether a refusal of a read as of T means T is no longer served (see {@link TargetGone}). */
export declare function targetGone(error: unknown, target: number): TargetGone | undefined;
/** A pass that must start again from nothing held: the chain or the ledger era changed. */
export declare class Restart extends Error {
    readonly name = "Restart";
    readonly why: 'genesis' | 'era' | 'height';
    constructor(why: 'genesis' | 'era' | 'height', message: string);
}
/** The server serves another chain than the one the caller configured. */
export declare class WrongChainError extends Error {
    readonly name = "WrongChainError";
    readonly served: string;
    readonly expected: string;
    constructor(served: string, expected: string);
}
/** Checks a manifest serves the chain the wallet expects. */
export declare function checkGenesis(manifest: Manifest, expected: string | undefined): void;
export declare const sleep: (ms: number) => Promise<void>;
/**
 * The manifest of the height a pass's files were read at (`GET /<module>/<height>/manifest`). A height the server has
 * not reached yet (`409 height-ahead`: a server behind the one that answered the files) is asked again until it is
 * served, after 1, 2, 4 and 8 times the first wait, then every 10. A height gone from the window (`410 height-gone`) is
 * thrown, as a `Refusal`, for the pass to start again at a newer height.
 */
export declare function manifestOfHeight(ctx: SyncContext, height: number, note: (text: string) => void, genesis?: string): Promise<Manifest>;
/**
 * Runs one attempt of a module's pass, again when the server is not ready yet or refuses a height ahead, or the chain
 * or era changed (after `reset`); `rollback` puts the module's state back before each new attempt. A target height no
 * longer served is thrown as {@link TargetGone}: the caller takes a newer one. A refusal names nothing of the wallet:
 * retrying shows the server only that a call was refused.
 */
export declare function withRestarts<T>(reset: (why: 'genesis' | 'era') => void, once: () => Promise<T>, log: (text: string) => void, target: number, rollback?: () => void): Promise<T>;
/** The most attempts of one pass at newer target heights before it fails. */
export declare const TARGET_ATTEMPTS = 5;
/**
 * Runs a pass at a target height T, and again at a newer T while T is no longer served ({@link TargetGone}), at most
 * {@link TARGET_ATTEMPTS} times. `snapshot` and `restore` put the module's state back before each new attempt and before
 * a failure is thrown: a pass is kept whole or not at all.
 */
export declare function atServedHeight<S, T>(firstTarget: () => Promise<number>, filesHeight: () => number, snapshot: () => S, restore: (held: S) => void, once: (target: number) => Promise<T>, log: (text: string) => void): Promise<T>;
/** The day a wallet of `date` starts from in a date map, after the step back: never below day 0. */
export declare function startPointer(map: DateMap, date: number, stepBackDays: number): readonly [number, number];
/** A whole number of days from 0 to `most`, uniformly, from the platform's cryptographic source. */
export declare function drawStepBack(most?: number): number;
/** `bytes` grown by `more` at its end. */
export declare function appended(bytes: Uint8Array, more: Uint8Array): Uint8Array;
