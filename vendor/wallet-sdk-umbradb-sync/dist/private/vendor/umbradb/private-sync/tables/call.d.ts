/**
 * A call: the body a wallet sends to `POST …/<height>/query/<name>` and the answer it gets, as byte layouts fixed by
 * the manifest of the height asked. The table layer knows a request only by its length, `requestBytes(profile, rows)`,
 * and an answer by its length, `answerBytes(profile, cols)`; building, answering and decoding them are the IPIR+SP
 * library's.
 *
 * - **A call is full or short**, the wallet's choice at each call. A full call is N × R requests, N being the name's
 *   `tables` and R = ⌈`callRequests` / N⌉, padded with dummies. A short call holds only the requests the wallet needs,
 *   from 0 to R to each table and one at least, and names them in the route's `counts` parameter (`2,0,1`); a full call
 *   names none. A short call is never longer than the full one.
 * - **The body** is the requests and nothing else, table by table: table 0's, then table 1's, up to table N − 1's, each
 *   `requestBytes(profile, rows)` bytes. No header: the route names the height, the name and, for a short call, the
 *   counts, and that height's manifest fixes N, R and the request's length. Every request starts with the scheme's own
 *   36 bytes (a magic and the setup identifier), which the scheme checks.
 * - **The answer** is one answer of `answerBytes(profile, cols)` bytes for each request, in the order of the requests:
 *   answer i of table k answers request i of table k. `cols` is the columns served at the height asked, so the answer's
 *   length follows the height in the route.
 * - **Every full call of a name at a height is the same size**, whatever the wallet reads: its length is a function of
 *   the manifest and the name alone. A short call's length is a function of its counts, so it shows the server how many
 *   requests go to each table, never which rows. A body of any other length is refused before any work.
 * - **The wallet's half** plans its reads into calls, each table and row once. In a full call each table's R requests are
 *   the wallet's rows of that table, then dummies, each asking a row drawn uniformly from the table's rows by a
 *   cryptographic source and built by the same scheme function as a real request; a wallet with nothing to read still
 *   sends one. A short call holds the wallet's rows alone; a wallet with nothing to read sends none. Either way a
 *   wallet with more than R rows of a table sends more calls.
 * - **The server's half** takes the route's parameters and the body's bytes only: no key, position or row.
 */
import { type Manifest } from './manifest.js';
import { type Range, type SetupInputs } from './derive.js';
import { type Profile } from './profile.js';
/** The most tables of one name a query route's limits are declared for; a sync module publishes no more. */
export declare const MAX_CALL_TABLES = 8;
/** How a wallet calls a name: the full call, padded with dummies, or a short call of only the requests it needs. */
export type CallChoice = 'full' | 'short';
/** The byte layout of a call to `name` at a manifest's height, full or short, and of its answer. */
export interface CallLayout {
    readonly name: string;
    /** The manifest's height: the height the route names. */
    readonly height: number;
    /** N: the name's tables. */
    readonly tables: number;
    /** R: requests to each table in a full call, ⌈`callRequests` / N⌉; the most a short call sends to one. */
    readonly requestsPerTable: number;
    /**
     * The requests to each table k, in table order: R each in the full call, from 0 to R (one at least in all) in a short
     * one.
     */
    readonly counts: readonly number[];
    /** Whether this is the full call: R requests to every table. */
    readonly full: boolean;
    /** The requests in all: N × R in the full call, the sum of the counts in a short one. */
    readonly requests: number;
    /** The rows and the served columns of every table of the name. */
    readonly rows: number;
    readonly cols: number;
    /** Bytes of one request: `requestBytes(profile, rows)`. */
    readonly requestBytes: number;
    /** Bytes of one answer: `answerBytes(profile, cols)`. */
    readonly answerBytes: number;
    /** Bytes of the call's body: `requests` × `requestBytes`. */
    readonly bodyBytes: number;
    /** Bytes of the answer's body: `requests` × `answerBytes`. */
    readonly answerBodyBytes: number;
}
/** A short call's counts that do not fit the name at the height: the route's `bad-call`. */
export declare class CallCountsError extends RangeError {
    readonly name = "CallCountsError";
}
/**
 * The layout of a call to `name` at the manifest's height: the full call, or with `counts` (one a table, in table
 * order) the short call that sends that many requests to each table. Throws a `RangeError` for a name with no table,
 * and a {@link CallCountsError} for counts that are not one a table, each from 0 to R, one at least in all.
 */
export declare function callLayout(manifest: Manifest, name: string, counts?: readonly number[]): CallLayout;
/**
 * The `counts` parameter a short call's route carries (`2,0,1`); undefined for the full call, which names none. A short
 * call of R requests to every table is the full call itself.
 */
export declare function countsParameter(layout: CallLayout): string | undefined;
/** The bytes of request i of table k in the call's body. */
export declare function requestRange(layout: CallLayout, table: number, i: number): Range;
/** The bytes of answer i of table k in the answer's body. */
export declare function answerRange(layout: CallLayout, table: number, i: number): Range;
/** The limits a query route declares once for every shape a profile admits. */
export interface CallLimits {
    /** The most requests one call holds for up to `maxTables` tables: the largest N × ⌈`callRequests` / N⌉. */
    readonly requests: number;
    /** That many requests to a table of `maxRows` rows: the route's `maxRequestBytes`. */
    readonly maxRequestBytes: number;
    /** That many answers from the widest table (`ring` rows, every other cell in columns): the route's `maxAnswerBytes`. */
    readonly maxAnswerBytes: number;
}
/**
 * The body and answer limits of a query route of `profile`, for names of at most `maxTables` tables. The handler still
 * checks the exact length at the height asked; the limits only bound what the core reads before it.
 */
export declare function callLimits(profile: Profile, maxTables?: number): CallLimits;
/** A body that is not the call its route names, full or short, of its name at its height: the route's `bad-call`. */
export declare class CallLengthError extends RangeError {
    readonly name = "CallLengthError";
    /** The length that call has. */
    readonly expected: number;
    constructor(layout: CallLayout);
}
/** A call's body split by table: each table's requests, one view of the body. */
export interface SplitCall {
    readonly layout: CallLayout;
    /** Per table k, its `counts[k]` requests laid end to end: a view of the body, not a copy; empty for a table not asked. */
    readonly tables: readonly Uint8Array[];
}
/**
 * The server's half: checks `body` is the call to `name` at the manifest's height, the full call or with `counts` the
 * short one (a {@link CallCountsError} or {@link CallLengthError} otherwise, before any work), and gives each table its
 * requests as one view of the body. It reads the body's length, the counts and the manifest, nothing of a request.
 */
export declare function splitCall(manifest: Manifest, name: string, body: Uint8Array, counts?: readonly number[]): SplitCall;
/**
 * The server's half: the answer's body from each table's answers, in table order, `counts[k]` answers of table k (none
 * for a table the call does not ask). An answer buffer of another length, or another count of tables, is a failure of
 * the server (a plain `Error`), never sent.
 */
export declare function joinAnswers(layout: CallLayout, answers: readonly Uint8Array[]): Uint8Array;
/** A row a wallet reads: its table k and its row, from `placeKey` (a nullifier's key is its entry's position). */
export interface RowRead {
    readonly table: number;
    readonly row: number;
}
/** One request of a planned call: its table, the row it asks, and whether it is one of the wallet's reads. */
export interface PlannedRequest {
    readonly table: number;
    readonly row: number;
    /** A row the wallet reads; a dummy otherwise. */
    readonly real: boolean;
}
/** One call a wallet sends: its layout, each table's setup inputs, and its requests in the body's order. */
export interface PlannedCall {
    readonly layout: CallLayout;
    /** Table k's setup inputs, `setupInputs(manifest, name, k)`. */
    readonly setups: readonly SetupInputs[];
    /** Table 0's requests, then table 1's, up to table N − 1's: `layout.counts[k]` of table k. */
    readonly requests: readonly PlannedRequest[];
}
/** A uniform integer in [0, `bound`). */
export type RandomSource = (bound: number) => number;
/**
 * Uniform integers from the platform's cryptographic source (`crypto.getRandomValues`, in Node.js and in browsers), by
 * rejection: a draw at or above the largest multiple of `bound` below 2^32 is drawn again.
 */
export declare const cryptoRandom: RandomSource;
/**
 * The calls a wallet sends to `name` at the manifest's height to read `reads`, each table and row once and at most R
 * rows of a table a call, so as many calls as the largest ⌈rows of table k / R⌉:
 *
 * - `"full"`: every call is the full call, N × R requests whatever the reads: in each table's share the wallet's rows
 *   first, then dummies, each a row drawn from [0, `rows`) by `random`. A wallet with nothing to read still sends one.
 * - `"short"`: each call holds the wallet's rows alone, table by table, and no dummy (`random` is not called); a wallet
 *   with nothing to read sends none. The route carries each call's `countsParameter`.
 */
export declare function planCalls(manifest: Manifest, name: string, reads: readonly RowRead[], call: CallChoice, random?: RandomSource): PlannedCall[];
/** A request the scheme built: its bytes, and whatever the scheme keeps to decode its answer. */
export interface BuiltRequest {
    readonly bytes: Uint8Array;
}
/**
 * The wallet's seam to the IPIR+SP scheme: one request for `row` of a table whose setup inputs are `setup`. The same
 * function builds a wallet's request and a dummy, so the two differ in nothing the table layer writes.
 */
export interface RequestScheme<R extends BuiltRequest = BuiltRequest> {
    request(setup: SetupInputs, row: number): R | Promise<R>;
}
/** A call ready to send: its body, and the scheme's request for each planned request, in the same order. */
export interface AssembledCall<R extends BuiltRequest = BuiltRequest> {
    readonly plan: PlannedCall;
    readonly body: Uint8Array;
    readonly requests: readonly R[];
}
/**
 * The body of `plan`: each planned request built by `scheme`, laid out in the body's order. A request of another length
 * than the layout's is a failure of the scheme (a plain `Error`).
 */
export declare function assembleCall<R extends BuiltRequest>(plan: PlannedCall, scheme: RequestScheme<R>): Promise<AssembledCall<R>>;
/** The answer to one planned request. */
export interface PlannedAnswer extends PlannedRequest {
    /** Its answer's bytes: a view of the answer's body. */
    readonly answer: Uint8Array;
}
/**
 * The answer of each planned request of `plan`, in the plan's order, from the answer's body; a wallet keeps those whose
 * `real` is set. Throws a `RangeError` for an answer of another length than the layout's.
 */
export declare function splitAnswers(plan: PlannedCall, answer: Uint8Array): PlannedAnswer[];
