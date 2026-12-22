/**
 * The unshielded part of a wallet, synced from UmbraDB's `mod-unshielded` through the SDK's public builder.
 *
 * - `updates`: the first pass reads the address's rows over HTTP (all of them, or after a restart the changes above the
 *   applied height). From then on the part follows the topic `unshielded.changes` on a WebSocket: each block's
 *   frame carries the outputs the block created and spent for the address, and they are applied from the frame. The
 *   changes are read over HTTP only to fill a gap: a new connection, a missed height, a block with more changes than a
 *   message carries, a spent output this reader does not hold, or no frame for 24 s. Every pass announces the highest
 *   position, then gives one update per transaction. A retry starts one height below the applied position; the SDK
 *   drops what it already applied, so a failure between two transactions of a block loses none and repeats none.
 * - `livenessUpdates`: UmbraDB's head against the node's finalized head, as the SDK's liveness verdict.
 * - The default capability is wrapped: a throw becomes the SDK's typed failure, which the SDK retries.
 */
import { Effect, Either, Schedule, Stream } from 'effect';
import { IndexerLiveness } from '@midnightntwrk/wallet-sdk-abstractions';
import * as Unshielded from '@midnightntwrk/wallet-sdk-unshielded-wallet';
import * as V1 from '@midnightntwrk/wallet-sdk-unshielded-wallet/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-unshielded-wallet/v2';
import type { UmbraConnection } from '../connection.js';
import { assertLedger9, refuseSaveAndRestore } from '../no-restore.js';
import { UnshieldedChanges } from './changes.js';
import { POSITION_SHIFT, UnshieldedRows, type UnshieldedRow } from './rows.js';

/**
 * Seconds without a frame after which the changes are read over HTTP. A frame comes with every block, and blocks can be
 * 18 s apart; the part reads as not known after 30 s without a pass, so the read comes before that.
 */
const QUIET_SECONDS = 24;

type DefaultCapability = ReturnType<typeof V2.Sync.makeDefaultSyncCapability>;
/** The SDK's own update type, derived: it is not exported by name. */
export type UnshieldedSyncUpdate = Parameters<DefaultCapability['applyUpdate']>[1];
type CoreWallet = Parameters<DefaultCapability['applyUpdate']>[0];
type V1Update = Parameters<ReturnType<typeof V1.Sync.makeDefaultSyncCapability>['applyUpdate']>[1];
type Probed<T> = T & { readonly chainVersionProbe: () => Promise<bigint> };

const syncError = (error: unknown): V2.WalletError.SyncWalletError =>
  new V2.WalletError.SyncWalletError({
    message: `UmbraDB unshielded sync: ${error instanceof Error ? error.message : String(error)}`,
    cause: error,
  });

export interface UnshieldedStats {
  /** Reads of the address's rows over HTTP: the first one, and one for each gap. */
  passes: number;
  umbradbRequests: number;
  lastPassHeight: number;
  /** Following by the topic `unshielded.changes`. */
  follow?: {
    /** Frames taken from the topic, one a block. */
    frames: number;
    /** Blocks whose changes were applied from their frame. */
    applied: number;
    /** Why each read over HTTP was made: `first`, `restart`, `gap`, `missed`, `incomplete`, `unknown`, `quiet`. */
    reads: Record<string, number>;
    /** Connections opened after the first. */
    reconnects: number;
    /** A frame came within the last 30 s. */
    live: boolean;
  };
}

/** What the two streams of one wallet share: the height of the last pass the SDK was given in full. */
interface PassClock {
  height: number | undefined;
  at: number;
}

export const makeUmbraUnshieldedSyncService =
  (connection: UmbraConnection, stats?: UnshieldedStats) =>
  (
    configuration: Parameters<typeof V2.Sync.makeDefaultSyncCapability>[0] & {
      readonly txHistoryStorage?: {
        get(hash: string): Promise<{ readonly identifiers: readonly string[] } | undefined>;
      };
    },
  ): V2.Sync.SyncService<CoreWallet, UnshieldedSyncUpdate> => {
    const clock: PassClock = { height: undefined, at: 0 };
    // One reader for the service: the outputs it holds stay across a restart of the stream.
    let reader: UnshieldedRows | undefined;
    let listening: UnshieldedChanges | undefined;
    connection.onClose(() => listening?.close());
    return {
      updates: (state) => {
        const address = state.publicKey.address;
        if (reader === undefined || reader.address !== address) reader = new UnshieldedRows(connection, address);
        const rows = reader;
        // A restarted stream listens anew: what the old socket held is covered by the first read.
        listening?.close();
        const changes = new UnshieldedChanges(connection.options.umbradbUrl, address, connection.options.onLog);
        listening = changes;
        const follow = (
          stats === undefined ? {} : (stats.follow ??= { frames: 0, applied: 0, reads: {}, reconnects: 0, live: false })
        ) as NonNullable<UnshieldedStats['follow']>;
        // What the SDK holds: it refuses anything below this position and ignores the position itself.
        let appliedPosition = Number(state.progress.appliedId);
        let first = appliedPosition === 0;
        // The query starts one below the applied height: that block may be only partly applied.
        let since = Math.max(Math.floor(appliedPosition / POSITION_SHIFT) - 1, 0);
        let highest = appliedPosition;

        /** Gives the SDK the rows of the blocks above `since` up to `height`, and moves `since` there. */
        const deliver = async (found: readonly UnshieldedRow[], height: number): Promise<UnshieldedSyncUpdate[]> => {
          const converted = found.length === 0 ? [] : await rows.toUpdates(found, appliedPosition);
          // UmbraDB's block gives a transaction's identifiers from the height `core-tx-identifiers` was turned on at.
          // Below it, a transaction the wallet submitted has them in the pending entry the facade wrote; with them the
          // SDK settles the transaction's lifecycle record from this update.
          const updates = await Promise.all(
            converted.map(async (update) => {
              if (update.transaction.identifiers !== undefined) return update;
              const pending = (
                await configuration.txHistoryStorage?.get(update.transaction.hash).catch(() => undefined)
              )?.identifiers;
              return pending === undefined || pending.length === 0
                ? update
                : { ...update, transaction: { ...update.transaction, identifiers: pending } };
            }),
          );
          first = false;
          since = height;
          if (updates.length > 0) appliedPosition = updates.at(-1)!.transaction.id;
          clock.height = height;
          clock.at = Date.now();
          const last = updates.at(-1);
          if (last !== undefined) highest = Math.max(highest, last.transaction.id);
          if (stats !== undefined) {
            stats.umbradbRequests = rows.requests;
            stats.lastPassHeight = height;
            follow.frames = changes.stats.frames;
            follow.reconnects = changes.stats.reconnects;
            follow.live = changes.live;
          }
          // The highest position first, so the part does not read synced in the middle of a pass.
          return [
            {
              type: 'UnshieldedTransactionsProgress',
              highestTransactionId: highest,
              protocolVersion: Number(connection.protocolVersion),
            },
            ...(updates as unknown as UnshieldedSyncUpdate[]),
          ];
        };

        /** One read over HTTP: every row first, then the changes above `since`. */
        const read = async (why: string): Promise<UnshieldedSyncUpdate[]> => {
          const answer = await rows.read(first ? undefined : since);
          if (answer.height < since)
            throw new Error(`mod-unshielded went back from height ${since} to ${answer.height}`);
          rows.remember(answer.rows);
          if (stats !== undefined) stats.passes++;
          follow.reads[why] = (follow.reads[why] ?? 0) + 1;
          return deliver(answer.rows, answer.height);
        };

        /** Reads over HTTP until the rows are as of `target` or later: a frame can come before the routes serve it. */
        const fill = async (why: string, target: number): Promise<UnshieldedSyncUpdate[]> => {
          const out = await read(why);
          for (let again = 0; again < 5 && since < target; again++) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            out.push(...(await read(why)));
          }
          return out;
        };

        /** The next event of the topic, applied. */
        const step = async (): Promise<UnshieldedSyncUpdate[]> => {
          const event = await changes.next(QUIET_SECONDS * 1000);
          if (changes !== listening) {
            // Closed: the stream is ending, or a later one took over.
            await new Promise((resolve) => setTimeout(resolve, 1000));
            return [];
          }
          if (event === undefined) return read('quiet');
          if (event.kind === 'gap') return read('gap');
          if (event.height <= since) return [];
          if (event.height > since + 1) return fill('missed', event.height);
          if (event.incomplete) return fill('incomplete', event.height);
          const found =
            event.created.length === 0 && event.spent.length === 0
              ? []
              : await rows.fromBlock(event.height, event.created, event.spent);
          if (found === undefined) return fill('unknown', event.height);
          rows.remember(found);
          if (found.length > 0) follow.applied++;
          return deliver(found, event.height);
        };

        const run = (pass: () => Promise<UnshieldedSyncUpdate[]>) => Effect.tryPromise({ try: pass, catch: syncError });
        return Stream.fromEffect(run(() => read(first ? 'first' : 'restart'))).pipe(
          Stream.concat(Stream.repeatEffect(run(step))),
          Stream.mapConcat((x) => x),
          Stream.ensuring(
            Effect.sync(() => {
              changes.close();
              if (listening === changes) listening = undefined;
            }),
          ),
        );
      },
      livenessUpdates: () => {
        // The verdict is about the address's rows, not UmbraDB's head: the height of the last pass against the node's
        // finalized head. No pass yet, a pass older than 30 s, or a failed check reads as not known, which holds the
        // part back from reading synced.
        const poll = Effect.promise(async (): Promise<UnshieldedSyncUpdate> => {
          let verdict: IndexerLiveness.IndexerLiveness = IndexerLiveness.Unknown();
          try {
            const node = await connection.nodeFinalized();
            if (clock.height !== undefined && Date.now() - clock.at <= 30_000) {
              verdict = IndexerLiveness.evaluate({
                indexerHeight: BigInt(clock.height),
                finalizedHeight: BigInt(node.height),
                maxBehindBlocks: BigInt(connection.options.maxBehindBlocks),
                maxAheadBlocks: 20n,
              });
            }
          } catch {
            verdict = IndexerLiveness.Unknown();
          }
          return { type: 'IndexerLiveness', verdict };
        });
        const soon = Effect.promise(async (): Promise<void> => {
          // The first verdict waits for the first pass, up to 10 s.
          for (let i = 0; i < 100 && clock.height === undefined; i++)
            await new Promise((resolve) => setTimeout(resolve, 100));
        });
        return Stream.fromEffect(Effect.zipRight(soon, poll)).pipe(
          Stream.concat(Stream.repeatEffect(poll).pipe(Stream.schedule(Schedule.spaced('6 seconds')))),
        );
      },
    };
  };

/** The SDK's default capability, with a throw turned into its typed failure. */
export const makeUmbraUnshieldedSyncCapability: typeof V2.Sync.makeDefaultSyncCapability = (
  configuration,
  getContext,
) => {
  const inner = V2.Sync.makeDefaultSyncCapability(configuration, getContext);
  return {
    applyUpdate: (state, update, activeRange) => {
      try {
        return inner.applyUpdate(state, update, activeRange);
      } catch (error) {
        return Either.left(syncError(error));
      }
    },
  };
};

/**
 * The unshielded wallet class for a connection: `UmbraUnshieldedWallet(connection,
 * configuration).startWithPublicKey(key)`. It starts at the connection's protocol version; the ledger 8 variant is
 * never chosen.
 */
export const UmbraUnshieldedWallet = <TConfiguration extends Unshielded.DefaultUnshieldedConfiguration>(
  connection: UmbraConnection,
  configuration: TConfiguration,
  stats?: UnshieldedStats,
): Unshielded.ForkingUnshieldedWalletClass<V1Update, UnshieldedSyncUpdate, Probed<TConfiguration>> => {
  assertLedger9(connection.protocolVersion, configuration.forks, 'unshielded');
  return refuseSaveAndRestore(
    Unshielded.CustomForkingUnshieldedWallet(
      { ...configuration, chainVersionProbe: () => Promise.resolve(connection.protocolVersion) },
      { builder: new V1.V1Builder().withDefaults(), configuration },
      {
        builder: new V2.V2Builder()
          .withDefaults()
          .withSync(makeUmbraUnshieldedSyncService(connection, stats), makeUmbraUnshieldedSyncCapability)
          .withMigration(() => V2.Migration.makeCrossLedgerMigration()),
        configuration,
      },
    ),
    'unshielded',
  );
};
