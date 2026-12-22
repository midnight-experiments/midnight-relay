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

import { degrade, instantiateIpirClient, type IpirClient, shippedDigest, type TreeHash } from './lib/umbradb.js';
import { compileKernel, Kernel } from './vendor/universal-client/scan/web/kernel.js';

/** Where the vendored binaries are, from `src/private/` and from `dist/private/` alike. */
const vendored = (name: string): URL => new URL(`../../vendor/universal-client/${name}`, import.meta.url);

export interface Runtime {
  /** The compiled scan kernel: each scan worker thread instantiates it. */
  readonly kernelModule: WebAssembly.Module;
  /** The kernel's instance of the main thread. */
  readonly kernel: Kernel;
  readonly ipir: IpirClient;
  /** The ledger's tree hash: a leaf is its value's bytes 0 to 30, a node Poseidon of its two children. */
  readonly hash: TreeHash;
}

let loading: Promise<Runtime> | undefined;
let loaded: Runtime | undefined;

/** The ledger's tree hash from the scan kernel. */
export function kernelTreeHash(kernel: Kernel): TreeHash {
  return { leaf: degrade, node: (left, right) => kernel.hash2(left, right) };
}

/** Loads both modules (once a process; later calls return the same runtime). */
export function loadRuntime(): Promise<Runtime> {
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
  override readonly name = 'RuntimeNotLoadedError';
  constructor() {
    super('the private sync runtime is not loaded: await createShieldedSync, createDustSync or loadRuntime first');
  }
}

let builders: TreeHash | undefined;

/** The tree hash the state builders use: the runtime's, its node results kept for the process (`state/collapsed.ts`). */
export function builderHash(memoize: (hash: TreeHash) => TreeHash): TreeHash {
  builders ??= memoize(loadedRuntime().hash);
  return builders;
}

/** The runtime, synchronously: for the state builders. */
export function loadedRuntime(): Runtime {
  if (loaded === undefined) throw new RuntimeNotLoadedError();
  return loaded;
}
