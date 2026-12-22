/**
 * The connection every UmbraDB-synced part of a wallet shares. `connect` runs before any wallet is built and fails
 * closed: no wallet starts unless UmbraDB answers, is of the node's chain, and is at ledger 9 or later.
 *
 * Nothing here or in the parts asks the midnight-indexer: a read UmbraDB cannot answer fails.
 */
import { DayBlocks } from './history/blocks.js';
import { FollowedBlocks } from './history/follow.js';
import { TransactionDirectory } from './history/directory.js';
import { type PrivacyBlocks, privacyBlocksOf } from './follow.js';
import { GenerationTopics } from './topics.js';
import { NightOutputs, OwnDustSpends } from './dust/ties.js';

/** A failure of `connect`, or of a check a part makes against the connection. `code` is stable; `message` is for people. */
export type UmbraConnectErrorCode =
  'umbradb-unreachable' | 'module-not-served' | 'wrong-chain' | 'before-ledger-9' | 'node-unreachable' | 'bad-response';

export class UmbraConnectError extends Error {
  readonly code: UmbraConnectErrorCode;
  constructor(code: UmbraConnectErrorCode, message: string) {
    super(message);
    this.name = 'UmbraConnectError';
    this.code = code;
  }
}

export interface ConnectOptions {
  /** UmbraDB's API base, e.g. `http://127.0.0.1:10620`. */
  readonly umbradbUrl: string;
  /** The node's JSON-RPC endpoint over HTTP(S): the genesis check and the finalized head. */
  readonly nodeRpcUrl: string;
  /** The wallet's network identifier, as the SDK's configuration has it. */
  readonly networkId: string;
  /** The first protocol version of ledger 9 (the SDK's `forks.v9`). */
  readonly ledger9From: bigint;
  /** How far behind the node's finalized head a part may be and still read synced. */
  readonly maxBehindBlocks?: number;
  /** Seconds between two passes of a part when nothing wakes it sooner. */
  readonly pollSeconds?: number;
  /** Worker threads of the scan. */
  readonly threads?: number;
  /**
   * Write history entries for shielded tokens and Dust. A movement whose transaction UmbraDB cannot give gets no entry.
   */
  readonly history?: boolean;
  /**
   * Sync the shielded part from UmbraDB (default true). False: `mod-shielded` is not read or required, and the wallet's
   * shielded part is the stand-in of `shielded/stand-in.ts`, which holds no coin and makes no request.
   */
  readonly shielded?: boolean;
  /**
   * Seconds before a failed private pass is tried again, and the least time before the pass that follows one which left
   * something unsettled. Default 30. A synced part makes no pass on a clock: it follows UmbraDB's `generations` topics
   * and reads by PIR when a message holds something of the wallet's.
   */
  readonly followSeconds?: number;
  /**
   * How many blocks a private read waits after the message that made it due: `[blocks, spread]`, a whole number drawn
   * evenly from blocks − spread to blocks + spread. Default: the environment variable `PRIVACY_BLOCKS` (`"2 1"`), else
   * `[0, 0]`, at once. With `[0, 0]` UmbraDB sees a private call right after the height of every movement of the
   * wallet.
   */
  readonly privacyBlocks?: PrivacyBlocks;
  /**
   * Seconds after which a part reads again with or without a match, so the roots it holds stay usable for a spend.
   * Default: half of `global_ttl` for shielded (7 days where it is 14) and a third of the Dust grace period for Dust (1
   * hour where it is 3), both from the server's manifests.
   */
  readonly refreshSeconds?: { readonly shielded?: number; readonly dust?: number };
  /** Injected so a caller can log every call. */
  readonly fetch?: typeof fetch;
  /** Called once for every private (PIR) call of the shielded and Dust sync: table, purpose, requests, padding, bytes. */
  readonly onPrivateCall?: (call: import('./private/pir/reader.js').CallReport) => void;
  /** Progress lines of the private sync. */
  readonly onLog?: (line: string) => void;
}

export interface NodeHead {
  readonly height: number;
  readonly hash: string;
}

export interface UmbraHead {
  readonly height: number;
  readonly hash: string;
  readonly blockTime: string;
  readonly protocolVersion: number;
}

export interface UmbraConnection {
  readonly options: Required<Omit<ConnectOptions, 'fetch' | 'onPrivateCall' | 'onLog' | 'refreshSeconds'>> &
    Pick<ConnectOptions, 'onPrivateCall' | 'onLog'>;
  readonly fetch: typeof fetch;
  /** The chain's genesis block hash, bare lowercase hex, equal at UmbraDB's modules and the node. */
  readonly genesis: string;
  /** The protocol version at UmbraDB's head when `connect` ran. The parts start at this version. */
  readonly protocolVersion: bigint;
  /** The first height of the current Dust era (ledger 9), from `mod-dust`. */
  readonly eraFirstHeight: number;
  /** The Dust grace period, from `mod-dust`'s manifest: how long after its date a Dust spend stays valid. */
  readonly dustGraceSeconds: number;
  /** UmbraDB's head when `connect` ran. */
  readonly startHead: UmbraHead;
  /** UmbraDB's `generations` topics: one WebSocket for the shielded and the Dust part. */
  readonly topics: GenerationTopics;
  /** Seconds after which each part reads again with or without a match. */
  readonly refreshSeconds: { readonly shielded: number; readonly dust: number };
  /** Whole days of blocks from UmbraDB, for history. */
  readonly dayBlocks: DayBlocks;
  /** New blocks read while following, to tie a movement to a transaction the wallet submitted. */
  readonly followed: FollowedBlocks;
  /** Block, outcome and Dust spent of the wallet's transactions, as the history services answer them. */
  readonly directory: TransactionDirectory;
  /** The NIGHT outputs of the wallet's unshielded address, given by the unshielded part: what ties new Dust. */
  readonly nightOutputs: NightOutputs;
  /** The Dust spends this wallet built in the session, given by the Dust part: what ties a fee it paid. */
  readonly ownDustSpends: OwnDustSpends;
  /** Runs `release` when the connection closes. */
  onClose(release: () => Promise<void> | void): void;
  /** Stops what the parts started on this connection (workers, sockets). The wallets are stopped by their owner. */
  close(): Promise<void>;
  /** GET a JSON answer of UmbraDB; a refusal or a transport failure throws. */
  getJson<T>(path: string): Promise<T>;
  /** UmbraDB's committed head. */
  head(): Promise<UmbraHead>;
  /** The node's finalized head, read at most once every few seconds. */
  nodeFinalized(): Promise<NodeHead>;
  /** What UmbraDB gave each part's last applied pass: the block data of an older height reads the Dust one. */
  readonly lastPasses: {
    shielded?: LastShieldedPass;
    dust?: LastDustPass;
  };
}

/** What UmbraDB gave the shielded part's last applied pass. */
export interface LastShieldedPass {
  readonly height: number;
  readonly blockHash: string;
  readonly root: bigint;
  readonly size: number;
}

/** What UmbraDB gave the Dust part's last applied pass. */
export interface LastDustPass {
  readonly height: number;
  readonly blockHash: string;
  readonly commitmentRoot: bigint;
  readonly generationRoot: bigint;
  readonly commitmentSize: number;
  readonly generationSize: number;
}

const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();

export async function connect(options: ConnectOptions): Promise<UmbraConnection> {
  const f = options.fetch ?? globalThis.fetch;
  const base = options.umbradbUrl.replace(/\/$/, '');
  const resolved = {
    umbradbUrl: base,
    nodeRpcUrl: options.nodeRpcUrl,
    networkId: options.networkId,
    ledger9From: options.ledger9From,
    maxBehindBlocks: options.maxBehindBlocks ?? 5,
    pollSeconds: options.pollSeconds ?? 4,
    threads: options.threads ?? 8,
    history: options.history ?? true,
    shielded: options.shielded ?? true,
    followSeconds: options.followSeconds ?? 30,
    privacyBlocks: options.privacyBlocks ?? privacyBlocksOf(process.env['PRIVACY_BLOCKS']),
    ...(options.onPrivateCall === undefined ? {} : { onPrivateCall: options.onPrivateCall }),
    ...(options.onLog === undefined ? {} : { onLog: options.onLog }),
  };

  const getJson = async <T>(path: string): Promise<T> => {
    let response: Response;
    try {
      response = await f(base + path, { signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new UmbraConnectError('umbradb-unreachable', `UmbraDB did not answer ${path}: ${String(error)}`);
    }
    if (!response.ok) {
      const text = (await response.text()).slice(0, 200);
      throw new UmbraConnectError(
        response.status === 404 ? 'module-not-served' : 'bad-response',
        `UmbraDB answered ${response.status} on ${path}: ${text}`,
      );
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new UmbraConnectError('bad-response', `UmbraDB answered ${path} with a body that is not JSON`);
    }
  };

  const rpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    let response: Response;
    try {
      response = await f(options.nodeRpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new UmbraConnectError('node-unreachable', `the node did not answer ${method}: ${String(error)}`);
    }
    let json: { result?: T; error?: unknown };
    try {
      json = (await response.json()) as { result?: T; error?: unknown };
    } catch {
      throw new UmbraConnectError('node-unreachable', `the node answered ${method} with a body that is not JSON`);
    }
    if (!response.ok || json.result === undefined) {
      throw new UmbraConnectError(
        'node-unreachable',
        `the node refused ${method}: ${JSON.stringify(json.error ?? response.status)}`,
      );
    }
    return json.result;
  };

  const head = async (): Promise<UmbraHead> => {
    const h = await getJson<{ height: string; hash: string; blockTime: string; protocolVersion: number }>(
      '/chain/head',
    );
    const height = Number(h?.height);
    if (
      !Number.isSafeInteger(height) ||
      height < 0 ||
      typeof h.hash !== 'string' ||
      typeof h.blockTime !== 'string' ||
      !Number.isSafeInteger(h.protocolVersion)
    ) {
      throw new UmbraConnectError('bad-response', 'UmbraDB answered /chain/head without a height, hash, time and protocol version');
    }
    return { height, hash: bare(h.hash), blockTime: h.blockTime, protocolVersion: h.protocolVersion };
  };

  /**
   * Whether UmbraDB serves the module of a route, read from a request that matches nothing: a 404 `not-found` (no module
   * answers the path) or `identifiers-unavailable` (mod-chain without core-tx-identifiers) is a module not served;
   * `served` says which other answer is the route's own.
   */
  const probe = async (path: string, module: string, served: (status: number, code: string | undefined) => boolean) => {
    let response: Response;
    try {
      response = await f(base + path, { signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new UmbraConnectError('umbradb-unreachable', `UmbraDB did not answer ${path}: ${String(error)}`);
    }
    const body = (await response.json().catch(() => undefined)) as { error?: { code?: unknown } } | undefined;
    const code = typeof body?.error?.code === 'string' ? body.error.code : undefined;
    if ((response.status === 404 && code === 'not-found') || code === 'identifiers-unavailable')
      throw new UmbraConnectError('module-not-served', `UmbraDB does not serve ${module} (${path}: ${response.status} ${code})`);
    if (!served(response.status, code))
      throw new UmbraConnectError('bad-response', `UmbraDB answered ${path} with ${response.status} ${code ?? ''}`.trim());
  };

  let nodeHead: { at: number; value: Promise<NodeHead> } | undefined;
  const nodeFinalized = (): Promise<NodeHead> => {
    const now = Date.now();
    if (nodeHead === undefined || now - nodeHead.at > 6000) {
      const value = (async () => {
        const hash = await rpc<string>('chain_getFinalizedHead', []);
        const header = await rpc<{ number: string }>('chain_getHeader', [hash]);
        return { height: Number.parseInt(header.number, 16), hash: bare(hash) };
      })();
      nodeHead = { at: now, value };
      value.catch(() => {
        nodeHead = undefined;
      });
    }
    return nodeHead.value;
  };

  // 1. UmbraDB answers, its chain is in ledger 9 or later (before it, every Dust route answers 503), and it serves the
  // modules a wallet needs (mod-shielded only when the shielded part syncs).
  const at = await head();
  if (BigInt(at.protocolVersion) < options.ledger9From) {
    throw new UmbraConnectError(
      'before-ledger-9',
      `UmbraDB's head is at protocol version ${at.protocolVersion}, before ledger 9 (${options.ledger9From})`,
    );
  }
  const shielded = resolved.shielded
    ? await getJson<{ genesis: string; globalTtl?: number | string }>('/shielded/manifest')
    : undefined;
  const dust = await getJson<{
    genesis: string;
    eraFirstHeight?: number | string | null;
    parameters?: { dustGracePeriodSeconds?: number | string };
  }>('/dust/manifest');
  // mod-unshielded: its rows route without an address is refused as an invalid request.
  await probe('/unshielded/outputs', 'mod-unshielded', (status, code) => status === 400 && code === 'invalid-request');
  // core-tx-identifiers: a lookup by an identifier no transaction has answers no transaction.
  await probe('/chain/transaction?identifier=0x00', 'core-tx-identifiers', (status) => status === 200);
  // 2. One chain: the sync modules read and the node name the same genesis block.
  const hash64 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(bare(value));
  const nodeGenesisRaw = await rpc<string>('chain_getBlockHash', [0]);
  if (!hash64(nodeGenesisRaw)) throw new UmbraConnectError('node-unreachable', 'the node gave a malformed genesis hash');
  if (!hash64(dust.genesis) || (shielded !== undefined && !hash64(shielded.genesis)))
    throw new UmbraConnectError('bad-response', 'UmbraDB gave a malformed genesis hash');
  const nodeGenesis = bare(nodeGenesisRaw);
  const genesis = bare(dust.genesis);
  if ((shielded !== undefined && bare(shielded.genesis) !== genesis) || nodeGenesis !== genesis) {
    throw new UmbraConnectError(
      'wrong-chain',
      `genesis differs: mod-dust ${genesis}, ` +
        (shielded === undefined ? '' : `mod-shielded ${bare(shielded.genesis)}, `) +
        `node ${nodeGenesis}`,
    );
  }
  const eraFirstHeight = Number(dust.eraFirstHeight);
  if (
    dust.eraFirstHeight === undefined ||
    dust.eraFirstHeight === null ||
    !Number.isSafeInteger(eraFirstHeight) ||
    eraFirstHeight < 0
  ) {
    throw new UmbraConnectError('bad-response', 'mod-dust manifest has no valid eraFirstHeight');
  }
  // The chain module is of the same chain as the sync modules.
  const zero = await getJson<{ block?: { hash?: unknown } }>('/chain/block?height=0');
  if (!hash64(zero.block?.hash)) throw new UmbraConnectError('bad-response', "mod-chain's block 0 has a malformed hash");
  if (bare(zero.block.hash) !== genesis) {
    throw new UmbraConnectError(
      'wrong-chain',
      `mod-chain's block 0 is ${bare(zero.block.hash)}, the sync modules name ${genesis}`,
    );
  }

  // How long a path stays usable for a spend: a shielded root `global_ttl` (ledger 9), a Dust root the grace period.
  // Without mod-shielded, `global_ttl` comes from the ledger parameters at the head.
  const globalTtl = Number(
    shielded !== undefined
      ? shielded.globalTtl
      : (await getJson<{ globalTtl?: number | string }>(`/chain/parameters?height=${at.height}`)).globalTtl,
  );
  const grace = Number(dust.parameters?.dustGracePeriodSeconds);
  if (!Number.isSafeInteger(grace) || grace <= 0)
    throw new UmbraConnectError('bad-response', 'mod-dust manifest has no valid dustGracePeriodSeconds');
  const refreshSeconds = {
    shielded: options.refreshSeconds?.shielded ?? (Number.isFinite(globalTtl) && globalTtl > 0 ? globalTtl / 2 : 1800),
    dust: options.refreshSeconds?.dust ?? grace / 3,
  };
  const topics = new GenerationTopics(
    base,
    resolved.onLog,
    resolved.shielded ? ['shielded.generations', 'dust.generations'] : ['dust.generations'],
  );

  const releases: (() => Promise<void> | void)[] = [() => topics.close()];
  const connection: UmbraConnection = {
    options: resolved,
    fetch: f,
    genesis,
    protocolVersion: BigInt(at.protocolVersion),
    eraFirstHeight,
    dustGraceSeconds: grace,
    startHead: at,
    topics,
    refreshSeconds,
    dayBlocks: undefined as unknown as DayBlocks,
    followed: undefined as unknown as FollowedBlocks,
    directory: new TransactionDirectory(),
    nightOutputs: new NightOutputs(),
    ownDustSpends: new OwnDustSpends(),
    onClose: (release) => void releases.push(release),
    close: async () => {
      for (const release of releases.splice(0).reverse()) await release();
    },
    getJson,
    head,
    nodeFinalized,
    lastPasses: {},
  };
  return { ...connection, dayBlocks: new DayBlocks(connection), followed: new FollowedBlocks(connection) };
}
