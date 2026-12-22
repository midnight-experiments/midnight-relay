/**
 * The refusals of a sync module's query and masks routes, as plain data a transport writes its own way. Each is a
 * standard HTTP status whose JSON body says where the latest setup data is: `{ code, message, latest, manifest }`,
 * `latest` the newest height served (null before the first) and `manifest` the route of that height's manifest with the
 * module's prefix (the latest-manifest route before the first height). `kind` is what another transport writes: the
 * core's `RouteError` kinds.
 *
 * A height is checked against the module's state in this order, the first that holds answering:
 *
 * | Order | Status | `code`          | Kind                  | Header        | When                                                                                 |
 * | ----- | ------ | --------------- | --------------------- | ------------- | ------------------------------------------------------------------------------------ |
 * | 1     | 503    | `not-ready`     | `unavailable`         | `Retry-After` | No height published since the server started                                         |
 * | 2     | 410    | `chain-changed` | `failed-precondition` |               | The request names another genesis                                                    |
 * | 3     | 410    | `era-changed`   | `failed-precondition` |               | `mod-dust` only: the height is below the era's first                                 |
 * | 4     | 410    | `height-gone`   | `out-of-range`        |               | The height is below the window's oldest                                              |
 * | 5     | 409    | `height-ahead`  | `unavailable`         | `Retry-After` | The height is above the latest                                                       |
 * | 6     | 404    | `not-found`     | `not-found`           |               | A name, table or block the module does not serve at that height                      |
 * | 7     | 400    | `bad-call`      | `invalid-argument`    |               | Counts or a body that are not a call at that height, or a request the scheme refuses |
 *
 * `not-found` is answered in the core's own envelope `{ "error": { "code", "message" } }`, as for a path no route has,
 * so its refusal has no body. A message never repeats what the request sent.
 *
 * A height's file route (`GET /<module>/<height>/file/<name>`) refuses its height the same way, then a name it does not
 * serve (`404`), then {@link FILE_CHANGED}: `410 file-changed`, a file rewritten since that height (`spends`,
 * `generation-paths`), whose bytes of it are no longer kept.
 */
import { type Manifest, type SyncModule } from './manifest.js';
import { type CallLayout } from './call.js';
/** The refusals' codes. */
export type RouteRefusalCode = 'not-ready' | 'chain-changed' | 'era-changed' | 'height-gone' | 'height-ahead' | 'bad-call' | 'not-found' | 'file-changed';
/** The core's `RouteError` kind of each refusal: what a transport other than HTTP writes. */
export type RouteRefusalKind = 'unavailable' | 'failed-precondition' | 'out-of-range' | 'invalid-argument' | 'not-found';
/** One refusal's status, kind and header, as data (the documents are written from it). */
export interface RouteRefusalRule {
    readonly code: RouteRefusalCode;
    readonly status: 400 | 404 | 409 | 410 | 503;
    readonly kind: RouteRefusalKind;
    /** The header it carries besides the core's: `retry-after`, or none. */
    readonly header?: 'retry-after';
    /** Whether its body is the refusals' JSON body; `not-found` is answered in the core's envelope. */
    readonly body: boolean;
}
/** Every refusal, in the order a request is checked: the height's five, then what is not served, then the body. */
export declare const ROUTE_REFUSALS: readonly RouteRefusalRule[];
/** A height's file route's own refusal: the file was rewritten since the height, and its bytes of it are not kept. */
export declare const FILE_CHANGED: RouteRefusalRule;
/** The JSON body of a refusal. */
export interface RouteRefusalBody {
    readonly code: RouteRefusalCode;
    readonly message: string;
    /** The newest height served; null before the first height is published. */
    readonly latest: number | null;
    /** The route of the manifest to read, with the module's prefix. */
    readonly manifest: string;
}
/** A refusal: what an HTTP answer carries, and the kind another transport writes. */
export interface RouteRefusal {
    readonly status: RouteRefusalRule['status'];
    readonly code: RouteRefusalCode;
    readonly kind: RouteRefusalKind;
    readonly message: string;
    /** Headers besides the core's, names in lowercase: `retry-after` for `not-ready` and `height-ahead`. */
    readonly headers: Readonly<Record<string, string>>;
    /** The JSON body; absent for `not-found`, which the core answers in its own envelope. */
    readonly body?: RouteRefusalBody;
}
/** A refusal thrown: `resolveHeight` throws one, and a route turns its `refusal` into the core's error. */
export declare class RouteRefused extends Error {
    readonly name = "RouteRefused";
    readonly refusal: RouteRefusal;
    constructor(refusal: RouteRefusal);
}
/**
 * What a sync module serves at one moment, taken once by a handler so an answer never mixes two publications: the
 * module, its genesis, the window of heights published since the server started (`oldest` to `latest`, both absent
 * before the first), the Dust era's first height, and each height's manifest and manifest route.
 */
export interface ServedState {
    readonly module: SyncModule;
    /** The chain's genesis hash: 64 lower-case hex digits. */
    readonly genesis: string;
    /** The newest height published; absent until the first height is published since a start. */
    readonly latest?: number;
    /** The oldest height of the window; absent with `latest`. */
    readonly oldest?: number;
    /** `mod-dust`: the first height of the ledger era served. */
    readonly eraFirstHeight?: number;
    /** The manifest of a height of the window; undefined for one outside it. */
    manifest(height: number): Manifest | undefined;
    /**
     * The route of a height's manifest with the module's prefix (`/mod-shielded/3605000/manifest`), or of the latest
     * without one (`/mod-shielded/manifest`).
     */
    manifestRoute(height?: number): string;
}
/** Whole seconds a client waits before asking again, sent as `Retry-After`. */
export interface RetryAfter {
    /** After `409 height-ahead`; 2 by default. */
    readonly heightAhead?: number;
    /** After `503 not-ready`; 5 by default. */
    readonly notReady?: number;
}
/** The `Retry-After` values when none are given. */
export declare const DEFAULT_RETRY_AFTER: Required<RetryAfter>;
/** `503 not-ready`: no height is published since the server started. */
export declare function notReady(state: ServedState, retry?: RetryAfter): RouteRefusal;
/** `410 chain-changed`: the request names another genesis than the server's chain. */
export declare function chainChanged(state: ServedState): RouteRefusal;
/** `410 era-changed`: a `mod-dust` height below the first height of the ledger era served. */
export declare function eraChanged(state: ServedState): RouteRefusal;
/** `410 height-gone`: the height is below the window's oldest. */
export declare function heightGone(state: ServedState): RouteRefusal;
/** `409 height-ahead`: the height is above the latest. */
export declare function heightAhead(state: ServedState, retry?: RetryAfter): RouteRefusal;
/**
 * `400 bad-call`: a call that is not one of the name at the height, full or short (`layout`, the full call's, given:
 * the message states the height's calls, never what was sent), or one holding a request the scheme refuses.
 */
export declare function badCall(state: ServedState, layout?: CallLayout): RouteRefusal;
/**
 * `410 file-changed`: a file rewritten since the height asked (`spends`, `generation-paths`), whose bytes of that
 * height are no longer kept. The wallet reads every file as of a newer height, `latest`.
 */
export declare function fileChanged(state: ServedState): RouteRefusal;
/** What a route does not serve at the height: a name with no table, a table, or a column block. */
export type NotServed = 'name' | 'table' | 'block';
/** `404 not-found`, in the core's envelope: a name, table or block the module does not serve at the height. */
export declare function notFound(state: ServedState, what: NotServed): RouteRefusal;
/** What a request names of the state: its height, and its genesis when it sends one. */
export interface HeightAsked {
    readonly height: number;
    /**
     * 64 lower-case hex digits, the genesis the wallet's files are of. The query and masks routes require it; a route a
     * wallet reads before it knows the genesis (a height's manifest) asks without it.
     */
    readonly genesis?: string;
}
/**
 * The manifest of the height asked, or a {@link RouteRefused} with the first refusal that holds, in the order of the
 * module comment. A height inside the window with no manifest is a failure of the server (a plain `Error`).
 */
export declare function resolveHeight(state: ServedState, asked: HeightAsked, retry?: RetryAfter): Manifest;
/** What `servedState` builds a state from. */
export interface ServedWindow {
    readonly module: SyncModule;
    readonly genesis: string;
    /**
     * The route prefix of the module, `/mod-shielded`: its manifests are at `<prefix>/manifest` and
     * `<prefix>/<height>/manifest`.
     */
    readonly prefix: string;
    /** The manifests of the window, one a height; none before the first height is published. */
    readonly manifests: readonly Manifest[];
    /** `mod-dust`: the era's first height; the latest manifest's `eraFirstHeight` when not given. */
    readonly eraFirstHeight?: number;
    /**
     * The most tables a name may be split into: the count the module's query route is declared for (its `maxTables`),
     * `MAX_CALL_TABLES` by default. A call to a name of more tables could be longer than the route's body limit.
     */
    readonly maxTables?: number;
}
/**
 * A frozen {@link ServedState} of the manifests of a window: `latest` and `oldest` their highest and lowest heights.
 * Throws a `RangeError` for a manifest of another module or genesis, two of one height, or one that splits a name into
 * more tables than `maxTables`: a module publishes only what its query route can take.
 */
export declare function servedState(window: ServedWindow): ServedState;
