/**
 * Where a shielded movement's transaction comes from: whole days of blocks read from UmbraDB.
 *
 * - The day of a movement comes from the date map (read whole by the sync): no request names the movement.
 * - The heights of a day come from a search over block times that depends only on the day.
 * - The day's block list is read whole (`/chain/blocks`, part `zswap`, with each transaction's identifiers); the match is
 *   local.
 * - A server build without the range route answers 404: `available()` is false and the caller falls back.
 */
import type { UmbraConnection } from '../connection.js';

export interface TransactionRef {
  readonly hash: string;
  readonly height: number;
  readonly txIndex: number;
  readonly blockHash: string;
  /** Milliseconds since 1970-01-01. */
  readonly blockTime: number;
  readonly protocolVersion: number;
  readonly status: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
  readonly identifiers: readonly string[];
}

export interface ListedBlock {
  readonly height: string;
  readonly hash: string;
  readonly blockTime: string;
  readonly protocolVersion: number;
  readonly transactions: readonly {
    hash: string;
    txIndex: number;
    outcome: 'success' | 'partial' | 'failure';
    /** Null below the height `core-tx-identifiers` was turned on at; empty for a system transaction. */
    identifiers: readonly string[] | null;
  }[];
  readonly zswap?: {
    readonly outputs: readonly { txIndex: number; treeIndex: string | number }[];
    readonly inputs: readonly { txIndex: number; nullifier: string }[];
  };
}

const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();
const STATUS = { success: 'SUCCESS', partial: 'PARTIAL_SUCCESS', failure: 'FAILURE' } as const;
const DAY = 86_400;

/**
 * The blocks `from` to `to` with their zswap part, from UmbraDB's block range route, every page. With `skipEmpty` a
 * block with no transaction is left out. `count` is told the bytes of each answer.
 */
export async function listBlocks(
  connection: UmbraConnection,
  from: number,
  to: number,
  skipEmpty: boolean,
  count: (bytes: number) => void,
): Promise<ListedBlock[]> {
  const blocks: ListedBlock[] = [];
  let at = from;
  while (at <= to) {
    const response = await connection.fetch(
      `${connection.options.umbradbUrl}/chain/blocks?from=${at}&to=${to}&include=zswap${skipEmpty ? '&skip=empty' : ''}`,
      { signal: AbortSignal.timeout(20_000) },
    );
    const text = await response.text();
    count(text.length);
    if (!response.ok)
      throw new Error(`UmbraDB answered ${response.status} on the block range route: ${text.slice(0, 160)}`);
    const answer = JSON.parse(text) as { blocks: readonly ListedBlock[]; next?: string | number | null };
    for (const block of answer.blocks) {
      const height = Number(block.height);
      if (!Number.isSafeInteger(height) || height < at || height > to)
        throw new Error(`the block range route gave block ${block.height} outside ${at}..${to}`);
      blocks.push(block);
    }
    if (answer.next === undefined || answer.next === null) break;
    const next = Number(answer.next);
    if (!Number.isSafeInteger(next) || next <= at)
      throw new Error(`the block range route gave a cursor that does not advance: ${String(answer.next)}`);
    at = next;
  }
  return blocks;
}

/** A listed block's transaction `txIndex`, as the history services take it. */
export function refOf(block: ListedBlock, txIndex: number): TransactionRef {
  const tx = block.transactions.find((t) => t.txIndex === txIndex);
  if (tx === undefined) throw new Error(`block ${block.height} lists no transaction ${txIndex}`);
  return {
    hash: bare(tx.hash),
    height: Number(block.height),
    txIndex,
    blockHash: bare(block.hash),
    blockTime: Date.parse(block.blockTime),
    protocolVersion: block.protocolVersion,
    status: STATUS[tx.outcome],
    identifiers: (tx.identifiers ?? []).map(bare),
  };
}

export interface DayIndex {
  /** Outputs by tree position, inputs by nullifier (bare hex), of one whole day. */
  readonly outputs: ReadonlyMap<number, TransactionRef>;
  readonly inputs: ReadonlyMap<string, TransactionRef>;
  readonly firstHeight: number;
  readonly lastHeight: number;
  readonly requests: number;
  readonly bytes: number;
}

export class DayBlocks {
  readonly #connection: UmbraConnection;
  readonly #days = new Map<number, Promise<DayIndex>>();
  readonly #times = new Map<number, Promise<number>>();
  #available: Promise<boolean> | undefined;
  /** Requests sent to UmbraDB, for measurements. */
  requests = 0;
  bytes = 0;

  constructor(connection: UmbraConnection) {
    this.#connection = connection;
  }

  /** Whether this UmbraDB serves the block range route. Asked once, with a fixed request that names nothing. */
  available(): Promise<boolean> {
    if (this.#available === undefined) {
      const asked = (async () => {
        const response = await this.#connection.fetch(
          `${this.#connection.options.umbradbUrl}/chain/blocks?from=1&to=1&include=zswap&skip=empty`,
          { signal: AbortSignal.timeout(20_000) },
        );
        this.requests++;
        await response.arrayBuffer();
        // Only a definitive answer is kept: served (200) or not on this build (404).
        if (response.ok) return true;
        if (response.status === 404) return false;
        throw new Error(`UmbraDB answered ${response.status} on the block range route`);
      })();
      this.#available = asked;
      asked.catch(() => {
        if (this.#available === asked) this.#available = undefined;
      });
    }
    return this.#available;
  }

  /** A block's time in whole seconds. */
  #timeOf(height: number): Promise<number> {
    let time = this.#times.get(height);
    if (time === undefined) {
      this.requests++;
      time = this.#connection
        .getJson<{ block: { blockTime: string } }>(`/chain/block?height=${height}`)
        .then((answer) => Math.floor(Date.parse(answer.block.blockTime) / 1000));
      this.#times.set(height, time);
      time.catch(() => this.#times.delete(height));
    }
    return time;
  }

  /** The first height whose block time is on or after `seconds`, in [1, head + 1]. */
  async firstHeightAt(seconds: number, head: number): Promise<number> {
    let lo = 1;
    let hi = head + 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await this.#timeOf(mid)) >= seconds) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /**
   * Every shielded output and input of day `day` (days counted from the date map's `t0`, whole seconds), by position
   * and by nullifier. `head` bounds the search; a day that is still open is read up to `head` and not kept.
   */
  day(t0: number, day: number, head: number): Promise<DayIndex> {
    const held = this.#days.get(day);
    if (held !== undefined) return held;
    const reading = (async (): Promise<DayIndex> => {
      const requests0 = this.requests;
      const bytes0 = this.bytes;
      const first = await this.firstHeightAt(t0 + DAY * day, head);
      const end = await this.firstHeightAt(t0 + DAY * (day + 1), head);
      const outputs = new Map<number, TransactionRef>();
      const inputs = new Map<string, TransactionRef>();
      if (first < end) {
        const blocks = await listBlocks(this.#connection, first, end - 1, true, (bytes) => {
          this.requests++;
          this.bytes += bytes;
        });
        for (const block of blocks) {
          for (const o of block.zswap?.outputs ?? []) {
            if (outputs.has(Number(o.treeIndex))) throw new Error(`tree position ${o.treeIndex} is listed twice`);
            outputs.set(Number(o.treeIndex), refOf(block, o.txIndex));
          }
          for (const i of block.zswap?.inputs ?? []) inputs.set(bare(i.nullifier), refOf(block, i.txIndex));
        }
      }
      return {
        outputs,
        inputs,
        firstHeight: first,
        lastHeight: end - 1,
        requests: this.requests - requests0,
        bytes: this.bytes - bytes0,
      };
    })();
    this.#days.set(day, reading);
    // A failed day, or the day still open at `head`, is read again next time.
    reading.then(
      (index) => {
        if (index.lastHeight >= head) this.#days.delete(day);
      },
      () => this.#days.delete(day),
    );
    return reading;
  }
}

/**
 * The day (counted from `t0`) whose counter range holds `counter`: `pointers[d]` is the counter at the start of day
 * `d`.
 */
export function dayOfCounter(pointers: readonly number[], counter: number): number {
  let lo = 0;
  let hi = pointers.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (pointers[mid]! <= counter) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
