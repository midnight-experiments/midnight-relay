/**
 * One pass of the shielded sync against `mod-shielded`, at one target height T of the server's window. Ported from the
 * web wallet's `src/sync/shielded.ts` (`updateOnce`, `readShieldedFiles`, `scanPhase`, `spendsPhase`, `masksToRead`,
 * `readSpendPlaces`), with storage, the update-versus-sync choices and the sent-transaction bookkeeping removed.
 *
 * A pass, always in this order and always with the same three private calls:
 *
 * 1. `file/commitments`, `file/nullifiers`, the group roots `file/paths` and `file/date-map` by their tails as of T, at
 *    the same time (`Range: bytes=<held>-`); each copy held from byte 0 checked against T's `ETag`;
 * 2. The scan of the new commitment entries on worker threads: every match is a candidate;
 * 3. The manifest of T, and every file held from byte 0 checked against its `etag`;
 * 4. The masks at T: of `commitments` and `paths`, the blocks `changesSince` lists (every block at a first pass); of
 *    `nullifiers`, every block, at every pass (none of them is kept);
 * 5. Call 1, `commitments`: the candidates' read records, each settled by decrypting the coin and recomputing its
 *    commitment;
 * 6. Every coin's nullifier compared with the nullifier file's new entries (7 bytes), with no request;
 * 7. Call 2, `nullifiers`: the records at every position a not-yet-settled coin matched. A record that completes the
 *    nullifier is a spend; two clean reads at different heights make the coin available again;
 * 8. Call 3, `paths`: the group still filling (always, with or without a coin of the wallet in it) and the groups of the
 *    coins not spent whose full record is not held; each record checked against its group's root, and the roots against
 *    the manifest's root.
 *
 * Three rules are stricter than the web wallet's:
 *
 * - The nullifier table is read at every pass, not on demand (`readSpendPlaces` there), and a coin with a prefix match is
 *   held back until a record settles it;
 * - The filling group is read at every pass, so the tree can be built at its exact size;
 * - The three calls are sent at every pass with one fixed size (`../pir/reader.ts`), whatever was found.
 */

import { equalBytes, fromHex } from '../lib/bytes.js';
import type { FileEtagContext } from '../lib/etag.js';
import {
  changesSince,
  COMMITMENT_ENTRY_BYTES,
  decodeDateMap,
  GROUP_SIZE,
  groupRootOf,
  groupsOf,
  type Manifest,
  type MaskPart,
  masksToDownload,
  NODE_BYTES,
  NULLIFIER_ENTRY_BYTES,
  NULLIFIER_RECORD,
  nullifierMatches,
  nullifierReadMasks,
  READ_RECORD_BYTES,
  rootFromGroups,
  servesTable,
  settleNullifier,
  type TreeId,
  UpperMemo,
} from '../lib/umbradb.js';
import type { ShieldedKeys } from '../keys.js';
import { ServerError } from '../net/http.js';
import { type CallReport, describeCall, downloadMasks, type MaskStore, readRecords } from '../pir/reader.js';
import { kernelTreeHash } from '../runtime.js';
import type { ShieldedCoinStatus, ShieldedPass, ShieldedPassCoin, TreeMaterial } from '../types.js';
import { checkGenesis, manifestOfHeight, Restart, startPointer, type SyncContext, withRestarts } from './common.js';
import { checkAgainst, type FilesRead, type FileTask, readFile, readFiles } from './files.js';
import { settleOutput } from './shielded-crypto.js';

/** A candidate of the scan not settled yet: its tree position and its 36-byte entry. */
export interface ShieldedCandidate {
  readonly position: number;
  readonly entry: Uint8Array;
  /** Passes whose read did not settle it. */
  tries: number;
}

/** A coin of the wallet, as the sync holds it. */
export interface ShieldedCoin {
  readonly position: number;
  readonly commitment: string;
  readonly nonce: string;
  readonly type: string;
  readonly value: bigint;
  readonly nullifier: string;
  /** The height of the pass that settled it. */
  readonly foundAt: number;
  /** The entries of `file/nullifiers` whose 7 bytes are its nullifier's. */
  matches: number[];
  /** The height of the pass that saw its first match not settled yet: the oldest is read first. */
  matchedAt?: number;
  /** Where it was spent: the record of the nullifier table that completed its nullifier. */
  spend?: { readonly height: number; readonly transactionIndex: number; readonly entry: number };
  /** Heights of the reads that read every matching position and found no completing record, since the last new match. */
  cleanReads: number[];
  /** Two clean reads at different heights: every matching entry is another nullifier's, and the coin is available. */
  cleared: boolean;
}

/** A group's record as read by PIR, and whether the group was full at the read. */
export interface GroupRecord {
  readonly record: Uint8Array;
  readonly full: boolean;
  readonly height: number;
}

interface ShieldedState {
  genesis: string;
  /** The manifest of the last pass: what `changesSince` starts from. */
  manifest: Manifest | null;
  /** The first entry held of `commitments` and of `nullifiers`: 0, or the date's pointer. */
  start: [number, number];
  /** Entries of `commitments` scanned, from the file's start. */
  scanned: number;
  candidates: ShieldedCandidate[];
  coins: ShieldedCoin[];
  /** The height every file was read as of at the last pass. */
  filesHeight: number;
}

const emptyState = (): ShieldedState => ({
  genesis: '',
  manifest: null,
  start: [0, 0],
  scanned: 0,
  candidates: [],
  coins: [],
  filesHeight: 0,
});

/** What the shielded half holds in memory, as `ShieldedWallet.snapshot` takes it. */
export interface ShieldedSnapshot {
  readonly state: ShieldedState;
  readonly commitments: Uint8Array;
  readonly nullifiers: Uint8Array;
  readonly roots: Uint8Array;
  readonly dateMap: Uint8Array;
  readonly masks: MaskStore;
  readonly groups: Map<number, GroupRecord>;
  readonly served: ReadonlySet<string> | undefined;
}

/**
 * One read of the nullifier table applied to a coin held back by a 7-byte match (`shielded/nullifier-record.md`).
 * `records` holds the 34-byte cells read at this pass, by position; `limit` is the table's entry count at `height`.
 *
 * - `spent`: a record completes the coin's nullifier; where it was spent is kept. This holds even when other matching
 *   positions were not read.
 * - `unread`: no record completes it, and a matching position was not read (it did not fit the call, is beyond the table
 *   at this height, or its cells are no record): the read says nothing, the coin stays held back.
 * - `clean`: every matching position was read and none completes the nullifier. One clean read does not free the coin (a
 *   wrong answer passes as a record about once in 256): it stays held back.
 * - `cleared`: the second clean read at a different height: every match is another nullifier's, the coin is available.
 *
 * Throws when two records complete the nullifier (`settleNullifier`): the caller drops the read.
 */
export function applyNullifierRead(
  coin: ShieldedCoin,
  records: ReadonlyMap<number, Uint8Array>,
  limit: number,
  height: number,
): 'spent' | 'unread' | 'clean' | 'cleared' {
  const read = coin.matches.flatMap((position) => {
    const record = position < limit ? records.get(position) : undefined;
    return record === undefined ? [] : [{ position, record }];
  });
  let gaveBack = read.length < coin.matches.length;
  const spend = settleNullifier(fromHex(coin.nullifier, 32), read, () => {
    gaveBack = true;
  });
  if (spend !== undefined) {
    coin.spend = { height: spend.height, transactionIndex: spend.transactionIndex, entry: spend.position };
    delete coin.matchedAt;
    return 'spent';
  }
  if (gaveBack) return 'unread';
  if (!coin.cleanReads.includes(height)) coin.cleanReads.push(height);
  if (coin.cleanReads.length < 2) return 'clean';
  coin.cleared = true;
  delete coin.matchedAt;
  return 'cleared';
}

/**
 * New matching entries of the nullifier file for a coin: the question is put again, so the coin is held back until a
 * record settles it, whatever earlier reads showed. Returns whether any position was new.
 */
export function addNullifierMatches(coin: ShieldedCoin, matches: readonly number[], height: number): boolean {
  const added = matches.filter((p) => !coin.matches.includes(p));
  if (added.length === 0) return false;
  coin.matches.push(...added);
  coin.cleanReads = [];
  coin.cleared = false;
  coin.matchedAt ??= height;
  return true;
}

/** Whether a coin's nullifier match is not settled yet. */
export const heldBack = (coin: ShieldedCoin): boolean =>
  coin.spend === undefined && coin.matches.length > 0 && !coin.cleared;

/** The shielded half: what it holds, in memory only. */
export class ShieldedWallet {
  state: ShieldedState = emptyState();
  /** `file/commitments` from entry `start[0]`. */
  commitments: Uint8Array = new Uint8Array(0);
  /** `file/nullifiers` from entry `start[1]`. */
  nullifiers: Uint8Array = new Uint8Array(0);
  /** `file/paths`: the full groups' roots. */
  roots: Uint8Array = new Uint8Array(0);
  /** `file/date-map`, whole; empty from a server that serves none. */
  dateMap: Uint8Array = new Uint8Array(0);
  /** The masks of `commitments` and `paths`, kept current by `changesSince`. */
  masks: MaskStore = new Map();
  /** The group records read, by group. */
  groups = new Map<number, GroupRecord>();
  /** Set when the nullifier file was read again from its start: the pass compares every coin with all of it. */
  recompare = false;
  /** The names the latest manifest read served. */
  served: ReadonlySet<string> | undefined;
  #memo: UpperMemo | undefined;

  get commitmentsHeld(): number {
    return this.state.start[0] + this.commitments.length / COMMITMENT_ENTRY_BYTES;
  }

  get nullifiersHeld(): number {
    return this.state.start[1] + this.nullifiers.length / NULLIFIER_ENTRY_BYTES;
  }

  get rootsHeld(): number {
    return this.roots.length / NODE_BYTES;
  }

  get tree(): TreeId {
    return { name: `${this.state.genesis}/zswap-commitments` };
  }

  get memo(): UpperMemo {
    this.#memo ??= new UpperMemo(this.tree);
    return this.#memo;
  }

  /** Drops everything held: a new chain. */
  reset(): void {
    this.state = emptyState();
    this.commitments = new Uint8Array(0);
    this.nullifiers = new Uint8Array(0);
    this.roots = new Uint8Array(0);
    this.dateMap = new Uint8Array(0);
    this.masks = new Map();
    this.groups = new Map();
    this.recompare = false;
    this.served = undefined;
    this.#memo = undefined;
  }

  /**
   * What the half holds, to put back if a pass fails: a copy of the state (its lists change in place) and of the two
   * maps, and the files' arrays as they are (a pass replaces them, and never changes one in place).
   */
  snapshot(): ShieldedSnapshot {
    return {
      state: structuredClone(this.state),
      commitments: this.commitments,
      nullifiers: this.nullifiers,
      roots: this.roots,
      dateMap: this.dateMap,
      masks: new Map(this.masks),
      groups: new Map(this.groups),
      served: this.served,
    };
  }

  /** Puts back what `snapshot` took. The tree memo stays: it keeps only nodes of full groups, which never change. */
  restore(held: ShieldedSnapshot): void {
    if (held.state.genesis !== this.state.genesis) this.#memo = undefined;
    this.state = held.state;
    this.commitments = held.commitments;
    this.nullifiers = held.nullifiers;
    this.roots = held.roots;
    this.dateMap = held.dateMap;
    this.masks = held.masks;
    this.groups = held.groups;
    this.recompare = false;
    this.served = held.served;
  }
}

/** A root, a group or a size the server gave does not fit the manifest's root: nothing of the pass is used. */
export class TreeMaterialError extends Error {
  override readonly name = 'TreeMaterialError';
  readonly module: 'mod-shielded' | 'mod-dust';
  readonly tree: string;
  readonly height: number;
  constructor(module: 'mod-shielded' | 'mod-dust', tree: string, height: number, message: string) {
    super(`${module} at height ${height}, ${tree}: ${message}`);
    this.module = module;
    this.tree = tree;
    this.height = height;
  }
}

/** One pass of the shielded half at T: again from nothing held after a new chain. */
export function passShielded(
  ctx: SyncContext,
  wallet: ShieldedWallet,
  keys: ShieldedKeys,
  target: number,
): Promise<Omit<ShieldedPass, 'cost' | 'calls' | 'log'>> {
  let before = wallet.snapshot();
  return withRestarts(
    () => wallet.reset(),
    () => passOnce(ctx, wallet, keys, target),
    ctx.log,
    target,
    () => {
      // `restore` hands the copy back to the wallet, which then changes it in place: a fresh copy for the next attempt.
      wallet.restore(before);
      before = wallet.snapshot();
    },
  );
}

/**
 * Whether `added` (the bytes one height added to `file/commitments` and `file/nullifiers`) holds anything of the
 * wallet's. Nothing of the wallet changes.
 */
export async function peekShielded(
  platform: SyncContext['platform'],
  wallet: ShieldedWallet,
  keys: ShieldedKeys,
  added: { readonly commitments: Uint8Array; readonly nullifiers: Uint8Array },
): Promise<boolean> {
  if (added.commitments.length % COMMITMENT_ENTRY_BYTES !== 0 || added.nullifiers.length % NULLIFIER_ENTRY_BYTES !== 0)
    throw new RangeError('a message of shielded.generations does not hold whole entries');
  if (added.commitments.length > 0) {
    for (const hit of await platform.scan(added.commitments, keys.scanSecret)) {
      const entry = added.commitments.slice(hit * COMMITMENT_ENTRY_BYTES, (hit + 1) * COMMITMENT_ENTRY_BYTES);
      if (platform.kernel.scan(entry, keys.scanSecret).length !== 1) continue;
      if (platform.kernel.pads(entry.subarray(0, 32), keys.scanSecret) === null) continue;
      return true;
    }
  }
  if (added.nullifiers.length > 0) {
    for (const coin of wallet.state.coins) {
      if (coin.spend !== undefined) continue;
      if (nullifierMatches(added.nullifiers, fromHex(coin.nullifier, 32), 0).length > 0) return true;
    }
  }
  return false;
}

/**
 * The public files read to `target` and compared as {@link peekShielded} compares: the scan of the new commitment
 * entries, and the new nullifier entries against the coins held unspent. It changes the wallet: the caller puts back
 * what it held before.
 */
export async function probeShielded(
  ctx: SyncContext,
  wallet: ShieldedWallet,
  keys: ShieldedKeys,
  target: number,
): Promise<boolean> {
  if (wallet.state.manifest === null) throw new Error('a probe before the first pass');
  const candidates = wallet.state.candidates.length;
  const nullifiersBefore = wallet.nullifiersHeld;
  wallet.recompare = false;
  await ctx.meter.phase('shielded · files', async (note) => {
    await readShieldedFiles(ctx, wallet, target, note);
  });
  await scanPhase(ctx, wallet, keys);
  if (wallet.state.candidates.length > candidates) return true;
  const since = wallet.recompare ? wallet.state.start[1] : Math.min(nullifiersBefore, wallet.nullifiersHeld);
  const range = wallet.nullifiers.subarray((since - wallet.state.start[1]) * NULLIFIER_ENTRY_BYTES);
  for (const coin of wallet.state.coins) {
    if (coin.spend !== undefined) continue;
    if (nullifierMatches(range, fromHex(coin.nullifier, 32), since).length > 0) return true;
  }
  return false;
}

const MODULE = 'mod-shielded';

/** The `etag` context of a file of the wallet's chain. */
const etagContext = (wallet: ShieldedWallet, name: string): FileEtagContext => ({
  genesis: wallet.state.genesis,
  era: 0,
  module: MODULE,
  name,
});

/** The manifest of the target height T, as phase `shielded · manifest`, asked again while the server has not reached T. */
function manifestOfT(ctx: SyncContext, wallet: ShieldedWallet, target: number): Promise<Manifest> {
  return ctx.meter.phase('shielded · manifest', async (note) => {
    const manifest = await manifestOfHeight(
      ctx,
      target,
      note,
      wallet.state.genesis === '' ? undefined : wallet.state.genesis,
    );
    checkManifest(ctx, wallet, manifest);
    note(`height ${manifest.height}`);
    return manifest;
  });
}

function checkManifest(ctx: SyncContext, wallet: ShieldedWallet, manifest: Manifest): void {
  checkGenesis(manifest, ctx.options.expectedGenesis);
  if (wallet.state.genesis !== '' && manifest.genesis !== wallet.state.genesis)
    throw new Restart('genesis', "the server's genesis is not the copy's");
  for (const name of ['commitments', 'nullifiers', 'paths']) {
    if (manifest.names[name] === undefined)
      throw new Error(`the server's mod-shielded serves no ${name}: the shielded part cannot be synced from it`);
  }
  wallet.state.genesis = manifest.genesis;
  wallet.served = new Set(Object.keys(manifest.names));
}

/** Whether the server serves `name`, as the latest manifest read (or the last pass's) says; before any, it is read. */
const serves = (wallet: ShieldedWallet, name: string): boolean =>
  (wallet.served ?? new Set(Object.keys(wallet.state.manifest?.names ?? { [name]: 0 }))).has(name);

/**
 * The three files at the same time, each's missing bytes as of the target height T. A copy held from byte 0 is checked
 * against T's `ETag` (from the pass's manifest when the wallet has no genesis yet).
 */
function readShieldedFiles(
  ctx: SyncContext,
  wallet: ShieldedWallet,
  target: number,
  onWait: (text: string) => void,
): Promise<FilesRead> {
  const file = (
    name: string,
    align: number,
    offset: () => number,
    get: () => Uint8Array,
    set: (bytes: Uint8Array) => void,
    optional = false,
  ): FileTask => {
    const run = async (held: Uint8Array) => {
      try {
        const read = await readFile(
          ctx,
          { name, bytes: held, offset: offset(), align },
          etagContext(wallet, name),
          target,
          onWait,
        );
        set(read.bytes);
        return read;
      } catch (error) {
        if (optional && error instanceof ServerError && error.status === 404) return 0;
        throw error;
      }
    };
    return {
      name,
      read: () => run(get()),
      again: async () => {
        // The file read again from where the copy begins: what was scanned or compared of it is done again.
        const read = await run(new Uint8Array(0));
        if (name === 'commitments') wallet.state.scanned = wallet.state.start[0];
        if (name === 'nullifiers') wallet.recompare = true;
        return read;
      },
    };
  };
  const tasks = [
    file(
      'commitments',
      COMMITMENT_ENTRY_BYTES,
      () => wallet.state.start[0] * COMMITMENT_ENTRY_BYTES,
      () => wallet.commitments,
      (b) => (wallet.commitments = b),
    ),
    file(
      'nullifiers',
      NULLIFIER_ENTRY_BYTES,
      () => wallet.state.start[1] * NULLIFIER_ENTRY_BYTES,
      () => wallet.nullifiers,
      (b) => (wallet.nullifiers = b),
    ),
    file(
      'paths',
      NODE_BYTES,
      () => 0,
      () => wallet.roots,
      (b) => (wallet.roots = b),
    ),
    // The date map, for the caller's history (which day an entry was written on): a day's pair is appended to it.
    ...(serves(wallet, 'date-map')
      ? [
          file(
            'date-map',
            1,
            () => 0,
            () => wallet.dateMap,
            (b) => (wallet.dateMap = b),
            true,
          ),
        ]
      : []),
  ];
  return readFiles(ctx, tasks, (m) => checkManifest(ctx, wallet, m), target);
}

function filesNote(
  wallet: ShieldedWallet,
  before: { commitments: number; nullifiers: number; roots: number },
  read: FilesRead,
): string {
  return (
    `commitments ${before.commitments} → ${wallet.commitmentsHeld}, nullifiers ${before.nullifiers} → ${wallet.nullifiersHeld}, group roots ${before.roots} → ${wallet.rootsHeld}; ` +
    `etag checked: ${read.checked.join(', ') || 'none'}` +
    (read.again.length > 0 ? `; read again from the start: ${read.again.join(', ')}` : '')
  );
}

const held = (wallet: ShieldedWallet) => ({
  commitments: wallet.commitmentsHeld,
  nullifiers: wallet.nullifiersHeld,
  roots: wallet.rootsHeld,
});

/** The scan of the commitment entries not scanned yet: every match a candidate. Returns the entries scanned. */
function scanPhase(ctx: SyncContext, wallet: ShieldedWallet, keys: ShieldedKeys): Promise<number> {
  const { platform } = ctx;
  return ctx.meter.phase('shielded · scan', async (note) => {
    const from = (wallet.state.scanned - wallet.state.start[0]) * COMMITMENT_ENTRY_BYTES;
    const entries = wallet.commitments.subarray(from);
    const hits = await platform.scan(entries, keys.scanSecret);
    const candidates: ShieldedCandidate[] = [];
    for (const hit of hits) {
      const entry = entries.slice(hit * COMMITMENT_ENTRY_BYTES, (hit + 1) * COMMITMENT_ENTRY_BYTES);
      // Whatever scanned, the kernel of this thread confirms each match; and a match counts only for a point the
      // ledger accepts: in the prime-order subgroup, not the identity.
      if (platform.kernel.scan(entry, keys.scanSecret).length !== 1) continue;
      if (platform.kernel.pads(entry.subarray(0, 32), keys.scanSecret) === null) continue;
      candidates.push({ position: wallet.state.scanned + hit, entry, tries: 0 });
    }
    const count = entries.length / COMMITMENT_ENTRY_BYTES;
    wallet.state.scanned += count;
    const known = new Set([
      ...wallet.state.candidates.map((c) => c.position),
      ...wallet.state.coins.map((c) => c.position),
    ]);
    const added = candidates.filter((c) => !known.has(c.position));
    wallet.state.candidates.push(...added);
    note(
      `${count} entries by ${platform.scannerName}: ${candidates.length} candidate${candidates.length === 1 ? '' : 's'}`,
    );
    return count;
  });
}

/**
 * The coins' nullifiers against the nullifier file's entries from `from` (every entry for a coin of `fresh`), with no
 * request.
 */
function matchPhase(
  ctx: SyncContext,
  wallet: ShieldedWallet,
  from: number,
  fresh: ReadonlySet<ShieldedCoin>,
  height: number,
): Promise<void> {
  return ctx.meter.phase('shielded · nullifier file', async (note) => {
    let matched = 0;
    // After the file was read again from its start, every coin is compared with the whole file.
    const since = wallet.recompare ? wallet.state.start[1] : Math.min(from, wallet.nullifiersHeld);
    const newRange = wallet.nullifiers.subarray((since - wallet.state.start[1]) * NULLIFIER_ENTRY_BYTES);
    for (const coin of wallet.state.coins) {
      if (coin.spend !== undefined) continue;
      const nullifier = fromHex(coin.nullifier, 32);
      // A coin settled by this pass's call is compared with the whole file held; the others with the entries read since.
      const matches = fresh.has(coin)
        ? nullifierMatches(wallet.nullifiers, nullifier, wallet.state.start[1])
        : nullifierMatches(newRange, nullifier, since);
      if (addNullifierMatches(coin, matches, height)) matched++;
    }
    wallet.recompare = false;
    note(
      `${wallet.nullifiersHeld - from} new entries; ${matched} coin${matched === 1 ? '' : 's'} with a new 7-byte match`,
    );
  });
}

async function passOnce(
  ctx: SyncContext,
  wallet: ShieldedWallet,
  keys: ShieldedKeys,
  target: number,
): Promise<Omit<ShieldedPass, 'cost' | 'calls' | 'log'>> {
  const { platform, client, meter, options } = ctx;
  const copy = wallet.state.manifest;
  const first = copy === null;
  const hash = kernelTreeHash(platform.kernel);
  const call = (purpose: string) => ({ requestsPerTable: options.requestsPerTable, purpose, onCall: ctx.onCall });

  // A wallet with a start date, at its first pass: the date map, read whole as of T, gives where each file starts. It
  // is kept, and checked with the other files once the manifest gave the genesis.
  if (
    first &&
    options.startDate !== undefined &&
    serves(wallet, 'date-map') &&
    wallet.commitments.length === 0 &&
    wallet.nullifiers.length === 0 &&
    wallet.state.scanned === 0
  ) {
    await meter.phase('shielded · date map', async (note) => {
      const read = await readFile(
        ctx,
        { name: 'date-map', bytes: new Uint8Array(0), offset: 0, align: 1 },
        etagContext(wallet, 'date-map'),
        target,
        note,
      );
      wallet.dateMap = read.bytes;
      const map = decodeDateMap(read.bytes);
      const [commitments, nullifiers] = startPointer(map, options.startDate!, options.stepBackDays);
      wallet.state.start = [commitments, nullifiers];
      wallet.state.scanned = commitments;
      note(
        `${map.pointers.length} days${read.checked ? ', etag checked' : ''}; start at commitments ${commitments}, nullifiers ${nullifiers}`,
      );
    });
  }

  // (1) Every file's missing bytes as of T, at the same time; (2) the scan of them.
  wallet.recompare = false;
  const nullifiersBefore = wallet.nullifiersHeld;
  const before = held(wallet);
  await meter.phase('shielded · files', async (note) => {
    const read = await readShieldedFiles(ctx, wallet, target, note);
    note(`as of height ${target}: ${filesNote(wallet, before, read)}`);
  });
  const scanned = await scanPhase(ctx, wallet, keys);
  wallet.state.filesHeight = target;

  // (3) The manifest of T, which the files are at, each file held from byte 0 checked against its etag.
  const manifest = await manifestOfT(ctx, wallet, target);
  if (
    !servesTable(manifest, 'commitments') ||
    !servesTable(manifest, 'nullifiers') ||
    !servesTable(manifest, 'paths')
  ) {
    throw new Error(
      `the server's mod-shielded serves no table of ${['commitments', 'nullifiers', 'paths'].filter((n) => !servesTable(manifest, n)).join(', ')} at height ${manifest.height}`,
    );
  }
  await meter.phase('shielded · check', async (note) => {
    const context = (name: string) => etagContext(wallet, name);
    const checked = await checkAgainst(manifest, context, {
      commitments: wallet.state.start[0] === 0 ? wallet.commitments : undefined,
      nullifiers: wallet.state.start[1] === 0 ? wallet.nullifiers : undefined,
      paths: wallet.roots,
      'date-map': wallet.dateMap.length === 0 ? undefined : wallet.dateMap,
    });
    note(`the files as of height ${target} against its etags: ${checked.join(', ')}`);
  });

  // (4) The masks at T. Those of `commitments` and `paths` are kept between passes; the nullifier table's are read
  // whole at every pass and kept for this pass only (a block's masks change when a record is written to it, and
  // `changesSince` lists none of them).
  const nullifierMasks: MaskStore = new Map();
  await meter.phase('shielded · masks', async (note) => {
    const parts = masksToRead(copy, manifest, wallet);
    const ofNullifiers = nullifierReadMasks(manifest);
    await Promise.all([
      downloadMasks(client, manifest, parts, wallet.masks),
      downloadMasks(client, manifest, ofNullifiers, nullifierMasks),
    ]);
    note(
      `${parts.length} block${parts.length === 1 ? '' : 's'} of commitments and paths, ${ofNullifiers.length} of nullifiers, at height ${manifest.height}`,
    );
  });

  // (5) Call 1, `commitments`: the candidates' read records, oldest first.
  let settled = 0;
  let dropped = 0;
  const newCoins: ShieldedCoin[] = [];
  await meter.phase('shielded · call commitments', async (note) => {
    const entries = manifest.names['commitments']!.entries!;
    const pending = wallet.state.candidates.filter((c) => c.position < entries).sort((a, b) => a.position - b.position);
    const read = await readRecords(
      platform,
      client,
      manifest,
      wallet.masks,
      'commitments',
      pending.map((c) => c.position),
      READ_RECORD_BYTES,
      call('coin records'),
    );
    const left: ShieldedCandidate[] = wallet.state.candidates.filter((c) => c.position >= entries);
    for (const candidate of pending) {
      const record = read.records.get(candidate.position);
      if (record === undefined) {
        left.push(candidate);
        continue;
      }
      const result = settleOutput(platform.ledger, platform.kernel, candidate.entry, record, keys);
      if ('reason' in result) {
        // Another's entry, or wrong cells: read again inside the next passes' own calls, then dropped.
        candidate.tries++;
        if (candidate.tries < 3) left.push(candidate);
        else {
          dropped++;
          ctx.log(`a match of the scan was dropped after 3 reads: ${result.reason}`);
        }
        continue;
      }
      newCoins.push({
        position: candidate.position,
        commitment: result.commitment,
        ...result.coin,
        nullifier: platform.ledger.coinNullifier(result.coin, keys.zswap.coinSecretKey),
        foundAt: manifest.height,
        matches: [],
        cleanReads: [],
        cleared: false,
      });
      settled++;
    }
    wallet.state.candidates = left.sort((a, b) => a.position - b.position);
    wallet.state.coins.push(...newCoins);
    wallet.state.coins.sort((a, b) => a.position - b.position);
    note(
      `${describeCall(read)}: ${settled} coin${settled === 1 ? '' : 's'} settled, ${dropped} dropped, ${left.length} left for the next pass`,
    );
  });

  // (6) The 7-byte matches, from the nullifier file alone.
  await matchPhase(ctx, wallet, nullifiersBefore, new Set(newCoins), manifest.height);

  // (7) Call 2, `nullifiers`: the records at every position a held-back coin matched, the oldest match first. A coin
  // whose positions did not all fit stays held back; no further call is sent because of anything read here.
  await meter.phase('shielded · call nullifiers', async (note) => {
    const limit = manifest.names['nullifiers']!.entries!;
    const pending = wallet.state.coins
      .filter(heldBack)
      .sort((a, b) => (a.matchedAt ?? 0) - (b.matchedAt ?? 0) || a.position - b.position);
    const positions = [...new Set(pending.flatMap((c) => c.matches.filter((p) => p < limit)))];
    // The table's cells hold 34 bytes a record, the last one zero: reading 34 lets `settleNullifier` tell cells that are no record.
    const read = await readRecords(
      platform,
      client,
      manifest,
      nullifierMasks,
      'nullifiers',
      positions,
      NULLIFIER_RECORD.cellsBytes,
      call('nullifier records'),
    );
    let spent = 0;
    let clean = 0;
    let cleared = 0;
    let unread = 0;
    for (const coin of pending) {
      try {
        const outcome = applyNullifierRead(coin, read.records, limit, manifest.height);
        if (outcome === 'spent') spent++;
        else if (outcome === 'unread') unread++;
        else {
          clean++;
          if (outcome === 'cleared') cleared++;
        }
      } catch (error) {
        // Two records completing one nullifier: a wrong answer. The read is dropped and the coin stays held back.
        unread++;
        ctx.log(`a nullifier read was dropped: ${(error as Error).message}`);
      }
    }
    note(
      `${describeCall(read)} for ${positions.length} position${positions.length === 1 ? '' : 's'}: ${spent} spent, ${clean} clean read${clean === 1 ? '' : 's'} (${cleared} available again), ${unread} still held back`,
    );
  });

  // (8) Call 3, `paths`: the group still filling first (with or without a coin of the wallet in it), then the groups
  // of the coins not spent whose full record is not held, available coins before held-back ones.
  const shape = groupsOf(manifest, 'paths');
  const size = shape.treeSize;
  const openRoot = fromHex(manifest.names['paths']!.openRoot!, 32);
  const expectedRoot = fromHex(manifest.names['paths']!.root!, 32);
  if (wallet.rootsHeld < shape.fullGroups)
    throw new TreeMaterialError(
      MODULE,
      'zswap-commitments',
      manifest.height,
      `file/paths holds ${wallet.rootsHeld} group roots, the tree has ${shape.fullGroups} full groups`,
    );
  const closedRoots = wallet.roots.subarray(0, shape.fullGroups * NODE_BYTES);
  // A record read while its group was filling is of the height it was read at only.
  for (const [group, record] of wallet.groups)
    if (!record.full && record.height !== manifest.height) wallet.groups.delete(group);
  const alive = wallet.state.coins.filter((c) => c.spend === undefined && c.position < size);
  await meter.phase('shielded · call paths', async (note) => {
    const wanted: number[] = [];
    if (shape.openGroup !== undefined) wanted.push(shape.openGroup);
    for (const coin of [...alive.filter((c) => !heldBack(c)), ...alive.filter(heldBack)]) {
      const group = Math.floor(coin.position / GROUP_SIZE);
      if (wallet.groups.get(group)?.full === true || wanted.includes(group)) continue;
      wanted.push(group);
    }
    const read = await readRecords(
      platform,
      client,
      manifest,
      wallet.masks,
      'paths',
      wanted,
      GROUP_SIZE * NODE_BYTES,
      call('groups of 256 commitments'),
    );
    let kept = 0;
    let refused = 0;
    for (const [group, record] of read.records) {
      const open = group === shape.openGroup;
      const root = open ? openRoot : closedRoots.subarray(group * NODE_BYTES, (group + 1) * NODE_BYTES);
      // A record is kept only when it hashes to its group's root: wrong cells are read again by the next pass.
      if (!equalBytes(groupRootOf(hash, record, Math.min(GROUP_SIZE, size - group * GROUP_SIZE)), root)) {
        refused++;
        ctx.log("a record of paths does not hash to its group's root: not kept");
        continue;
      }
      wallet.groups.set(group, { record, full: !open, height: manifest.height });
      kept++;
    }
    // The groups' roots must lead to the manifest's root: closed roots from the file, the open root from the manifest.
    try {
      rootFromGroups(hash, { size, closedRoots, openRoot }, { expectedRoot, memo: wallet.memo, tree: wallet.tree });
    } catch (error) {
      throw new TreeMaterialError(MODULE, 'zswap-commitments', manifest.height, (error as Error).message);
    }
    note(
      `${describeCall(read)} for ${wanted.length} group${wanted.length === 1 ? '' : 's'}: ${kept} kept${refused > 0 ? `, ${refused} refused` : ''}; the group roots lead to the root of height ${manifest.height}`,
    );
  });
  if (shape.openGroup !== undefined && !wallet.groups.has(shape.openGroup)) {
    throw new TreeMaterialError(
      MODULE,
      'zswap-commitments',
      manifest.height,
      `the record of the group still filling (${shape.openGroup}) was not read: the tree cannot be built at its size`,
    );
  }

  // The coins as the pass gives them, and the groups the state needs.
  const groups = new Map<number, Uint8Array>();
  if (shape.openGroup !== undefined) groups.set(shape.openGroup, wallet.groups.get(shape.openGroup)!.record);
  const coins: ShieldedPassCoin[] = wallet.state.coins.map((coin) => {
    let status: ShieldedCoinStatus;
    if (coin.spend !== undefined)
      status = {
        kind: 'spent',
        height: coin.spend.height,
        transactionIndex: coin.spend.transactionIndex,
        entry: coin.spend.entry,
      };
    else if (heldBack(coin)) status = { kind: 'held-back', reason: 'nullifier-match' };
    else {
      const group = Math.floor(coin.position / GROUP_SIZE);
      const slot = coin.position % GROUP_SIZE;
      const record = wallet.groups.get(group)?.record;
      const inTree =
        record !== undefined &&
        equalBytes(record.subarray(slot * NODE_BYTES, (slot + 1) * NODE_BYTES), fromHex(coin.commitment, 32));
      if (record !== undefined && !inTree) ctx.log("a coin's slot does not hold its commitment: the coin is held back");
      if (inTree) {
        groups.set(group, record);
        status = { kind: 'unspent' };
      } else status = { kind: 'held-back', reason: 'path-pending' };
    }
    return {
      position: coin.position,
      commitment: coin.commitment,
      nullifier: coin.nullifier,
      nonce: coin.nonce,
      type: coin.type,
      value: coin.value,
      foundAt: coin.foundAt,
      status,
    };
  });
  const tree: TreeMaterial = {
    size,
    root: manifest.names['paths']!.root!,
    openRoot: manifest.names['paths']!.openRoot!,
    closedRoots,
    groups,
  };
  const waiting = {
    candidates: wallet.state.candidates.length,
    nullifierMatches: coins.filter((c) => c.status.kind === 'held-back' && c.status.reason === 'nullifier-match')
      .length,
    paths: coins.filter((c) => c.status.kind === 'held-back' && c.status.reason === 'path-pending').length,
  };

  const days = wallet.dateMap.length === 0 ? undefined : decodeDateMap(wallet.dateMap);
  const dateMap =
    days === undefined
      ? { t0: 0, commitments: [], nullifiers: [] }
      : { t0: days.t0, commitments: days.pointers.map((p) => p[0]), nullifiers: days.pointers.map((p) => p[1]) };

  // The manifest whose masks the wallet holds is the copy the next pass's `changesSince` starts from.
  wallet.state.manifest = manifest;
  return {
    module: MODULE,
    genesis: manifest.genesis,
    height: manifest.height,
    blockHash: manifest.blockHash,
    blockTime: manifest.blockTime,
    root: tree.root,
    treeSize: size,
    nullifiers: manifest.names['nullifiers']!.entries!,
    dateMap,
    coins,
    complete: waiting.candidates === 0 && waiting.nullifierMatches === 0 && waiting.paths === 0,
    waiting,
    tree,
    first,
    scanned,
  };
}

/**
 * The masks a pass downloads of `commitments` and `paths`: every block served at a first pass; after it, the blocks
 * `changesSince` lists.
 */
function masksToRead(copy: Manifest | null, now: Manifest, wallet: ShieldedWallet): MaskPart[] {
  if (copy === null || wallet.masks.size === 0) return masksToDownload(now);
  const changes = changesSince(copy, now);
  if (changes.restart !== undefined) throw new Restart(changes.restart, `a new ${changes.restart}`);
  for (const name of changes.dropped)
    for (const key of [...wallet.masks.keys()]) if (key.startsWith(`${name}/`)) wallet.masks.delete(key);
  // The nullifier table's masks are never kept: `changesSince` lists none of them.
  return changes.names.flatMap((n) => n.masks);
}

export type { CallReport };
