// The relay's wallet: one wallet-sdk facade (wallet-sdk 2.0.1's set: facade 5.0.1, ledger-v9 1.0.2) synced and
// followed from UmbraDB through @midnightntwrk/wallet-sdk-umbradb-sync. Its Dust part syncs by private reads; its
// unshielded part reads the address's rows and signs; its shielded part is left out (`shielded: false`): it holds no
// coin and reads nothing. Nothing is saved: every start is a first sync. No request goes to the
// midnight-indexer (egress.ts refuses one).
//
// Balancing follows the facade's usual path: adoptTransaction(bytes, 'Unbound') →
// balanceUnboundTransaction → signRecipe → finalizeRecipe, with one difference: only DUST is balanced. The relay adds
// and proves the DUST that pays the fee and never supplies coins. The DUST spend is proved by the relay's own proof
// server (the facade's provingServerUrl). The package dates every DUST spend at the block of its last Dust pass and
// applies no pass while one is dated and built, so a spend's proof and date come from one state.
//
// The fee the DUST spend declares is max(floor, m × estimate) (fee-policy.ts). The wallet SDK declares the fee of the
// transaction at the latest block's price, times its `feeBlocksMargin` (an exponent in blocks), plus its
// `additionalFeeOverhead`; both are read from the facade's one `costParameters` object at each call. The relay keeps
// the margin at 0 and, for each transaction, sets the overhead to the declared fee minus the estimate. Every fee
// computation runs inside the server's one-at-a-time queue.

import { setTimeout as delay } from 'node:timers/promises';
import * as Rx from 'rxjs';

import * as ledger from '@midnightntwrk/ledger-v9';
import { NoOpTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions';
import { MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { DefaultForkSchedule, isAwaiting, WalletFacade, type FacadeState } from '@midnightntwrk/wallet-sdk-facade';
import { HDWallet, Roles } from '@midnightntwrk/wallet-sdk-hd';
import {
  connect,
  ConnectError,
  DustTooOldError,
  indexerPlaceholder,
  PassFailedError,
  umbraWallet,
  type PassReport,
  type UmbraConnection,
} from '@midnightntwrk/wallet-sdk-umbradb-sync';
import { createKeystore, PublicKey } from '@midnightntwrk/wallet-sdk-unshielded-wallet';

import type { RelayConfig } from './config.ts';
import { egressCounts } from './egress.ts';
import {
  declaredFee,
  declaresEnough,
  dustText,
  isFeeRefusal,
  retriesAfter,
  SubmissionRefused,
  submitWithFeeFallback,
  type FeePolicy,
} from './fee-policy.ts';
import { errorText, log, redact } from './log.ts';
import { nodeRefusal, refusalText, type NodeRefusal } from './node-refusal.ts';

/** Seconds between two tries of `connect()` after a failure it can retry. */
const CONNECT_RETRY_SECONDS = 30;

/** `connect()` failures the relay does not retry: the configuration names the wrong place. */
const FATAL_CONNECT_CODES = new Set(['wrong-chain', 'module-not-served', 'before-ledger-9']);

/** A `connect()` failure that stops the relay (exit code 2). */
export class FatalStartError extends Error {
  override readonly name = 'FatalStartError';
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** A failure the HTTP layer maps to a status code; `message` and `fields` are safe to return to the caller. */
export class RelayError extends Error {
  override readonly name = 'RelayError';
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;
  /** More fields of the answer's body, beside `error`. */
  readonly fields: Record<string, unknown> | undefined;
  constructor(status: number, message: string, retryAfterSeconds?: number, fields?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.fields = fields;
  }
}

type Stage = 'Unbound' | 'Finalized';

/** Reads bytes as a proved ledger-9 transaction of the given stage, or throws a 400. Pure: no wallet state is touched. */
export function parseTransaction(bytes: Uint8Array, stage: Stage): ledger.Transaction<ledger.SignatureEnabled, ledger.Proof, ledger.Bindingish> {
  try {
    return stage === 'Unbound'
      ? ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes)
      : ledger.Transaction.deserialize('signature', 'proof', 'binding', bytes);
  } catch {
    throw new RelayError(
      400,
      stage === 'Unbound'
        ? 'the bytes are not a proved, unbound ledger-9 transaction'
        : 'the bytes are not a finalized (proved and bound) ledger-9 transaction',
    );
  }
}

/** The SDK's sync position fields: Dust counts UmbraDB block heights, unshielded positions in UmbraDB's changes. */
const PROGRESS_FIELDS = ['appliedIndex', 'highestIndex', 'highestRelevantIndex', 'highestRelevantWalletIndex', 'appliedId', 'highestTransactionId'] as const;

interface WalletProgress {
  progress: Partial<Record<(typeof PROGRESS_FIELDS)[number], bigint>> & { isConnected: boolean; isStrictlyComplete(): boolean };
}

/** One wallet's sync position: what it has applied and the highest it knows of. */
function progressOf(w: WalletProgress): Record<string, string | boolean> {
  try {
    const p = w.progress;
    const out: Record<string, string | boolean> = {};
    for (const f of PROGRESS_FIELDS) if (typeof p[f] === 'bigint') out[f] = p[f].toString();
    out.connected = p.isConnected;
    out.complete = p.isStrictlyComplete();
    return out;
  } catch (e) {
    return { unreadable: errorText(e) };
  }
}

/** The TTL a balancing intent gets: the caller's, when it lies between 15 s and `txTtlMs` from now; otherwise
 *  `txTtlMs` from now (node 2.1 refuses longer windows, and one within ~10 s is already expired). */
export function ttlFor(asked: Date | undefined, txTtlMs: number, now = Date.now()): Date {
  if (asked && asked.getTime() >= now + 15_000 && asked.getTime() <= now + txTtlMs) return asked;
  return new Date(now + txTtlMs);
}

type AnyLedgerTransaction = ledger.Transaction<ledger.Signaturish, ledger.Proofish, ledger.Bindingish>;

/** The fee a transaction's DUST spends declare: the sum of their `vFee`. */
export function declaredFeeOf(tx: AnyLedgerTransaction): bigint {
  let sum = 0n;
  for (const intent of tx.intents?.values() ?? []) for (const spend of intent.dustActions?.spends ?? []) sum += spend.vFee;
  return sum;
}

function deriveRoleSeeds(seed: Uint8Array) {
  const hd = HDWallet.fromSeed(seed);
  if (hd.type !== 'seedOk') throw new Error('the relay seed is not a usable HD seed');
  const result = hd.hdWallet.selectAccount(0).selectRoles([Roles.Zswap, Roles.NightExternal, Roles.Dust]).deriveKeysAt(0);
  hd.hdWallet.clear();
  if (result.type !== 'keysDerived') throw new Error('key derivation failed');
  return result.keys;
}

export interface BalanceResult {
  finalized: Uint8Array;
  txHash: string;
  identifiers: string[];
  /** The TTL of the relay's balancing intent. */
  ttl: Date;
  /** The wallet SDK's fee for the transaction with the relay's DUST spend, at the price it was balanced at, no margin. */
  estimatedFeeSpecks: bigint;
  /** What the relay's DUST spend declares, and pays if the transaction is included: max(floor, ⌈m × estimate⌉). */
  declaredFeeSpecks: bigint;
  /** `m`, in thousandths. */
  multiplierMilli: number;
  /** How long the Dust pass took that ran before the spend (its date was too old, or its Dust fell short); none ran: undefined. */
  dustPassMs: number | undefined;
  /** Each step's time: the estimates and the wait for DUST, the SDK's balancing, signing, proving and binding. */
  stepsMs: { dust: number; balance: number; sign: number; finalize: number };
}

/** A balanced transaction, from its balancing until it is submitted or its TTL has passed: the proved input it was
 *  balanced from (to balance it again after a refusal for the fee) and the caller's TTL wish. */
interface Kept {
  unbound: Uint8Array;
  askedTtl: Date | undefined;
  balance: Omit<BalanceResult, 'finalized'>;
  timer: NodeJS.Timeout;
}

/** One submission the node refused for its fee. */
export interface FeeAttempt {
  txHash: string;
  feeMultiplier: number;
  declaredFeeSpecks: string;
  node: NodeRefusal;
}

export interface SubmitResult {
  txId: string;
  /** The transaction the node accepted: the one posted, or one balanced again after refusals for the fee. */
  txHash: string;
  /** How the relay balanced it, when this relay did. */
  balance: Omit<BalanceResult, 'finalized'> | undefined;
  declaredFeeSpecks: bigint;
  /** The submissions refused for their fee before this one. */
  feeAttempts: FeeAttempt[];
}

type Recipe = Awaited<ReturnType<WalletFacade['balanceUnboundTransaction']>>;

/** The fee the recipe's balancing transaction (unproven) declares. */
function declaredInRecipe(recipe: Recipe): bigint {
  const part = recipe.balancingTransaction;
  if (!part) return 0n;
  return declaredFeeOf(ledger.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', part.serialize()));
}

function redactedRefusal(r: NodeRefusal): NodeRefusal {
  return { ...r, message: redact(r.message), ...(r.data === undefined ? {} : { data: redact(r.data) }) };
}

/** The 502 for a submission the node refused, with its answer and the refusals for the fee before it. */
function refusedError(error: unknown, node: NodeRefusal | undefined, feeAttempts: FeeAttempt[]): RelayError {
  const fields: Record<string, unknown> = {};
  if (node) fields.node = node;
  if (feeAttempts.length > 0) fields.feeAttempts = feeAttempts;
  return new RelayError(
    502,
    `the node refused the transaction: ${node ? refusalText(node) : errorText(error)}`,
    undefined,
    Object.keys(fields).length > 0 ? fields : undefined,
  );
}

type RoleKeys = ReturnType<typeof deriveRoleSeeds>;

/**
 * The package could not date a DUST spend, for a reason that can pass: its Dust is too old and the pass that was to
 * renew it was no newer or failed, or UmbraDB did not answer a read (the package's `Umbra…Error`s).
 */
function isDatingError(e: unknown): boolean {
  for (let at = e; at instanceof Error; at = at.cause) {
    if (at instanceof DustTooOldError || at instanceof PassFailedError || /^Umbra\w+Error$/.test(at.name)) return true;
  }
  return false;
}

export class RelayWallet {
  #latest: FacadeState | undefined;
  #subscription: Rx.Subscription | undefined;
  #progressTimer: NodeJS.Timeout | undefined;
  #kept = new Map<string, Kept>();
  /** The facade's cost parameters: the same object the dust wallet reads at each fee computation. */
  readonly #cost = { feeBlocksMargin: 0, additionalFeeOverhead: 0n };
  #facade: WalletFacade | undefined;
  #connection: UmbraConnection | undefined;
  /** `ok`, `connecting`, or the code of the last `connect()` failure. */
  #connect = 'connecting';
  #closed = false;
  /** The role keys, until the facade holds them. */
  #keys: RoleKeys | undefined;
  /** The Dust passes, for /status. */
  readonly #dust = { passes: 0, failedPasses: 0, lastPassHeight: 0, lastPassMs: 0, lastPassBlockTime: null as string | null, passesForSpends: 0 };
  #topicFrames = 0;
  /** Since when the wallet is not synced; undefined while it is. */
  #unsyncedSince: number | undefined;
  readonly startedAt = new Date();
  readonly feePolicy: FeePolicy;
  syncedAt: Date | undefined;
  /** `feeRefusals`: submissions the node refused for their fee; `feeRetries`: transactions balanced again and
   *  submitted after one; `acceptedAfterFeeRetry`: transactions the node accepted after at least one. */
  stats = { balanced: 0, submitted: 0, refused: 0, failed: 0, feeRefusals: 0, feeRetries: 0, acceptedAfterFeeRetry: 0 };

  private readonly cfg: RelayConfig;
  private readonly signSegment: (payload: Uint8Array) => Promise<ledger.Signature>;
  private readonly unshieldedKeystore: ReturnType<typeof createKeystore>;

  /** Derives the role keys from the seed; the caller zeroes the seed after this. Nothing is read yet (`start`). */
  constructor(cfg: RelayConfig) {
    this.cfg = cfg;
    this.feePolicy = cfg.feePolicy;
    this.#keys = deriveRoleSeeds(cfg.seed);
    this.unshieldedKeystore = createKeystore({ kind: 'schnorr', secret: this.#keys[Roles.NightExternal] }, cfg.networkId);
    const keystore = this.unshieldedKeystore;
    this.signSegment = (payload) => keystore.signDataAsync(payload);
  }

  /** The facade, once `start` has built it. */
  private get facade(): WalletFacade {
    if (!this.#facade) throw new RelayError(503, 'the relay wallet is not connected to UmbraDB yet', CONNECT_RETRY_SECONDS);
    return this.#facade;
  }

  /**
   * Connects to UmbraDB and starts the wallet. A failure that can pass (UmbraDB or the node unreachable, a malformed
   * answer) is tried again every 30 s, with /status saying why; one that names the wrong place (another chain, a
   * module not served, a ledger before 9) throws a {@link FatalStartError}.
   *
   * @param onEnd Called when the connection ends by itself: UmbraDB serves another chain, or the chain moved to another
   *   protocol version. The wallet stays unsynced from then on; a new start builds it again.
   */
  async start(onEnd: (error: ConnectError) => void): Promise<void> {
    const forks = DefaultForkSchedule;
    for (;;) {
      if (this.#closed) return;
      try {
        this.#connection = await connect({
          umbradbUrl: this.cfg.umbradbUrl,
          nodeRpcUrl: this.cfg.nodeRpcUrl,
          networkId: this.cfg.networkId,
          ledger9From: forks.v9,
          maxBehindBlocks: 5,
          history: false,
          shielded: false,
          // Given here, so a PRIVACY_BLOCKS in the environment cannot delay a change coin.
          privacyBlocks: '0 0',
          // Renews the Dust before it is too old to pay with, so a fee rarely waits for a pass.
          dustAutoRead: true,
          onLog: (line) => log('info', 'umbradb', { component: 'umbradb', line }),
          onPass: (pass) => this.#passed(pass),
          onPrivateCall: (call) => log('info', 'umbradb private call', { component: 'umbradb', ...call }),
        });
        this.#connect = 'ok';
        break;
      } catch (e) {
        const code = e instanceof ConnectError ? e.code : 'error';
        if (FATAL_CONNECT_CODES.has(code)) throw new FatalStartError(code, errorText(e));
        this.#connect = code;
        log('warn', 'UmbraDB connect failed; trying again', { code, error: errorText(e), retrySeconds: CONNECT_RETRY_SECONDS });
        await delay(CONNECT_RETRY_SECONDS * 1000);
      }
    }
    const connection = this.#connection!;
    connection.onEnd((error) => {
      this.#connect = error.code;
      onEnd(error);
    });
    connection.topics.heights((event) => {
      if (event.kind === 'frame') this.#topicFrames++;
    });
    const umbra = umbraWallet(connection);
    const keys = this.#keys!;
    const configuration = {
      networkId: this.cfg.networkId,
      // The facade requires an indexer address. This one is a closed loopback port, and egress.ts refuses any request to it
      // before a connection is made: an SDK default left in place fails at once instead of reaching an indexer.
      indexerClientConnection: indexerPlaceholder,
      provingServerUrl: new URL(this.cfg.proofServerUrl),
      relayURL: new URL(this.cfg.nodeWsUrl),
      costParameters: this.#cost,
      txHistoryStorage: new NoOpTransactionHistoryStorage(),
    };
    const facade = await WalletFacade.init({
      configuration,
      shielded: (c) => umbra.shielded(c).startWithSeed(keys[Roles.Zswap]),
      unshielded: (c) => umbra.unshielded(c).startWithPublicKey(PublicKey.fromKeyStore(this.unshieldedKeystore)),
      dust: (c) => umbra.dust(c).startWithSeed(keys[Roles.Dust]),
      transactionLifecycleService: umbra.transactionLifecycleService,
      // Validation's block read, from UmbraDB: no SDK default that reads the indexer is left.
      fetchBlockData: umbra.fetchBlockData,
    });
    await facade.start({ shielded: keys[Roles.Zswap], unshielded: keys[Roles.NightExternal], dust: keys[Roles.Dust] });
    this.#keys = undefined;
    this.#unsyncedSince = Date.now();
    this.#facade = facade;
    this.#subscription = facade.state().subscribe({
      next: (s) => {
        this.#latest = s;
        this.#unsyncedSince = s.isSynced ? undefined : (this.#unsyncedSince ?? Date.now());
        if (s.isSynced && !this.syncedAt) {
          this.syncedAt = new Date();
          log('info', 'wallet synced', { ms: this.syncedAt.getTime() - this.startedAt.getTime() });
        }
      },
      error: (e) => log('error', 'wallet state stream failed', { error: errorText(e) }),
    });
    // Until synced, log where each wallet stands once a minute.
    this.#progressTimer = setInterval(() => {
      const p = this.progress();
      if (p && !this.isSynced) log('info', 'sync progress', p);
    }, 60_000);
    this.#progressTimer.unref();
  }

  get isSynced(): boolean {
    return this.#latest?.isSynced === true;
  }

  progress() {
    const s = this.#latest;
    if (!s) return undefined;
    return {
      unshielded: progressOf(s.unshielded as unknown as WalletProgress),
      dust: progressOf(s.dust as unknown as WalletProgress),
    };
  }

  /** Counts a Dust pass, the only private reads the relay makes. */
  #passed(pass: PassReport): void {
    const dust = this.#dust;
    if (pass.outcome !== 'taken') {
      dust.failedPasses++;
      return;
    }
    dust.passes++;
    dust.lastPassHeight = pass.height;
    dust.lastPassMs = Math.round(pass.ms);
    dust.lastPassBlockTime = new Date(pass.blockTimeMs).toISOString();
    if (pass.reason === 'spend') dust.passesForSpends++;
  }

  /** What the relay knows of UmbraDB: the height it reached, the connection, the Dust passes and the requests. */
  #umbradbStatus() {
    return {
      // The highest block read from UmbraDB.
      head: this.#connection?.blocks.height ?? null,
      connect: this.#connect,
      dust: { ...this.#dust },
      requests: {
        byArea: structuredClone(egressCounts.umbradb),
        privateCalls: { ...egressCounts.privateCalls },
        socketsOpened: egressCounts.umbradbSockets,
        topicFrames: this.#topicFrames,
        refusedElsewhere: egressCounts.refused,
      },
    };
  }

  status() {
    const s = this.#latest;
    const now = new Date();
    if (!s) return { synced: false, networkId: this.cfg.networkId, startedAt: this.startedAt.toISOString(), umbradb: this.#umbradbStatus() };
    const nightType = ledger.nativeToken().raw;
    const dustSpecks = s.dust.balance(now);
    return {
      synced: s.isSynced,
      networkId: this.cfg.networkId,
      startedAt: this.startedAt.toISOString(),
      syncedAt: this.syncedAt?.toISOString() ?? null,
      addresses: {
        unshielded: MidnightBech32m.encode(this.cfg.networkId, s.unshielded.address).asString(),
        dust: MidnightBech32m.encode(this.cfg.networkId, s.dust.address).asString(),
      },
      balances: {
        night: (s.unshielded.balances[nightType] ?? 0n).toString(),
        dust: dustText(dustSpecks),
        dustSpecks: dustSpecks.toString(),
        unshielded: Object.fromEntries(Object.entries(s.unshielded.balances).map(([k, v]) => [k, v.toString()])),
      },
      coins: {
        dustAvailable: s.dust.availableCoins.length,
        dustPending: s.dust.pendingCoins.length,
        unshieldedAvailable: s.unshielded.availableCoins.length,
      },
      // Transactions the wallet balanced, finalized or submitted and still awaits an answer for.
      pendingTransactions: s.lifecycle.filter(isAwaiting).length,
      progress: this.progress(),
      umbradb: this.#umbradbStatus(),
    };
  }

  /**
   * Waits for the wallet to be synced. It is not while it reads Dust: at the start, and after each of its transactions,
   * when it reads its change (6 to 8 s on Preprod). Gives up once it has been out of sync for the configured time, so
   * that requests in the queue do not each wait that long while UmbraDB is down.
   */
  async #waitForSync(): Promise<void> {
    void this.facade; // not built yet: 503 at once
    const t0 = Date.now();
    while (this.#unsyncedSince !== undefined) {
      if (Date.now() >= this.#unsyncedSince + this.cfg.syncWaitMs) throw new RelayError(503, 'the relay wallet is not synced yet', 10);
      await delay(100);
    }
    const ms = Date.now() - t0;
    if (ms >= 100) log('info', 'waited for the wallet to sync', { ms });
  }

  /** Runs `fn` with the facade's `additionalFeeOverhead` set to `overhead`, and sets it back to 0. */
  async #withOverhead<T>(overhead: bigint, fn: () => Promise<T>): Promise<T> {
    this.#cost.additionalFeeOverhead = overhead;
    try {
      return await fn();
    } finally {
      this.#cost.additionalFeeOverhead = 0n;
    }
  }

  /** The estimate (the SDK's fee at the latest block's price, no margin), once the wallet's DUST covers the fee to
   *  declare at `multiplierMilli` (the dust view lags the chain by a sync cycle).
   *  Gives up at the configured wait or 10 s before the TTL, whichever is first. */
  async #waitForDust(handle: Parameters<WalletFacade['estimateTransactionFee']>[0], ttl: Date, multiplierMilli: number): Promise<bigint> {
    const deadline = Math.min(Date.now() + this.cfg.dustWaitMs, ttl.getTime() - 10_000);
    let waited = false;
    for (;;) {
      let overhead = 0n;
      try {
        const estimate = await this.#withOverhead(0n, () => this.facade.estimateTransactionFee(handle, { ttl }));
        // The same estimate with the overhead of the fee to declare fails while the DUST cannot cover that fee.
        overhead = declaredFee(this.feePolicy, estimate, multiplierMilli) - estimate;
        await this.#withOverhead(overhead, () => this.facade.estimateTransactionFee(handle, { ttl }));
        if (waited) log('info', 'enough DUST for the fee now');
        return estimate;
      } catch (e) {
        if (overhead < 0n && /fees out of range/i.test(errorText(e))) {
          // The SDK adds the overhead to the fee of the user's part alone too, and the ledger refuses a negative fee.
          throw new RelayError(422, `the fee to declare at multiplier ${multiplierMilli / 1000} is below what this transaction's own part pays: ${errorText(e)}`);
        }
        if (isDatingError(e)) throw new RelayError(503, `the DUST spend cannot be dated yet: ${errorText(e)}`, 10);
        if (!/insufficient funds|could not balance dust/i.test(errorText(e))) {
          throw new RelayError(422, `the fee cannot be estimated: ${errorText(e)}`);
        }
      }
      if (!waited) log('info', 'waiting for the wallet to generate enough DUST');
      waited = true;
      if (Date.now() >= deadline) throw new RelayError(503, 'the relay wallet has not enough DUST for the fee', 30);
      await delay(Math.min(2_000, Math.max(0, deadline - Date.now())));
      // No estimate starts past the deadline: one would run the SDK's balancing again, and maybe a Dust pass.
      if (Date.now() >= deadline) throw new RelayError(503, 'the relay wallet has not enough DUST for the fee', 30);
    }
  }

  /**
   * Balances DUST only at multiplier `multiplierMilli` (the policy's start by default), signs, proves the DUST spend
   * and binds. Nothing is spent unless this returns: every failure after balancing gives the reservation back. The
   * proved input is kept until the transaction is submitted or its TTL has passed.
   */
  async balance(bytes: Uint8Array, askedTtl: Date | undefined, multiplierMilli = this.feePolicy.startMilli): Promise<BalanceResult> {
    parseTransaction(bytes, 'Unbound');
    await this.#waitForSync();
    const passesBefore = this.#dust.passesForSpends;
    const t0 = Date.now();
    const ttl = ttlFor(askedTtl, this.cfg.txTtlMs);
    // No facade.validateTransaction here: it checks against a ledger state built from the ledger parameters alone,
    // with no contracts in it, so it refuses every contract call ("call to non-existant contract"). The node is the
    // judge; a refused transaction pays no fee, and its DUST is released below.
    const handle = this.facade.adoptTransaction(bytes, 'Unbound');
    let estimate = await this.#waitForDust(handle, ttl, multiplierMilli);
    const t1 = Date.now();
    // The balance declares its own fee plus the overhead set from the estimate. That fee can differ from the estimate:
    // a block with another price can come in between, and the DUST spend the SDK builds for the fee to declare can
    // differ in size from the one it estimated with (the fee moved by about 0.00001 DUST either way on the localnet).
    // A balance that declares at least max(floor, m × its own fee) is kept; one that declares less is balanced again
    // (before any proof) from its own fee, at most twice.
    let recipe: Recipe;
    for (let attempt = 1; ; attempt++) {
      const overhead = declaredFee(this.feePolicy, estimate, multiplierMilli) - estimate;
      try {
        recipe = await this.#withOverhead(overhead, () => this.facade.balanceUnboundTransaction(handle, { ttl, tokenKindsToBalance: ['dust'] }));
      } catch (e) {
        if (isDatingError(e)) throw new RelayError(503, `the DUST spend cannot be dated yet: ${errorText(e)}`, 10);
        throw new RelayError(422, `the transaction cannot be balanced: ${errorText(e)}`);
      }
      let declared: bigint;
      try {
        declared = declaredInRecipe(recipe);
      } catch (e) {
        await this.facade.revert(recipe, 'relay: balancing did not complete').catch((r) =>
          log('warn', 'revert after a failed balancing failed', { error: errorText(r) }));
        throw new RelayError(502, `the balanced transaction cannot be read: ${errorText(e)}`);
      }
      const priced = declared - overhead;
      if (declaresEnough(this.feePolicy, declared, priced, multiplierMilli)) {
        estimate = priced;
        break;
      }
      if (attempt === 3) {
        log('warn', "the transaction's fee kept changing while balancing; declaring the last balance", {
          estimatedFeeSpecks: priced,
          declaredFeeSpecks: declared,
          feeMultiplier: multiplierMilli / 1000,
        });
        estimate = priced;
        break;
      }
      log('info', "the transaction's fee changed while balancing; balancing again", { estimatedFeeSpecks: estimate, pricedFeeSpecks: priced });
      await this.facade.revert(recipe, 'relay: balanced again at the latest price').catch((r) =>
        log('warn', 'revert after a failed balancing failed', { error: errorText(r) }));
      estimate = priced;
    }
    const t2 = Date.now();
    let signed: Awaited<ReturnType<WalletFacade['signRecipe']>>;
    try {
      signed = await this.facade.signRecipe(recipe, this.signSegment);
    } catch (e) {
      await this.facade.revert(recipe, 'relay: balancing did not complete').catch((r) =>
        log('warn', 'revert after a failed balancing failed', { error: errorText(r) }));
      throw new RelayError(502, `the DUST spend could not be proved or bound: ${errorText(e)}`);
    }
    // A failed finalizeRecipe gives every part of the recipe back itself.
    const t3 = Date.now();
    let finalized: Awaited<ReturnType<WalletFacade['finalizeRecipe']>>;
    try {
      finalized = await this.facade.finalizeRecipe(signed);
    } catch (e) {
      throw new RelayError(502, `the DUST spend could not be proved or bound: ${errorText(e)}`);
    }
    try {
      const out = finalized.serialize();
      const tx = parseTransaction(out, 'Finalized');
      const result: BalanceResult = {
        finalized: out,
        txHash: tx.transactionHash(),
        identifiers: tx.identifiers(),
        ttl,
        estimatedFeeSpecks: estimate,
        declaredFeeSpecks: declaredFeeOf(tx),
        multiplierMilli,
        dustPassMs: this.#dust.passesForSpends > passesBefore ? this.#dust.lastPassMs : undefined,
        stepsMs: { dust: t1 - t0, balance: t2 - t1, sign: t3 - t2, finalize: Date.now() - t3 },
      };
      this.stats.balanced++;
      this.#keep(bytes, askedTtl, result, finalized);
      return result;
    } catch (e) {
      await this.facade.revertTransaction(finalized, 'relay: balancing did not complete').catch((r) =>
        log('warn', 'revert after a failed balancing failed', { error: errorText(r) }));
      if (e instanceof RelayError) throw e;
      throw new RelayError(502, `the DUST spend could not be proved or bound: ${errorText(e)}`);
    }
  }

  /** Keeps a balanced transaction's input until it is submitted. One that is never submitted through the relay keeps
   *  its DUST reserved; once its TTL has passed it can no longer be included, so the reservation is given back. */
  #keep(unbound: Uint8Array, askedTtl: Date | undefined, result: BalanceResult, finalized: Parameters<WalletFacade['revertTransaction']>[0]): void {
    const { finalized: _bytes, ...balance } = result;
    const txHash = result.txHash;
    const ms = Math.max(0, result.ttl.getTime() - Date.now()) + 30_000;
    const timer = setTimeout(() => {
      this.#kept.delete(txHash);
      this.facade.revertTransaction(finalized, 'relay: balanced but not submitted before its TTL').then(
        () => log('info', 'released the DUST of a balanced transaction that was not submitted', { txHash }),
        (e) => log('warn', 'could not release an unsubmitted transaction', { txHash, error: errorText(e) }),
      );
    }, ms);
    timer.unref();
    this.#kept.set(txHash, { unbound, askedTtl, balance, timer });
  }

  /** Takes a kept transaction out (it is being submitted): its release timer stops. */
  #take(txHash: string): Kept | undefined {
    const kept = this.#kept.get(txHash);
    if (kept) {
      clearTimeout(kept.timer);
      this.#kept.delete(txHash);
    }
    return kept;
  }

  /**
   * Submits a finalized transaction, which needs no synced wallet: its DUST spend is already proved. If the node
   * refuses it for its fee and this relay balanced it, the same proved input is balanced again at the next multiplier
   * (doubled, up to the cap; at most three times) and submitted; the user's proofs are not made again. Any other
   * refusal is answered at once.
   */
  async submit(bytes: Uint8Array, rid?: string): Promise<SubmitResult> {
    const posted = parseTransaction(bytes, 'Finalized');
    void this.facade; // not built yet: 503 before the kept input is taken
    const kept = this.#take(posted.transactionHash());
    interface Candidate {
      tx: AnyLedgerTransaction;
      bytes: Uint8Array;
      txHash: string;
      balance: Kept['balance'] | undefined;
    }
    const declaredOf = (c: Candidate) => c.balance?.declaredFeeSpecks ?? declaredFeeOf(c.tx);
    const attemptOf = (r: { tx: Candidate; error: unknown }): FeeAttempt => ({
      txHash: r.tx.txHash,
      feeMultiplier: (r.tx.balance?.multiplierMilli ?? 0) / 1000,
      declaredFeeSpecks: declaredOf(r.tx).toString(),
      node: redactedRefusal(nodeRefusal(r.error)!),
    });
    try {
      const r = await submitWithFeeFallback<Candidate>({
        first: { tx: posted, bytes, txHash: posted.transactionHash(), balance: kept?.balance },
        retries: kept ? retriesAfter(this.feePolicy, kept.balance.multiplierMilli) : [],
        // The facade gives the DUST back itself when the failure proves that no block holds the transaction (the node
        // refused it, or it was never sent); otherwise the DUST stays booked until sync or the TTL settles it.
        submit: (c) => this.facade.submitTransaction(this.facade.adoptTransaction(c.bytes, 'Finalized')),
        isFeeRefusal: (e, c) => isFeeRefusal(nodeRefusal(e), c.tx),
        onFeeRefusal: (c, e, retriesLeft) => {
          this.stats.feeRefusals++;
          log('warn', 'refused for its fee', {
            rid,
            txHash: c.txHash,
            feeMultiplier: c.balance ? c.balance.multiplierMilli / 1000 : null,
            declaredFeeSpecks: declaredOf(c),
            node: refusalText(redactedRefusal(nodeRefusal(e)!)),
            retriesLeft,
          });
        },
        rebalance: async (multiplierMilli) => {
          this.stats.feeRetries++;
          const b = await this.balance(kept!.unbound, kept!.askedTtl, multiplierMilli);
          this.#take(b.txHash);
          const { finalized: _bytes, ...balance } = b;
          log('info', 'balanced again for the fee', {
            rid,
            txHash: b.txHash,
            feeMultiplier: multiplierMilli / 1000,
            estimatedFeeSpecks: b.estimatedFeeSpecks,
            declaredFeeSpecks: b.declaredFeeSpecks,
          });
          return { tx: parseTransaction(b.finalized, 'Finalized'), bytes: b.finalized, txHash: b.txHash, balance };
        },
      });
      this.stats.submitted++;
      if (r.refusedForFee.length > 0) this.stats.acceptedAfterFeeRetry++;
      return {
        txId: r.txId,
        txHash: r.accepted.txHash,
        balance: r.accepted.balance,
        declaredFeeSpecks: declaredOf(r.accepted),
        feeAttempts: r.refusedForFee.map(attemptOf),
      };
    } catch (e) {
      if (!(e instanceof SubmissionRefused)) throw e;
      const found = nodeRefusal(e.refusal);
      const attempts = (e.refusedForFee as { tx: Candidate; error: unknown }[]).map(attemptOf);
      if (attempts.length > 1) log('warn', 'refused for its fee at every multiplier', { rid, attempts: attempts.length });
      throw refusedError(e.refusal, found && redactedRefusal(found), attempts);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#progressTimer) clearInterval(this.#progressTimer);
    this.#subscription?.unsubscribe();
    await this.#facade?.stop();
    await this.#connection?.close();
  }
}
