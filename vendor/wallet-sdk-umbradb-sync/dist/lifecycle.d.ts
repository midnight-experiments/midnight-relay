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
import { Clock } from 'effect';
import type { Clock as WallClock } from '@midnightntwrk/wallet-sdk-utilities';
import type * as rx from 'rxjs';
import { type Lifecycle, TransactionLifecycleServiceEffectImpl, type InclusionVerdict, type TransactionLifecycleService } from '@midnightntwrk/wallet-sdk-capabilities';
import { type LifecycleTx } from '@midnightntwrk/wallet-sdk-facade';
import type { ProtocolVersion } from '@midnightntwrk/wallet-sdk-abstractions';
import { QueryClient } from '@midnightntwrk/wallet-sdk-indexer-client/effect';
import type { UmbraConnection } from './connection.js';
/**
 * A query client that answers the SDK poller's one query, `TransactionStatus`, from UmbraDB, in the indexer's shape.
 * Any other query fails: nothing else asks this client.
 */
export declare function umbraQueryClient(connection: UmbraConnection): QueryClient.Service;
/** The SDK's lifecycle records, polled through {@link umbraQueryClient}. */
export declare class UmbraTransactionLifecycleService implements TransactionLifecycleService<LifecycleTx> {
    #private;
    constructor(effect: TransactionLifecycleServiceEffectImpl<LifecycleTx>, clock: Clock.Clock, client: QueryClient.Service);
    start(): Promise<void>;
    stop(): Promise<void>;
    state(): rx.Observable<Lifecycle.TransactionLifecycle<LifecycleTx>>;
    balanced(facts: Lifecycle.TransactionFacts<LifecycleTx>): Promise<void>;
    finalized(facts: Lifecycle.TransactionFacts<LifecycleTx>): Promise<void>;
    submitted(facts: Lifecycle.TransactionFacts<LifecycleTx>): Promise<void>;
    reverted(identifiers: readonly string[]): Promise<void>;
    orphanBeyond(chainNow: ProtocolVersion.ProtocolVersion): Promise<void>;
    included(identifiers: readonly string[], verdict: InclusionVerdict): Promise<void>;
    serializeState(): Promise<string>;
}
/**
 * The facade's `transactionLifecycleService` factory. `stored` is what an earlier service's `serializeState()` wrote;
 * without it the records start empty.
 */
export declare const makeUmbraTransactionLifecycleService: (connection: UmbraConnection, stored?: string) => (config: {
    readonly forks: {
        readonly v9: ProtocolVersion.ProtocolVersion;
    };
}, deps: {
    readonly clock: WallClock.Clock;
}) => Promise<UmbraTransactionLifecycleService>;
