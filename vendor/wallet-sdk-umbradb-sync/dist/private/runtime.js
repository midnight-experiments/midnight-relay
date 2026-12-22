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
import { readFile } from 'node:fs/promises';
import { degrade, instantiateIpirClient, shippedDigest } from './lib/umbradb.js';
import { compileKernel, Kernel } from './vendor/universal-client/scan/web/kernel.js';
/** Where the vendored binaries are, from `src/private/` and from `dist/private/` alike. */
const vendored = (name) => new URL(`../../vendor/universal-client/${name}`, import.meta.url);
let loading;
let loaded;
/** The ledger's tree hash from the scan kernel. */
export function kernelTreeHash(kernel) {
    return { leaf: degrade, node: (left, right) => kernel.hash2(left, right) };
}
/** Loads both modules (once a process; later calls return the same runtime). */
export function loadRuntime() {
    loading ??= (async () => {
        const kernelModule = await compileKernel(await readFile(vendored('pss-kernel.wasm')));
        const kernel = new Kernel(kernelModule);
        const sha256 = shippedDigest(await readFile(vendored('ipir-sp-client.wasm.sha256'), 'utf8'));
        const ipir = await instantiateIpirClient(await readFile(vendored('ipir-sp-client.wasm')), { sha256 });
        loaded = { kernelModule, kernel, ipir, hash: kernelTreeHash(kernel) };
        return loaded;
    })();
    return loading;
}
/** Raised by a state builder called before any sync was created (the hash kernel is not compiled yet). */
export class RuntimeNotLoadedError extends Error {
    name = 'RuntimeNotLoadedError';
    constructor() {
        super('the private sync runtime is not loaded: await createShieldedSync, createDustSync or loadRuntime first');
    }
}
let builders;
/** The tree hash the state builders use: the runtime's, its node results kept for the process (`state/collapsed.ts`). */
export function builderHash(memoize) {
    builders ??= memoize(loadedRuntime().hash);
    return builders;
}
/** The runtime, synchronously: for the state builders. */
export function loadedRuntime() {
    if (loaded === undefined)
        throw new RuntimeNotLoadedError();
    return loaded;
}
