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
import { type Manifest, type SyncModule } from '../lib/umbradb.js';
import type { Meter } from './meter.js';
/** The most bytes a file route of a sync module answers at once (`FILE_READ_BYTES`). */
export declare const FILE_READ_BYTES: number;
/** A file read answered `412`: the file moved on since the `ETag` the read named in `If-Match`. */
export declare class MovedOn extends Error {
    readonly name = "MovedOn";
    readonly file: string;
    constructor(file: string);
}
/**
 * A file shorter than the bytes the wallet holds: a `416` whose `Content-Range` gives a size below the byte asked, or
 * an answer that ends the file there. The file is not the one the wallet holds (another chain, a new ledger era, a
 * server behind another): nothing is appended, and the wallet reads the manifest.
 */
export declare class FileShrank extends Error {
    readonly name = "FileShrank";
    readonly file: string;
    readonly held: number;
    readonly size: number;
    /** The server's height the answer carried (`X-Umbra-Height`). */
    readonly height: number | undefined;
    constructor(file: string, held: number, size: number, height?: number);
}
/** A refusal of a sync module: `{ code, message, latest, manifest }` with its status. */
export declare class Refusal extends Error {
    readonly name = "Refusal";
    readonly status: number;
    readonly code: string;
    readonly latest: number | null;
    readonly manifestRoute: string | undefined;
    readonly retryAfterSeconds: number | undefined;
    /** The server's committed height the refusal carried (`X-Umbra-Height`), when it carried one. */
    readonly served: number | undefined;
    constructor(status: number, code: string, message: string, latest: number | null, manifestRoute: string | undefined, retryAfterSeconds: number | undefined, served?: number);
}
/**
 * A read as of a height above the server's committed height (`409 height-ahead` whose `X-Umbra-Height` is below the
 * height asked), from a client that does not wait beyond it: the height was a topic message's, which may name a height
 * no server reached. The update takes the server's own height.
 */
export declare class TargetAhead extends Error {
    readonly name = "TargetAhead";
    readonly target: number;
    /** The server's committed height. */
    readonly served: number;
    constructor(target: number, served: number);
}
/** The waits before a read refused `409 height-ahead` is asked again, as multiples of the first: then every tenth. */
export declare const HEIGHT_AHEAD_STEPS: readonly number[];
/** The wait before the `waits`-th asking again (from 0) of a read refused `409 height-ahead`, in ms. */
export declare const heightAheadWait: (firstMs: number, waits: number) => number;
/** A read as of a height: the height, and how it waits while the server has not reached it. */
export interface AsOf {
    readonly height: number;
    /** Called with what the read waits for (`409 height-ahead`). */
    readonly onWait?: (text: string) => void;
    /** The first wait after a `409 height-ahead`, in ms (1,000 by default). */
    readonly waitMs?: number;
}
export interface ModuleClientOptions {
    /**
     * Whether a read as of a height above the server's committed height is asked again until served (the default: a
     * height the server itself gave, or the files' own). False for a missed topic message's height: such a `409` throws
     * {@link TargetAhead} at once.
     */
    readonly waitsBeyondCommitted?: boolean;
}
/** An error of UmbraDB's own, `{ error: { code, message } }`, or an answer the wallet cannot read. */
export declare class ServerError extends Error {
    readonly name = "ServerError";
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string);
}
/** What a tail read brought. */
export interface Tail {
    /** The byte of the file the read began at. */
    readonly from: number;
    /** The bytes from `from` to the file's end (or to `to` for a closed read); none when there was nothing new. */
    readonly bytes: Uint8Array;
    /** The file's size, from the last answer's `Content-Range`, or the length of a `200`. */
    readonly size: number;
    /** The last answer's `ETag`, without its quotes; undefined when it gave none, or a weak one. */
    readonly etag: string | undefined;
    /** Whether the last answer reached the file's end: then `etag` is the `ETag` of the file as the wallet's copy ends. */
    readonly reachedEnd: boolean;
    /** The requests it took. */
    readonly answers: number;
    /** The highest `X-Umbra-Height` of its answers: the server's height, the wallet's block clock off the topic. */
    readonly height: number | undefined;
}
export interface TailOptions {
    /**
     * The target height T: the file as of T (`GET /<module>/<T>/file/<name>`), every answer with T's size and `etag`.
     * Absent: the latest state (`GET /<module>/file/<name>`). A height the server has not reached (`409 height-ahead`) is
     * asked again until served, after 1, 2, 4 and 8 seconds, then every 10.
     */
    readonly height?: number;
    /** Called with what a read as of a height waits for (`409 height-ahead`). */
    readonly onWait?: (text: string) => void;
    /** The first wait after a `409 height-ahead`, in ms (1,000 by default). */
    readonly waitMs?: number;
    /** The file's entry size: the bytes a read brings, all its answers together, are whole entries or none is kept. */
    readonly align?: number;
    /** A closed read: the bytes up to `to` (excluded) and no further, for a file brought to a manifest's counts. */
    readonly to?: number;
    /** `spends`: each range after the first names the first answer's `ETag` in `If-Match`; a `412` throws {@link MovedOn}. */
    readonly pinAfterFirst?: boolean;
}
/** An entity tag as a header gives it: the opaque tag of a strong one, undefined for a weak one or none. */
export declare function strongTag(header: string | null): string | undefined;
/** `bytes <first>-<last>/<size>` of a `206`, or undefined for any other form. */
export declare function partialRange(header: string | null): {
    first: number;
    last: number;
    size: number;
} | undefined;
/** The size a `416`'s `Content-Range` gives (`bytes`, a star, a slash and the size), or undefined for any other form. */
export declare function unsatisfiedSize(header: string | null): number | undefined;
export declare class ModuleClient {
    #private;
    /** Whether a read as of a height above the server's committed height is waited for ({@link ModuleClientOptions}). */
    readonly waitsBeyondCommitted: boolean;
    readonly module: SyncModule;
    /** The module's area: the first part of every one of its routes (`/shielded/…`, `/dust/…`). */
    readonly area: 'shielded' | 'dust';
    constructor(base: string, module: SyncModule, fetcher: typeof fetch, meter: Meter, options?: ModuleClientOptions);
    /**
     * The server's height now: the `X-Umbra-Height` of a `416` to a range no file reaches, on the latest route of
     * `file/<name>`. No byte of a file is taken from it: an update takes it as its target height T, and reads every file
     * as of T.
     */
    serverHeight(name: string): Promise<number>;
    /**
     * The latest manifest, parsed and checked (`parseManifest`). An update or a sync never reads it (the files set the
     * height); only the read of where coins were spent, on demand, does.
     */
    latestManifest(): Promise<Manifest>;
    /**
     * The manifest of a height of the window (`GET /<module>/<height>/manifest`): an update's, of the height its files
     * were read at. A height not served yet is refused `409 height-ahead`, one that left the window `410 height-gone`.
     */
    manifestAt(height: number, genesis?: string): Promise<Manifest>;
    /**
     * Bytes [start, end) of `file/<name>` under the `etag` of the manifest that gave `end` (`generation-paths`, changed
     * in place), in ranges of at most 8 MiB that end on a multiple of `align`, each with that `etag` in `If-Match`. With
     * `asOf`, the file as of that height (`GET /<module>/<height>/file/<name>`), the manifest's height: a height the
     * server has not reached is asked again until served. Throws {@link MovedOn} on `412`.
     */
    fileRange(name: string, start: number, end: number, etag: string, align?: number, asOf?: AsOf): Promise<Uint8Array>;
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
    tail(name: string, from: number, options?: TailOptions): Promise<Tail>;
    /** One column block's masks at a height (no `If-Match`: the route has no `ETag`). */
    masks(height: number, name: string, table: number, block: number, genesis: string): Promise<Uint8Array>;
    /** A call to a name's tables at a height: the body is the requests, the answer one answer a request. */
    query(height: number, name: string, genesis: string, body: Uint8Array, counts?: string): Promise<Uint8Array>;
    /**
     * The core's ledger parameters route (`common/parameters.md`): the parameters in force after the block at `height`,
     * or after the latest committed block. A public read: it names a height, never anything of the wallet.
     */
    parameters(height?: number): Promise<Record<string, unknown>>;
}
