/**
 * Reading records by PIR: the masks a wallet keeps of a module's tables, and one call to a name at the height of a
 * manifest. Ported from the web wallet's `src/pir/reader.ts`.
 *
 * What changed: the web wallet chose a padding policy for each call (`full`, `pad8`, `pad4`, `pow2`, `none`), most of
 * which make a call's size depend on how many rows the wallet reads, and sent more calls when one did not hold its
 * rows. Here every call has one fixed size: the same number of requests to each table at every pass, the wallet's rows
 * first and dummies after them, and one call a name ({@link planFixed}). Rows beyond the call are not read: their keys
 * are absent from the result and wait for the next pass. So nothing in a request, in the route, in the number or size
 * of the calls or in the list of masks downloaded depends on which records, or how many, the wallet reads.
 */

import {
  blocksToDownload,
  callLayout,
  countsParameter,
  cryptoRandom,
  type IpirRequestState,
  type IpirTableClient,
  type Manifest,
  type MaskPart,
  placeKey,
  type PlannedCall,
  type PlannedRequest,
  recordOfRow,
  setupInputs,
  splitAnswers,
  type SyncModule,
  tablesOf,
} from '../lib/umbradb.js';
import type { ModuleClient } from '../net/http.js';
import type { Platform } from '../platform.js';
import { BLOCK_MASKS_BYTES, masksFile } from './masks.js';

/** The masks a wallet holds of one module's tables, by name, table and block. */
export type MaskStore = Map<string, Uint8Array>;

export const maskKey = (name: string, table: number, block: number): string => `${name}/${table}/${block}`;

/** Runs `tasks` with at most `limit` running at once, keeping their order. */
export async function pooled<T>(tasks: readonly (() => Promise<T>)[], limit = 6): Promise<T[]> {
  const out = new Array<T>(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= tasks.length) return;
        out[i] = await tasks[i]!();
      }
    }),
  );
  return out;
}

/** Downloads the masks of `parts` at the manifest's height into `store`. */
export async function downloadMasks(
  client: ModuleClient,
  manifest: Manifest,
  parts: readonly MaskPart[],
  store: MaskStore,
): Promise<void> {
  const blocks = await pooled(
    parts.map((p) => () => client.masks(manifest.height, p.name, p.table, p.block, manifest.genesis)),
  );
  parts.forEach((p, i) => {
    const bytes = blocks[i]!;
    if (bytes.length !== BLOCK_MASKS_BYTES)
      throw new Error(`the masks of ${p.name} ${p.table}/${p.block} are ${bytes.length} bytes`);
    store.set(maskKey(p.name, p.table, p.block), bytes);
  });
}

/**
 * What the caller's `onCall` hook is told of one private call: enough to show what a server sees of it, and how much of
 * it was padding. Never which rows, keys or positions.
 */
export interface CallReport {
  /** `mod-shielded` or `mod-dust`. */
  readonly module: SyncModule;
  /** The name whose tables the call read: `commitments`, `nullifiers`, `paths`, `first-coins`, `generation-paths`. */
  readonly table: string;
  /** What the pass reads with it, for a log line (`coin records`, `nullifier records`, `groups`, …). */
  readonly purpose: string;
  /** The height the call named. */
  readonly height: number;
  /** Requests sent, the dummies included: what the server sees. */
  readonly requests: number;
  /** Requests among them that were dummies (rows drawn at random, never decoded). */
  readonly padding: number;
  /** Rows the wallet wanted that did not fit the call and wait for the next pass. The server cannot see this. */
  readonly waiting: number;
  /** The call's body and its answer, in bytes. */
  readonly bytesUp: number;
  readonly bytesDown: number;
  /** From building the requests to the decoded answer, in milliseconds. */
  readonly ms: number;
}

/**
 * The one call that reads `rows` (each `{ table, row }`, in the caller's order of priority) with a fixed number of
 * requests to each table: `perTable`, or the full call's R when undefined. Each table's share holds the wallet's rows
 * first, as many as fit, then dummies, each a row drawn uniformly by the platform's cryptographic source and built as a
 * request for a row is. Returns the plan and how many of the wallet's distinct rows did not fit.
 */
export function planFixed(
  manifest: Manifest,
  name: string,
  rows: readonly { readonly table: number; readonly row: number }[],
  perTable?: number,
): { plan: PlannedCall; left: number } {
  const full = callLayout(manifest, name);
  const { tables, requestsPerTable: r, rows: tableRows } = full;
  const count = Math.max(1, Math.min(r, perTable ?? r));
  const wanted: number[][] = Array.from({ length: tables }, () => []);
  const seen = new Set<number>();
  let left = 0;
  for (const { table, row } of rows) {
    const key = table * tableRows + row;
    if (seen.has(key)) continue;
    seen.add(key);
    if (wanted[table]!.length < count) wanted[table]!.push(row);
    else left++;
  }
  const setups = Array.from({ length: tables }, (_, k) => setupInputs(manifest, name, k));
  const requests: PlannedRequest[] = [];
  wanted.forEach((own, k) => {
    for (const row of own) requests.push({ table: k, row, real: true });
    for (let i = own.length; i < count; i++) requests.push({ table: k, row: cryptoRandom(tableRows), real: false });
  });
  // R requests to every table is the full call, which the route takes without `counts`.
  const layout =
    count === r
      ? full
      : callLayout(
          manifest,
          name,
          Array.from({ length: tables }, () => count),
        );
  return { plan: { layout, setups, requests }, left };
}

/** The records one call read. */
export interface ReadResult {
  /** The records, by key. A key whose row did not fit the call (left for the next pass) is absent. */
  readonly records: Map<number, Uint8Array>;
  /** Requests sent, the dummies included. */
  readonly requests: number;
  /** The wallet's own rows among the requests sent. */
  readonly rows: number;
  /** The wallet's rows that did not fit. */
  readonly left: number;
}

export interface ReadOptions {
  /** The requests to each table; undefined for the full call. */
  readonly requestsPerTable?: number | undefined;
  /** What the call reads, for {@link CallReport.purpose}. */
  readonly purpose: string;
  readonly onCall: (call: CallReport) => void;
}

/** "32 requests, 3 the wallet's", for a phase's note. */
export const describeCall = (read: ReadResult): string =>
  `1 call of ${read.requests} requests, ${read.rows} of them the wallet's rows${read.left > 0 ? `, ${read.left} rows left for the next pass` : ''}`;

/**
 * Reads the records of `keys` of `name` at the manifest's height in ONE call of fixed size. Each record is
 * `recordBytes` long and lies where `placeKey` puts its key. `keys` are in the caller's order of priority: the rows of
 * the first keys are taken first. The call is sent also with nothing to read.
 */
export async function readRecords(
  platform: Platform,
  client: ModuleClient,
  manifest: Manifest,
  masks: MaskStore,
  name: string,
  keys: readonly number[],
  recordBytes: number,
  options: ReadOptions,
): Promise<ReadResult> {
  const started = platform.now();
  const t = tablesOf(manifest, name);
  const layout = { rows: t.rows, tables: t.tables };
  const places = new Map(keys.map((key) => [key, placeKey(manifest, name, key)]));
  const { plan, left } = planFixed(
    manifest,
    name,
    [...places.values()].map((p) => ({ table: p.table, row: p.row })),
    options.requestsPerTable,
  );
  const records = new Map<number, Uint8Array>();
  const clients = new Map<number, IpirTableClient>();
  const served = t.cols / manifest.profile.ring;
  const held = blocksToDownload(manifest, name);
  const tableClient = async (table: number): Promise<IpirTableClient> => {
    let c = clients.get(table);
    if (c === undefined) {
      // A name with no record lists no masks: its call is dummies alone, built against masks of zeros, never decoded.
      const blocks = Array.from({ length: served }, (_, b) => {
        const bytes = held === 0 ? new Uint8Array(BLOCK_MASKS_BYTES) : masks.get(maskKey(name, table, b));
        if (bytes === undefined) throw new Error(`no masks held of ${name} ${table}/${b}`);
        return bytes;
      });
      c = platform.ipir.client({ rows: t.rows, cols: t.cols, masks: await masksFile(t.rows, blocks) });
      clients.set(table, c);
    }
    return c;
  };
  let rows = 0;
  let bytesDown = 0;
  const body = new Uint8Array(plan.layout.bodyBytes);
  try {
    const states: IpirRequestState[] = [];
    for (const [i, request] of plan.requests.entries()) {
      const built = (await tableClient(request.table)).request(request.row);
      body.set(built.bytes, i * plan.layout.requestBytes);
      states.push(built.state);
    }
    const answer = await client.query(manifest.height, name, manifest.genesis, body, countsParameter(plan.layout));
    bytesDown = answer.length;
    for (const [i, a] of splitAnswers(plan, answer).entries()) {
      // Every answer is decoded, the padding's too: an answer the client refuses then fails the call whichever request
      // it answers, so a server cannot learn which requests were real from which bad answers end a pass.
      const cells = (await tableClient(a.table)).decode(states[i]!, a.answer);
      if (!a.real) continue;
      rows++;
      for (const [key, place] of places) {
        if (place.table === a.table && place.row === a.row)
          records.set(key, recordOfRow(manifest.profile, recordBytes, layout, key, cells));
      }
    }
  } finally {
    // Freeing a table client frees every request state it made, the dummies' and those never answered.
    for (const c of clients.values()) c.free();
  }
  const requests = plan.requests.length;
  options.onCall({
    module: client.module,
    table: name,
    purpose: options.purpose,
    height: manifest.height,
    requests,
    padding: requests - rows,
    waiting: left,
    bytesUp: body.length,
    bytesDown,
    ms: platform.now() - started,
  });
  return { records, requests, rows, left };
}
