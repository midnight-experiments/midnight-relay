/**
 * The shielded part of a wallet, synced from UmbraDB's private sync through the SDK's public builder.
 *
 * - The service runs passes of the private sync client and gives each as one update. A failed pass, or UmbraDB behind the
 *   node, gives a `Stale` update: the SDK does not mark this part disconnected on its own.
 * - The capability builds the ledger state of a pass from nothing (exact size, root checked by the port) and carries over
 *   what only the wallet knows: coins reserved for a transaction, and outputs it expects.
 * - History: a movement's transaction is found from UmbraDB, put in the connection's directory, and given as a `History`
 *   update whose `changes` the SDK writes through the history service of `history/directory.ts`.
 */
import * as ledger from '@midnightntwrk/ledger-v9';
import { Stream } from 'effect';
import * as Shielded from '@midnightntwrk/wallet-sdk-shielded';
import * as V1 from '@midnightntwrk/wallet-sdk-shielded/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-shielded/v2';
import { ProtocolVersion } from '@midnightntwrk/wallet-sdk-abstractions';
import { ADVANCE_SECONDS, advanceOf } from '../advance.js';
import type { UmbraConnection } from '../connection.js';
import { dayOfCounter, type TransactionRef } from '../history/blocks.js';
import { makeShieldedHistoryService } from '../history/directory.js';
import { FollowedBlocks } from '../history/follow.js';
import { assertLedger9, refuseSaveAndRestore } from '../no-restore.js';
import type { ShieldedCoinView, ShieldedPassView, ShieldedPort, ShieldedPortFactory } from './port.js';

type CoreWallet = V2.CoreWallet;
const CoreWallet: typeof V2.CoreWallet = V2.CoreWallet;
export type ShieldedV1Update = Parameters<ReturnType<typeof V1.Sync.makeEventsSyncCapability>['applyUpdate']>[1];
type V1Update = ShieldedV1Update;
export type Probed<T> = T & { readonly chainVersionProbe: () => Promise<bigint> };

export type ShieldedSyncUpdate =
  | {
      readonly kind: 'Pass';
      readonly pass: ShieldedPassView;
      readonly port: ShieldedPort;
      readonly secretKeys: ledger.ZswapSecretKeys;
      readonly now: Date;
      readonly nodeHeight: number | undefined;
    }
  | {
      readonly kind: 'History';
      /** The protocol version of the blocks these transactions are in: the SDK takes one a result. */
      readonly protocolVersion: number;
      readonly changes: readonly {
        readonly hash: string;
        readonly protocolVersion: number;
        readonly received: readonly ledger.QualifiedShieldedCoinInfo[];
        readonly spent: readonly ledger.QualifiedShieldedCoinInfo[];
      }[];
    }
  | {
      /** Between passes: every height up to `height` was compared on the device and holds nothing of the wallet's. */
      readonly kind: 'Advance';
      readonly height: number;
      readonly nodeHeight: number | undefined;
      readonly blockTimeMs: number | undefined;
      readonly secretKeys: ledger.ZswapSecretKeys;
    }
  | { readonly kind: 'Stale'; readonly reason: string };

export interface ShieldedStats {
  passes: number;
  failedPasses: number;
  lastPassHeight: number;
  lastPassMs: number;
  historyResolved: number;
  historyUnresolved: number;
  /** Where history came from: `days` (UmbraDB block lists), or `none` (no block range route: no entry). */
  historySource: string;
  /** The height the following reached between passes. */
  advancedTo?: number;
}


const syncError = (error: unknown): V2.WalletError.SyncWalletError =>
  new V2.WalletError.SyncWalletError({
    message: `UmbraDB shielded sync: ${error instanceof Error ? error.message : String(error)}`,
    cause: error,
  });

const qualified = (coin: ShieldedCoinView): ledger.QualifiedShieldedCoinInfo => ({
  type: coin.type,
  nonce: coin.nonce,
  value: coin.value,
  mt_index: BigInt(coin.position),
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Finds the transactions of a pass's movements that were not given yet, a tree-day at a time. */
class ShieldedHistory {
  readonly #connection: UmbraConnection;
  readonly #stats: ShieldedStats | undefined;
  readonly #given = new Set<string>();
  readonly #unresolved = new Set<string>();
  /** Movements of earlier rounds, and the height of the last round: what is new since then appeared while following. */
  readonly #seen = new Set<string>();
  /** A movement first seen while following, and the blocks it can be in: after the first height, up to the second. */
  readonly #bounds = new Map<string, readonly [number, number]>();
  #lastHeight: number | undefined;

  constructor(connection: UmbraConnection, stats: ShieldedStats | undefined) {
    this.#connection = connection;
    this.#stats = stats;
  }

  async resolve(pass: ShieldedPassView): Promise<Extract<ShieldedSyncUpdate, { kind: 'History' }>['changes']> {
    const { dayBlocks, directory, followed } = this.#connection;
    const previous = this.#lastHeight;
    // Read on every round, with or without a new movement: the reads then say nothing about the wallet.
    if (previous !== undefined) await followed.upTo(previous, pass.height).catch(() => undefined);
    const useDays = await dayBlocks.available();
    if (this.#stats !== undefined) this.#stats.historySource = useDays ? 'days' : 'none';
    type Movement = { key: string; coin: ShieldedCoinView; side: 'received' | 'spent' };
    const movements: Movement[] = [];
    for (const coin of pass.coins) {
      if (!this.#given.has(`r${coin.position}`)) movements.push({ key: `r${coin.position}`, coin, side: 'received' });
      if (coin.status.kind === 'spent' && !this.#given.has(`s${coin.position}`))
        movements.push({ key: `s${coin.position}`, coin, side: 'spent' });
    }
    const byHash = new Map<
      string,
      {
        hash: string;
        protocolVersion: number;
        received: ledger.QualifiedShieldedCoinInfo[];
        spent: ledger.QualifiedShieldedCoinInfo[];
      }
    >();
    const give = (movement: Movement, ref: TransactionRef): void => {
      directory.add(ref);
      let change = byHash.get(ref.hash);
      if (change === undefined)
        byHash.set(
          ref.hash,
          (change = { hash: ref.hash, protocolVersion: ref.protocolVersion, received: [], spent: [] }),
        );
      change[movement.side].push(qualified(movement.coin));
      this.#given.add(movement.key);
      this.#unresolved.delete(movement.key);
      this.#bounds.delete(movement.key);
    };
    const { t0, commitments, nullifiers } = pass.dateMap;
    for (const movement of movements) {
      try {
        const { coin } = movement;
        let ref: TransactionRef | undefined;
        // First seen while following: its block is one of those read since the round before. The bounds are kept, so
        // a movement whose blocks could not be read yet is tied on a later round, from the same blocks.
        let bounds = this.#bounds.get(movement.key);
        if (bounds === undefined && previous !== undefined && !this.#seen.has(movement.key)) {
          bounds = [previous, pass.height];
          this.#bounds.set(movement.key, bounds);
        }
        if (bounds !== undefined && pass.height - bounds[1] > FollowedBlocks.KEPT) {
          this.#bounds.delete(movement.key);
          bounds = undefined;
        }
        // A spend that landed while following: its nullifier record names the height and index, and that block was
        // read with every other new block, so the transaction is known exactly and without a lookup.
        if (bounds !== undefined && movement.side === 'spent' && coin.status.kind === 'spent')
          ref = followed.read(coin.status.height, coin.status.transactionIndex);
        // A coin that arrived while following: the transaction that added its position, from the whole blocks read
        // since the round before (exact, and the same read whatever arrived).
        if (ref === undefined && bounds !== undefined && movement.side === 'received')
          ref = followed.adding(coin.position, bounds[0], bounds[1]);
        // A movement from before the session: its whole day, from UmbraDB's block range route.
        if (ref === undefined && useDays) {
          if (movement.side === 'received') {
            const day = await dayBlocks.day(t0, dayOfCounter(commitments, coin.position), pass.height);
            ref = day.outputs.get(coin.position);
          } else if (coin.status.kind === 'spent') {
            const entry = coin.status.entry;
            // Without the entry's index the day is the one whose heights hold the record's height.
            const dayNumber =
              entry !== undefined
                ? dayOfCounter(nullifiers, entry)
                : await this.#dayOfHeight(t0, commitments.length, coin.status.height, pass.height);
            const day = await dayBlocks.day(t0, dayNumber, pass.height);
            // By the full nullifier, and the record's height and index must agree.
            const found = day.inputs.get(coin.nullifier.replace(/^0x/, '').toLowerCase());
            if (found?.height === coin.status.height && found.txIndex === coin.status.transactionIndex) ref = found;
          }
        }
        if (ref !== undefined) give(movement, ref);
        else this.#unresolved.add(movement.key);
      } catch {
        // Left for the next pass; a movement without a transaction gets no entry.
        this.#unresolved.add(movement.key);
      }
    }
    // Counts only: a position or a nullifier never goes to a log.
    if (previous !== undefined) {
      const fresh = movements.filter((m) => !this.#seen.has(m.key));
      this.#connection.options.onLog?.(
        `shielded history round at height ${pass.height} (blocks after ${previous}, all held: ${followed.holds(previous, pass.height)}): ` +
          `${fresh.length} new movement(s), ${fresh.filter((m) => this.#given.has(m.key)).length} tied, ` +
          `${fresh.filter((m) => m.side === 'received').length} received; ${this.#bounds.size} still waiting`,
      );
    }
    for (const movement of movements) this.#seen.add(movement.key);
    this.#lastHeight = pass.height;
    if (this.#stats !== undefined) {
      this.#stats.historyResolved = this.#given.size;
      this.#stats.historyUnresolved = this.#unresolved.size;
    }
    return [...byHash.values()];
  }

  async #dayOfHeight(t0: number, days: number, height: number, head: number): Promise<number> {
    let lo = 0;
    let hi = days - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((await this.#connection.dayBlocks.firstHeightAt(t0 + 86_400 * mid, head)) <= height) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

/** The passes the wallet applied: history is looked up for these only. */
const applied = new WeakSet<ShieldedPassView>();

export const makeUmbraShieldedSyncService =
  (connection: UmbraConnection, portFactory: ShieldedPortFactory, stats?: ShieldedStats) =>
  (configuration: object): V2.Sync.SyncService<CoreWallet, ledger.ZswapSecretKeys, ShieldedSyncUpdate> => {
    let port: Promise<ShieldedPort> | undefined;
    const history = new ShieldedHistory(connection, stats);
    return {
      updates: (_state, secretKeys) => {
        async function* run(): AsyncGenerator<ShieldedSyncUpdate> {
          if (port === undefined) {
            port = portFactory(connection, secretKeys);
            const opened = port;
            connection.onClose(async () => (await opened).close());
          }
          let pending: Promise<Extract<ShieldedSyncUpdate, { kind: 'History' }>['changes']> | undefined;
          let found: { changes: Extract<ShieldedSyncUpdate, { kind: 'History' }>['changes'] } | undefined;
          // The last complete pass given to the wallet: its history is looked up only once the wallet applied it.
          let candidate: ShieldedPassView | undefined;
          // The pass being waited for: after the first, it comes when the part's follower says one is due.
          let next: Promise<{ pass: ShieldedPassView } | { error: unknown }> | undefined;
          let notBefore = 0;
          // The height the wallet was last told of, by a pass or by an advance.
          let given = 0;
          let looked = performance.now();
          for (;;) {
            if (next === undefined && performance.now() >= notBefore) {
              next = (await port).pass().then(
                (pass) => ({ pass }),
                (error: unknown) => ({ error }),
              );
            }
            const done = next === undefined ? undefined : await Promise.race([next, sleep(250).then(() => undefined)]);
            if (next === undefined) await sleep(250);
            if (done !== undefined) {
              next = undefined;
              let pass: ShieldedPassView | undefined;
              if ('error' in done) {
                if (stats !== undefined) stats.failedPasses++;
                // A pass that failed at once (a closed connection) is not asked again in a tight loop.
                notBefore = performance.now() + connection.options.pollSeconds * 1000;
                yield {
                  kind: 'Stale',
                  reason: done.error instanceof Error ? done.error.message : String(done.error),
                };
              } else pass = done.pass;
              if (pass !== undefined) {
                // What the pass was read at: the block data of this height reads it once the height left the window.
                connection.lastPasses.shielded = {
                  height: pass.height,
                  blockHash: pass.blockHash,
                  root: pass.root,
                  size: pass.size,
                };
                const node = await connection.nodeFinalized().catch(() => undefined);
                if (stats !== undefined) {
                  stats.passes++;
                  stats.lastPassHeight = pass.height;
                  stats.lastPassMs = pass.ms;
                }
                yield { kind: 'Pass', pass, port: await port, secretKeys, now: new Date(), nodeHeight: node?.height };
                given = Math.max(given, pass.complete ? pass.height : pass.height - 1);
                if (connection.options.history && pass.complete) candidate = pass;
              }
            }
            // Between passes: where the following stands, so progress moves with the chain and a lost socket shows.
            if (given > 0 && performance.now() - looked >= ADVANCE_SECONDS * 1000) {
              looked = performance.now();
              // With a time: reservations expire by chain time between passes too.
              const advanced = await advanceOf(connection, await port, given, true);
              if (advanced === 'stale') yield { kind: 'Stale', reason: "UmbraDB's messages stopped" };
              else if (advanced !== undefined) {
                given = advanced.height;
                if (stats !== undefined) stats.advancedTo = advanced.height;
                yield { kind: 'Advance', ...advanced, secretKeys };
              }
            }
            // History runs beside the passes: at most one lookup round at a time, given when it ends, and only for a
            // pass the wallet applied.
            if (pending === undefined && candidate !== undefined && applied.has(candidate)) {
              pending = history.resolve(candidate);
              pending.then(
                (changes) => (found = { changes }),
                () => (found = { changes: [] }),
              );
              candidate = undefined;
            }
            if (found !== undefined) {
              const { changes } = found;
              found = undefined;
              pending = undefined;
              for (const protocolVersion of new Set(changes.map((c) => c.protocolVersion))) {
                yield {
                  kind: 'History',
                  protocolVersion,
                  changes: changes.filter((c) => c.protocolVersion === protocolVersion),
                };
              }
            }
          }
        }
        return Stream.fromAsyncIterable(run(), syncError);
      },
    };
  };

export const makeUmbraShieldedSyncCapability =
  (connection: UmbraConnection) =>
  (): V2.Sync.SyncCapability<CoreWallet, ShieldedSyncUpdate, V2.Sync.ChangesResult> => {
    /**
     * Reservations whose coin a pass held back (a nullifier match not settled yet, or a path that did not fit): the
     * coin is not in the built state, so its reservation cannot be either. It is kept here and put back when the coin
     * returns unspent; it ends when a pass shows the coin spent.
     */
    const parked = new Map<string, Date | undefined>();
    const version = Number(connection.protocolVersion);
    const none = { changes: [], protocolVersion: version };
    return {
      applyUpdate: (wallet, update) => {
        if (update.kind === 'Stale') return [CoreWallet.updateProgress(wallet, { isConnected: false }), none];
        if (update.kind === 'Advance') {
          // Nothing of the wallet's is in the heights passed: the state stays, the progress moves.
          const target = Math.max(
            update.height,
            (update.nodeHeight ?? update.height) - connection.options.maxBehindBlocks,
          );
          const moved = CoreWallet.updateProgress(wallet, {
            appliedIndex: BigInt(update.height),
            highestRelevantWalletIndex: BigInt(target),
            highestIndex: BigInt(update.nodeHeight ?? update.height),
            highestRelevantIndex: BigInt(target),
            isConnected: update.nodeHeight !== undefined,
          });
          // A reservation ends by the chain's clock at a height the wallet has nothing unread below.
          return [
            update.blockTimeMs === undefined
              ? moved
              : CoreWallet.expireBookings(moved, update.secretKeys, new Date(update.blockTimeMs)),
            none,
          ];
        }
        if (update.kind === 'History') {
          return [
            wallet,
            {
              changes: update.changes.map((c) => new ledger.ZswapStateChanges(c.hash, [...c.received], [...c.spent])),
              protocolVersion: update.protocolVersion,
            },
          ];
        }
        const { pass, secretKeys } = update;
        const base = CoreWallet.completeCrossing(wallet, secretKeys);
        let state: ledger.ZswapLocalState;
        try {
          state = update.port.build(pass, secretKeys);
        } catch {
          // A pass that does not build leaves the held state as it is and reads not connected; nothing of it carries
          // into the next pass, and its history is not looked up.
          void update.port.reject(pass).catch(() => undefined);
          return [CoreWallet.updateProgress(wallet, { isConnected: false }), none];
        }
        applied.add(pass);
        const present = new Map([...state.coins].map((coin) => [coin.nonce, coin]));
        const statusOf = new Map(pass.coins.map((coin) => [coin.nonce, coin.status.kind]));
        // What only the wallet knows: its reservations, and the outputs it expects.
        for (const [coin, ttl] of base.state.pendingSpends.values()) {
          if (statusOf.get(coin.nonce) === 'held-back') parked.set(coin.nonce, ttl);
        }
        for (const nonce of [...parked.keys()])
          if (statusOf.get(nonce) !== 'held-back') {
            // Back in the state (handled below from `restore`), or spent on chain.
            if (statusOf.get(nonce) !== 'unspent') parked.delete(nonce);
          }
        const restore = new Map<string, Date | undefined>();
        for (const [coin, ttl] of base.state.pendingSpends.values()) restore.set(coin.nonce, ttl);
        for (const [nonce, ttl] of parked) if (statusOf.get(nonce) === 'unspent') restore.set(nonce, ttl);
        for (const [nonce, ttl] of restore) {
          const held = present.get(nonce);
          if (held === undefined) continue;
          [state] = state.spend(secretKeys, held, 0, ttl);
          parked.delete(nonce);
        }
        for (const [coin] of base.state.pendingOutputs.values()) {
          if (!present.has(coin.nonce) && !pass.coins.some((c) => c.nonce === coin.nonce))
            state = state.watchFor(base.publicKeys.coinPublicKey, coin);
        }
        const booked = new Set([...state.pendingSpends.values()].map(([coin]) => coin.nonce));
        const bookings = Object.fromEntries(
          Object.entries(base.bookings ?? {}).filter(([nonce]) => booked.has(nonce) || parked.has(nonce)),
        );
        const { bookings: _dropped, ...rest } = base;
        const target = Math.max(pass.height, (update.nodeHeight ?? pass.height) - connection.options.maxBehindBlocks);
        const next = CoreWallet.updateProgress(
          CoreWallet.withProtocolVersion(
            {
              ...rest,
              ...(Object.keys(bookings).length === 0 ? {} : { bookings }),
              state,
              coinHashes: V2.CoinHashesMap.updateWithCoins(
                secretKeys,
                base.coinHashes,
                V2.CoinHashesMap.pickAllCoins(state),
              ),
            },
            ProtocolVersion.ProtocolVersion(connection.protocolVersion),
          ),
          {
            appliedIndex: BigInt(pass.complete ? pass.height : pass.height - 1),
            highestRelevantWalletIndex: BigInt(target),
            highestIndex: BigInt(update.nodeHeight ?? pass.height),
            highestRelevantIndex: BigInt(target),
            // Without the node's finalized head nothing says how far behind the pass is.
            isConnected: update.nodeHeight !== undefined,
          },
        );
        // A reservation ends by the chain's clock at the state the wallet holds, never by the machine's: a spend in a
        // block not read yet must not be undone.
        return [pass.complete ? CoreWallet.expireBookings(next, secretKeys, new Date(pass.blockTimeMs)) : next, none];
      },
    };
  };

/**
 * The shielded wallet class for a connection: `UmbraShieldedWallet(connection, portFactory,
 * configuration).startWithSeed(seed)`.
 */
export const UmbraShieldedWallet = <TConfiguration extends Shielded.DefaultShieldedConfiguration>(
  connection: UmbraConnection,
  portFactory: ShieldedPortFactory,
  configuration: TConfiguration,
  stats?: ShieldedStats,
): Shielded.ForkingShieldedWalletClass<V1Update, ShieldedSyncUpdate, Probed<TConfiguration>> => {
  assertLedger9(connection.protocolVersion, configuration.forks, 'shielded');
  return refuseSaveAndRestore(
    Shielded.CustomForkingShieldedWallet(
      { ...configuration, chainVersionProbe: () => Promise.resolve(connection.protocolVersion) },
      { builder: new V1.V1Builder().withDefaults(), configuration },
      {
        builder: new V2.V2Builder()
          .withDefaults()
          .withSync(
            makeUmbraShieldedSyncService(connection, portFactory, stats),
            makeUmbraShieldedSyncCapability(connection),
          )
          .withTransactionHistory(makeShieldedHistoryService(connection.directory))
          .withStartAuxDefaults()
          .withMigration(() => V2.Migration.makeCrossLedgerMigration()),
        configuration,
      },
    ),
    'shielded',
  );
};
