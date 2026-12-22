/**
 * The two WebAssembly modules the private sync client runs on, loaded once per process:
 *
 * - `pss-kernel.wasm`, the scan kernel (the ledger's own Rust: the test of a commitments-file entry, the pads of a
 *   ciphertext's point, Poseidon of two elements), checked against its recorded SHA-256 before it is compiled;
 * - `ipir-sp-client.wasm`, the IPIR+SP client (requests and decoding), checked against the digest shipped beside it.
 *
 * Both are read from `packages/umbradb-sync/vendor/universal-client/`. Loading is asynchronous; `createShieldedSync`
 * and `createDustSync` await it, so the state builders (`buildZswapState`, `buildDustState`), which hash tree nodes
 * with the kernel, can run synchronously afterwards.
 */
import { type IpirClient, type TreeHash } from './lib/umbradb.js';
import { Kernel } from './vendor/universal-client/scan/web/kernel.js';
export interface Runtime {
    /** The compiled scan kernel: each scan worker thread instantiates it. */
    readonly kernelModule: WebAssembly.Module;
    /** The kernel's instance of the main thread. */
    readonly kernel: Kernel;
    readonly ipir: IpirClient;
    /** The ledger's tree hash: a leaf is its value's bytes 0 to 30, a node Poseidon of its two children. */
    readonly hash: TreeHash;
}
/** The ledger's tree hash from the scan kernel. */
export declare function kernelTreeHash(kernel: Kernel): TreeHash;
/** Loads both modules (once a process; later calls return the same runtime). */
export declare function loadRuntime(): Promise<Runtime>;
/** Raised by a state builder called before any sync was created (the hash kernel is not compiled yet). */
export declare class RuntimeNotLoadedError extends Error {
    readonly name = "RuntimeNotLoadedError";
    constructor();
}
/** The tree hash the state builders use: the runtime's, its node results kept for the process (`state/collapsed.ts`). */
export declare function builderHash(memoize: (hash: TreeHash) => TreeHash): TreeHash;
/** The runtime, synchronously: for the state builders. */
export declare function loadedRuntime(): Runtime;
