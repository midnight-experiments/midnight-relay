/**
 * The private sync client of the wallet SDK on an UmbraDB server, for Node, in memory only.
 *
 * ```ts
 * const shielded = await createShieldedSync({ umbradbUrl, genesis }, zswapSecretKeys);
 * const pass = await shielded.pass(); // one pass at one height of the server's window
 * const state = buildZswapState(pass, zswapSecretKeys); // synchronous: root and size as the manifest's
 *
 * const dust = await createDustSync({ umbradbUrl, genesis }, dustSecretKey);
 * const dustPass = await dust.pass();
 * const dustState = buildDustState(dustPass, dustSecretKey, pending);
 * ```
 *
 * What the server sees of a pass: range reads of the module's public files (the same bytes for every wallet at that
 * point of the files), the manifest of one height, mask downloads by block, and a fixed list of private calls whose
 * size never depends on the wallet (`onCall` reports each). It never sees a key, an address, a position, a nullifier or
 * a commitment of the wallet.
 */

import * as ledger from '@midnightntwrk/ledger-v9';
import type { DustSecretKey, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { availableParallelism } from 'node:os';

import { dustKeysOf, shieldedKeysOf } from './keys.js';
import { ModuleClient } from './net/http.js';
import { Meter } from './net/meter.js';
import type { CallReport } from './pir/reader.js';
import type { Platform } from './platform.js';
import { loadRuntime } from './runtime.js';
import { threadedScanner } from './scan/threads.js';
import { atServedHeight, drawStepBack, sleep, type SyncContext, type SyncOptions } from './sync/common.js';
import { DustWallet, passDust, peekDust, probeDust } from './sync/dust.js';
import { passShielded, peekShielded, probeShielded, ShieldedWallet } from './sync/shielded.js';
import type {
  DustPass,
  DustSync,
  PassCost,
  PassOptions,
  PrivateSyncOptions,
  ShieldedPass,
  ShieldedSync,
} from './types.js';

export { buildDustState, type DustBuildReport, dustGenerationOf, dustOutputOf } from './state/dust.js';
export { StateMismatchError } from './state/errors.js';
export { MissingGroupError } from './state/collapsed.js';
export { buildZswapState, coinsOf, type ZswapBuildReport } from './state/zswap.js';
export { loadRuntime, RuntimeNotLoadedError } from './runtime.js';
export { WrongChainError } from './sync/common.js';
export { EtagMismatch } from './sync/files.js';
export { TreeMaterialError } from './sync/shielded.js';
export { Refusal, ServerError } from './net/http.js';
export type * from './types.js';

/** A sync object was used after its `close()`. */
export class SyncClosedError extends Error {
  override readonly name = 'SyncClosedError';
  constructor() {
    super('the sync was closed');
  }
}

const GENESIS = /^[0-9a-f]{64}$/;

function checkOptions(options: PrivateSyncOptions): void {
  if (!GENESIS.test(options.genesis)) throw new RangeError('genesis is 64 lower-case hex digits');
  if (
    options.requestsPerTable !== undefined &&
    (!Number.isInteger(options.requestsPerTable) || options.requestsPerTable < 1)
  )
    throw new RangeError('requestsPerTable is a whole number from 1');
  if (options.threads !== undefined && (!Number.isInteger(options.threads) || options.threads < 0))
    throw new RangeError('threads is a whole number from 0');
  new URL(options.umbradbUrl);
}

const syncOptions = (options: PrivateSyncOptions): SyncOptions => ({
  expectedGenesis: options.genesis,
  startDate: options.startDate === undefined ? undefined : Math.floor(options.startDate.getTime() / 1000),
  stepBackDays: options.stepBackDays ?? (options.startDate === undefined ? 0 : drawStepBack()),
  requestsPerTable: options.requestsPerTable,
  heightAheadMs: options.heightAheadMs,
});

/** One pass at a time, in order: each waits for the one before it, whether it ended or failed. */
function serial(): <T>(run: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (run) => {
    const next = last.then(run, run);
    last = next.catch(() => undefined);
    return next;
  };
}

interface PassRun<T> {
  readonly result: T;
  readonly calls: CallReport[];
  readonly cost: PassCost;
  readonly log: string[];
}

/**
 * Runs one pass of a module: the server's height is the target T (never below the height the files were last read as
 * of), the module's state is put back if the pass fails, and a T no longer served is replaced by a newer one.
 */
async function runPass<S, T>(
  options: PrivateSyncOptions,
  platform: Platform,
  module: 'mod-shielded' | 'mod-dust',
  heightFile: string,
  half: { state: { filesHeight: number }; snapshot(): S; restore(held: S): void },
  passOptions: PassOptions,
  once: (ctx: SyncContext, target: number) => Promise<T>,
): Promise<PassRun<T>> {
  const meter = new Meter(platform.now);
  const client = new ModuleClient(options.umbradbUrl, module, platform.fetch, meter);
  const calls: CallReport[] = [];
  const log: string[] = [];
  const ctx: SyncContext = {
    platform,
    client,
    meter,
    options: syncOptions(options),
    log: (line) => {
      log.push(line);
      options.onLog?.(`${module}: ${line}`);
    },
    onCall: (call) => {
      calls.push(call);
      options.onCall?.(call);
    },
  };
  const started = platform.now();
  const last = half.state.filesHeight;
  const serverHeight = (): Promise<number> =>
    meter.phase(`${module === 'mod-shielded' ? 'shielded' : 'dust'} · height`, async (note) => {
      let height = await client.serverHeight(heightFile);
      // Waiting for a new block shows the server one more read of its height every 2 s, and nothing of the wallet.
      for (let waits = 0; passOptions.waitForNewHeight === true && last > 0 && height <= last && waits < 60; waits++) {
        await sleep(2000);
        height = await client.serverHeight(heightFile);
      }
      note(`the server is at height ${height}`);
      return height;
    });
  const result = await atServedHeight(
    serverHeight,
    () => half.state.filesHeight,
    () => half.snapshot(),
    (held) => half.restore(held),
    (target) => once(ctx, target),
    ctx.log,
  );
  const totals = meter.totals();
  const cost: PassCost = {
    ms: platform.now() - started,
    requests: totals.requests,
    calls: totals.calls,
    bytesUp: totals.bytesUp,
    bytesDown: totals.bytesDown,
    phases: meter.phases.map((phase) => ({ ...phase })),
  };
  return { result, calls, cost, log };
}

/**
 * The shielded sync of the wallet of `keys`, against `mod-shielded` of the server.
 *
 * Asynchronous because it loads the two WebAssembly modules (once a process) and takes the scan secret from `keys`; it
 * sends nothing. `keys` is the SDK's own `ZswapSecretKeys` (`ZswapSecretKeys.fromSeed(seeds.shielded)`); it stays the
 * caller's and is not cleared by `close()`.
 */
export async function createShieldedSync(options: PrivateSyncOptions, keys: ZswapSecretKeys): Promise<ShieldedSync> {
  checkOptions(options);
  const runtime = await loadRuntime();
  const threads = options.threads ?? Math.max(1, Math.min(8, availableParallelism() - 1));
  const scanner = threadedScanner(runtime.kernelModule, runtime.kernel, threads);
  const platform: Platform = {
    ledger,
    kernel: runtime.kernel,
    ipir: runtime.ipir,
    fetch: options.fetch ?? globalThis.fetch,
    scan: scanner.scan,
    scannerName: scanner.name,
    now: () => performance.now(),
  };
  const shieldedKeys = shieldedKeysOf(runtime.kernel, keys);
  const wallet = new ShieldedWallet();
  const inOrder = serial();
  let closed = false;
  let lastBefore: ReturnType<ShieldedWallet['snapshot']> | undefined;
  return {
    pass: (passOptions = {}) =>
      inOrder(async (): Promise<ShieldedPass> => {
        if (closed) throw new SyncClosedError();
        lastBefore = undefined;
        const before = wallet.snapshot();
        const run = await runPass(
          options,
          platform,
          'mod-shielded',
          'commitments',
          wallet,
          passOptions,
          (ctx, target) => passShielded(ctx, wallet, shieldedKeys, target),
        );
        lastBefore = before;
        return { ...run.result, calls: run.calls, cost: run.cost, log: run.log };
      }),
    peek: (added) =>
      inOrder(async () => {
        if (closed) throw new SyncClosedError();
        return peekShielded(platform, wallet, shieldedKeys, added);
      }),
    probe: () =>
      inOrder(async () => {
        if (closed) throw new SyncClosedError();
        const before = wallet.snapshot();
        try {
          let height = 0;
          const run = await runPass(options, platform, 'mod-shielded', 'commitments', wallet, {}, (ctx, target) => {
            height = target;
            return probeShielded(ctx, wallet, shieldedKeys, target);
          });
          return { height, matched: run.result };
        } finally {
          // Nothing of a probe is kept: the next pass reads the same bytes again, at its own height.
          wallet.restore(before);
        }
      }),
    rejectLast: () =>
      inOrder(async () => {
        if (lastBefore !== undefined) wallet.restore(lastBefore);
        lastBefore = undefined;
      }),
    // Measurement only (test/pass-state-check.ts): the pass state option B of question 6 would save, and its reload.
    saveState: () => inOrder(async () => wallet.snapshot()),
    loadState: (held) =>
      inOrder(async () => {
        wallet.restore(held as ReturnType<typeof wallet.snapshot>);
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      await scanner.close();
      await inOrder(async () => undefined);
      shieldedKeys.scanSecret.fill(0);
      wallet.reset();
    },
  };
}

/**
 * The Dust sync of the wallet of `key`, against `mod-dust` of the server.
 *
 * `key` is the SDK's own `DustSecretKey` (`DustSecretKey.fromSeed(seeds.dust)`); it stays the caller's and is not
 * cleared by `close()`. The Dust scan is a comparison of 32-byte keys and runs on the calling thread: `threads` is not
 * used.
 */
export async function createDustSync(options: PrivateSyncOptions, key: DustSecretKey): Promise<DustSync> {
  checkOptions(options);
  const runtime = await loadRuntime();
  const platform: Platform = {
    ledger,
    kernel: runtime.kernel,
    ipir: runtime.ipir,
    fetch: options.fetch ?? globalThis.fetch,
    scan: () => Promise.reject(new Error('the Dust sync scans no commitments file')),
    scannerName: 'none',
    now: () => performance.now(),
  };
  const dustKeys = dustKeysOf(key);
  const wallet = new DustWallet();
  const inOrder = serial();
  let closed = false;
  let lastBefore: ReturnType<DustWallet['snapshot']> | undefined;
  return {
    pass: (passOptions = {}) =>
      inOrder(async (): Promise<DustPass> => {
        if (closed) throw new SyncClosedError();
        lastBefore = undefined;
        const before = wallet.snapshot();
        const run = await runPass(options, platform, 'mod-dust', 'spends', wallet, passOptions, (ctx, target) =>
          passDust(ctx, wallet, dustKeys, target),
        );
        lastBefore = before;
        return { ...run.result, calls: run.calls, cost: run.cost, log: run.log };
      }),
    peek: (added) =>
      inOrder(async () => {
        if (closed) throw new SyncClosedError();
        return peekDust(ledger, wallet, dustKeys, added);
      }),
    probe: () =>
      inOrder(async () => {
        if (closed) throw new SyncClosedError();
        const before = wallet.snapshot();
        try {
          let height = 0;
          const run = await runPass(options, platform, 'mod-dust', 'spends', wallet, {}, (ctx, target) => {
            height = target;
            return probeDust(ctx, wallet, dustKeys, target);
          });
          return { height, matched: run.result };
        } finally {
          // Nothing of a probe is kept: the next pass reads the same bytes again, at its own height.
          wallet.restore(before);
        }
      }),
    rejectLast: () =>
      inOrder(async () => {
        if (lastBefore !== undefined) wallet.restore(lastBefore);
        lastBefore = undefined;
      }),
    // Measurement only (test/pass-state-check.ts): the pass state option B of question 6 would save, and its reload.
    saveState: () => inOrder(async () => wallet.snapshot()),
    loadState: (held) =>
      inOrder(async () => {
        wallet.restore(held as ReturnType<typeof wallet.snapshot>);
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      await inOrder(async () => undefined);
      wallet.reset();
    },
  };
}
