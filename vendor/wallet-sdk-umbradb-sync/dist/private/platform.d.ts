/**
 * What the ported client code is given by the place it runs in. In the web wallet this was a browser's Web Worker or
 * Node; here it is Node only: no storage, no socket, no prover.
 */
import type * as LedgerV9 from '@midnightntwrk/ledger-v9';
import type { IpirClient } from './lib/umbradb.js';
import type { Kernel } from './vendor/universal-client/scan/web/kernel.js';
/** The ledger package of the chain's ledger (ledger 9), the SDK's version. */
export type Ledger = typeof LedgerV9;
/** A pass over entries of `file/commitments`: the indexes, relative to `entries`, that match the secret's pad 0. */
export type Scanner = (entries: Uint8Array, secret: Uint8Array, progress?: (done: number, total: number) => void) => Promise<number[]>;
export interface Platform {
    readonly ledger: Ledger;
    /** One instance of the scan kernel on the calling thread: pads, Poseidon of two elements, single-entry checks. */
    readonly kernel: Kernel;
    readonly ipir: IpirClient;
    readonly fetch: typeof fetch;
    /** The scan of the commitments file, on worker threads. */
    readonly scan: Scanner;
    readonly scannerName: string;
    /** Milliseconds, monotonic. */
    readonly now: () => number;
}
