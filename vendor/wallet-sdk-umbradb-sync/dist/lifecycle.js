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
import { TransactionLifecycleServiceEffectImpl, } from '@midnightntwrk/wallet-sdk-capabilities';
import { lifecycleTransactionTraits } from '@midnightntwrk/wallet-sdk-facade';
import { QueryClient } from '@midnightntwrk/wallet-sdk-indexer-client/effect';
import { ClientError, ServerError } from '@midnightntwrk/wallet-sdk-utilities/networking';
import { ObservableOps } from '@midnightntwrk/wallet-sdk-utilities';
const bare = (hex) => hex.replace(/^0x/, '').toLowerCase();
const STATUS = { success: 'SUCCESS', partial: 'PARTIAL_SUCCESS', failure: 'FAILURE' };
/**
 * A query client that answers the SDK poller's one query, `TransactionStatus`, from UmbraDB, in the indexer's shape.
 * Any other query fails: nothing else asks this client.
 */
export function umbraQueryClient(connection) {
    return {
        query: (document, variables) => {
            const name = document.definitions[0]?.name?.value;
            const id = variables?.transactionId;
            if (name !== 'TransactionStatus' || typeof id !== 'string' || !/^(0x)?[0-9a-fA-F]+$/.test(id))
                return Effect.fail(new ClientError({ message: `UmbraDB answers only TransactionStatus by identifier, not ${name}` }));
            return Effect.tryPromise({
                try: () => connection.getJson(`/chain/transaction?identifier=0x${bare(id)}`),
                catch: (error) => new ServerError({ message: error instanceof Error ? error.message : String(error) }),
            }).pipe(Effect.map((answer) => ({
                transactions: answer.transactions.map((tx) => tx.kind === 'regular'
                    ? {
                        __typename: 'RegularTransaction',
                        identifiers: (tx.identifiers ?? []).map(bare),
                        transactionResult: {
                            __typename: 'TransactionResult',
                            status: STATUS[tx.outcome],
                            // Segments only for a partial success, as the indexer gives them: UmbraDB also lists every
                            // segment of a success or a failure, where the indexer gives none.
                            segments: tx.outcome === 'partial' ? (tx.segments?.map((s) => ({ id: s.segment, success: s.success })) ?? null) : null,
                        },
                    }
                    : { __typename: 'SystemTransaction' }),
            })));
        },
    };
}
/** The SDK's lifecycle records, polled through {@link umbraQueryClient}. */
export class UmbraTransactionLifecycleService {
    #effect;
    #scope;
    #clock;
    #client;
    constructor(effect, clock, client) {
        this.#effect = effect;
        this.#scope = Effect.runSync(Scope.make());
        this.#clock = clock;
        this.#client = client;
    }
    #run(move) {
        return Effect.runPromise(Effect.withClock(move, this.#clock));
    }
    start() {
        this.#effect
            .startPolling(Stream.tick(Duration.seconds(1)))
            .pipe(Effect.withClock(this.#clock), Effect.provideService(QueryClient, this.#client), Effect.provideService(Scope.Scope, this.#scope), Effect.provide(DefaultServices.liveServices), Effect.runFork);
        return Promise.resolve();
    }
    stop() {
        return Effect.runPromise(Scope.close(this.#scope, Exit.succeed(undefined)));
    }
    state() {
        return this.#effect.state().pipe(ObservableOps.fromStream);
    }
    balanced(facts) {
        return this.#run(this.#effect.balanced(facts));
    }
    finalized(facts) {
        return this.#run(this.#effect.finalized(facts));
    }
    submitted(facts) {
        return this.#run(this.#effect.submitted(facts));
    }
    reverted(identifiers) {
        return this.#run(this.#effect.reverted(identifiers));
    }
    orphanBeyond(chainNow) {
        return this.#run(this.#effect.orphanBeyond(chainNow));
    }
    included(identifiers, verdict) {
        return this.#run(this.#effect.included(identifiers, verdict));
    }
    serializeState() {
        return Effect.runPromise(this.#effect.serializeState());
    }
}
/**
 * The facade's `transactionLifecycleService` factory. `stored` is what an earlier service's `serializeState()` wrote;
 * without it the records start empty.
 */
export const makeUmbraTransactionLifecycleService = (connection, stored) => async (config, deps) => {
    const traits = lifecycleTransactionTraits(config.forks.v9);
    const effect = stored === undefined
        ? new TransactionLifecycleServiceEffectImpl(traits)
        : await Effect.runPromise(TransactionLifecycleServiceEffectImpl.restore(stored, traits));
    return new UmbraTransactionLifecycleService(effect, effectClockOf(deps.clock), umbraQueryClient(connection));
};
/** The facade's wall clock as an Effect clock, as the SDK's own lifecycle service makes it (sleeps on the system's). */
const effectClockOf = (wallClock) => {
    const system = Clock.make();
    const millis = () => wallClock.now().getTime();
    return {
        [Clock.ClockTypeId]: Clock.ClockTypeId,
        unsafeCurrentTimeMillis: millis,
        currentTimeMillis: Effect.sync(millis),
        unsafeCurrentTimeNanos: () => BigInt(millis()) * 1000000n,
        currentTimeNanos: Effect.sync(() => BigInt(millis()) * 1000000n),
        sleep: (duration) => system.sleep(duration),
    };
};
