/**
 * The Dust part of a wallet, synced from UmbraDB's private sync through the SDK's public builder.
 *
 * - The SDK runs the Dust service as one finite stream a pass and repeats it; `blockData` (ledger parameters and time for
 *   fees, time and roots for dating a spend) is read from UmbraDB (`block-data.ts`).
 * - The capability builds the ledger state of a pass from nothing (roots checked by the port). A coin the wallet spent in
 *   a transaction still in flight is added back unavailable until `declared time + grace period`.
 * - A confirmed spend of the wallet gives the Dust it took to the connection's directory; its history entry is written
 *   when its transaction is known.
 */
import * as ledger from '@midnightntwrk/ledger-v9';
import { Duration, Stream } from 'effect';
import * as Dust from '@midnightntwrk/wallet-sdk-dust-wallet';
import * as V1 from '@midnightntwrk/wallet-sdk-dust-wallet/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import { ProtocolVersion } from '@midnightntwrk/wallet-sdk-abstractions';
import { ADVANCE_SECONDS, advanceOf } from '../advance.js';
import type { UmbraConnection } from '../connection.js';
import { makeDustHistoryService } from '../history/directory.js';
import type { TransactionRef } from '../history/blocks.js';
import { FollowedBlocks } from '../history/follow.js';
import { assertLedger9, refuseSaveAndRestore } from '../no-restore.js';
import { type BlockDataReads, makeUmbraBlockData } from './block-data.js';
import { DustGate, type DustDatingStats, datedThroughGate } from './dating.js';
import { recordingTransacting } from './ties.js';
import type { DustPassView, DustPort, DustPortFactory, DustSpendView } from './port.js';

type CoreWallet = V2.CoreWallet;
const CoreWallet: typeof V2.CoreWallet = V2.CoreWallet;
type V1Update = Parameters<ReturnType<typeof V1.SyncService.makeDefaultSyncCapability>['applyUpdate']>[1];

export type DustSyncUpdate =
  | {
      readonly kind: 'Pass';
      readonly pass: DustPassView;
      readonly port: DustPort;
      readonly secretKey: ledger.DustSecretKey;
      readonly nodeHeight: number | undefined;
      /** The update's number at the gate (`dating.ts`). */
      readonly seq?: number;
    }
  | {
      readonly kind: 'History';
      readonly seq?: number;
      readonly protocolVersion: number;
      readonly changes: readonly {
        readonly hash: string;
        readonly protocolVersion: number;
        readonly received: readonly ledger.QualifiedDustOutput[];
        readonly spent: readonly ledger.QualifiedDustOutput[];
      }[];
    }
  | {
      /** Between passes: every height up to `height` was compared on the device and holds nothing of the wallet's. */
      readonly kind: 'Advance';
      readonly seq?: number;
      readonly height: number;
      readonly nodeHeight: number | undefined;
    }
  | { readonly kind: 'Stale'; readonly seq?: number; readonly reason: string };

export interface DustStats {
  passes: number;
  failedPasses: number;
  lastPassHeight: number;
  lastPassMs: number;
  /** The block time of the last applied pass, ISO 8601: the date every Dust spend declares. */
  lastPassBlockTime?: string;
  historyResolved: number;
  historyUnresolved: number;
  /** Movements that appeared while following and have no entry: not tied by what the wallet holds. */
  historyUntied?: number;
  /** Dust spends this wallet built in the session. */
  ownSpendsBuilt?: number;
  /** The height the following reached between passes. */
  advancedTo?: number;
  /** Block reads for pricing a spend, all answered from UmbraDB. */
  blockData?: BlockDataReads;
  /** Spends dated at the last pass, and passes made for a spend (`dating.ts`). */
  dating?: DustDatingStats;
}


const syncError = (error: unknown): V2.WalletError.SyncWalletError =>
  new V2.WalletError.SyncWalletError({
    message: `UmbraDB Dust sync: ${error instanceof Error ? error.message : String(error)}`,
    cause: error,
  });

/**
 * Finds the transaction of each Dust movement that appeared while following and has no entry yet.
 *
 * It uses only what the wallet holds (`ties.ts`): a fee by the identifiers of the transaction this wallet built, new Dust
 * by the wallet's NIGHT row. A movement neither covers gets no entry and is counted (`historyUntied`); nothing is asked
 * for it.
 */
export class DustHistory {
  readonly #connection: UmbraConnection;
  readonly #stats: DustStats | undefined;
  readonly #given = new Set<string>();
  readonly #seen = new Set<string>();
  /** A movement first seen while following, and the blocks it can be in: after the first height, up to the second. */
  readonly #bounds = new Map<string, readonly [number, number]>();
  /** Movements that appeared while following and have no entry. */
  readonly #untied = new Set<string>();
  #lastHeight: number | undefined;

  constructor(connection: UmbraConnection, stats: DustStats | undefined) {
    this.#connection = connection;
    this.#stats = stats;
  }

  async resolve(pass: DustPassView): Promise<Extract<DustSyncUpdate, { kind: 'History' }>['changes']> {
    const { directory, followed, options, nightOutputs, ownDustSpends } = this.#connection;
    const previous = this.#lastHeight;
    // Read on every round, with or without a new spend: the reads then say nothing about the wallet.
    if (previous !== undefined) await followed.upTo(previous, pass.height).catch(() => undefined);
    const boundsOf = (key: string): readonly [number, number] | undefined => {
      let bounds = this.#bounds.get(key);
      if (bounds === undefined && previous !== undefined && !this.#seen.has(key)) {
        bounds = [previous, pass.height];
        this.#bounds.set(key, bounds);
      }
      if (bounds !== undefined && pass.height - bounds[1] > FollowedBlocks.KEPT) {
        this.#bounds.delete(key);
        return undefined;
      }
      return bounds;
    };
    const byHash = new Map<
      string,
      {
        hash: string;
        protocolVersion: number;
        received: ledger.QualifiedDustOutput[];
        spent: ledger.QualifiedDustOutput[];
        fee: bigint;
      }
    >();
    let unresolved = 0;
    for (const spend of pass.spends) {
      const key = String(spend.created.mtIndex);
      if (this.#given.has(key)) continue;
      try {
        // First seen while following: its block is one of those read since the round before; the bounds are kept, so
        // a spend whose blocks could not be read yet is tied on a later round, from the same blocks. A spend from before
        // this session gets no entry.
        const bounds = boundsOf(key);
        if (bounds === undefined) continue;
        // A spend this wallet built: the transaction on chain is the one that carries an identifier of the one built.
        // A merged transaction keeps them. A spend built elsewhere, or one whose block is not read yet, is not tied now;
        // it is tried again on later rounds while its bounds are kept, and nothing is asked for it.
        const identifiers = ownDustSpends.of(spend.created);
        const tx = identifiers === undefined ? undefined : followed.withIdentifier(identifiers, bounds[0], bounds[1]);
        if (tx === undefined) {
          this.#untied.add(key);
          unresolved++;
          continue;
        }
        directory.add({
          hash: tx.hash,
          height: tx.height,
          txIndex: tx.txIndex,
          blockHash: tx.blockHash,
          blockTime: tx.blockTime,
          protocolVersion: tx.protocolVersion,
          status: tx.status,
          identifiers: tx.identifiers,
        });
        let change = byHash.get(tx.hash);
        if (change === undefined)
          byHash.set(
            tx.hash,
            (change = { hash: tx.hash, protocolVersion: tx.protocolVersion, received: [], spent: [], fee: 0n }),
          );
        change.received.push(spend.created);
        change.spent.push(spend.spent);
        change.fee += spend.fee;
        this.#given.add(key);
        this.#bounds.delete(key);
        this.#untied.delete(key);
      } catch (error) {
        options.onLog?.(`Dust history lookup failed: ${error instanceof Error ? error.message : String(error)}`);
        unresolved++;
      }
    }
    // A first coin that appeared while following (NIGHT received or registered): the transaction that added it.
    for (const { coin } of pass.coins) {
      const key = `f${coin.mtIndex}`;
      if (coin.seq !== 0 || this.#given.has(key)) continue;
      const bounds = boundsOf(key);
      if (bounds === undefined) continue;
      // The ledger creates a first coin in the transaction that creates the NIGHT output behind it. The row of that
      // output comes from the unshielded part and may arrive after the coin: the coin is tried again on later rounds.
      const night = nightOutputs.of(coin.backingNight);
      const tx: TransactionRef | undefined = night === undefined ? undefined : followed.read(night.height, night.txIndex);
      if (tx === undefined) {
        this.#untied.add(key);
        continue;
      }
      directory.add(tx);
      let change = byHash.get(tx.hash);
      if (change === undefined)
        byHash.set(
          tx.hash,
          (change = { hash: tx.hash, protocolVersion: tx.protocolVersion, received: [], spent: [], fee: 0n }),
        );
      change.received.push(coin);
      this.#given.add(key);
      this.#bounds.delete(key);
      this.#untied.delete(key);
    }
    for (const { coin } of pass.coins) this.#seen.add(`f${coin.mtIndex}`);
    for (const spend of pass.spends) this.#seen.add(String(spend.created.mtIndex));
    this.#lastHeight = pass.height;
    // The Dust the wallet spent in a transaction: the sum of its own confirmed spends there.
    // Only for a transaction with a spend of the wallet: one that only gave it a coin has no fee of its own.
    for (const change of byHash.values())
      if (change.spent.length > 0)
        directory.setDustSpent(change.hash, (directory.dustSpent(change.hash) ?? 0n) + change.fee);
    if (this.#stats !== undefined) {
      this.#stats.historyResolved = this.#given.size;
      this.#stats.historyUnresolved = unresolved;
      this.#stats.historyUntied = this.#untied.size;
      this.#stats.ownSpendsBuilt = ownDustSpends.size;
    }
    return [...byHash.values()];
  }
}

/** The passes the wallet applied: history is looked up for these only. */
const applied = new WeakSet<DustPassView>();

export const makeUmbraDustSyncService =
  (connection: UmbraConnection, portFactory: DustPortFactory, gate: DustGate, stats?: DustStats) =>
  (
    configuration: V2.SyncService.DefaultSyncConfiguration,
  ): V2.SyncService.SyncService<CoreWallet, ledger.DustSecretKey, DustSyncUpdate> => {
    const history = new DustHistory(connection, stats);
    let port: Promise<DustPort> | undefined;
    // The height the wallet was last told of, by a pass or by an advance.
    let given = 0;
    return {
      // The block a transaction is priced at, from UmbraDB (`block-data.ts`); a spend is dated at the last pass.
      blockData: makeUmbraBlockData(
        connection,
        configuration,
        stats === undefined ? undefined : (stats.blockData ??= { umbradb: 0 }),
      ),
      resumesFrom: 'projections',
      backgroundRepeat: V2.SyncService.BackgroundRepeat.WithDelay({
        delay: Duration.seconds(connection.options.pollSeconds),
      }),
      updates: (_state, secretKey) => {
        async function* run(): AsyncGenerator<DustSyncUpdate> {
          if (port === undefined) {
            port = portFactory(connection, secretKey);
            const opened = port;
            connection.onClose(async () => (await opened).close());
          }
          // After the first pass, the next one comes when the part's follower says it is due. Until then: where the
          // following stands, so progress moves with the chain and a lost socket shows.
          const opened = await port;
          gate.setForce(() => opened.force());
          const waited = opened.pass().then(
            (made) => ({ pass: made }),
            (error: unknown) => ({ error }),
          );
          let done: Awaited<typeof waited> | undefined;
          while (done === undefined) {
            done = await Promise.race([
              waited,
              new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ADVANCE_SECONDS * 1000)),
            ]);
            if (done !== undefined || given === 0) continue;
            const advanced = await advanceOf(connection, opened, given);
            if (advanced === 'stale') yield { kind: 'Stale', reason: "UmbraDB's messages stopped", seq: await gate.emit() };
            else if (advanced !== undefined) {
              given = advanced.height;
              if (stats !== undefined) stats.advancedTo = advanced.height;
              yield { kind: 'Advance', height: advanced.height, nodeHeight: advanced.nodeHeight, seq: await gate.emit() };
            }
          }
          if ('error' in done) {
            if (stats !== undefined) stats.failedPasses++;
            yield {
              kind: 'Stale',
              reason: done.error instanceof Error ? done.error.message : String(done.error),
              seq: await gate.emit(),
            };
            return;
          }
          const { pass } = done;
          // What the pass was read at: the block data of this height reads it once the height left the window.
          connection.lastPasses.dust = {
            height: pass.height,
            blockHash: pass.blockHash,
            commitmentRoot: pass.commitmentRoot,
            generationRoot: pass.generationRoot,
            commitmentSize: pass.commitmentSize,
            generationSize: pass.generationSize,
          };
          const node = await connection.nodeFinalized().catch(() => undefined);
          if (stats !== undefined) {
            stats.passes++;
            stats.lastPassHeight = pass.height;
            stats.lastPassMs = pass.ms;
          }
          given = Math.max(given, pass.complete ? pass.height : pass.height - 1);
          // No pass is given while a spend is dated and built (`dating.ts`).
          const seq = await gate.emit();
          yield { kind: 'Pass', pass, port: await port, secretKey, nodeHeight: node?.height, seq };
          if (connection.options.history && pass.complete) {
            // Only for a pass the wallet applied.
            for (let i = 0; i < 60 && !applied.has(pass); i++) await new Promise((resolve) => setTimeout(resolve, 50));
            if (!applied.has(pass)) return;
            const changes = await history.resolve(pass).catch(() => []);
            for (const protocolVersion of new Set(changes.map((c) => c.protocolVersion))) {
              yield {
                kind: 'History',
                protocolVersion,
                changes: changes.filter((c) => c.protocolVersion === protocolVersion),
                seq: await gate.emit(),
              };
            }
          }
        }
        return Stream.fromAsyncIterable(run(), syncError);
      },
    };
  };

export const makeUmbraDustSyncCapability =
  (connection: UmbraConnection, gate: DustGate) =>
  (): V2.SyncService.SyncCapability<CoreWallet, DustSyncUpdate, V2.SyncService.ChangesResult> => {
    const version = Number(connection.protocolVersion);
    const none = { changes: [], protocolVersion: version };
    type Result = [CoreWallet, V2.SyncService.ChangesResult];
    // The gate learns of every update applied, and of the block of each pass whose state was built.
    const apply = (
      wallet: CoreWallet,
      update: DustSyncUpdate,
      built: (pass: DustPassView) => void,
    ): Result => {
        if (update.kind === 'Stale') return [CoreWallet.updateProgress(wallet, { isConnected: false }), none];
        if (update.kind === 'Advance') {
          // Nothing of the wallet's is in the heights passed. The state, its time and `highestIndex` stay at the last
          // pass: a Dust spend declares that time, and is checked against the roots in force then.
          const target = Math.max(
            update.height,
            (update.nodeHeight ?? update.height) - connection.options.maxBehindBlocks,
          );
          return [
            CoreWallet.updateProgress(wallet, {
              appliedIndex: BigInt(update.height),
              highestRelevantWalletIndex: BigInt(target),
              highestRelevantIndex: BigInt(target),
              isConnected: update.nodeHeight !== undefined,
            }),
            none,
          ];
        }
        if (update.kind === 'History') {
          return [
            wallet,
            {
              changes: update.changes.map((c) => new ledger.DustStateChanges(c.hash, [...c.received], [...c.spent])),
              protocolVersion: update.protocolVersion,
            },
          ];
        }
        const { pass } = update;
        const blockTime = new Date(pass.blockTimeMs);
        const grace = Number(wallet.state.params.dustGracePeriodSeconds) * 1000;
        // A coin spent in a transaction still in flight: on chain it is unspent, for the wallet it is not available.
        const pending = wallet.pendingDust.map(({ nullifier, declaredTime }) => ({
          nullifier,
          pendingUntil: new Date(declaredTime.getTime() + grace),
        }));
        let unknown: readonly ledger.DustNullifier[] = [];
        let before: ledger.DustLocalState;
        try {
          before = update.port.build(pass, update.secretKey, pending, (nullifiers) => (unknown = nullifiers));
        } catch {
          // A pass that does not build leaves the held state as it is and reads not connected; nothing of it carries
          // into the next pass, and its history is not looked up.
          void update.port.reject(pass).catch(() => undefined);
          return [CoreWallet.updateProgress(wallet, { isConnected: false }), none];
        }
        const state = before.processTtls(blockTime);
        state.syncTime = blockTime;
        const spentNonces = pass.spends.map((spend: DustSpendView) => spend.spent.nonce);
        // A reserved coin whose chain is not settled in this pass is not in the built state; the SDK's settlement
        // would read that as "gone" and free it. It stays reserved until a pass shows it spent or still held.
        const spent = new Set(spentNonces);
        const unsettled = wallet.pendingDust.filter((p) => unknown.includes(p.nullifier) && !spent.has(p.coin.nonce));
        const settledPending = CoreWallet.settlePendingDust(wallet.pendingDust, before, state, spentNonces, blockTime);
        const kept = new Set(settledPending.map((p) => p.nullifier));
        const pendingDust = [...settledPending, ...unsettled.filter((p) => !kept.has(p.nullifier))];
        const nodeKnown = update.nodeHeight !== undefined;
        const target = Math.max(pass.height, (update.nodeHeight ?? pass.height) - connection.options.maxBehindBlocks);
        const next = CoreWallet.updateProgress(
          CoreWallet.withProtocolVersion(
            {
              ...wallet,
              state,
              syncKind: 'projections',
              pendingDust,
            },
            ProtocolVersion.ProtocolVersion(connection.protocolVersion),
          ),
          {
            appliedIndex: BigInt(pass.complete ? pass.height : pass.height - 1),
            highestRelevantWalletIndex: BigInt(target),
            // The height whose roots the state holds: the SDK reads this field so when it picks a spend time.
            highestIndex: BigInt(pass.height),
            highestRelevantIndex: BigInt(target),
            // Without the node's finalized head nothing says how far behind the pass is.
            isConnected: nodeKnown,
          },
        );
        // Only an update built to its end dates the next spend: one that throws above leaves the held state, and the
        // date, as they were.
        applied.add(pass);
        built(pass);
        return [next, none];
    };
    return {
      applyUpdate: (wallet, update) => {
        let pass: DustPassView | undefined;
        try {
          return apply(wallet, update, (made) => (pass = made));
        } finally {
          gate.applied(update.seq, pass);
        }
      },
    };
  };

/**
 * The Dust wallet class for a connection: `UmbraDustWallet(connection, portFactory,
 * configuration).startWithSeed(seed)`.
 */
export const UmbraDustWallet = (
  connection: UmbraConnection,
  portFactory: DustPortFactory,
  configuration: Dust.DefaultDustConfiguration,
  stats?: DustStats,
): Dust.ForkingDustWalletClass<V1Update, DustSyncUpdate> => {
  assertLedger9(connection.protocolVersion, configuration.forks, 'dust');
  const { v1, v2, migration } = Dust.dustVariantConfigurations(configuration);
  const gate = new DustGate(
    connection,
    stats === undefined ? undefined : (stats.dating ??= { dated: 0, passesForSpends: 0, updateWaitMs: 0 }),
    (blockTimeMs) => {
      if (stats !== undefined) stats.lastPassBlockTime = new Date(blockTimeMs).toISOString();
    },
  );
  const walletClass = refuseSaveAndRestore(
    Dust.CustomForkingDustWallet(
      {
        ...configuration,
        chainVersionProbe: () => Promise.resolve(ProtocolVersion.ProtocolVersion(connection.protocolVersion)),
      },
      { builder: new V1.V1Builder().withDefaults(), configuration: v1 },
      {
        builder: new V2.V2Builder()
          .withDefaults()
          .withSync(
            makeUmbraDustSyncService(connection, portFactory, gate, stats),
            makeUmbraDustSyncCapability(connection, gate),
          )
          .withTransactionHistory(makeDustHistoryService(connection.directory))
          // The SDK's own capability; each Dust spend it builds is kept, to tie the fee to its transaction later.
          .withTransacting(recordingTransacting(connection.ownDustSpends))
          .withStartAuxDefaults()
          .withMigration(migration),
        configuration: v2,
      },
    ),
    'dust',
  );
  // Every fee estimate and balancing is dated at the last applied pass, with no pass applied meanwhile.
  return datedThroughGate(walletClass, gate);
};
