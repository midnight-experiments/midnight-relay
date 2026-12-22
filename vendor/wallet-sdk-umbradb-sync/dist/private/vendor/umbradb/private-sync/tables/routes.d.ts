/**
 * A sync module's query and masks routes, declared once for both sync modules. The table layer imports nothing of
 * UmbraDB's core, so it returns route objects that fit the core's types structurally (`BinaryQueryRoute`,
 * `BinaryRoute`), and takes from the caller the one function that turns a {@link RouteRefusal} into the error the core
 * answers with. In a sync module:
 *
 *     const toError = (r: RouteRefusal) =>
 *       new RouteError(r.kind, r.code, r.message, { http: { status: r.status, headers: r.headers, body: r.body } });
 *     api.binaryQueryRoute(queryRoute(served, answerer, toError));
 *     api.binaryRoute(masksRoute(served, masks, toError));
 *
 * - `POST /<module>/<height>/query/<name>`: the body is one call (`./call.ts`), the full call, or a short call whose
 *   `counts` parameter names its requests to each table (`2,0,1`); the answer is the call's answers,
 *   `application/octet-stream`, with no `ETag`. The handler takes the module's state once, resolves the height
 *   (`resolveHeight`), answers 404 for a name with no table in that height's manifest, checks the counts and the body's
 *   length against that height's layout (`bad-call` otherwise), gives each table its requests, asks only the tables the
 *   call names, and joins the answers in table order.
 * - `GET /<module>/<height>/masks/<name>/<table>/<block>`: one column block's masks at that height, 14,848 bytes under
 *   `ipir-sp-1`, served whole or by `Range` as any file of the core; 404 for a name with no table, a table at or above
 *   `tables`, or a block at or above `cols` / `ring`. The masks of `nullifiers` are served as any other name's: a sync
 *   does not download them, a wallet reading where a coin was spent does.
 * - Both routes require a `genesis` parameter (64 lower-case hex digits), the genesis the wallet's files are of: a
 *   request that names another than the server's is `410 chain-changed`, and one without it is the core's `400`. A
 *   wallet of a restarted chain is so never answered from the new chain's tables at a height both chains have.
 *
 * **The seams to the IPIR+SP scheme** are interfaces the scheme's layer fills; nothing here imports it:
 * {@link TableAnswerer} for the server's answers, {@link MasksSource} for the masks, and `RequestScheme` (`./call.ts`)
 * for the wallet. A seam that gives bytes of another length is a failure of the server (a plain `Error`, the core's
 * 500), and none of its bytes are sent.
 */
import { z } from 'zod';
import { type Profile } from './profile.js';
import { type RouteRefusal, type RetryAfter, type ServedState } from './refusals.js';
/** What a sync module serves: its state at the moment asked, frozen, so a handler works on one publication. */
export interface Served {
    current(): ServedState;
}
/** Where an answer is made: a name's table at a height. */
export interface TableAt {
    readonly name: string;
    readonly table: number;
    readonly height: number;
}
/** Where a column block's masks are read: a name's table and block at a height. */
export interface BlockAt extends TableAt {
    readonly block: number;
}
/**
 * The server's seam to the IPIR+SP scheme: `requests` is R requests to table `at.table` of `at.name`, laid end to end,
 * to be answered as that table was at `at.height`; it resolves to their R answers laid end to end, in the same order.
 * It may reject with {@link BadRequest} (the scheme refuses a request: `400 bad-call`), {@link HeightLeft} (the height
 * left the window while the answer ran: `410 height-gone`) or {@link NoTable} (the name has no table at that height any
 * more: `404 not-found`). Any other rejection is a failure of the server.
 */
export interface TableAnswerer {
    answer(at: TableAt, requests: Uint8Array): Promise<Uint8Array>;
}
/**
 * The server's seam to a table's masks: one column block's masks at `at.height`, `blockMasksBytes(profile)` bytes with
 * no header. It may reject with {@link HeightLeft} or {@link NoTable}.
 */
export interface MasksSource {
    masks(at: BlockAt): Promise<Uint8Array>;
}
/** A request the scheme refuses (its magic or setup identifier is not the table's, or its padding is not canonical). */
export declare class BadRequest extends Error {
    readonly name = "BadRequest";
}
/** The height asked left the window while an answer or a read ran. */
export declare class HeightLeft extends Error {
    readonly name = "HeightLeft";
}
/**
 * The name has no table at the height asked, though that height's manifest lists one: it stopped following since. Both
 * routes answer it as a name the manifest does not list, `404 not-found`.
 */
export declare class NoTable extends Error {
    readonly name = "NoTable";
}
/** Turns a refusal into the error the core answers with (a `RouteError` in a sync module). */
export type ToError = (refusal: RouteRefusal) => Error;
/** A route's answer, as the core's `BinaryFile`: bytes held in memory, with no `ETag`. */
export interface ServedBytes {
    readonly contentType: string;
    readonly size: number;
    readonly read: (start: number, end: number) => Promise<Uint8Array>;
}
/** The type of every answer of the two routes. */
export declare const OCTET_STREAM = "application/octet-stream";
/** What both routes take beside their seams. */
export interface RouteOptions {
    /** The profile every manifest served is of; `ipir-sp-1` by default. The query route's limits follow from it. */
    readonly profile?: Profile;
    /** The `Retry-After` of `height-ahead` and `not-ready`. */
    readonly retryAfter?: RetryAfter;
    /**
     * The most tables a name is split into, `MAX_CALL_TABLES` by default: the query route's limits are declared for it,
     * and a request to a name of more tables is a failure of the server. Give `servedState` the same count.
     */
    readonly maxTables?: number;
}
/** The query route's input: its path's parameters, `genesis`, and a short call's `counts`. */
export declare const QUERY_INPUT: z.ZodObject<{
    height: z.ZodInt;
    name: z.ZodString;
    genesis: z.ZodString;
    counts: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
/** The masks route's input. */
export declare const MASKS_INPUT: z.ZodObject<{
    height: z.ZodInt;
    name: z.ZodString;
    table: z.ZodInt;
    block: z.ZodInt;
    genesis: z.ZodString;
}, z.core.$strip>;
export type QueryInput = z.output<typeof QUERY_INPUT>;
export type MasksInput = z.output<typeof MASKS_INPUT>;
/** The query route, fitting the core's `BinaryQueryRoute<typeof QUERY_INPUT>`. */
export interface QueryRoute {
    readonly name: 'query';
    readonly description: string;
    readonly input: typeof QUERY_INPUT;
    readonly http: {
        readonly method: 'POST';
        readonly path: '/:height/query/:name';
    };
    readonly maxRequestBytes: number;
    readonly maxAnswerBytes: number;
    readonly handle: (input: QueryInput, body: Uint8Array) => Promise<ServedBytes>;
}
/** The masks route, fitting the core's `BinaryRoute<typeof MASKS_INPUT>`. */
export interface MasksRoute {
    readonly name: 'masks';
    readonly description: string;
    readonly input: typeof MASKS_INPUT;
    readonly http: {
        readonly method: 'GET';
        readonly path: '/:height/masks/:name/:table/:block';
    };
    readonly handle: (input: MasksInput) => Promise<ServedBytes>;
}
/**
 * `POST /:height/query/:name` (see the module comment). Its body limit and answer limit are `callLimits(profile)`: the
 * longest call of up to `maxTables` tables the profile admits; the handler checks the exact length at the height.
 */
export declare function queryRoute(served: Served, answerer: TableAnswerer, toError: ToError, options?: RouteOptions): QueryRoute;
/** `GET /:height/masks/:name/:table/:block` (see the module comment). */
export declare function masksRoute(served: Served, masks: MasksSource, toError: ToError, options?: RouteOptions): MasksRoute;
