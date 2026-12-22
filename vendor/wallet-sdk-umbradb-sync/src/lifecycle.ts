/**
 * The facade's transaction lifecycle service, asking UmbraDB instead of the midnight-indexer.
 *
 * - The records and every move are the SDK's own (`TransactionLifecycleServiceEffectImpl`): its poller asks once a second
 *   about each live record by the record's first identifier, and its sweep ends what expired. Only the answer to that one
 *   question changes: it comes from `GET /chain/transaction?identifier=`, which needs `core-tx-identifiers`.
 * - The question tells UmbraDB what it told the indexer: one identifier of each transaction the wallet waits for, once a
 *   second until the chain includes it.
 * - The segments of a failed transaction come from the same answer.
 */
import { Clock, DefaultServices, Duration, Effect, Exit, Scope, Stream } from 'effect';
import type { Clock as WallClock } from '@midnightntwrk/wallet-sdk-utilities';
import type * as rx from 'rxjs';
import {
  type Lifecycle,
  TransactionLifecycleServiceEffectImpl,
  type InclusionVerdict,
  type TransactionLifecycleService,
} from '@midnightntwrk/wallet-sdk-capabilities';
import { lifecycleTransactionTraits, type LifecycleTx } from '@midnightntwrk/wallet-sdk-facade';
import type { ProtocolVersion } from '@midnightntwrk/wallet-sdk-abstractions';
import { QueryClient } from '@midnightntwrk/wallet-sdk-indexer-client/effect';
import { ClientError, ServerError } from '@midnightntwrk/wallet-sdk-utilities/networking';
import { ObservableOps } from '@midnightntwrk/wallet-sdk-utilities';
import type { UmbraConnection } from './connection.js';

/** `GET /chain/transaction?identifier=`: every transaction that carries the identifier. */
interface TransactionAnswer {
  readonly transactions: readonly {
    readonly kind: 'regular' | 'system';
    readonly outcome: 'success' | 'partial' | 'failure';
    readonly segments: readonly { readonly segment: number; readonly success: boolean }[] | null;
    readonly identifiers: readonly string[] | null;
  }[];
}

const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();
const STATUS = { success: 'SUCCESS', partial: 'PARTIAL_SUCCESS', failure: 'FAILURE' } as const;

/**
 * A query client that answers the SDK poller's one query, `TransactionStatus`, from UmbraDB, in the indexer's shape.
 * Any other query fails: nothing else asks this client.
 */
export function umbraQueryClient(connection: UmbraConnection): QueryClient.Service {
  return {
    query: (document, variables) => {
      const name = (document.definitions[0] as { name?: { value?: string } } | undefined)?.name?.value;
      const id = (variables as { transactionId?: unknown } | undefined)?.transactionId;
      if (name !== 'TransactionStatus' || typeof id !== 'string' || !/^(0x)?[0-9a-fA-F]+$/.test(id))
        return Effect.fail(new ClientError({ message: `UmbraDB answers only TransactionStatus by identifier, not ${name}` }));
      return Effect.tryPromise({
        try: () => connection.getJson<TransactionAnswer>(`/chain/transaction?identifier=0x${bare(id)}`),
        catch: (error) => new ServerError({ message: error instanceof Error ? error.message : String(error) }),
      }).pipe(
        Effect.map((answer) => ({
          transactions: answer.transactions.map((tx) =>
            tx.kind === 'regular'
              ? {
                  __typename: 'RegularTransaction' as const,
                  identifiers: (tx.identifiers ?? []).map(bare),
                  transactionResult: {
                    __typename: 'TransactionResult' as const,
                    status: STATUS[tx.outcome],
                    // Segments only for a partial success, as the indexer gives them: UmbraDB also lists every
                    // segment of a success or a failure, where the indexer gives none.
                    segments:
                      tx.outcome === 'partial' ? (tx.segments?.map((s) => ({ id: s.segment, success: s.success })) ?? null) : null,
                  },
                }
              : { __typename: 'SystemTransaction' as const },
          ),
        })),
      ) as never;
    },
  };
}

/** The SDK's lifecycle records, polled through {@link umbraQueryClient}. */
export class UmbraTransactionLifecycleService implements TransactionLifecycleService<LifecycleTx> {
  readonly #effect: TransactionLifecycleServiceEffectImpl<LifecycleTx>;
  readonly #scope: Scope.CloseableScope;
  readonly #clock: Clock.Clock;
  readonly #client: QueryClient.Service;

  constructor(
    effect: TransactionLifecycleServiceEffectImpl<LifecycleTx>,
    clock: Clock.Clock,
    client: QueryClient.Service,
  ) {
    this.#effect = effect;
    this.#scope = Effect.runSync(Scope.make());
    this.#clock = clock;
    this.#client = client;
  }

  #run(move: Effect.Effect<void>): Promise<void> {
    return Effect.runPromise(Effect.withClock(move, this.#clock));
  }

  start(): Promise<void> {
    this.#effect
      .startPolling(Stream.tick(Duration.seconds(1)))
      .pipe(
        Effect.withClock(this.#clock),
        Effect.provideService(QueryClient, this.#client),
        Effect.provideService(Scope.Scope, this.#scope),
        Effect.provide(DefaultServices.liveServices),
        Effect.runFork,
      );
    return Promise.resolve();
  }

  stop(): Promise<void> {
    return Effect.runPromise(Scope.close(this.#scope, Exit.succeed(undefined)));
  }

  state(): rx.Observable<Lifecycle.TransactionLifecycle<LifecycleTx>> {
    return this.#effect.state().pipe(ObservableOps.fromStream);
  }

  balanced(facts: Lifecycle.TransactionFacts<LifecycleTx>): Promise<void> {
    return this.#run(this.#effect.balanced(facts));
  }

  finalized(facts: Lifecycle.TransactionFacts<LifecycleTx>): Promise<void> {
    return this.#run(this.#effect.finalized(facts));
  }

  submitted(facts: Lifecycle.TransactionFacts<LifecycleTx>): Promise<void> {
    return this.#run(this.#effect.submitted(facts));
  }

  reverted(identifiers: readonly string[]): Promise<void> {
    return this.#run(this.#effect.reverted(identifiers));
  }

  orphanBeyond(chainNow: ProtocolVersion.ProtocolVersion): Promise<void> {
    return this.#run(this.#effect.orphanBeyond(chainNow));
  }

  included(identifiers: readonly string[], verdict: InclusionVerdict): Promise<void> {
    return this.#run(this.#effect.included(identifiers, verdict));
  }

  serializeState(): Promise<string> {
    return Effect.runPromise(this.#effect.serializeState());
  }
}

/**
 * The facade's `transactionLifecycleService` factory. `stored` is what an earlier service's `serializeState()` wrote;
 * without it the records start empty.
 */
export const makeUmbraTransactionLifecycleService =
  (connection: UmbraConnection, stored?: string) =>
  async (
    config: { readonly forks: { readonly v9: ProtocolVersion.ProtocolVersion } },
    deps: { readonly clock: WallClock.Clock },
  ): Promise<UmbraTransactionLifecycleService> => {
    const traits = lifecycleTransactionTraits(config.forks.v9);
    const effect =
      stored === undefined
        ? new TransactionLifecycleServiceEffectImpl<LifecycleTx>(traits)
        : await Effect.runPromise(TransactionLifecycleServiceEffectImpl.restore(stored, traits));
    return new UmbraTransactionLifecycleService(effect, effectClockOf(deps.clock), umbraQueryClient(connection));
  };

/** The facade's wall clock as an Effect clock, as the SDK's own lifecycle service makes it (sleeps on the system's). */
const effectClockOf = (wallClock: WallClock.Clock): Clock.Clock => {
  const system = Clock.make();
  const millis = (): number => wallClock.now().getTime();
  return {
    [Clock.ClockTypeId]: Clock.ClockTypeId,
    unsafeCurrentTimeMillis: millis,
    currentTimeMillis: Effect.sync(millis),
    unsafeCurrentTimeNanos: () => BigInt(millis()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(millis()) * 1_000_000n),
    sleep: (duration) => system.sleep(duration),
  };
};

