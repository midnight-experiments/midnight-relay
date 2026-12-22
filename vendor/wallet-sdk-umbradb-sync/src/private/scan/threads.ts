/**
 * The scan of `file/commitments` on worker threads (ported from the web wallet's `src/platform/node.ts`,
 * `threadedScan`). Each thread instantiates the compiled kernel and runs its `scan` export over pieces of 4,096
 * entries; the secret is copied to each piece's message and zeroed in the kernel's memory after each call.
 *
 * A scan of at most {@link INLINE_ENTRIES} entries (an incremental pass: a few entries a block) runs on the calling
 * thread: starting threads would cost more than the scan. Threads live for one scan only, so a sync object holds no
 * thread between passes; `close()` during a scan stops the threads of that scan.
 */

import { Worker } from 'node:worker_threads';

import type { Scanner } from '../platform.js';
import type { Kernel } from '../vendor/universal-client/scan/web/kernel.js';

/** The scan worker's code: the kernel's `scan` export alone, on the compiled module it is handed. */
const SCAN_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const imports = {};
for (const imp of WebAssembly.Module.imports(workerData.module)) {
  (imports[imp.module] ??= {})[imp.name] = () => { throw new Error("the scan kernel called an import"); };
}
const w = new WebAssembly.Instance(workerData.module, imports).exports;
parentPort.on("message", ({ id, entries, secret }) => {
  const count = entries.length / 36;
  const [pe, ps, po] = [w.alloc(entries.length), w.alloc(32), w.alloc(count * 4)];
  new Uint8Array(w.memory.buffer).set(entries, pe);
  new Uint8Array(w.memory.buffer).set(secret, ps);
  const hits = w.scan(pe, count, ps, po);
  const found = hits < 0 ? [] : Array.from(new Uint32Array(w.memory.buffer, po, hits));
  new Uint8Array(w.memory.buffer).fill(0, ps, ps + 32);
  w.dealloc(pe, entries.length); w.dealloc(ps, 32); w.dealloc(po, count * 4);
  parentPort.postMessage({ id, hits: found, failed: hits < 0 });
});
`;

const ENTRY_BYTES = 36;
const PIECE_ENTRIES = 4096;
/** Scans of this many entries or fewer run on the calling thread. */
export const INLINE_ENTRIES = 2048;

export interface ThreadedScanner {
  readonly scan: Scanner;
  readonly name: string;
  /** Stops the threads of a scan in flight. */
  close(): Promise<void>;
}

/** A scanner on `threads` worker threads, each with its own instance of the kernel. */
export function threadedScanner(module: WebAssembly.Module, kernel: Kernel, threads: number): ThreadedScanner {
  const running = new Set<Worker>();
  const scan: Scanner = async (entries, secret, progress) => {
    const total = entries.length / ENTRY_BYTES;
    if (!Number.isInteger(total)) throw new Error('scan entries must be a whole number of 36-byte entries');
    if (total === 0) return [];
    if (total <= INLINE_ENTRIES || threads <= 0) {
      const hits = kernel.scan(entries, secret);
      progress?.(total, total);
      return hits;
    }
    const pieces: number[] = [];
    for (let at = 0; at < total; at += PIECE_ENTRIES) pieces.push(at);
    const workers = Array.from(
      { length: Math.min(threads, pieces.length) },
      () => new Worker(SCAN_WORKER, { eval: true, env: {}, workerData: { module } }),
    );
    for (const worker of workers) running.add(worker);
    const hits: number[] = [];
    let next = 0;
    let done = 0;
    try {
      await Promise.all(
        workers.map(
          (worker) =>
            new Promise<void>((resolve, reject) => {
              const give = (): void => {
                const at = pieces[next++];
                if (at === undefined) return resolve();
                const end = Math.min(total, at + PIECE_ENTRIES);
                worker.once('message', (reply: { hits: number[]; failed: boolean }) => {
                  if (reply.failed) return reject(new Error('scan: the secret is not a canonical scalar'));
                  for (const hit of reply.hits) hits.push(at + hit);
                  done += end - at;
                  progress?.(done, total);
                  give();
                });
                worker.postMessage({
                  id: at,
                  entries: entries.slice(at * ENTRY_BYTES, end * ENTRY_BYTES),
                  secret: secret.slice(),
                });
              };
              worker.once('error', reject);
              worker.once('exit', () => reject(new Error('scan: a worker thread stopped before the scan ended')));
              give();
            }),
        ),
      );
    } finally {
      await Promise.all(
        workers.map((w) => {
          running.delete(w);
          w.removeAllListeners('exit');
          return w.terminate();
        }),
      );
    }
    return hits.sort((a, b) => a - b);
  };
  return {
    scan,
    name: `cpu (${threads} threads)`,
    close: async () => {
      await Promise.all([...running].map((w) => w.terminate()));
      running.clear();
    },
  };
}
