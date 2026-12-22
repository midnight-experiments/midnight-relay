/**
 * When a synced part makes its next private pass.
 *
 * A part stays connected to its `generations` topic. Each message's bytes are compared on the device with what the
 * wallet holds (`peek`); a height without a match sends nothing. A match makes one pass due, after a wait drawn in
 * blocks (`PRIVACY_BLOCKS`). A gap in the messages is filled over HTTP (`probe`): the same comparison on the bytes read
 * from the files. Besides a match, a pass is due when the last one left something unsettled, when it failed, and when
 * the roots it read are about to leave the window a spend may use.
 */
import { randomInt } from 'node:crypto';
import type { GenerationsTopic, GenerationTopics, TopicEvent } from './topics.js';

/** `[blocks, spread]`: a read waits a whole number of blocks drawn evenly from blocks − spread to blocks + spread. */
export type PrivacyBlocks = readonly [blocks: number, spread: number];

/**
 * `PRIVACY_BLOCKS="2 1"` as `[2, 1]`; unset or empty is `[0, 0]`. Throws for anything else that is not two whole
 * numbers.
 */
export function privacyBlocksOf(text: string | undefined): PrivacyBlocks {
  if (text === undefined || text.trim() === '') return [0, 0];
  const parts = text.trim().split(/\s+/);
  const [blocks, spread] = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN));
  if (parts.length !== 2 || !Number.isSafeInteger(blocks) || !Number.isSafeInteger(spread))
    throw new RangeError(`PRIVACY_BLOCKS is two whole numbers, "<blocks> <spread>" (for example "2 1"), got "${text}"`);
  return [blocks!, spread!];
}

/** The blocks one read waits: never below 0. */
export const drawWait = ([blocks, spread]: PrivacyBlocks): number =>
  Math.max(0, blocks - spread + (spread === 0 ? 0 : randomInt(0, 2 * spread + 1)));

export interface LastPass {
  /** The height of the last pass; undefined when it failed. */
  readonly height: number | undefined;
  /** False while something of it waits for a later pass. */
  readonly complete: boolean;
  /** When it started, `Date.now()`. */
  readonly at: number;
}

export interface FollowOptions {
  readonly privacyBlocks: PrivacyBlocks;
  /** Seconds before a failed pass is tried again, and the least time before the pass after an incomplete one. */
  readonly retrySeconds: number;
  /** Seconds after which a pass is made with or without a match, so the roots held stay usable for a spend. */
  readonly refreshSeconds: number;
}

export interface FollowStats {
  /** Messages compared on the device. */
  peeked: number;
  /** Messages or probes that held something of the wallet's. */
  matches: number;
  /** Reads of the files over HTTP after a gap. */
  probes: number;
  /** Why each pass after the first was made. */
  reasons: Record<string, number>;
  /** The blocks the last match waited. */
  lastWait: number | undefined;
}

export class FollowClosed extends Error {
  constructor() {
    super('the part stopped following');
    this.name = 'FollowClosed';
  }
}

export class PartFollow {
  readonly #topics: GenerationTopics;
  readonly #options: FollowOptions;
  readonly #peek: (entries: Readonly<Record<string, Uint8Array>>) => Promise<boolean>;
  readonly #probe: () => Promise<{ height: number; matched: boolean }>;
  readonly #log: ((line: string) => void) | undefined;
  readonly #events: TopicEvent[] = [];
  readonly #stop: () => void;
  #wake: (() => void) | undefined;
  #closed = false;
  /** A pass was asked for now (`force`): the next `due` returns at once. */
  #forced = false;
  /** Every height up to this one was compared and holds nothing the wallet has not applied. */
  #clean: number | undefined;
  readonly stats: FollowStats = { peeked: 0, matches: 0, probes: 0, reasons: {}, lastWait: undefined };

  constructor(
    topics: GenerationTopics,
    topic: GenerationsTopic,
    peek: (entries: Readonly<Record<string, Uint8Array>>) => Promise<boolean>,
    probe: () => Promise<{ height: number; matched: boolean }>,
    options: FollowOptions,
    log?: (line: string) => void,
  ) {
    this.#topics = topics;
    this.#options = options;
    this.#peek = peek;
    this.#probe = probe;
    this.#log = log === undefined ? undefined : (line) => log(`${topic}: ${line}`);
    // Listening starts before the first pass, so no height falls between that pass and the first message.
    this.#stop = topics.listen(topic, (event) => {
      this.#events.push(event);
      // A wallet that never passes again must not keep every message: a gap stands for what was dropped.
      if (this.#events.length > 4096) this.#events.splice(0, this.#events.length, { kind: 'gap' });
      this.#wake?.();
    });
  }

  /** The height up to which nothing of the wallet waits, and whether messages still come. */
  get state(): { readonly clean: number | undefined; readonly live: boolean } {
    return { clean: this.#clean, live: this.#topics.live };
  }

  /** Makes the next pass due at once, whatever the last one was: a spend needs a newer date (`dust/dating.ts`). */
  force(): void {
    this.#forced = true;
    this.#wake?.();
  }

  /** True once, after `force`. */
  #takeForced(): boolean {
    if (!this.#forced) return false;
    this.#forced = false;
    return true;
  }

  close(): void {
    this.#closed = true;
    this.#stop();
    this.#wake?.();
  }

  #next(deadline: number): Promise<TopicEvent | 'timeout'> {
    return new Promise((resolve, reject) => {
      const take = (): boolean => {
        if (this.#closed) {
          reject(new FollowClosed());
          return true;
        }
        const event = this.#events.shift();
        if (event === undefined) return false;
        resolve(event);
        return true;
      };
      if (take()) return;
      const wait = Math.max(0, deadline - Date.now());
      const timer = setTimeout(() => {
        this.#wake = undefined;
        resolve('timeout');
      }, wait);
      this.#wake = () => {
        this.#wake = undefined;
        clearTimeout(timer);
        if (!take()) resolve('timeout');
      };
    });
  }

  #reason(reason: string): string {
    this.stats.reasons[reason] = (this.stats.reasons[reason] ?? 0) + 1;
    return reason;
  }

  /** Resolves when the pass after `last` is due, with why. Rejects with {@link FollowClosed} once closed. */
  async due(last: LastPass): Promise<string> {
    const retryAt = last.at + this.#options.retrySeconds * 1000;
    if (last.height === undefined) {
      this.#clean = undefined;
      while (Date.now() < retryAt) {
        if (this.#takeForced()) return this.#reason('spend');
        await this.#next(retryAt);
      }
      return this.#reason('retry');
    }
    let seen = last.height;
    // An incomplete pass is followed at a later height, and not before the retry time.
    let dueAt: number | undefined = last.complete ? undefined : last.height + 1;
    const notBefore = last.complete ? 0 : retryAt;
    let why = last.complete ? 'match' : 'unsettled';
    this.#clean = last.complete ? last.height : undefined;
    const refreshAt = last.at + this.#options.refreshSeconds * 1000;
    const matched = (height: number): void => {
      this.stats.matches++;
      if (dueAt !== undefined) return;
      const wait = drawWait(this.#options.privacyBlocks);
      this.stats.lastWait = wait;
      dueAt = height + wait;
      this.#log?.(`a match at height ${height}; the private read is due at height ${dueAt}`);
    };
    for (;;) {
      if (this.#takeForced()) return this.#reason('spend');
      if (dueAt !== undefined && seen >= dueAt && Date.now() >= notBefore) return this.#reason(why);
      if (Date.now() >= refreshAt) return this.#reason('refresh');
      const event = await this.#next(dueAt !== undefined && seen >= dueAt ? notBefore : refreshAt);
      if (event === 'timeout') continue;
      if (event.kind === 'generation' && event.height <= seen) continue;
      if (event.kind === 'gap' || event.height > seen + 1) {
        // Heights were missed: the files are read over HTTP and compared the same way.
        this.stats.probes++;
        let probe: { height: number; matched: boolean };
        try {
          probe = await this.#probe();
        } catch (error) {
          if (this.#closed) throw new FollowClosed();
          this.#log?.(
            `the files could not be read after a gap: ${error instanceof Error ? error.message : String(error)}`,
          );
          // A pass reads the same files and reports the failure as its own.
          return this.#reason('gap');
        }
        if (probe.height > seen) {
          if (probe.matched) matched(probe.height);
          seen = probe.height;
          if (dueAt === undefined) this.#clean = seen;
        }
        // A message past what the files held is compared as the next one.
        if (event.kind === 'generation' && event.height === seen + 1) this.#events.unshift(event);
        else if (event.kind === 'generation' && event.height > seen + 1) this.#events.unshift({ kind: 'gap' });
        continue;
      }
      seen = event.height;
      this.stats.peeked++;
      let mine: boolean;
      try {
        mine = await this.#peek(event.entries);
      } catch (error) {
        if (this.#closed) throw new FollowClosed();
        this.#log?.(`a message did not compare: ${error instanceof Error ? error.message : String(error)}`);
        mine = true;
      }
      if (mine) matched(seen);
      if (dueAt === undefined) this.#clean = seen;
    }
  }
}
