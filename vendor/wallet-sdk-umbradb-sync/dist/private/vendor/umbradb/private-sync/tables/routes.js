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
import { CallCountsError, CallLengthError, callLayout, callLimits, joinAnswers, MAX_CALL_TABLES, splitCall, } from './call.js';
import { queryNames, tablesOf } from './derive.js';
import { blockMasksBytes, IPIR_SP_1 } from './profile.js';
import { badCall, heightGone, notFound, notReady, RouteRefused, resolveHeight, } from './refusals.js';
/** A request the scheme refuses (its magic or setup identifier is not the table's, or its padding is not canonical). */
export class BadRequest extends Error {
    name = 'BadRequest';
}
/** The height asked left the window while an answer or a read ran. */
export class HeightLeft extends Error {
    name = 'HeightLeft';
}
/**
 * The name has no table at the height asked, though that height's manifest lists one: it stopped following since. Both
 * routes answer it as a name the manifest does not list, `404 not-found`.
 */
export class NoTable extends Error {
    name = 'NoTable';
}
/** The type of every answer of the two routes. */
export const OCTET_STREAM = 'application/octet-stream';
const servedBytes = (bytes) => ({
    contentType: OCTET_STREAM,
    size: bytes.byteLength,
    read: async (start, end) => bytes.subarray(start, end),
});
/** A height, a name, and the genesis the wallet's files are of. */
const height = z.int().min(0).describe("The height the call is made at: one of the window's.");
const name = z
    .string()
    .min(1)
    .max(64)
    .describe('A name with a table: commitments, nullifiers, paths, first-coins, generation-paths.');
const genesis = z
    .string()
    .regex(/^[0-9a-f]{64}$/, '64 lower-case hex digits')
    .describe("The genesis hash the wallet's files are of, required; another than the server's is 410 chain-changed.");
/** A short call's requests to each table, in table order: whole numbers without leading zeros, between commas. */
const counts = z
    .string()
    .max(512)
    .regex(/^(0|[1-9][0-9]{0,8})(,(0|[1-9][0-9]{0,8})){0,63}$/, 'whole numbers separated by commas, one a table')
    .optional()
    .describe('A short call: its requests to each table of the name, in table order, as 2,0,1; the full call sends none.');
/** The query route's input: its path's parameters, `genesis`, and a short call's `counts`. */
export const QUERY_INPUT = z.object({ height, name, genesis, counts });
/** The masks route's input. */
export const MASKS_INPUT = z.object({
    height,
    name,
    table: z.int().min(0).describe('The table k, from 0 to tables − 1.'),
    block: z.int().min(0).describe('The column block, from 0 to cols / ring − 1.'),
    genesis,
});
/** The manifest of the height asked, or the refusal as the caller's error. */
function resolveOrRefuse(state, input, toError, options) {
    try {
        return resolveHeight(state, { height: input.height, genesis: input.genesis }, options.retryAfter);
    }
    catch (error) {
        if (error instanceof RouteRefused)
            throw toError(error.refusal);
        throw error;
    }
}
/** A manifest of another profile than the route's is a failure of the server: its limits were declared for one. */
function checkProfile(manifest, profile) {
    if (manifest.profile.name !== profile.name) {
        throw new Error(`${manifest.module}'s manifest of height ${manifest.height} is of the profile ${manifest.profile.name}, its routes of ${profile.name}`);
    }
}
/**
 * The error for a seam's rejection: `height-gone` with the state read again for `HeightLeft`, `not-found` for the name
 * at the request's `state` for `NoTable`, `onBadRequest`'s refusal for `BadRequest` when given, the rejection itself (a
 * failure of the server) otherwise.
 */
function seamError(reason, state, served, toError, options, onBadRequest) {
    if (reason instanceof BadRequest && onBadRequest !== undefined)
        return toError(onBadRequest());
    if (reason instanceof NoTable)
        return toError(notFound(state, 'name'));
    if (reason instanceof HeightLeft) {
        const now = served.current();
        return toError(now.latest === undefined ? notReady(now, options.retryAfter) : heightGone(now));
    }
    return reason;
}
/**
 * `POST /:height/query/:name` (see the module comment). Its body limit and answer limit are `callLimits(profile)`: the
 * longest call of up to `maxTables` tables the profile admits; the handler checks the exact length at the height.
 */
export function queryRoute(served, answerer, toError, options = {}) {
    const profile = options.profile ?? IPIR_SP_1;
    const maxTables = options.maxTables ?? MAX_CALL_TABLES;
    const limits = callLimits(profile, maxTables);
    return Object.freeze({
        name: 'query',
        description: 'One call to the tables of a name at a height of the window, full (N × R requests) or short (the counts it names): its requests in, their answers out.',
        input: QUERY_INPUT,
        http: Object.freeze({ method: 'POST', path: '/:height/query/:name' }),
        maxRequestBytes: limits.maxRequestBytes,
        maxAnswerBytes: limits.maxAnswerBytes,
        handle: async (input, body) => {
            const state = served.current();
            const manifest = resolveOrRefuse(state, input, toError, options);
            checkProfile(manifest, profile);
            if (!queryNames(manifest).includes(input.name))
                throw toError(notFound(state, 'name'));
            const { tables } = tablesOf(manifest, input.name);
            if (tables > maxTables) {
                // A module publishes no such name (`servedState` refuses it); its full call could pass the body limit.
                throw new Error(`${input.name} is split into ${tables} tables at height ${manifest.height}, more than the ${maxTables} this query route is declared for`);
            }
            let split;
            try {
                split = splitCall(manifest, input.name, body, input.counts?.split(',').map(Number));
            }
            catch (error) {
                if (error instanceof CallLengthError || error instanceof CallCountsError)
                    throw toError(badCall(state, callLayout(manifest, input.name)));
                throw error;
            }
            // Each asked table's answer, a throw of the seam as a rejection; the first rejection in table order decides. A
            // table a short call does not ask is not called.
            const settled = await Promise.allSettled(split.tables.map(async (requests, table) => split.layout.counts[table] === 0
                ? new Uint8Array(0)
                : answerer.answer({ name: input.name, table, height: manifest.height }, requests)));
            const failed = settled.find((outcome) => outcome.status === 'rejected');
            if (failed !== undefined)
                throw seamError(failed.reason, state, served, toError, options, () => badCall(state));
            return servedBytes(joinAnswers(split.layout, settled.map((outcome) => outcome.value)));
        },
    });
}
/** `GET /:height/masks/:name/:table/:block` (see the module comment). */
export function masksRoute(served, masks, toError, options = {}) {
    const profile = options.profile ?? IPIR_SP_1;
    return Object.freeze({
        name: 'masks',
        description: "One column block's masks of a name's table at a height of the window, whole or by Range.",
        input: MASKS_INPUT,
        http: Object.freeze({ method: 'GET', path: '/:height/masks/:name/:table/:block' }),
        handle: async (input) => {
            const state = served.current();
            const manifest = resolveOrRefuse(state, input, toError, options);
            checkProfile(manifest, profile);
            if (!queryNames(manifest).includes(input.name))
                throw toError(notFound(state, 'name'));
            const t = tablesOf(manifest, input.name);
            if (input.table >= t.tables)
                throw toError(notFound(state, 'table'));
            if (input.block >= t.cols / manifest.profile.ring)
                throw toError(notFound(state, 'block'));
            let bytes;
            try {
                bytes = await masks.masks({
                    name: input.name,
                    table: input.table,
                    block: input.block,
                    height: manifest.height,
                });
            }
            catch (error) {
                throw seamError(error, state, served, toError, options);
            }
            const size = blockMasksBytes(manifest.profile);
            if (!(bytes instanceof Uint8Array) || bytes.byteLength !== size) {
                const got = bytes instanceof Uint8Array ? `${bytes.byteLength} bytes` : 'no bytes';
                throw new Error(`the masks of block ${input.block} of table ${input.table} of ${input.name} at height ${manifest.height} are ${got}, not ${size}`);
            }
            return servedBytes(bytes);
        },
    });
}
