/**
 * The wallet's IPIR+SP client over its WebAssembly (`native/ipir-sp/wasm/ipir-sp-client.wasm`, built by
 * `native/ipir-sp/build.sh wasm` and committed with its SHA-256). Web APIs only (`WebAssembly`, `crypto`,
 * `TextDecoder`), so the same code runs in Node, a browser page and a Web Worker; reading the file is the caller's (in
 * Node, `./node.ts`).
 *
 * - `instantiateIpirClient(bytes)`: checks the bytes' SHA-256 against the committed WebAssembly's, compiled into this
 *   layer ({@link IPIR_CLIENT_WASM_SHA256}; another digest may be given, and `sha256: false` skips the check for a
 *   module whose bytes the caller checked), checks its imports and exports, and returns an {@link IpirClient}: one
 *   instance of the module, which holds any number of table clients.
 * - `ipir.client({ rows, cols, masks })` → {@link IpirTableClient}: expands the table's public setup from its shape and
 *   loads its published masks.
 * - `table.request(row)` → `{ bytes, state }`: a request for `row` with fresh randomness; `state` holds its secret and
 *   decodes only an answer that carries these bytes' SHA-256.
 * - `table.decode(state, answer)` → the row's `cols` cells. It frees the state whatever happens: a state decodes once.
 * - `state.free()`, `table.free()`: release their memory in the module (idempotent; freeing a table frees its states). A
 *   state holds its request's secret in the module until it is freed, so a request whose answer never comes is freed by
 *   the caller (or with its table).
 *
 * Decoding checks that an answer names the table's setup and this request; nothing authenticates its body or the masks'
 * contents, so a forged body, or masks of another table of the same setup, decode with no error to other cells. The
 * cells are unauthenticated until the caller checks them (`docs/private-sync/ipir-sp/wasm-client.md`, "What decoding
 * checks").
 *
 * The module's one import, `env.fill_random`, is answered from `crypto.getRandomValues` unless the options give another
 * source (tests only). A refusal, by this layer or by the module, throws an {@link IpirClientError} and leaves the
 * instance usable. A trap in the module (a panic aborts) or a random source that throws leaves the instance unusable:
 * every later call throws, and a new instance must be made.
 */
import { IPIR_CLIENT_WASM_SHA256 } from './wasm-digest.js';
export { IPIR_CLIENT_WASM_SHA256 };
/** Fills `target` with random bytes. */
export type RandomSource = (target: Uint8Array) => void;
/** How an instance is made. */
export interface IpirClientOptions {
    /**
     * The SHA-256 the bytes must have, in hex; by default the committed WebAssembly's, {@link IPIR_CLIENT_WASM_SHA256}.
     * `false` skips the check: for a compiled `WebAssembly.Module`, whose bytes the caller checked, and for tests.
     */
    readonly sha256?: string | false;
    /** Where the module's randomness comes from. By default `crypto.getRandomValues`. For tests only. */
    readonly random?: RandomSource;
}
/** A table a wallet reads: its shape and its published masks. */
export interface IpirTable {
    readonly rows: number;
    readonly cols: number;
    /** The table's published masks, `masksBytes(cols)` bytes. */
    readonly masks: Uint8Array;
}
/** A request: the bytes to send, and the state that decodes their answer. */
export interface IpirRequest {
    readonly bytes: Uint8Array;
    readonly state: IpirRequestState;
}
/** The private state of one request (its secret, inside the module). Opaque. */
export interface IpirRequestState {
    /** Whether it was freed: by itself, by a decode, or with its table client. */
    readonly freed: boolean;
    /** Releases it in the module. Idempotent. */
    free(): void;
}
/** A call this layer or the module refused. The instance stays usable. */
export declare class IpirClientError extends Error {
    readonly name = "IpirClientError";
}
/** The module's exports (`docs/private-sync/ipir-sp/wasm-client.md`). */
export interface IpirClientExports {
    readonly memory: WebAssembly.Memory;
    alloc(len: number): number;
    dealloc(ptr: number, len: number): void;
    request_bytes(rows: number): number;
    response_bytes(cols: number): number;
    masks_bytes(cols: number): number;
    client_new(rows: number, cols: number, masks: number, masksLen: number): number;
    client_free(client: number): void;
    request_new(client: number, row: number, out: number, outLen: number): number;
    request_free(state: number): void;
    decode(client: number, state: number, answer: number, answerLen: number, out: number, outLen: number): number;
    error_ptr(): number;
    error_len(): number;
}
/**
 * What the toolchain exports besides `memory` and {@link IPIR_CLIENT_FUNCTIONS}, which nothing here calls: the two
 * `getrandom` versions' entries to the module's draw (linked by these names) and two linker globals. A module that
 * exports anything else is refused.
 */
export declare const IPIR_CLIENT_TOOLCHAIN_EXPORTS: readonly ["__getrandom_custom", "__getrandom_v03_custom", "__data_end", "__heap_base"];
/** The functions the module must export. */
export declare const IPIR_CLIENT_FUNCTIONS: readonly ["alloc", "dealloc", "request_bytes", "response_bytes", "masks_bytes", "client_new", "client_free", "request_new", "request_free", "decode", "error_ptr", "error_len"];
/**
 * Makes an instance of the client's WebAssembly from its bytes, refused unless they have the expected SHA-256 (by
 * default the committed WebAssembly's), or from a module already compiled, with `sha256: false`: its bytes are the
 * caller's to check.
 */
export declare function instantiateIpirClient(wasm: Uint8Array | ArrayBuffer | WebAssembly.Module, options?: IpirClientOptions): Promise<IpirClient>;
/**
 * One instance of the module, shared by an {@link IpirClient} and its table clients. Internal: made by
 * {@link instantiateIpirClient}.
 */
export declare class IpirInstance {
    #private;
    readonly w: IpirClientExports;
    constructor(exports: IpirClientExports);
    /** Whether an earlier call left the instance unusable. */
    get broken(): boolean;
    /**
     * Runs one call into the module. A refusal passes through; anything else (a trap, a throwing random source) leaves
     * the instance refusing every later call.
     */
    call<T>(body: () => T): T;
    /** The module's message for its last refusal, as an error. */
    refusal(what: string): IpirClientError;
    /** Runs `body` with blocks of the given sizes reserved in the module, released after it returns or is refused. */
    with<T>(sizes: readonly number[], body: (ptrs: readonly number[]) => T): T;
}
/** One instance of the client's WebAssembly. */
export declare class IpirClient {
    #private;
    /** Use {@link instantiateIpirClient}. */
    constructor(instance: IpirInstance);
    /** Opens a table: expands its setup from its shape and loads its published masks. */
    client(table: IpirTable): IpirTableClient;
    /** The module's own lengths for a shape: 0 for a row or column count it refuses. */
    sizes(rows: number, cols: number): {
        requestBytes: number;
        responseBytes: number;
        masksBytes: number;
    };
}
/** A wallet's client of one table. */
export declare class IpirTableClient {
    #private;
    readonly rows: number;
    readonly cols: number;
    /** Use {@link IpirClient.client}. */
    constructor(instance: IpirInstance, table: IpirTable);
    /** Bytes of one request to this table. */
    get requestBytes(): number;
    /** Bytes of one answer from this table. */
    get responseBytes(): number;
    /**
     * Makes a request for `row` with fresh randomness. A row outside the table is refused with a message that gives the
     * table's rows and not the row, the one value a request hides.
     */
    request(row: number): IpirRequest;
    /**
     * Decodes the answer to `state`'s request into the row's `cols` cells, and frees the state, whether it decodes, is
     * refused or fails: its secret is gone after one decode. It refuses an answer of another length, one that names
     * another setup or carries another request's SHA-256, and a state of another table client. Nothing authenticates the
     * answer's body or the masks' contents: a forged body, or masks of another table of the same setup, decode with no
     * error to other cells, so the cells are unauthenticated until the caller checks them (a path against the manifest's
     * root, a record against what the wallet knows). An application must not expose secret-dependent response-validation
     * behaviour to a malicious server.
     */
    decode(state: IpirRequestState, answer: Uint8Array): Uint16Array;
    /** Releases the table client and every request state it made. Idempotent. */
    free(): void;
}
