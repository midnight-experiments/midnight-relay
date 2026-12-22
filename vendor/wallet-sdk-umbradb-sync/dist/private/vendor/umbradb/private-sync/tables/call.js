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
import { setupInputs, tablesOf } from './derive.js';
import { requestsPerTable } from './placement.js';
import { answerBytes, checkCount, requestBytes } from './profile.js';
/** The most tables of one name a query route's limits are declared for; a sync module publishes no more. */
export const MAX_CALL_TABLES = 8;
/** A short call's counts that do not fit the name at the height: the route's `bad-call`. */
export class CallCountsError extends RangeError {
    name = 'CallCountsError';
}
/**
 * The layout of a call to `name` at the manifest's height: the full call, or with `counts` (one a table, in table
 * order) the short call that sends that many requests to each table. Throws a `RangeError` for a name with no table,
 * and a {@link CallCountsError} for counts that are not one a table, each from 0 to R, one at least in all.
 */
export function callLayout(manifest, name, counts) {
    const t = tablesOf(manifest, name);
    const perTable = requestsPerTable(manifest.profile, t.tables);
    const each = counts === undefined ? Array.from({ length: t.tables }, () => perTable) : [...counts];
    const fits = each.length === t.tables &&
        each.every((c) => Number.isSafeInteger(c) && c >= 0 && c <= perTable) &&
        each.some((c) => c > 0);
    if (!fits) {
        throw new CallCountsError(`a short call to ${name} at height ${manifest.height} names the requests of its ${t.tables} tables, from 0 to ${perTable} each and one at least`);
    }
    const requests = each.reduce((sum, c) => sum + c, 0);
    const request = requestBytes(manifest.profile, t.rows);
    const answer = answerBytes(manifest.profile, t.cols);
    return Object.freeze({
        name,
        height: manifest.height,
        tables: t.tables,
        requestsPerTable: perTable,
        counts: Object.freeze(each),
        full: each.every((c) => c === perTable),
        requests,
        rows: t.rows,
        cols: t.cols,
        requestBytes: request,
        answerBytes: answer,
        bodyBytes: requests * request,
        answerBodyBytes: requests * answer,
    });
}
/** The requests before table k's in the call's order: the counts of tables 0 to k − 1. */
const before = (layout, table) => layout.counts.slice(0, table).reduce((sum, c) => sum + c, 0);
/** The place of request (or answer) i of table k in the call's order: the requests of the tables before k, then i. */
function indexOf(layout, table, i) {
    if (!Number.isSafeInteger(table) || table < 0 || table >= layout.tables)
        throw new RangeError(`${layout.name} has no table ${table} of ${layout.tables}`);
    const count = layout.counts[table];
    if (!Number.isSafeInteger(i) || i < 0 || i >= count) {
        throw new RangeError(layout.full
            ? `a call has ${layout.requestsPerTable} requests to each table of ${layout.name}, no request ${i}`
            : `this call has ${count} requests to table ${table} of ${layout.name}, no request ${i}`);
    }
    return before(layout, table) + i;
}
/**
 * The `counts` parameter a short call's route carries (`2,0,1`); undefined for the full call, which names none. A short
 * call of R requests to every table is the full call itself.
 */
export function countsParameter(layout) {
    return layout.full ? undefined : layout.counts.join(',');
}
/** The bytes of request i of table k in the call's body. */
export function requestRange(layout, table, i) {
    const at = indexOf(layout, table, i) * layout.requestBytes;
    return [at, at + layout.requestBytes];
}
/** The bytes of answer i of table k in the answer's body. */
export function answerRange(layout, table, i) {
    const at = indexOf(layout, table, i) * layout.answerBytes;
    return [at, at + layout.answerBytes];
}
/**
 * The body and answer limits of a query route of `profile`, for names of at most `maxTables` tables. The handler still
 * checks the exact length at the height asked; the limits only bound what the core reads before it.
 */
export function callLimits(profile, maxTables = MAX_CALL_TABLES) {
    checkCount(maxTables, 'the most tables', 1);
    let requests = 0;
    for (let n = 1; n <= maxTables; n++)
        requests = Math.max(requests, n * requestsPerTable(profile, n));
    const widest = Math.floor(profile.maxCells / profile.ring / profile.ring) * profile.ring;
    return Object.freeze({
        requests,
        maxRequestBytes: requests * requestBytes(profile, profile.maxRows),
        maxAnswerBytes: requests * answerBytes(profile, widest),
    });
}
/** A body that is not the call its route names, full or short, of its name at its height: the route's `bad-call`. */
export class CallLengthError extends RangeError {
    name = 'CallLengthError';
    /** The length that call has. */
    expected;
    constructor(layout) {
        super(`${layout.full ? 'a call' : 'this short call'} to ${layout.name} at height ${layout.height} is ${layout.bodyBytes} bytes: ${layout.requests} requests of ${layout.requestBytes}`);
        this.expected = layout.bodyBytes;
    }
}
/**
 * The server's half: checks `body` is the call to `name` at the manifest's height, the full call or with `counts` the
 * short one (a {@link CallCountsError} or {@link CallLengthError} otherwise, before any work), and gives each table its
 * requests as one view of the body. It reads the body's length, the counts and the manifest, nothing of a request.
 */
export function splitCall(manifest, name, body, counts) {
    const layout = callLayout(manifest, name, counts);
    if (body.byteLength !== layout.bodyBytes)
        throw new CallLengthError(layout);
    const tables = layout.counts.map((count, k) => {
        const at = before(layout, k) * layout.requestBytes;
        return body.subarray(at, at + count * layout.requestBytes);
    });
    return Object.freeze({ layout, tables: Object.freeze(tables) });
}
/**
 * The server's half: the answer's body from each table's answers, in table order, `counts[k]` answers of table k (none
 * for a table the call does not ask). An answer buffer of another length, or another count of tables, is a failure of
 * the server (a plain `Error`), never sent.
 */
export function joinAnswers(layout, answers) {
    if (answers.length !== layout.tables) {
        throw new Error(`a call to ${layout.name} is answered by ${layout.tables} tables, got ${answers.length} answers`);
    }
    const out = new Uint8Array(layout.answerBodyBytes);
    answers.forEach((answer, k) => {
        const count = layout.counts[k];
        if (!(answer instanceof Uint8Array) || answer.byteLength !== count * layout.answerBytes) {
            const got = answer instanceof Uint8Array ? `${answer.byteLength} bytes` : 'no bytes';
            throw new Error(`table ${k} of ${layout.name} answered ${got}, not ${count} answers of ${layout.answerBytes} bytes`);
        }
        out.set(answer, before(layout, k) * layout.answerBytes);
    });
    return out;
}
const U32 = 2 ** 32;
/**
 * Uniform integers from the platform's cryptographic source (`crypto.getRandomValues`, in Node.js and in browsers), by
 * rejection: a draw at or above the largest multiple of `bound` below 2^32 is drawn again.
 */
export const cryptoRandom = (bound) => {
    if (!Number.isSafeInteger(bound) || bound < 1 || bound > U32)
        throw new RangeError(`a bound is an integer from 1 to 2^32, got ${bound}`);
    const limit = U32 - (U32 % bound);
    const word = new Uint32Array(1);
    for (;;) {
        globalThis.crypto.getRandomValues(word);
        if (word[0] < limit)
            return word[0] % bound;
    }
};
/**
 * The calls a wallet sends to `name` at the manifest's height to read `reads`, each table and row once and at most R
 * rows of a table a call, so as many calls as the largest ⌈rows of table k / R⌉:
 *
 * - `"full"`: every call is the full call, N × R requests whatever the reads: in each table's share the wallet's rows
 *   first, then dummies, each a row drawn from [0, `rows`) by `random`. A wallet with nothing to read still sends one.
 * - `"short"`: each call holds the wallet's rows alone, table by table, and no dummy (`random` is not called); a wallet
 *   with nothing to read sends none. The route carries each call's `countsParameter`.
 */
export function planCalls(manifest, name, reads, call, random = cryptoRandom) {
    if (call !== 'full' && call !== 'short')
        throw new RangeError(`a call is "full" or "short", not ${String(call)}`);
    const layout = callLayout(manifest, name);
    const { tables, requestsPerTable: r, rows } = layout;
    const wanted = Array.from({ length: tables }, () => []);
    const seen = new Set();
    for (const { table, row } of reads) {
        if (!Number.isSafeInteger(table) || table < 0 || table >= tables)
            throw new RangeError(`${name} has ${tables} tables at height ${manifest.height}, no table ${table}`);
        if (!Number.isSafeInteger(row) || row < 0 || row >= rows)
            throw new RangeError(`${name}'s tables have ${rows} rows at height ${manifest.height}, no row ${row}`);
        const key = table * rows + row;
        if (seen.has(key))
            continue;
        seen.add(key);
        wanted[table].push(row);
    }
    const setups = Object.freeze(Array.from({ length: tables }, (_, k) => setupInputs(manifest, name, k)));
    const needed = Math.max(0, ...wanted.map((own) => Math.ceil(own.length / r)));
    const calls = call === 'full' ? Math.max(1, needed) : needed;
    const planned = [];
    for (let c = 0; c < calls; c++) {
        const requests = [];
        const shares = wanted.map((own) => own.slice(c * r, (c + 1) * r));
        shares.forEach((own, k) => {
            for (const row of own)
                requests.push(Object.freeze({ table: k, row, real: true }));
            if (call === 'short')
                return;
            for (let i = own.length; i < r; i++) {
                const row = random(rows);
                if (!Number.isSafeInteger(row) || row < 0 || row >= rows)
                    throw new RangeError(`the random source gave ${row}, not an integer in [0, ${rows})`);
                requests.push(Object.freeze({ table: k, row, real: false }));
            }
        });
        const shape = call === 'full'
            ? layout
            : callLayout(manifest, name, shares.map((own) => own.length));
        planned.push(Object.freeze({ layout: shape, setups, requests: Object.freeze(requests) }));
    }
    return planned;
}
/**
 * The body of `plan`: each planned request built by `scheme`, laid out in the body's order. A request of another length
 * than the layout's is a failure of the scheme (a plain `Error`).
 */
export async function assembleCall(plan, scheme) {
    const { layout } = plan;
    const body = new Uint8Array(layout.bodyBytes);
    const built = [];
    for (const [i, { table, row }] of plan.requests.entries()) {
        const request = await scheme.request(plan.setups[table], row);
        const bytes = request?.bytes;
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== layout.requestBytes) {
            const got = bytes instanceof Uint8Array ? `${bytes.byteLength} bytes` : 'no bytes';
            throw new Error(`the scheme built a request of ${got} for ${layout.name}, not ${layout.requestBytes}`);
        }
        body.set(bytes, i * layout.requestBytes);
        built.push(request);
    }
    return Object.freeze({ plan, body, requests: Object.freeze(built) });
}
/**
 * The answer of each planned request of `plan`, in the plan's order, from the answer's body; a wallet keeps those whose
 * `real` is set. Throws a `RangeError` for an answer of another length than the layout's.
 */
export function splitAnswers(plan, answer) {
    const { layout } = plan;
    if (answer.byteLength !== layout.answerBodyBytes) {
        throw new RangeError(`an answer to a call to ${layout.name} at height ${layout.height} is ${layout.answerBodyBytes} bytes, got ${answer.byteLength}`);
    }
    return plan.requests.map((request, i) => Object.freeze({ ...request, answer: answer.subarray(i * layout.answerBytes, (i + 1) * layout.answerBytes) }));
}
