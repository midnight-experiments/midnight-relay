/**
 * The wallet's requests to one sync module of an UmbraDB server: the manifest routes, the file routes by byte range,
 * the masks route and the query route, with the refusals each gives. Every request is counted by the meter. No request
 * carries a key, a position or an index: a route names a module, a height, a name, a table and a block, and a file read
 * names a byte range that depends on the bytes the wallet holds and on the manifests alone.
 *
 * A file is read by its tail (`docs/private-sync/common/public-files.md`, "Reading a file's tail"): `Range:
 * bytes=<held>-` with no `If-Match`, `Content-Range` read on every `206`, again from the byte after the last received
 * until an answer reaches the file's end. `spends`, whose last chunk is rewritten, names the first answer's `ETag` in
 * `If-Match` on the further ranges of one read; `generation-paths`, changed in place, is read as of the target height
 * with the manifest's `etag` in `If-Match` (`fileRange`).
 */
import { IPIR_SP_1, parseManifest } from '../lib/umbradb.js';
/** The most bytes a file route of a sync module answers at once (`FILE_READ_BYTES`). */
export const FILE_READ_BYTES = 8 * 1024 * 1024;
/** A file read answered `412`: the file moved on since the `ETag` the read named in `If-Match`. */
export class MovedOn extends Error {
    name = 'MovedOn';
    file;
    constructor(file) {
        super(`${file} moved on since the etag the read named`);
        this.file = file;
    }
}
/**
 * A file shorter than the bytes the wallet holds: a `416` whose `Content-Range` gives a size below the byte asked, or
 * an answer that ends the file there. The file is not the one the wallet holds (another chain, a new ledger era, a
 * server behind another): nothing is appended, and the wallet reads the manifest.
 */
export class FileShrank extends Error {
    name = 'FileShrank';
    file;
    held;
    size;
    /** The server's height the answer carried (`X-Umbra-Height`). */
    height;
    constructor(file, held, size, height) {
        super(`file/${file} holds ${size} bytes, fewer than the ${held} the wallet holds`);
        this.file = file;
        this.held = held;
        this.size = size;
        this.height = height;
    }
}
/** A refusal of a sync module: `{ code, message, latest, manifest }` with its status. */
export class Refusal extends Error {
    name = 'Refusal';
    status;
    code;
    latest;
    manifestRoute;
    retryAfterSeconds;
    /** The server's committed height the refusal carried (`X-Umbra-Height`), when it carried one. */
    served;
    constructor(status, code, message, latest, manifestRoute, retryAfterSeconds, served) {
        super(`${status} ${code}: ${message}`);
        this.status = status;
        this.code = code;
        this.latest = latest;
        this.manifestRoute = manifestRoute;
        this.retryAfterSeconds = retryAfterSeconds;
        this.served = served;
    }
}
/**
 * A read as of a height above the server's committed height (`409 height-ahead` whose `X-Umbra-Height` is below the
 * height asked), from a client that does not wait beyond it: the height was a topic message's, which may name a height
 * no server reached. The update takes the server's own height.
 */
export class TargetAhead extends Error {
    name = 'TargetAhead';
    target;
    /** The server's committed height. */
    served;
    constructor(target, served) {
        super(`height ${target} is above the server's committed height ${served}`);
        this.target = target;
        this.served = served;
    }
}
/** The waits before a read refused `409 height-ahead` is asked again, as multiples of the first: then every tenth. */
export const HEIGHT_AHEAD_STEPS = [1, 2, 4, 8, 10];
/** The wait before the `waits`-th asking again (from 0) of a read refused `409 height-ahead`, in ms. */
export const heightAheadWait = (firstMs, waits) => firstMs * HEIGHT_AHEAD_STEPS[Math.min(waits, HEIGHT_AHEAD_STEPS.length - 1)];
/** An error of UmbraDB's own, `{ error: { code, message } }`, or an answer the wallet cannot read. */
export class ServerError extends Error {
    name = 'ServerError';
    status;
    code;
    constructor(status, code, message) {
        super(`${status} ${code}: ${message}`);
        this.status = status;
        this.code = code;
    }
}
/** An entity tag as a header gives it: the opaque tag of a strong one, undefined for a weak one or none. */
export function strongTag(header) {
    const match = header === null ? null : /^\s*"([^"]*)"\s*$/.exec(header);
    return match === null ? undefined : match[1];
}
/** `bytes <first>-<last>/<size>` of a `206`, or undefined for any other form. */
export function partialRange(header) {
    const match = header === null ? null : /^\s*bytes\s+(\d+)-(\d+)\/(\d+)\s*$/.exec(header);
    if (match === null)
        return undefined;
    const [first, last, size] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (![first, last, size].every(Number.isSafeInteger) || last < first || last >= size)
        return undefined;
    return { first, last, size };
}
/** The size a `416`'s `Content-Range` gives (`bytes`, a star, a slash and the size), or undefined for any other form. */
export function unsatisfiedSize(header) {
    const match = header === null ? null : /^\s*bytes\s+\*\/(\d+)\s*$/.exec(header);
    const size = match === null ? Number.NaN : Number(match[1]);
    return Number.isSafeInteger(size) ? size : undefined;
}
function concat(parts) {
    if (parts.length === 1)
        return parts[0];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}
async function failure(response, what) {
    const text = await response.text();
    let body;
    try {
        body = JSON.parse(text);
    }
    catch {
        return new ServerError(response.status, 'unreadable', `${what}: ${text.slice(0, 200)}`);
    }
    const b = body;
    if (typeof b.code === 'string') {
        const retry = Number(response.headers.get('retry-after'));
        const served = Number(response.headers.get('x-umbra-height') ?? Number.NaN);
        return new Refusal(response.status, b.code, typeof b.message === 'string' ? b.message : '', typeof b.latest === 'number' ? b.latest : null, typeof b.manifest === 'string' ? b.manifest : undefined, Number.isFinite(retry) && retry > 0 ? retry : undefined, Number.isSafeInteger(served) && served >= 0 ? served : undefined);
    }
    return new ServerError(response.status, String(b.error?.code ?? 'unknown'), `${what}: ${String(b.error?.message ?? text.slice(0, 200))}`);
}
export class ModuleClient {
    #base;
    #fetch;
    #meter;
    /** Whether a read as of a height above the server's committed height is waited for ({@link ModuleClientOptions}). */
    waitsBeyondCommitted;
    module;
    /** The module's area: the first part of every one of its routes (`/shielded/…`, `/dust/…`). */
    area;
    constructor(base, module, fetcher, meter, options = {}) {
        this.module = module;
        this.area = module === 'mod-shielded' ? 'shielded' : 'dust';
        this.#base = base.replace(/\/+$/, '');
        this.#fetch = fetcher;
        this.#meter = meter;
        this.waitsBeyondCommitted = options.waitsBeyondCommitted ?? true;
    }
    async #send(method, path, init = {}) {
        const started = performance.now();
        for (let attempt = 0;; attempt++) {
            try {
                // `cache` is the browser's: Node's fetch keeps no HTTP cache, and its RequestInit type has no such field.
                const request = {
                    method,
                    ...(init.headers === undefined ? {} : { headers: init.headers }),
                    ...(init.body === undefined ? {} : { body: init.body }),
                    cache: 'no-store',
                };
                const response = await this.#fetch(`${this.#base}/${path}`, request);
                return { response, started };
            }
            catch (error) {
                // A connection the server closed while it sat idle fails the first request sent on it: sent again, twice at most.
                if (attempt >= 2 || !(error instanceof TypeError))
                    throw error;
                await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
            }
        }
    }
    #count(method, path, status, up, down, started) {
        this.#meter.record({
            method,
            path: path.replace(/genesis=[0-9a-f]+/, 'genesis=…'),
            status,
            bytesUp: up,
            bytesDown: down,
            ms: performance.now() - started,
        });
    }
    /**
     * After a `409 height-ahead` to a read as of `asOf.height`: throws {@link TargetAhead} for a client that does not wait
     * beyond the server's committed height when the refusal's `X-Umbra-Height` is below the height asked; else waits the
     * next of {@link HEIGHT_AHEAD_STEPS}, for the same request to be sent again.
     */
    async #waitAhead(refusal, asOf, waits) {
        if (!this.waitsBeyondCommitted && refusal.served !== undefined && refusal.served < asOf.height)
            throw new TargetAhead(asOf.height, refusal.served);
        asOf.onWait?.(`waiting for the server to reach height ${asOf.height}${refusal.latest === null ? '' : ` (it serves ${refusal.latest})`}`);
        await new Promise((resolve) => setTimeout(resolve, heightAheadWait(asOf.waitMs ?? 1000, waits)));
    }
    /** The answer's bytes; with `asOf`, a read as of a height, asked again while the server has not reached it. */
    async #bytes(method, path, init, ok, what, asOf) {
        for (let waits = 0;; waits++) {
            const { response, started } = await this.#send(method, path, init);
            const up = init.body?.byteLength ?? 0;
            if (!ok.includes(response.status)) {
                const error = response.status === 412 ? new MovedOn(what) : await failure(response, what);
                if (response.status === 412)
                    await response.arrayBuffer();
                this.#count(method, path, response.status, up, 0, started);
                if (asOf !== undefined && error instanceof Refusal && error.code === 'height-ahead') {
                    await this.#waitAhead(error, asOf, waits);
                    continue;
                }
                throw error;
            }
            const bytes = new Uint8Array(await response.arrayBuffer());
            this.#count(method, path, response.status, up, bytes.byteLength, started);
            return bytes;
        }
    }
    /**
     * The server's height now: the `X-Umbra-Height` of a `416` to a range no file reaches, on the latest route of
     * `file/<name>`. No byte of a file is taken from it: an update takes it as its target height T, and reads every file
     * as of T.
     */
    async serverHeight(name) {
        const path = `${this.area}/file/${name}`;
        const { response, started } = await this.#send('GET', path, { headers: { range: `bytes=${2 ** 50}-` } });
        await response.arrayBuffer();
        this.#count('GET', path, response.status, 0, 0, started);
        const height = Number(response.headers.get('x-umbra-height') ?? Number.NaN);
        if (!Number.isSafeInteger(height) || height < 0)
            throw new ServerError(response.status, 'no-height', `${path}: the answer names no X-Umbra-Height`);
        return height;
    }
    /**
     * The latest manifest, parsed and checked (`parseManifest`). An update or a sync never reads it (the files set the
     * height); only the read of where coins were spent, on demand, does.
     */
    async latestManifest() {
        const bytes = await this.#bytes('GET', `${this.area}/manifest`, {}, [200], `${this.module}'s manifest`);
        return parseManifest(this.module, new TextDecoder().decode(bytes), [IPIR_SP_1]);
    }
    /**
     * The manifest of a height of the window (`GET /<module>/<height>/manifest`): an update's, of the height its files
     * were read at. A height not served yet is refused `409 height-ahead`, one that left the window `410 height-gone`.
     */
    async manifestAt(height, genesis) {
        const query = genesis === undefined ? '' : `?genesis=${genesis}`;
        const bytes = await this.#bytes('GET', `${this.area}/${height}/manifest${query}`, {}, [200], `${this.module}'s manifest of ${height}`);
        return parseManifest(this.module, new TextDecoder().decode(bytes), [IPIR_SP_1]);
    }
    /**
     * Bytes [start, end) of `file/<name>` under the `etag` of the manifest that gave `end` (`generation-paths`, changed
     * in place), in ranges of at most 8 MiB that end on a multiple of `align`, each with that `etag` in `If-Match`. With
     * `asOf`, the file as of that height (`GET /<module>/<height>/file/<name>`), the manifest's height: a height the
     * server has not reached is asked again until served. Throws {@link MovedOn} on `412`.
     */
    async fileRange(name, start, end, etag, align = 1, asOf) {
        if (end <= start)
            return new Uint8Array(0);
        const out = new Uint8Array(end - start);
        const step = Math.max(align, Math.floor(FILE_READ_BYTES / align) * align);
        const path = asOf === undefined ? `${this.area}/file/${name}` : `${this.area}/${asOf.height}/file/${name}`;
        const what = asOf === undefined ? `file/${name}` : `file/${name} of height ${asOf.height}`;
        for (let at = start; at < end; at += step) {
            const last = Math.min(end, at + step);
            const headers = { range: `bytes=${at}-${last - 1}`, 'if-match': `"${etag}"` };
            const bytes = await this.#bytes('GET', path, { headers }, [206, 200], what, asOf);
            // A whole file answered `200` to a range that covers it is the same bytes; any other length is not this range.
            if (bytes.byteLength !== last - at) {
                throw new ServerError(200, 'wrong-length', `file/${name}: asked bytes ${at} to ${last - 1}, got ${bytes.byteLength} bytes`);
            }
            out.set(bytes, at - start);
        }
        return out;
    }
    /**
     * The tail of `file/<name>` from byte `from`: `Range: bytes=<from>-` (or `bytes=<from>-<to − 1>` for a closed read),
     * no `If-Match`, again from the byte after the last received until an answer reaches the file's end (or `to`).
     *
     * - `206`: `Content-Range` gives what the answer holds and the file's size; an answer that does not begin where it was
     *   asked, or whose length is not its range's, is refused.
     * - `200` (a server or a cache that ignored the range): the whole file, of which the bytes from the byte asked on are
     *   taken.
     * - `416`, whose `Content-Range` gives the file's size after `bytes *` and a slash: a size equal to the byte asked is
     *   nothing new; a smaller one throws {@link FileShrank}.
     * - With `pinAfterFirst` (`spends`), each further range names the first answer's `ETag` in `If-Match`, and a `412`
     *   throws {@link MovedOn}: a block landed between two answers and rewrote the chunk still filling.
     *
     * The bytes of all answers together must be whole entries of `align` bytes; otherwise nothing is returned.
     */
    async tail(name, from, options = {}) {
        const align = options.align ?? 1;
        const to = options.to;
        const path = options.height === undefined ? `${this.area}/file/${name}` : `${this.area}/${options.height}/file/${name}`;
        const what = options.height === undefined ? `file/${name}` : `file/${name} of height ${options.height}`;
        let waits = 0;
        const parts = [];
        let at = from;
        let first;
        let etag;
        let size = from;
        let reachedEnd = false;
        let answers = 0;
        let height;
        while (to === undefined || at < to) {
            const headers = { range: to === undefined ? `bytes=${at}-` : `bytes=${at}-${to - 1}` };
            if (options.pinAfterFirst === true && answers > 0) {
                if (first === undefined)
                    throw new ServerError(206, 'no-etag', `${what}: the first answer gave no ETag to name in If-Match`);
                headers['if-match'] = `"${first}"`;
            }
            const { response, started } = await this.#send('GET', path, { headers });
            answers++;
            const tag = strongTag(response.headers.get('etag'));
            const served = Number(response.headers.get('x-umbra-height') ?? Number.NaN);
            if (Number.isSafeInteger(served) && served >= 0)
                height = Math.max(height ?? 0, served);
            if (response.status === 416) {
                await response.arrayBuffer();
                this.#count('GET', path, 416, 0, 0, started);
                const s = unsatisfiedSize(response.headers.get('content-range'));
                if (s === undefined)
                    throw new ServerError(416, 'no-content-range', `${what}: a 416 to bytes ${at} on with no Content-Range: bytes */<size>`);
                if (s < at)
                    throw new FileShrank(name, at, s, height);
                if (s > at)
                    throw new ServerError(416, 'wrong-range', `${what}: bytes ${at} on refused, though the file holds ${s} bytes`);
                // Nothing at or after the byte asked: the file ends there.
                if (to !== undefined)
                    throw new ServerError(416, 'short-file', `${what} holds ${s} bytes, fewer than the ${to} the manifest names`);
                size = s;
                etag = tag;
                reachedEnd = true;
                break;
            }
            if (response.status === 412) {
                await response.arrayBuffer();
                this.#count('GET', path, 412, 0, 0, started);
                throw new MovedOn(what);
            }
            if (response.status !== 206 && response.status !== 200) {
                const error = await failure(response, what);
                this.#count('GET', path, response.status, 0, 0, started);
                // A height the server has not reached yet: the same range asked again until it is served.
                if (options.height !== undefined && error instanceof Refusal && error.code === 'height-ahead') {
                    answers--;
                    await this.#waitAhead(error, {
                        height: options.height,
                        ...(options.onWait === undefined ? {} : { onWait: options.onWait }),
                        ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
                    }, waits++);
                    continue;
                }
                throw error;
            }
            const body = new Uint8Array(await response.arrayBuffer());
            this.#count('GET', path, response.status, 0, body.byteLength, started);
            first ??= tag;
            etag = tag;
            if (response.status === 200) {
                // The whole file, whatever was asked: the bytes from `at` on (to `to` for a closed read).
                size = body.length;
                if (size < at)
                    throw new FileShrank(name, at, size, height);
                const end = to === undefined ? size : to;
                if (end > size)
                    throw new ServerError(200, 'short-file', `${what} holds ${size} bytes, fewer than the ${end} the manifest names`);
                parts.push(body.subarray(at, end));
                at = end;
                reachedEnd = end === size;
                break;
            }
            const range = partialRange(response.headers.get('content-range'));
            if (range === undefined || range.first !== at || range.last - range.first + 1 !== body.length) {
                throw new ServerError(206, 'wrong-range', `${what}: asked bytes ${at} on, got ${body.length} bytes as ${response.headers.get('content-range') ?? 'no Content-Range'}`);
            }
            if (to !== undefined && range.last >= to)
                throw new ServerError(206, 'wrong-range', `${what}: asked bytes ${at} to ${to - 1}, got up to ${range.last}`);
            parts.push(body);
            size = range.size;
            at = range.last + 1;
            reachedEnd = at === range.size;
            if (reachedEnd) {
                if (to !== undefined && at < to)
                    throw new ServerError(206, 'short-file', `${what} holds ${range.size} bytes, fewer than the ${to} the manifest names`);
                break;
            }
        }
        const bytes = concat(parts);
        if (bytes.length % align !== 0) {
            throw new ServerError(206, 'not-whole-entries', `${what}: ${bytes.length} bytes from byte ${from} are not whole entries of ${align} bytes`);
        }
        return { from, bytes, size, etag, reachedEnd, answers, height };
    }
    /** One column block's masks at a height (no `If-Match`: the route has no `ETag`). */
    masks(height, name, table, block, genesis) {
        return this.#bytes('GET', `${this.area}/${height}/masks/${name}/${table}/${block}?genesis=${genesis}`, {}, [200], `masks of ${name} ${table}/${block}`);
    }
    /** A call to a name's tables at a height: the body is the requests, the answer one answer a request. */
    query(height, name, genesis, body, counts) {
        const path = `${this.area}/${height}/query/${name}?genesis=${genesis}${counts === undefined ? '' : `&counts=${counts}`}`;
        return this.#bytes('POST', path, { headers: { 'content-type': 'application/octet-stream' }, body }, [200], `a call to ${name}`);
    }
    /**
     * The core's ledger parameters route (`common/parameters.md`): the parameters in force after the block at `height`,
     * or after the latest committed block. A public read: it names a height, never anything of the wallet.
     */
    async parameters(height) {
        const path = `chain/parameters${height === undefined ? '' : `?height=${height}`}`;
        const bytes = await this.#bytes('GET', path, {}, [200], height === undefined ? 'the ledger parameters' : `the ledger parameters of height ${height}`);
        return JSON.parse(new TextDecoder().decode(bytes));
    }
}
