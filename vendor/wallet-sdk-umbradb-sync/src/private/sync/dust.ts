/**
 * One pass of the Dust sync against `mod-dust`, at one target height T of the server's window. Ported from the web
 * wallet's `src/sync/dust.ts` (`updateOnce`, `readSpendsTail`, `readDustFiles`, `scanPhase`, `walk`,
 * `readGenerationRoots`, `masksToRead`, the spend columns), with storage, the update-versus-sync choices and the
 * sent-transaction bookkeeping removed.
 *
 * A pass, always in this order and always with the same four private calls:
 *
 * 1. The public files by their tails as of T, at the same time: the first-coins map, its change log (a returning wallet),
 *    the spend file from the start of the chunk holding its next entry (after that chunk's entry of `spends-chunks`),
 *    the group roots of the commitment tree; each copy held from byte 0 checked against T's `ETag`;
 * 2. The map scanned with the wallet's Dust public key (every match a candidate) and the change log's entries of its own
 *    Night records applied: on the device;
 * 3. The manifest of T (genesis and ledger era checked: a new era drops everything held), every file held from byte 0
 *    checked against its `etag`, and the generation tree's group roots read under the manifest's `etag`;
 * 4. The Dust parameters in force at every spend chunk's first height (`core-ledger-parameters`, a public read that names
 *    chunk boundaries only, the same for every wallet);
 * 5. The masks of `paths`, `first-coins` and `generation-paths`: the blocks `changesSince` lists (every block at a first
 *    pass);
 * 6. Call 1, `first-coins`: the candidates' first-coin records;
 * 7. The walk, with no request: from each chain's coin through the spend file, every entry whose 4 bytes are the coin's
 *    nullifier's opening a branch, and a branch for each distinct set of parameters the entry's chunk bounds give;
 * 8. Calls 2 and 3, both to `paths`: the group still filling (always) and the groups of every coin the walk reached whose
 *    full record is not held, in the walk's order; what the first call did not hold goes in the second. Each chain ends
 *    at the last coin whose slot holds the commitment the wallet computed;
 * 9. Call 4, `generation-paths`: the group still filling (always) and the groups of the chains' Night records.
 *
 * Rules stricter than, or added to, the web wallet's:
 *
 * - The filling group of each tree is read at every pass, so both trees can be built at their exact size;
 * - The four calls are sent at every pass with one fixed size (`../pir/reader.ts`), whatever was found;
 * - A full group's record of the commitment tree is kept once read and checked (the web wallet read each chain's last
 *   coin's group again at every sync; with calls of a fixed size, not reading it again shows nothing);
 * - Every confirmed spend is kept with what history needs (fee, declared time, its chunk's first height and the next
 *   chunk's, the follow-up coin's position);
 * - The parameters a follow-up coin is derived with are those of its spend's chunk bounds, not the manifest's.
 */

import type {
  DustGenerationInfo,
  DustParameters as LedgerDustParameters,
  QualifiedDustOutput,
} from '@midnightntwrk/ledger-v9';

import type { DustKeys } from '../keys.js';
import { bigIntToLe, equalBytes, fromHex, toHex } from '../lib/bytes.js';
import { etagOfBytes, type FileEtagContext } from '../lib/etag.js';
import {
  changesSince,
  decodeDateMap,
  decodeSpendChunks,
  FIRST_COIN_CHANGE_BYTES,
  FIRST_COIN_MAP_ENTRY_BYTES,
  FIRST_COIN_RECORD_BYTES,
  firstCoinChangesOf,
  firstCoinMatches,
  firstCoinRecordParts,
  generationValue,
  GROUP_SIZE,
  groupRootOf,
  groupsOf,
  type LedgerHashFunctions,
  type Manifest,
  type MaskPart,
  masksToDownload,
  NODE_BYTES,
  rootFromGroups,
  servesTable,
  SPEND_CHUNK_ENTRIES,
  SPEND_INDEX_ENTRY_BYTES,
  type SpendChunk,
  spendChunkEnd,
  type TreeId,
  UpperMemo,
  withSpentTime,
} from '../lib/umbradb.js';
import { FileShrank, MovedOn, Refusal, ServerError } from '../net/http.js';
import { describeCall, downloadMasks, type MaskStore, pooled, readRecords } from '../pir/reader.js';
import type { Ledger } from '../platform.js';
import { kernelTreeHash } from '../runtime.js';
import type { DustPass, DustPassChain, DustPassCoin, DustPassSpend, TreeMaterial } from '../types.js';
import {
  appended,
  checkGenesis,
  manifestOfHeight,
  Restart,
  startPointer,
  type SyncContext,
  withRestarts,
} from './common.js';
import {
  checkAgainst,
  EtagMismatch,
  type FilesRead,
  type FileTask,
  knowsContext,
  readFile,
  readFiles,
} from './files.js';
import { type GroupRecord, TreeMaterialError } from './shielded.js';

/** A Dust coin of the wallet, as the ledger's `QualifiedDustOutput` without its owner (the wallet's key). */
export type DustCoin = DustPassCoin;

/** The three Dust parameters, as decimal strings (how the manifest and the parameters route give them). */
interface ParameterValues {
  readonly nightDustRatio: string;
  readonly generationDecayRate: string;
  readonly dustGracePeriodSeconds: string;
}

/** A chain of the wallet: a first coin and the coins its spends made. */
export interface DustChain {
  /** The first coin's map index, which is its generation index. */
  readonly index: number;
  /** The first-coin record, its spent time kept current from the change log. */
  record: Uint8Array;
  readonly first: DustCoin;
  /** The coin the chain ends at: the last one that passed the check. */
  last: DustCoin;
  /**
   * `checked`: every coin after `last` was read and failed (or there was none); `waiting`: a coin after it was not
   * read.
   */
  status: 'checked' | 'waiting';
  /** Every confirmed spend from the first coin to `last`. */
  spends: DustPassSpend[];
}

interface DustState {
  genesis: string;
  eraFirstHeight: number;
  manifest: Manifest | null;
  /** The first entry held of `spends` (a multiple of 4,096) and of `first-coins`. */
  start: [number, number];
  /** The byte of `file/spends` the bytes kept begin at: chunk `start[0] / 4,096`'s start (0 from the first entry). */
  spendsFrom: number;
  /** Entries of the map scanned, from the file's start. */
  scanned: number;
  /** Entries of the change log applied; undefined until the first read of the wallet's records. */
  changesHeld: number | undefined;
  /** Map indexes that matched the wallet's key and are not settled yet. */
  candidates: { index: number; tries: number }[];
  chains: DustChain[];
  /** The height every file was read as of at the last pass. */
  filesHeight: number;
  /** For each pass that read new spend entries: its height and the file's entry count then, oldest first. */
  marks: { height: number; entries: number }[];
}

const emptyState = (): DustState => ({
  genesis: '',
  eraFirstHeight: -1,
  manifest: null,
  start: [0, 0],
  spendsFrom: 0,
  scanned: 0,
  changesHeld: undefined,
  candidates: [],
  chains: [],
  filesHeight: 0,
  marks: [],
});

/** The spend file's entries held, one column a value, from entry `first`. */
export interface SpendColumns {
  first: number;
  /** Each entry's 4-byte prefix as a little-endian word. */
  prefixes: Uint32Array;
  declaredTimes: Float64Array;
  positions: Float64Array;
  fees: bigint[];
}

const emptySpends = (first = 0): SpendColumns => ({
  first,
  prefixes: new Uint32Array(0),
  declaredTimes: new Float64Array(0),
  positions: new Float64Array(0),
  fees: [],
});

/**
 * `held`'s first `count` entries, then `chunks`' entries from entry `count` of the file on (entries already held
 * skipped). The columns are allocated once, at their length.
 */
export function withChunks(held: SpendColumns, count: number, chunks: readonly SpendChunk[]): SpendColumns {
  const kept = count - held.first;
  const parts: { chunk: SpendChunk; skip: number }[] = [];
  let next = count;
  for (const chunk of chunks) {
    const skip = Math.max(0, next - chunk.first);
    if (skip >= chunk.count) continue;
    if (chunk.first + skip !== next)
      throw new RangeError(`spend entries from ${chunk.first + skip} do not follow the ${next} held`);
    parts.push({ chunk, skip });
    next += chunk.count - skip;
  }
  const total = next - held.first;
  const out: SpendColumns = {
    first: held.first,
    prefixes: new Uint32Array(total),
    declaredTimes: new Float64Array(total),
    positions: new Float64Array(total),
    fees: held.fees.slice(0, kept),
  };
  out.prefixes.set(held.prefixes.subarray(0, kept));
  out.declaredTimes.set(held.declaredTimes.subarray(0, kept));
  out.positions.set(held.positions.subarray(0, kept));
  let at = kept;
  for (const { chunk, skip } of parts) {
    const p = chunk.prefixes;
    for (let i = skip; i < chunk.count; i++, at++) {
      out.prefixes[at] = (p[i * 4]! | (p[i * 4 + 1]! << 8) | (p[i * 4 + 2]! << 16) | (p[i * 4 + 3]! << 24)) >>> 0;
      out.declaredTimes[at] = chunk.declaredTimes[i]!;
      out.positions[at] = chunk.positions[i]!;
      out.fees.push(chunk.fees[i]!);
    }
  }
  return out;
}

/** What the Dust half holds in memory, as `DustWallet.snapshot` takes it. */
export interface DustSnapshot {
  readonly state: DustState;
  readonly map: Uint8Array;
  readonly spendBytes: Uint8Array;
  readonly spendOffsets: number[];
  readonly spendsStored: number;
  readonly spends: SpendColumns;
  readonly chunkHeights: Map<number, number>;
  readonly parametersAt: Map<number, ParameterValues>;
  readonly roots: Uint8Array;
  readonly generationRoots: Uint8Array;
  readonly masks: MaskStore;
  readonly groups: Map<number, GroupRecord>;
}

/** The Dust half: what it holds, in memory only. */
export class DustWallet {
  state: DustState = emptyState();
  /** `file/first-coins` from entry `start[1]`. */
  map: Uint8Array = new Uint8Array(0);
  /** `file/spends` as read from the server, from byte `state.spendsFrom`. */
  spendBytes: Uint8Array = new Uint8Array(0);
  /** Where each chunk the bytes hold begins in them. */
  spendOffsets: number[] = [];
  /** The file's entries the bytes hold (from the file's first). */
  spendsStored = 0;
  /** The spend entries decoded. */
  spends: SpendColumns = emptySpends();
  /** The block height of each chunk's first entry, by chunk number: from each chunk's header. */
  chunkHeights = new Map<number, number>();
  /** The Dust parameters in force after a height, as read from `core-ledger-parameters`: they never change for a height. */
  parametersAt = new Map<number, ParameterValues>();
  /** `file/paths`: the Dust commitment tree's full groups' roots. */
  roots: Uint8Array = new Uint8Array(0);
  /** `file/generation-paths`: the generation tree's full groups' roots, as at the last pass's height. */
  generationRoots: Uint8Array = new Uint8Array(0);
  masks: MaskStore = new Map();
  /** The commitment tree's group records read and checked, by group. */
  groups = new Map<number, GroupRecord>();
  #memo: UpperMemo | undefined;

  get mapHeld(): number {
    return this.state.start[1] + this.map.length / FIRST_COIN_MAP_ENTRY_BYTES;
  }

  get spendsHeld(): number {
    return this.spends.first + this.spends.prefixes.length;
  }

  get tree(): TreeId {
    return { name: `${this.state.genesis}/era-${this.state.eraFirstHeight}/dust-commitments` };
  }

  get generationTree(): TreeId {
    return { name: `${this.state.genesis}/era-${this.state.eraFirstHeight}/dust-generations`, inPlace: true };
  }

  get memo(): UpperMemo {
    this.#memo ??= new UpperMemo(this.tree);
    return this.#memo;
  }

  /** Drops everything held: a new chain, or a new ledger era. */
  reset(): void {
    this.state = emptyState();
    this.map = new Uint8Array(0);
    this.spendBytes = new Uint8Array(0);
    this.spendOffsets = [];
    this.spendsStored = 0;
    this.spends = emptySpends();
    this.chunkHeights = new Map();
    this.parametersAt = new Map();
    this.roots = new Uint8Array(0);
    this.generationRoots = new Uint8Array(0);
    this.masks = new Map();
    this.groups = new Map();
    this.#memo = undefined;
  }

  /**
   * What the half holds, to put back if a pass fails: a copy of the state (its lists change in place) and of the maps,
   * and the files' arrays and the spend columns as they are (a pass replaces them, and never changes one in place).
   */
  snapshot(): DustSnapshot {
    return {
      state: structuredClone(this.state),
      map: this.map,
      spendBytes: this.spendBytes,
      spendOffsets: this.spendOffsets,
      spendsStored: this.spendsStored,
      spends: this.spends,
      chunkHeights: new Map(this.chunkHeights),
      parametersAt: new Map(this.parametersAt),
      roots: this.roots,
      generationRoots: this.generationRoots,
      masks: new Map(this.masks),
      groups: new Map(this.groups),
    };
  }

  /** Puts back what `snapshot` took. The tree memo stays: it keeps only nodes of full groups, which never change. */
  restore(held: DustSnapshot): void {
    if (held.state.genesis !== this.state.genesis || held.state.eraFirstHeight !== this.state.eraFirstHeight)
      this.#memo = undefined;
    this.state = held.state;
    this.map = held.map;
    this.spendBytes = held.spendBytes;
    this.spendOffsets = held.spendOffsets;
    this.spendsStored = held.spendsStored;
    this.spends = held.spends;
    this.chunkHeights = held.chunkHeights;
    this.parametersAt = held.parametersAt;
    this.roots = held.roots;
    this.generationRoots = held.generationRoots;
    this.masks = held.masks;
    this.groups = held.groups;
  }
}

/** A chain's generation record as the ledger takes it. */
export function generationInfo(owner: bigint, record: Uint8Array): DustGenerationInfo {
  const parts = firstCoinRecordParts(record);
  return {
    value: parts.nightValue,
    owner,
    nonce: toHex(parts.initialNonce),
    dtime: parts.spentTime === null ? undefined : new Date(Number(parts.spentTime) * 1000),
  };
}

/** A coin as the ledger's `QualifiedDustOutput`, with its owner. */
export const qualified = (coin: DustCoin, owner: bigint): QualifiedDustOutput => ({
  initialValue: coin.initialValue,
  owner,
  nonce: coin.nonce,
  seq: coin.seq,
  ctime: new Date(coin.ctime),
  backingNight: coin.backingNight,
  mtIndex: BigInt(coin.mtIndex),
});

const coinOf = (q: QualifiedDustOutput): DustCoin => ({
  initialValue: q.initialValue,
  nonce: q.nonce,
  seq: q.seq,
  ctime: q.ctime.getTime(),
  backingNight: q.backingNight,
  mtIndex: Number(q.mtIndex),
});

/** The first coin of a first-coin record for the wallet's key (`dust/first-coins.md`, "Settling a candidate"). */
export function firstCoinOf(ledger: Ledger, owner: bigint, record: Uint8Array): DustCoin {
  const parts = firstCoinRecordParts(record);
  const backingNight = toHex(parts.initialNonce);
  return {
    initialValue: parts.initialValue,
    nonce: ledger.dustFirstNonce(backingNight, owner),
    seq: 0,
    ctime: Number(parts.creationTime) * 1000,
    backingNight,
    mtIndex: Number(parts.position),
  };
}

const ledgerParameters = (ledger: Ledger, p: ParameterValues): LedgerDustParameters =>
  new ledger.DustParameters(BigInt(p.nightDustRatio), BigInt(p.generationDecayRate), BigInt(p.dustGracePeriodSeconds));

const sameParameters = (a: ParameterValues, b: ParameterValues): boolean =>
  a.nightDustRatio === b.nightDustRatio &&
  a.generationDecayRate === b.generationDecayRate &&
  a.dustGracePeriodSeconds === b.dustGracePeriodSeconds;

/** How a coin was reached: the spend entry it was derived from. */
interface Via {
  /** The entry's number in the file. */
  readonly entry: number;
  readonly nullifier: bigint;
  readonly spentPosition: number;
  readonly fee: bigint;
  readonly declaredTime: number;
}

/** A coin the walk reached: the commitment the wallet computes for it, and the coins derived from it. */
interface Reached {
  readonly coin: DustCoin;
  readonly commitment: Uint8Array;
  readonly next: Reached[];
  /** Spends from the walk's start coin. */
  readonly depth: number;
  /** The spend entry it was derived from; undefined for the walk's start coin. */
  readonly via: Via | undefined;
  /** Its group's record, when a call read it. */
  record?: Uint8Array;
}

function inOrder(root: Reached): Reached[] {
  const out: Reached[] = [];
  for (let queue = [root]; queue.length > 0;) {
    const coin = queue.shift()!;
    out.push(coin);
    queue.push(...coin.next);
  }
  return out;
}

/** The first entry held whose position is above `position`: positions rise from entry to entry. */
function firstAbove(spends: SpendColumns, position: number): number {
  let low = 0;
  let high = spends.positions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (spends.positions[mid]! > position) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * The walk of one chain from `start` through the spend entries held: every entry after a coin's position whose 4 bytes
 * are the coin's nullifier's opens a branch (`dust/spend-file.md`, "Every match is a candidate"), one for each distinct
 * set of parameters `parametersOf` gives for the entry. No request is made.
 */
function walk(
  ledger: Ledger,
  keys: DustKeys,
  spends: SpendColumns,
  start: DustCoin,
  generation: DustGenerationInfo,
  parametersOf: (entry: number) => readonly LedgerDustParameters[],
): Reached {
  const owner = keys.dustPublicKey;
  const key = keys.dust;
  const reach = (coin: DustCoin, depth: number, via: Via | undefined): Reached => {
    const q = qualified(coin, owner);
    const nullifier = ledger.dustNullifier(q, key);
    const prefix = bigIntToLe(nullifier, 32);
    const word = (prefix[0]! | (prefix[1]! << 8) | (prefix[2]! << 16) | (prefix[3]! << 24)) >>> 0;
    const next: Reached[] = [];
    // A walk deeper than any real chain of fees is a loop of chance matches: stop it.
    if (depth < 100_000) {
      for (
        let i = spends.prefixes.indexOf(word, firstAbove(spends, coin.mtIndex));
        i !== -1;
        i = spends.prefixes.indexOf(word, i + 1)
      ) {
        const entry = spends.first + i;
        const step: Via = {
          entry,
          nullifier,
          spentPosition: coin.mtIndex,
          fee: spends.fees[i]!,
          declaredTime: spends.declaredTimes[i]!,
        };
        for (const parameters of parametersOf(entry)) {
          const successor = ledger.successorDustUtxo(
            q,
            new Date(step.declaredTime * 1000),
            step.fee,
            BigInt(spends.positions[i]!),
            generation,
            key,
            parameters,
          );
          next.push(reach(coinOf(successor), depth + 1, step));
        }
      }
    }
    return { coin, commitment: bigIntToLe(ledger.dustCommitment(q), 32), next, depth, via };
  };
  return reach(start, 0, undefined);
}

/** One pass of the Dust half at T: again from nothing held after a new chain or era. */
export function passDust(
  ctx: SyncContext,
  wallet: DustWallet,
  keys: DustKeys,
  target: number,
): Promise<Omit<DustPass, 'cost' | 'calls' | 'log'>> {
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

/** The first 4 bytes of a coin's nullifier as the spend file's columns hold them: a little-endian word. */
function prefixWordOf(ledger: Ledger, keys: DustKeys, coin: DustCoin): number {
  const prefix = bigIntToLe(ledger.dustNullifier(qualified(coin, keys.dustPublicKey), keys.dust), 32);
  return (prefix[0]! | (prefix[1]! << 8) | (prefix[2]! << 16) | (prefix[3]! << 24)) >>> 0;
}

/**
 * Whether `added` (the bytes one height added to the Dust public files) holds anything of the wallet's. Nothing of the
 * wallet changes.
 */
export function peekDust(
  ledger: Ledger,
  wallet: DustWallet,
  keys: DustKeys,
  added: { readonly spends: Uint8Array; readonly firstCoins: Uint8Array; readonly firstCoinsChanges: Uint8Array },
): boolean {
  if (
    added.firstCoins.length > 0 &&
    firstCoinMatches(added.firstCoins, [bigIntToLe(keys.dustPublicKey, 32)]).length > 0
  )
    return true;
  if (
    added.firstCoinsChanges.length > 0 &&
    firstCoinChangesOf(
      added.firstCoinsChanges,
      wallet.state.chains.map((c) => c.index),
    ).length > 0
  )
    return true;
  if (added.spends.length > 0 && wallet.state.chains.length > 0) {
    const words = new Set(wallet.state.chains.map((chain) => prefixWordOf(ledger, keys, chain.last)));
    for (const chunk of decodeSpendChunks(added.spends)) {
      const p = chunk.prefixes;
      for (let i = 0; i < chunk.count; i++) {
        const word = (p[4 * i]! | (p[4 * i + 1]! << 8) | (p[4 * i + 2]! << 16) | (p[4 * i + 3]! << 24)) >>> 0;
        if (words.has(word)) return true;
      }
    }
  }
  return false;
}

/**
 * The public files read to `target` and compared as {@link peekDust} compares. It changes the wallet: the caller puts
 * back what it held before.
 */
export async function probeDust(
  ctx: SyncContext,
  wallet: DustWallet,
  keys: DustKeys,
  target: number,
): Promise<boolean> {
  if (wallet.state.manifest === null) throw new Error('a probe before the first pass');
  const changes = { bytes: new Uint8Array(0) };
  const spendsBefore = wallet.spendsHeld;
  const records = wallet.state.chains.map((chain) => chain.record);
  await ctx.meter.phase('dust · files', async (note) => {
    await readDustFiles(ctx, wallet, changes, target, note);
  });
  const added = await scanPhase(ctx, wallet, keys, changes);
  if (added > 0) return true;
  if (wallet.state.chains.some((chain, i) => chain.record !== records[i])) return true;
  const from = Math.max(0, spendsBefore - wallet.spends.first);
  return wallet.state.chains.some(
    (chain) => wallet.spends.prefixes.indexOf(prefixWordOf(ctx.platform.ledger, keys, chain.last), from) !== -1,
  );
}

const MODULE = 'mod-dust';

/** The `etag` context of a file of the wallet's chain and era. */
const etagContext = (wallet: DustWallet, name: string): FileEtagContext => ({
  genesis: wallet.state.genesis,
  era: wallet.state.eraFirstHeight,
  module: MODULE,
  name,
});

/** The manifest of the target height T, as phase `dust · manifest`, asked again while the server has not reached T. */
function manifestOfT(ctx: SyncContext, wallet: DustWallet, target: number): Promise<Manifest> {
  return ctx.meter.phase('dust · manifest', async (note) => {
    const manifest = await manifestOfHeight(
      ctx,
      target,
      note,
      wallet.state.genesis === '' ? undefined : wallet.state.genesis,
    );
    checkManifest(ctx, wallet, manifest);
    note(`height ${manifest.height}, era from ${manifest.eraFirstHeight}`);
    return manifest;
  });
}

function checkManifest(ctx: SyncContext, wallet: DustWallet, manifest: Manifest): void {
  checkGenesis(manifest, ctx.options.expectedGenesis);
  if (manifest.eraFirstHeight === undefined) throw new Error('the mod-dust manifest names no ledger era');
  if (wallet.state.genesis !== '' && manifest.genesis !== wallet.state.genesis)
    throw new Restart('genesis', "the server's genesis is not the copy's");
  if (wallet.state.genesis !== '' && manifest.eraFirstHeight !== wallet.state.eraFirstHeight)
    throw new Restart('era', `a new ledger era starts at ${manifest.eraFirstHeight}`);
  for (const name of ['spends', 'paths', 'first-coins', 'first-coins-changes', 'generation-paths']) {
    if (manifest.names[name] === undefined)
      throw new Error(`the server's mod-dust serves no ${name}: Dust cannot be synced from it`);
  }
  wallet.state.genesis = manifest.genesis;
  wallet.state.eraFirstHeight = manifest.eraFirstHeight;
}

/**
 * Brings the spend entries held to the file's end as of T: the entry of `spends-chunks` of the chunk holding the next
 * entry the bytes kept lack (chunk c, ⌊e / 4,096⌋), then `file/spends` from that chunk's start to the end, each further
 * range under the first answer's `ETag`. The bytes kept become those before chunk c and the bytes read; held from the
 * first entry, they are checked against the `ETag` of the answer that reached the file's end. Each chunk's first
 * height, from its header, is kept. Returns the entries the bytes gained.
 */
export async function readSpendsTail(
  ctx: SyncContext,
  wallet: DustWallet,
  target: number,
  onWait?: (text: string) => void,
): Promise<{ added: number; checked: boolean; height: number | undefined }> {
  const asOf = {
    height: target,
    ...(onWait === undefined ? {} : { onWait }),
    ...(ctx.options.heightAheadMs === undefined ? {} : { waitMs: ctx.options.heightAheadMs }),
  };
  const firstChunk = wallet.state.start[0] / SPEND_CHUNK_ENTRIES;
  const stored = wallet.spendsStored;
  const chunk = Math.floor(stored / SPEND_CHUNK_ENTRIES);
  const k = chunk - firstChunk;
  // Where chunk c begins in the bytes kept: a chunk held in part, or the end of the full chunks.
  const local = k < wallet.spendOffsets.length ? wallet.spendOffsets[k]! : wallet.spendBytes.length;
  const index = await ctx.client.tail('spends-chunks', chunk * SPEND_INDEX_ENTRY_BYTES, {
    align: SPEND_INDEX_ENTRY_BYTES,
    ...asOf,
  });
  if (index.bytes.length === 0) {
    // Chunk c is not opened: nothing new, unless the bytes kept hold part of it.
    if (local < wallet.spendBytes.length)
      throw new FileShrank('spends-chunks', (chunk + 1) * SPEND_INDEX_ENTRY_BYTES, index.size);
    return { added: 0, checked: false, height: index.height };
  }
  const start = Number(new DataView(index.bytes.buffer, index.bytes.byteOffset, 8).getBigUint64(0, true));
  if (!Number.isSafeInteger(start) || (chunk === 0) !== (start === 0))
    throw new Error(`file/spends-chunks gives chunk ${chunk} the start ${start}`);
  if (wallet.spendBytes.length === 0 && stored === wallet.state.start[0]) wallet.state.spendsFrom = start;
  if (wallet.state.spendsFrom + local !== start) {
    throw new EtagMismatch(
      'spends',
      `chunk ${chunk} at byte ${wallet.state.spendsFrom + local} of the bytes kept`,
      `spends-chunks gives ${start}`,
    );
  }
  // As of a height, bytes that changed between two answers are that height's no longer: `MovedOn`, and a newer T.
  const tail = await ctx.client.tail('spends', start, { pinAfterFirst: true, ...asOf });
  if (tail.bytes.length === 0 && local < wallet.spendBytes.length)
    throw new FileShrank('spends', wallet.state.spendsFrom + wallet.spendBytes.length, tail.size);
  const chunks = tail.bytes.length === 0 ? [] : decodeSpendChunks(tail.bytes, chunk);
  const bytes = appended(wallet.spendBytes.subarray(0, local).slice(), tail.bytes);
  let checked = false;
  if (wallet.state.spendsFrom === 0 && tail.reachedEnd && knowsContext(etagContext(wallet, 'spends'))) {
    const mine = await etagOfBytes(etagContext(wallet, 'spends'), bytes);
    if (mine !== tail.etag) throw new EtagMismatch('spends', mine, tail.etag, tail.height);
    checked = true;
  }
  const offsets = wallet.spendOffsets.slice(0, k);
  for (let at = 0; at < tail.bytes.length; at = spendChunkEnd(tail.bytes, at).end) offsets.push(local + at);
  const entries = chunk * SPEND_CHUNK_ENTRIES + chunks.reduce((n, c) => n + c.count, 0);
  const columns = withChunks(wallet.spends, chunk * SPEND_CHUNK_ENTRIES, chunks);
  const heights = new Map(wallet.chunkHeights);
  for (const c of chunks) heights.set(c.first / SPEND_CHUNK_ENTRIES, c.firstHeight);
  const added = entries - stored;
  wallet.spendBytes = bytes;
  wallet.spendOffsets = offsets;
  wallet.spendsStored = entries;
  wallet.spends = columns;
  wallet.chunkHeights = heights;
  return { added, checked, height: Math.max(index.height ?? 0, tail.height ?? 0) || undefined };
}

/** Clears the spend entries kept, back to the chunk the wallet starts at: the file is read again from there. */
function clearSpends(wallet: DustWallet): void {
  wallet.spendBytes = new Uint8Array(0);
  wallet.spendOffsets = [];
  wallet.spendsStored = wallet.state.start[0];
  wallet.spends = emptySpends(wallet.state.start[0]);
  wallet.chunkHeights = new Map();
}

/**
 * The files at the same time, each's missing bytes as of the target height T (`spends` after its entry of
 * `spends-chunks`). `changes` gathers the change log's new entries, applied by the scan.
 */
function readDustFiles(
  ctx: SyncContext,
  wallet: DustWallet,
  changes: { bytes: Uint8Array },
  target: number,
  onWait: (text: string) => void,
): Promise<FilesRead> {
  const file = (
    name: string,
    align: number,
    offset: () => number,
    get: () => Uint8Array,
    set: (bytes: Uint8Array) => void,
    again?: () => void,
  ): FileTask => {
    const run = async (held: Uint8Array) => {
      const read = await readFile(
        ctx,
        { name, bytes: held, offset: offset(), align },
        etagContext(wallet, name),
        target,
        onWait,
      );
      set(read.bytes);
      return read;
    };
    return {
      name,
      read: () => run(get()),
      again: async () => {
        again?.();
        return run(new Uint8Array(0));
      },
    };
  };
  const spends = async () => {
    const read = await readSpendsTail(ctx, wallet, target, onWait);
    return { bytes: wallet.spendBytes, added: read.added, checked: read.checked, height: read.height };
  };
  const tasks: (FileTask | undefined)[] = [
    file(
      'first-coins',
      FIRST_COIN_MAP_ENTRY_BYTES,
      () => wallet.state.start[1] * FIRST_COIN_MAP_ENTRY_BYTES,
      () => wallet.map,
      (b) => (wallet.map = b),
      () => {
        // The map read again from where it begins: it is scanned again.
        wallet.state.scanned = wallet.state.start[1];
      },
    ),
    // The change log: only a wallet that holds a count reads it, from that count; its bytes are not kept.
    wallet.state.changesHeld === undefined
      ? undefined
      : file(
          'first-coins-changes',
          FIRST_COIN_CHANGE_BYTES,
          () => wallet.state.changesHeld! * FIRST_COIN_CHANGE_BYTES,
          () => changes.bytes,
          (b) => (changes.bytes = b),
        ),
    file(
      'paths',
      NODE_BYTES,
      () => 0,
      () => wallet.roots,
      (b) => (wallet.roots = b),
    ),
    {
      name: 'spends',
      read: spends,
      again: async () => {
        clearSpends(wallet);
        return spends();
      },
    },
  ];
  return readFiles(
    ctx,
    tasks.filter((t): t is FileTask => t !== undefined),
    (m) => checkManifest(ctx, wallet, m),
    target,
  );
}

const heldNow = (wallet: DustWallet, changes: { bytes: Uint8Array }) => ({
  map: wallet.mapHeld,
  spends: wallet.spendsHeld,
  changes: changes.bytes.length / FIRST_COIN_CHANGE_BYTES,
  roots: wallet.roots.length / NODE_BYTES,
});

function filesNote(
  wallet: DustWallet,
  before: ReturnType<typeof heldNow>,
  changes: { bytes: Uint8Array },
  read: FilesRead,
): string {
  return (
    `first coins ${before.map} → ${wallet.mapHeld}, spends ${before.spends} → ${wallet.spendsHeld}, change log +${changes.bytes.length / FIRST_COIN_CHANGE_BYTES - before.changes}, ` +
    `group roots ${before.roots} → ${wallet.roots.length / NODE_BYTES}; etag checked: ${read.checked.join(', ') || 'none'}` +
    (read.again.length > 0 ? `; read again from the start: ${read.again.join(', ')}` : '')
  );
}

/**
 * The map's new entries against the wallet's key; the change log's entries of its own records. Returns the new
 * candidates.
 */
function scanPhase(
  ctx: SyncContext,
  wallet: DustWallet,
  keys: DustKeys,
  changes: { bytes: Uint8Array },
): Promise<number> {
  const ownerBytes = bigIntToLe(keys.dustPublicKey, 32);
  return ctx.meter.phase('dust · scan', async (note) => {
    const from = (wallet.state.scanned - wallet.state.start[1]) * FIRST_COIN_MAP_ENTRY_BYTES;
    const matches = firstCoinMatches(wallet.map.subarray(from), [ownerBytes], wallet.state.scanned);
    const known = new Set([...wallet.state.candidates.map((c) => c.index), ...wallet.state.chains.map((c) => c.index)]);
    const added = matches.filter((match) => !known.has(match.index));
    wallet.state.candidates.push(...added.map((match) => ({ index: match.index, tries: 0 })));
    const scanned = wallet.mapHeld - wallet.state.scanned;
    wallet.state.scanned = wallet.mapHeld;
    const mine = firstCoinChangesOf(
      changes.bytes,
      wallet.state.chains.map((c) => c.index),
    );
    for (const change of mine) {
      const chain = wallet.state.chains.find((c) => c.index === change.index)!;
      chain.record = withSpentTime(chain.record, change.spentTime);
    }
    if (wallet.state.changesHeld !== undefined)
      wallet.state.changesHeld += changes.bytes.length / FIRST_COIN_CHANGE_BYTES;
    const applied = changes.bytes.length / FIRST_COIN_CHANGE_BYTES;
    changes.bytes = new Uint8Array(0);
    note(
      `${scanned} map entries: ${added.length} candidate${added.length === 1 ? '' : 's'}; ${applied} change${applied === 1 ? '' : 's'} read, ${mine.length} to the wallet's Night records`,
    );
    return added.length;
  });
}

/**
 * The Dust parameters in force after each height of `heights` not read yet (`core-ledger-parameters`). The heights are
 * the spend chunks' first heights: every chunk the wallet holds, whatever its chains, so the reads say nothing of which
 * chunk holds a spend of the wallet's. A height the server stores no parameters for gets the manifest's.
 */
async function readParameters(
  ctx: SyncContext,
  wallet: DustWallet,
  heights: readonly number[],
  fallback: ParameterValues,
): Promise<number> {
  const missing = [...new Set(heights)].filter((h) => !wallet.parametersAt.has(h));
  const read = await pooled(
    missing.map((height) => async (): Promise<ParameterValues> => {
      try {
        const answer = (await ctx.client.parameters(height)) as { dust?: Partial<ParameterValues> };
        const dust = answer.dust;
        if (
          typeof dust?.nightDustRatio !== 'string' ||
          typeof dust.generationDecayRate !== 'string' ||
          typeof dust.dustGracePeriodSeconds !== 'string'
        ) {
          throw new Error(`the ledger parameters of height ${height} hold no Dust parameters`);
        }
        return {
          nightDustRatio: dust.nightDustRatio,
          generationDecayRate: dust.generationDecayRate,
          dustGracePeriodSeconds: dust.dustGracePeriodSeconds,
        };
      } catch (error) {
        if ((error instanceof ServerError || error instanceof Refusal) && error.status === 404) {
          ctx.log(
            `no ledger parameters stored for height ${height}: the manifest's Dust parameters are used for its chunk`,
          );
          return fallback;
        }
        throw error;
      }
    }),
  );
  missing.forEach((height, i) => wallet.parametersAt.set(height, read[i]!));
  return missing.length;
}

async function passOnce(
  ctx: SyncContext,
  wallet: DustWallet,
  keys: DustKeys,
  target: number,
): Promise<Omit<DustPass, 'cost' | 'calls' | 'log'>> {
  const { platform, client, meter, options } = ctx;
  const { ledger } = platform;
  const owner = keys.dustPublicKey;
  const copy = wallet.state.manifest;
  const first = copy === null;
  const hash = kernelTreeHash(platform.kernel);
  const call = (purpose: string) => ({ requestsPerTable: options.requestsPerTable, purpose, onCall: ctx.onCall });

  // A wallet with a start date, at its first pass: the date map, read whole as of T, gives where each file starts. It
  // is checked once a manifest gave the genesis and era (its answer's ETag is kept until then).
  let dateMap: { bytes: Uint8Array; etag: string | undefined } | undefined;
  if (
    first &&
    options.startDate !== undefined &&
    wallet.map.length === 0 &&
    wallet.spends.prefixes.length === 0 &&
    wallet.state.scanned === 0
  ) {
    await meter.phase('dust · date map', async (note) => {
      const read = await readFile(
        ctx,
        { name: 'date-map', bytes: new Uint8Array(0), offset: 0, align: 1 },
        etagContext(wallet, 'date-map'),
        target,
        note,
      );
      if (!read.checked) dateMap = { bytes: read.bytes, etag: read.etag };
      const map = decodeDateMap(read.bytes);
      const [spends, firstCoins] = startPointer(map, options.startDate!, options.stepBackDays);
      // The spend file is read from the start of the chunk holding the pointer's entry.
      const chunkStart = Math.floor(spends / SPEND_CHUNK_ENTRIES) * SPEND_CHUNK_ENTRIES;
      wallet.state.start = [chunkStart, firstCoins];
      wallet.state.scanned = firstCoins;
      clearSpends(wallet);
      note(
        `${map.pointers.length} days${read.checked ? ', etag checked' : ''}; start at spends ${spends} (chunk from ${chunkStart}), first coins ${firstCoins}`,
      );
    });
  }

  // (1) Every file's missing bytes as of T, at the same time; (2) the scan and the change log, on the device.
  const changes = { bytes: new Uint8Array(0) };
  const before = heldNow(wallet, changes);
  await meter.phase('dust · files', async (note) => {
    const read = await readDustFiles(ctx, wallet, changes, target, note);
    note(`as of height ${target}: ${filesNote(wallet, before, changes, read)}`);
  });
  await scanPhase(ctx, wallet, keys, changes);
  wallet.state.filesHeight = target;
  if (wallet.spendsHeld > (wallet.state.marks.at(-1)?.entries ?? wallet.state.start[0])) {
    wallet.state.marks.push({ height: target, entries: wallet.spendsHeld });
    if (wallet.state.marks.length > 4096) wallet.state.marks.splice(0, wallet.state.marks.length - 4096);
  }

  // (3) The manifest of T, which the files are at, each file held from byte 0 checked against its etag.
  const m = await manifestOfT(ctx, wallet, target);
  for (const name of ['paths', 'first-coins', 'generation-paths']) {
    if (!servesTable(m, name))
      throw new Error(`the server's mod-dust serves no table of ${name} at height ${m.height}`);
  }
  if (m.parameters === undefined) throw new Error('the mod-dust manifest has no Dust parameters');
  const manifestParameters: ParameterValues = m.parameters;
  await meter.phase('dust · check', async (note) => {
    const context = (name: string) => etagContext(wallet, name);
    const checked = await checkAgainst(m, context, {
      'first-coins': wallet.state.start[1] === 0 ? wallet.map : undefined,
      paths: wallet.roots,
      spends: wallet.state.spendsFrom === 0 ? wallet.spendBytes : undefined,
    });
    if (dateMap !== undefined) {
      const mine = await etagOfBytes(context('date-map'), dateMap.bytes);
      if (mine !== dateMap.etag) throw new EtagMismatch('date-map', mine, dateMap.etag, target);
      checked.push('date-map');
    }
    note(`the files as of height ${target} against its etags: ${checked.join(', ')}`);
  });

  // The generation tree's roots as of T: they change in place; if T's are gone, a newer T is taken.
  await meter.phase('dust · generation roots', async (note) => {
    await readGenerationRoots(ctx, wallet, copy, m, target);
    const generation = await etagOfBytes(etagContext(wallet, 'generation-paths'), wallet.generationRoots);
    if (generation !== m.names['generation-paths']!.etag) {
      throw new Error(
        `file/generation-paths as read does not give the manifest's etag (${generation} against ${m.names['generation-paths']!.etag})`,
      );
    }
    note(`height ${m.height}: generation roots ${wallet.generationRoots.length / NODE_BYTES}, etag checked`);
  });

  // (4) The parameters at every chunk's first height. A spend of chunk k lies between chunk k's first height and chunk
  // k + 1's (for the chunk still filling: T, whose parameters are the manifest's).
  await meter.phase('dust · parameters', async (note) => {
    const heights = [...wallet.chunkHeights.values()];
    const read = await readParameters(ctx, wallet, heights, manifestParameters);
    const distinct = new Set(
      [...wallet.parametersAt.values(), manifestParameters].map(
        (p) => `${p.nightDustRatio}/${p.generationDecayRate}/${p.dustGracePeriodSeconds}`,
      ),
    );
    note(
      `${read} chunk boundaries read (${heights.length} held): ${distinct.size} distinct set${distinct.size === 1 ? '' : 's'} of Dust parameters`,
    );
  });
  const built = new Map<string, LedgerDustParameters>();
  const parametersOf = (entry: number): LedgerDustParameters[] => {
    const k = Math.floor(entry / SPEND_CHUNK_ENTRIES);
    const lowerHeight = wallet.chunkHeights.get(k);
    const upperHeight = wallet.chunkHeights.get(k + 1);
    const lower =
      lowerHeight === undefined ? manifestParameters : (wallet.parametersAt.get(lowerHeight) ?? manifestParameters);
    const upper =
      upperHeight === undefined ? manifestParameters : (wallet.parametersAt.get(upperHeight) ?? manifestParameters);
    return (sameParameters(lower, upper) ? [lower] : [lower, upper]).map((p) => {
      const id = `${p.nightDustRatio}/${p.generationDecayRate}/${p.dustGracePeriodSeconds}`;
      let made = built.get(id);
      if (made === undefined) built.set(id, (made = ledgerParameters(ledger, p)));
      return made;
    });
  };
  /** Where the spend of entry `e` lies: its chunk's first height and the next chunk's (T for the chunk still filling). */
  const spendOf = (via: Via, spent: DustCoin, created: DustCoin): DustPassSpend => {
    const k = Math.floor(via.entry / SPEND_CHUNK_ENTRIES);
    const next = wallet.chunkHeights.get(k + 1);
    // The pass that first read the entry bounds its block from above; the pass before it, from below.
    const seen = wallet.state.marks.find((mark) => mark.entries > via.entry);
    return {
      entry: via.entry,
      nullifier: via.nullifier,
      spentPosition: via.spentPosition,
      fee: via.fee,
      declaredTime: via.declaredTime,
      position: created.mtIndex,
      spent,
      created,
      chunkFirstHeight: wallet.chunkHeights.get(k) ?? m.eraFirstHeight!,
      nextChunkFirstHeight: next ?? seen?.height ?? m.height,
      nextIsPassHeight: next === undefined,
    };
  };

  // (5) The masks at T.
  await meter.phase('dust · masks', async (note) => {
    const parts = masksToRead(copy, m, wallet);
    await downloadMasks(client, m, parts, wallet.masks);
    note(`${parts.length} block${parts.length === 1 ? '' : 's'} at height ${m.height}`);
  });

  // (6) Call 1, `first-coins`: the candidates' first-coin records, oldest first.
  const candidateRecords = await meter.phase('dust · call first-coins', async (note) => {
    const read = await readRecords(
      platform,
      client,
      m,
      wallet.masks,
      'first-coins',
      wallet.state.candidates.filter((c) => c.index < m.names['first-coins']!.entries!).map((c) => c.index),
      FIRST_COIN_RECORD_BYTES,
      call('first-coin records'),
    );
    // Records read by PIR at this height are current: the change log counts from this manifest on.
    if (wallet.state.changesHeld === undefined) wallet.state.changesHeld = m.names['first-coins-changes']!.entries!;
    note(describeCall(read));
    return read.records;
  });

  // (7) The walk: every chain from the coin its last pass ended at; every candidate from its first coin.
  const leaves = m.names['paths']!.leaves!;
  interface Walked {
    readonly chain: DustChain | undefined;
    readonly candidate: { index: number; tries: number } | undefined;
    readonly record: Uint8Array;
    readonly root: Reached;
  }
  const walked: Walked[] = [];
  const spends = wallet.spends;
  await meter.phase('dust · walk', async (note) => {
    for (const chain of wallet.state.chains) {
      walked.push({
        chain,
        candidate: undefined,
        record: chain.record,
        root: walk(ledger, keys, spends, chain.last, generationInfo(owner, chain.record), parametersOf),
      });
    }
    for (const candidate of wallet.state.candidates) {
      const record = candidateRecords.get(candidate.index);
      if (record === undefined) continue;
      let start: DustCoin;
      try {
        start = firstCoinOf(ledger, owner, record);
      } catch {
        // Cells that are no record: read again inside the next passes' calls.
        candidate.tries++;
        continue;
      }
      walked.push({
        chain: undefined,
        candidate,
        record,
        root: walk(ledger, keys, spends, start, generationInfo(owner, record), parametersOf),
      });
    }
    const reached = walked.reduce((n, w) => n + inOrder(w.root).length, 0);
    note(
      `${walked.length} chain${walked.length === 1 ? '' : 's'} through ${spends.prefixes.length} spend entries: ${reached} coin${reached === 1 ? '' : 's'} reached, no request`,
    );
  });

  // (8) Calls 2 and 3, `paths`: the group still filling first, then the groups of every coin the walk reached whose
  // full record is not held, in the walk's order, chains that waited first. Two calls at every pass.
  const shape = groupsOf(m, 'paths');
  const openRoot = fromHex(m.names['paths']!.openRoot!, 32);
  const expectedRoot = fromHex(m.names['paths']!.root!, 32);
  if (wallet.roots.length / NODE_BYTES < shape.fullGroups)
    throw new TreeMaterialError(
      MODULE,
      'dust-commitments',
      m.height,
      `file/paths holds ${wallet.roots.length / NODE_BYTES} group roots, the tree has ${shape.fullGroups} full groups`,
    );
  const closedRoots = wallet.roots.subarray(0, shape.fullGroups * NODE_BYTES);
  for (const [group, record] of wallet.groups)
    if (!record.full && record.height !== m.height) wallet.groups.delete(group);
  /** Whether a record hashes to its group's root at T. */
  const hashesToRoot = (group: number, record: Uint8Array): boolean =>
    equalBytes(
      groupRootOf(hash, record, Math.min(GROUP_SIZE, leaves - group * GROUP_SIZE)),
      group === shape.openGroup ? openRoot : closedRoots.subarray(group * NODE_BYTES, (group + 1) * NODE_BYTES),
    );
  let moved = 0;
  let newChains = 0;
  await meter.phase('dust · call paths ×2', async (note) => {
    const wanted: number[] = [];
    if (shape.openGroup !== undefined) wanted.push(shape.openGroup);
    const order = [...walked].sort(
      (a, b) => Number(b.chain?.status === 'waiting') - Number(a.chain?.status === 'waiting'),
    );
    const reachedCoins: Reached[] = [];
    for (const w of order) {
      for (const coin of inOrder(w.root)) {
        if (coin.coin.mtIndex >= leaves) continue;
        reachedCoins.push(coin);
        const group = Math.floor(coin.coin.mtIndex / GROUP_SIZE);
        if (wallet.groups.get(group)?.full === true || wanted.includes(group)) continue;
        wanted.push(group);
      }
    }
    const firstRead = await readRecords(
      platform,
      client,
      m,
      wallet.masks,
      'paths',
      wanted,
      GROUP_SIZE * NODE_BYTES,
      call('groups of 256 Dust commitments'),
    );
    const rest = wanted.filter((group) => !firstRead.records.has(group));
    const secondRead = await readRecords(
      platform,
      client,
      m,
      wallet.masks,
      'paths',
      rest,
      GROUP_SIZE * NODE_BYTES,
      call('groups of 256 Dust commitments, continued'),
    );
    const read = new Map([...firstRead.records, ...secondRead.records]);
    // The groups' roots must lead to the manifest's root.
    try {
      rootFromGroups(
        hash,
        { size: leaves, closedRoots, openRoot },
        { expectedRoot, memo: wallet.memo, tree: wallet.tree },
      );
    } catch (error) {
      throw new TreeMaterialError(MODULE, 'dust-commitments', m.height, (error as Error).message);
    }
    // The group still filling is kept once it hashes to the open root: the tree's exact size needs its leaves.
    if (shape.openGroup !== undefined) {
      const record = read.get(shape.openGroup);
      if (record === undefined || !hashesToRoot(shape.openGroup, record)) {
        throw new TreeMaterialError(
          MODULE,
          'dust-commitments',
          m.height,
          `the record of the group still filling (${shape.openGroup}) ${record === undefined ? 'was not read' : 'does not hash to the open root'}`,
        );
      }
      wallet.groups.set(shape.openGroup, { record, full: false, height: m.height });
    }
    const recordOf = (position: number): Uint8Array | undefined => {
      const group = Math.floor(position / GROUP_SIZE);
      return wallet.groups.get(group)?.record ?? read.get(group);
    };
    for (const coin of reachedCoins) {
      const record = recordOf(coin.coin.mtIndex);
      if (record !== undefined) coin.record = record;
    }
    const passed = (coin: Reached): boolean => {
      if (coin.record === undefined) return false;
      const slot = coin.coin.mtIndex % GROUP_SIZE;
      return equalBytes(coin.record.subarray(slot * NODE_BYTES, (slot + 1) * NODE_BYTES), coin.commitment);
    };
    let refused = 0;
    for (const w of walked) {
      const { root } = w;
      if (!passed(root)) {
        if (w.candidate !== undefined && root.record !== undefined) w.candidate.tries++;
        // A chain whose own last coin was not read stays where it was until the next pass.
        if (w.chain !== undefined && root.record === undefined) w.chain.status = 'waiting';
        continue;
      }
      let at = root;
      const steps: Reached[] = [];
      for (;;) {
        const next = at.next.filter(passed);
        // Two coins derived from one coin, at different positions, both passing would be two spends of one coin: the
        // chain stays where it is. (The same coin reached under two sets of parameters is one coin.)
        if (new Set(next.map((c) => c.coin.mtIndex)).size > 1) break;
        if (next.length === 0) break;
        at = next[0]!;
        steps.push(at);
      }
      const unread = at.next.filter((c) => c.record === undefined);
      let status: DustChain['status'] = unread.length === 0 ? 'checked' : 'waiting';
      // The record of the chain's last coin gives the leaves the state is built from: it must hash to its group's root.
      const group = Math.floor(at.coin.mtIndex / GROUP_SIZE);
      const heldGroup = wallet.groups.get(group);
      if (heldGroup === undefined) {
        if (hashesToRoot(group, at.record!))
          wallet.groups.set(group, { record: at.record!, full: group !== shape.openGroup, height: m.height });
        else {
          refused++;
          status = 'waiting';
          ctx.log("a record of paths does not hash to its group's root: not kept");
        }
      }
      const confirmed = steps.map((step, i) => spendOf(step.via!, (i === 0 ? root : steps[i - 1]!).coin, step.coin));
      if (w.chain !== undefined) {
        if (steps.length > 0) moved++;
        w.chain.last = at.coin;
        w.chain.spends.push(...confirmed);
        w.chain.status = status;
      } else if (
        wallet.groups.has(Math.floor(root.coin.mtIndex / GROUP_SIZE)) ||
        hashesToRoot(Math.floor(root.coin.mtIndex / GROUP_SIZE), root.record!)
      ) {
        // A candidate is the wallet's once its first coin's commitment is the tree's, in a group that hashes to its root.
        wallet.state.chains.push({
          index: w.candidate!.index,
          record: w.record,
          first: root.coin,
          last: at.coin,
          status,
          spends: confirmed,
        });
        newChains++;
      } else if (w.candidate !== undefined) w.candidate.tries++;
    }
    const settledIndexes = new Set(wallet.state.chains.map((c) => c.index));
    wallet.state.candidates = wallet.state.candidates.filter((c) => !settledIndexes.has(c.index) && c.tries < 3);
    wallet.state.chains.sort((a, b) => a.index - b.index);
    note(
      `${describeCall(firstRead)}; ${describeCall(secondRead)}; ${wanted.length} group${wanted.length === 1 ? '' : 's'} wanted for ${reachedCoins.length} coin${reachedCoins.length === 1 ? '' : 's'}: ` +
        `${newChains} new chain${newChains === 1 ? '' : 's'}, ${moved} moved${refused > 0 ? `; ${refused} group${refused === 1 ? '' : 's'} refused` : ''}`,
    );
  });

  // (9) Call 4, `generation-paths`: the group still filling first, then the groups of the chains' generation records.
  const generationShape = groupsOf(m, 'generation-paths');
  const generationSize = generationShape.treeSize;
  const generationOpenRoot = fromHex(m.names['generation-paths']!.openRoot!, 32);
  const generationExpected = fromHex(m.names['generation-paths']!.root!, 32);
  if (wallet.generationRoots.length / NODE_BYTES < generationShape.fullGroups) {
    throw new TreeMaterialError(
      MODULE,
      'dust-generations',
      m.height,
      `file/generation-paths holds ${wallet.generationRoots.length / NODE_BYTES} group roots, the tree has ${generationShape.fullGroups} full groups`,
    );
  }
  const generationClosed = wallet.generationRoots.subarray(0, generationShape.fullGroups * NODE_BYTES);
  const generationGroups = new Map<number, Uint8Array>();
  await meter.phase('dust · call generation-paths', async (note) => {
    const wanted: number[] = [];
    if (generationShape.openGroup !== undefined) wanted.push(generationShape.openGroup);
    for (const chain of wallet.state.chains) {
      if (chain.index >= generationSize) continue;
      const group = Math.floor(chain.index / GROUP_SIZE);
      if (!wanted.includes(group)) wanted.push(group);
    }
    const read = await readRecords(
      platform,
      client,
      m,
      wallet.masks,
      'generation-paths',
      wanted,
      GROUP_SIZE * NODE_BYTES,
      call('groups of 256 generation records'),
    );
    try {
      // The generation tree's leaves change in place: no memo.
      rootFromGroups(
        hash,
        { size: generationSize, closedRoots: generationClosed, openRoot: generationOpenRoot },
        { expectedRoot: generationExpected, tree: wallet.generationTree },
      );
    } catch (error) {
      throw new TreeMaterialError(MODULE, 'dust-generations', m.height, (error as Error).message);
    }
    let refused = 0;
    for (const [group, record] of read.records) {
      const root =
        group === generationShape.openGroup
          ? generationOpenRoot
          : generationClosed.subarray(group * NODE_BYTES, (group + 1) * NODE_BYTES);
      if (equalBytes(groupRootOf(hash, record, Math.min(GROUP_SIZE, generationSize - group * GROUP_SIZE)), root))
        generationGroups.set(group, record);
      else {
        refused++;
        ctx.log("a record of generation-paths does not hash to its group's root: not kept");
      }
    }
    if (generationShape.openGroup !== undefined && !generationGroups.has(generationShape.openGroup)) {
      throw new TreeMaterialError(
        MODULE,
        'dust-generations',
        m.height,
        `the record of the group still filling (${generationShape.openGroup}) was not read or does not hash to the open root`,
      );
    }
    note(
      `${describeCall(read)} for ${wanted.length} group${wanted.length === 1 ? '' : 's'}${refused > 0 ? `; ${refused} refused` : ''}; the group roots lead to the root of height ${m.height}`,
    );
  });

  // The chains as the pass gives them, and the groups each tree's state needs.
  const commitmentGroups = new Map<number, Uint8Array>();
  if (shape.openGroup !== undefined) commitmentGroups.set(shape.openGroup, wallet.groups.get(shape.openGroup)!.record);
  const usedGenerationGroups = new Map<number, Uint8Array>();
  if (generationShape.openGroup !== undefined)
    usedGenerationGroups.set(generationShape.openGroup, generationGroups.get(generationShape.openGroup)!);
  let waitingChains = 0;
  let waitingGenerations = 0;
  const chains: DustPassChain[] = wallet.state.chains.map((chain) => {
    const parts = firstCoinRecordParts(chain.record);
    const commitmentGroup = Math.floor(chain.last.mtIndex / GROUP_SIZE);
    const commitmentRecord = wallet.groups.get(commitmentGroup)?.record;
    // The generation record's slot must hold the leaf the wallet computes for its Night record.
    const generationGroup = Math.floor(chain.index / GROUP_SIZE);
    const generationRecord = generationGroups.get(generationGroup);
    let generationHeld = false;
    if (generationRecord !== undefined) {
      const leaf = generationValue(ledger as unknown as LedgerHashFunctions, {
        value: parts.nightValue,
        owner,
        nonce: parts.initialNonce,
        dtime: parts.spentTime ?? undefined,
      });
      const slot = chain.index % GROUP_SIZE;
      generationHeld = equalBytes(generationRecord.subarray(slot * NODE_BYTES, (slot + 1) * NODE_BYTES), leaf);
      if (!generationHeld)
        ctx.log("a chain's generation slot does not hold the leaf of the wallet's Night record: the chain waits");
    }
    const walkedWhole = chain.status === 'checked' && commitmentRecord !== undefined;
    if (!walkedWhole) waitingChains++;
    else if (!generationHeld) waitingGenerations++;
    const settled = walkedWhole && generationHeld;
    if (settled) {
      commitmentGroups.set(commitmentGroup, commitmentRecord);
      usedGenerationGroups.set(generationGroup, generationRecord!);
    }
    return {
      index: chain.index,
      generation: {
        value: parts.nightValue,
        nonce: toHex(parts.initialNonce),
        dtime: parts.spentTime === null ? null : Number(parts.spentTime),
      },
      first: chain.first,
      last: chain.last,
      lastNullifier: ledger.dustNullifier(qualified(chain.last, owner), keys.dust),
      status: settled ? 'settled' : 'waiting',
      spends: chain.spends.slice(),
    };
  });
  const waiting = {
    candidates: wallet.state.candidates.length,
    chains: waitingChains,
    generationPaths: waitingGenerations,
  };
  const commitmentTree: TreeMaterial = {
    size: leaves,
    root: m.names['paths']!.root!,
    openRoot: m.names['paths']!.openRoot!,
    closedRoots,
    groups: commitmentGroups,
  };
  const generationTree: TreeMaterial = {
    size: generationSize,
    root: m.names['generation-paths']!.root!,
    openRoot: m.names['generation-paths']!.openRoot!,
    closedRoots: generationClosed,
    groups: usedGenerationGroups,
  };

  wallet.state.manifest = m;
  return {
    module: MODULE,
    genesis: m.genesis,
    height: m.height,
    blockHash: m.blockHash,
    blockTime: m.blockTime,
    eraFirstHeight: m.eraFirstHeight!,
    parameters: {
      nightDustRatio: BigInt(manifestParameters.nightDustRatio),
      generationDecayRate: BigInt(manifestParameters.generationDecayRate),
      dustGracePeriodSeconds: BigInt(manifestParameters.dustGracePeriodSeconds),
    },
    commitmentRoot: commitmentTree.root,
    commitmentTreeSize: leaves,
    generationRoot: generationTree.root,
    generationTreeSize: generationSize,
    spends: m.names['spends']!.entries!,
    chains,
    complete: waiting.candidates === 0 && waiting.chains === 0 && waiting.generationPaths === 0,
    waiting,
    commitmentTree,
    generationTree,
    first,
  };
}

/**
 * The generation tree's full groups' roots at the manifest's height. Its entries change in place, so a wallet with no
 * copy reads the file whole; a returning one reads the new entries and those of every changed unit, as `changesSince`
 * lists them.
 */
async function readGenerationRoots(
  ctx: SyncContext,
  wallet: DustWallet,
  copy: Manifest | null,
  m: Manifest,
  target: number,
): Promise<void> {
  const full = groupsOf(m, 'generation-paths').fullGroups;
  // Every range is read as of T, under the etag T's manifest gives the file: the server refuses it once T's bytes are
  // gone (`410 file-changed`, or `412` for bytes that are not that etag's), and the pass takes a newer T.
  const asOf = {
    height: target,
    ...(ctx.options.heightAheadMs === undefined ? {} : { waitMs: ctx.options.heightAheadMs }),
  };
  const etag = m.names['generation-paths']!.etag;
  const read = (a: number, b: number) => ctx.client.fileRange('generation-paths', a, b, etag, NODE_BYTES, asOf);
  const roots = new Uint8Array(full * NODE_BYTES);
  const changes = copy === null || wallet.masks.size === 0 ? undefined : changesSince(copy, m);
  const listed = changes?.restart === undefined ? changes?.names.find((n) => n.name === 'generation-paths') : undefined;
  if (
    copy === null ||
    changes === undefined ||
    changes.restart !== undefined ||
    listed?.why === 'new' ||
    listed?.why === 'rebuilt'
  ) {
    roots.set(await read(0, roots.length));
  } else {
    roots.set(wallet.generationRoots.subarray(0, Math.min(wallet.generationRoots.length, roots.length)));
    const file = listed?.file;
    if (file !== undefined) {
      if (file.kind !== 'entries') throw new Error(`a read of kind ${file.kind} of generation-paths`);
      for (const [a, b] of file.bytes) roots.set(await read(a, b), a);
    }
  }
  wallet.generationRoots = roots;
}

function masksToRead(copy: Manifest | null, now: Manifest, wallet: DustWallet): MaskPart[] {
  if (copy === null || wallet.masks.size === 0) return masksToDownload(now);
  const changes = changesSince(copy, now);
  if (changes.restart !== undefined) throw new Restart(changes.restart, `a new ${changes.restart}`);
  for (const name of changes.dropped)
    for (const key of [...wallet.masks.keys()]) if (key.startsWith(`${name}/`)) wallet.masks.delete(key);
  return changes.names.flatMap((n) => n.masks);
}

export { MovedOn };
