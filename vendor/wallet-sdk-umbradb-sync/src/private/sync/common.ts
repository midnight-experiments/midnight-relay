/**
 * What both modules' passes share: the context, the loops around a moving server, and the choice of the pass's height.
 * Ported from the web wallet's `src/sync/common.ts`; the update-versus-sync choices (`UpdateHow`: tails, delay,
 * `privateRead`) are gone, because here every pass is what the web wallet calls a sync: the files as of one target
 * height T, then the manifest of T, the masks and the fixed private calls at T, whatever the scan found.
 */

import { type DateMap, dateMapDay, type Manifest } from '../lib/umbradb.js';
import { heightAheadWait, type ModuleClient, MovedOn, Refusal, TargetAhead } from '../net/http.js';
import type { Meter } from '../net/meter.js';
import type { CallReport } from '../pir/reader.js';
import type { Platform } from '../platform.js';

/** The options of a pass, as the ported code reads them. */
export interface SyncOptions {
  /** The genesis the wallet expects; a manifest of another chain is refused. */
  readonly expectedGenesis?: string | undefined;
  /** The wallet's start date, seconds since 1970-01-01 UTC; absent for a wallet with no date, read from entry 0. */
  readonly startDate?: number | undefined;
  /** The step back in days drawn for the first pass, one for every file of the module. */
  readonly stepBackDays: number;
  /**
   * The requests every private call sends to each table of its name: the wallet's rows first, then dummies. Undefined
   * for the full call (R = ⌈32 / tables⌉). The same number at every pass, whatever the wallet reads.
   */
  readonly requestsPerTable?: number | undefined;
  /** The first wait before asking again for a read of a height the server has not reached (`409`), in ms. */
  readonly heightAheadMs?: number | undefined;
}

export interface SyncContext {
  readonly platform: Platform;
  readonly client: ModuleClient;
  readonly meter: Meter;
  readonly options: SyncOptions;
  /** A line for the pass's log: never a key, a position's secret or anything a server could not see. */
  readonly log: (text: string) => void;
  /** Called once for each private call sent. */
  readonly onCall: (call: CallReport) => void;
}

/**
 * The target height T is no longer served as the pass needs it: it left the server's window (`410 height-gone`), or a
 * file's bytes of T are gone (`spends`, `generation-paths` changed since: `410 file-changed`, `412`). The whole pass
 * starts again at a newer T, every file read as of it; nothing of the failed attempt is kept.
 */
export class TargetGone extends Error {
  override readonly name = 'TargetGone';
  readonly target: number;
  /** The latest height the refusal named, when it named one: for `ahead`, the server's committed height. */
  readonly latest: number | undefined;
  /** T was above the server's committed height ({@link TargetAhead}): the pass takes the server's height instead. */
  readonly ahead: boolean;
  constructor(target: number, latest: number | undefined, message: string, ahead = false) {
    super(message);
    this.target = target;
    this.latest = latest;
    this.ahead = ahead;
  }
}

/** Whether a refusal of a read as of T means T is no longer served (see {@link TargetGone}). */
export function targetGone(error: unknown, target: number): TargetGone | undefined {
  if (error instanceof TargetGone) return error;
  if (error instanceof TargetAhead) return new TargetGone(target, error.served, error.message, true);
  if (error instanceof MovedOn)
    return new TargetGone(
      target,
      undefined,
      `${error.message}: its bytes of height ${target} changed between two answers`,
    );
  if (!(error instanceof Refusal)) return undefined;
  if (
    error.code === 'height-ahead' ||
    error.code === 'not-ready' ||
    error.code === 'chain-changed' ||
    error.code === 'era-changed'
  )
    return undefined;
  // `410 height-gone`, and `410 file-changed`: a file rewritten since T (`spends`, `generation-paths`), whose bytes of T
  // are not kept, refused naming the latest height. Any other refusal naming a latest height is taken the same way.
  if (error.status === 410 || error.code === 'height-gone' || error.latest !== null)
    return new TargetGone(target, error.latest ?? undefined, `height ${target}: ${error.message}`);
  return undefined;
}

/** A pass that must start again from nothing held: the chain or the ledger era changed. */
export class Restart extends Error {
  override readonly name = 'Restart';
  readonly why: 'genesis' | 'era' | 'height';
  constructor(why: 'genesis' | 'era' | 'height', message: string) {
    super(message);
    this.why = why;
  }
}

/** The server serves another chain than the one the caller configured. */
export class WrongChainError extends Error {
  override readonly name = 'WrongChainError';
  readonly served: string;
  readonly expected: string;
  constructor(served: string, expected: string) {
    super(`the server serves the chain of genesis ${served}, not ${expected}: nothing of it is used`);
    this.served = served;
    this.expected = expected;
  }
}

/** Checks a manifest serves the chain the wallet expects. */
export function checkGenesis(manifest: Manifest, expected: string | undefined): void {
  if (expected !== undefined && manifest.genesis !== expected) throw new WrongChainError(manifest.genesis, expected);
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The manifest of the height a pass's files were read at (`GET /<module>/<height>/manifest`). A height the server has
 * not reached yet (`409 height-ahead`: a server behind the one that answered the files) is asked again until it is
 * served, after 1, 2, 4 and 8 times the first wait, then every 10. A height gone from the window (`410 height-gone`) is
 * thrown, as a `Refusal`, for the pass to start again at a newer height.
 */
export async function manifestOfHeight(
  ctx: SyncContext,
  height: number,
  note: (text: string) => void,
  genesis?: string,
): Promise<Manifest> {
  const first = ctx.options.heightAheadMs ?? 1000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.client.manifestAt(height, genesis);
    } catch (error) {
      if (!(error instanceof Refusal) || error.status !== 409 || error.code !== 'height-ahead') throw error;
      if (!ctx.client.waitsBeyondCommitted && error.served !== undefined && error.served < height)
        throw new TargetAhead(height, error.served);
      const wait = heightAheadWait(first, attempt);
      note(
        `waiting for the server to reach height ${height}${error.latest === null ? '' : ` (it serves ${error.latest})`}: asking again in ${(wait / 1000).toFixed(wait < 1000 ? 2 : 0)} s`,
      );
      ctx.log(
        `the manifest of height ${height}: 409 height-ahead${error.latest === null ? '' : `, the server at ${error.latest}`}; asking again`,
      );
      await sleep(wait);
    }
  }
}

/**
 * Runs one attempt of a module's pass, again when the server is not ready yet or refuses a height ahead, or the chain
 * or era changed (after `reset`); `rollback` puts the module's state back before each new attempt. A target height no
 * longer served is thrown as {@link TargetGone}: the caller takes a newer one. A refusal names nothing of the wallet:
 * retrying shows the server only that a call was refused.
 */
export async function withRestarts<T>(
  reset: (why: 'genesis' | 'era') => void,
  once: () => Promise<T>,
  log: (text: string) => void,
  target: number,
  rollback: () => void = () => undefined,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await once();
    } catch (error) {
      // What the failed attempt read is put back before anything else: an attempt that stored new file bytes and then
      // met a refusal would otherwise start again with those bytes held and compare nothing against them.
      rollback();
      const gone = targetGone(error, target);
      if (gone !== undefined) throw gone;
      if (attempt >= 5) throw error;
      if (error instanceof Restart) {
        log(`starting again: ${error.message}`);
        if (error.why !== 'height') reset(error.why);
        continue;
      }
      if (!(error instanceof Refusal)) throw error;
      if (error.code === 'chain-changed') reset('genesis');
      else if (error.code === 'era-changed') reset('era');
      else if (error.code === 'not-ready' || error.code === 'height-ahead')
        await sleep(Math.min(10, error.retryAfterSeconds ?? 2) * 1000);
      else throw error;
      log(`the server answered ${error.code}: the pass starts again`);
    }
  }
}

/** The most attempts of one pass at newer target heights before it fails. */
export const TARGET_ATTEMPTS = 5;

/**
 * Runs a pass at a target height T, and again at a newer T while T is no longer served ({@link TargetGone}), at most
 * {@link TARGET_ATTEMPTS} times. `snapshot` and `restore` put the module's state back before each new attempt and before
 * a failure is thrown: a pass is kept whole or not at all.
 */
export async function atServedHeight<S, T>(
  firstTarget: () => Promise<number>,
  filesHeight: () => number,
  snapshot: () => S,
  restore: (held: S) => void,
  once: (target: number) => Promise<T>,
  log: (text: string) => void,
): Promise<T> {
  let target = Math.max(await firstTarget(), filesHeight());
  for (let attempt = 0; ; attempt++) {
    const before = snapshot();
    try {
      return await once(target);
    } catch (error) {
      restore(before);
      if (!(error instanceof TargetGone) || attempt >= TARGET_ATTEMPTS) throw error;
      if (error.ahead && error.latest !== undefined) target = Math.max(error.latest, filesHeight());
      else
        target = Math.max(
          target + 1,
          error.latest !== undefined && error.latest > 0 ? error.latest : await firstTarget(),
          filesHeight(),
        );
      log(`${error.message}: every file read again as of height ${target}`);
    }
  }
}

/** The day a wallet of `date` starts from in a date map, after the step back: never below day 0. */
export function startPointer(map: DateMap, date: number, stepBackDays: number): readonly [number, number] {
  const day = Math.max(0, dateMapDay(map, date) - stepBackDays);
  return map.pointers[day] ?? [0, 0];
}

/** A whole number of days from 0 to `most`, uniformly, from the platform's cryptographic source. */
export function drawStepBack(most = 30): number {
  const word = new Uint32Array(1);
  const bound = most + 1;
  const limit = 2 ** 32 - (2 ** 32 % bound);
  for (;;) {
    crypto.getRandomValues(word);
    if (word[0]! < limit) return word[0]! % bound;
  }
}

/** `bytes` grown by `more` at its end. */
export function appended(bytes: Uint8Array, more: Uint8Array): Uint8Array {
  if (more.length === 0) return bytes;
  const out = new Uint8Array(bytes.length + more.length);
  out.set(bytes);
  out.set(more, bytes.length);
  return out;
}
