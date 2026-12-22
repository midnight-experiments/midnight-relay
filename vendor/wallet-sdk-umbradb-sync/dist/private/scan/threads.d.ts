/**
 * The scan of `file/commitments` on worker threads (ported from the web wallet's `src/platform/node.ts`,
 * `threadedScan`). Each thread instantiates the compiled kernel and runs its `scan` export over pieces of 4,096
 * entries; the secret is copied to each piece's message and zeroed in the kernel's memory after each call.
 *
 * A scan of at most {@link INLINE_ENTRIES} entries (an incremental pass: a few entries a block) runs on the calling
 * thread: starting threads would cost more than the scan. Threads live for one scan only, so a sync object holds no
 * thread between passes; `close()` during a scan stops the threads of that scan.
 */
import type { Scanner } from '../platform.js';
import type { Kernel } from '../vendor/universal-client/scan/web/kernel.js';
/** Scans of this many entries or fewer run on the calling thread. */
export declare const INLINE_ENTRIES = 2048;
export interface ThreadedScanner {
    readonly scan: Scanner;
    readonly name: string;
    /** Stops the threads of a scan in flight. */
    close(): Promise<void>;
}
/** A scanner on `threads` worker threads, each with its own instance of the kernel. */
export declare function threadedScanner(module: WebAssembly.Module, kernel: Kernel, threads: number): ThreadedScanner;
