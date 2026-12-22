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
import * as Shielded from '@midnightntwrk/wallet-sdk-shielded';
import * as V1 from '@midnightntwrk/wallet-sdk-shielded/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-shielded/v2';
import type { UmbraConnection } from '../connection.js';
import type { ShieldedPassView, ShieldedPort, ShieldedPortFactory } from './port.js';
type CoreWallet = V2.CoreWallet;
declare const CoreWallet: typeof V2.CoreWallet;
export type ShieldedV1Update = Parameters<ReturnType<typeof V1.Sync.makeEventsSyncCapability>['applyUpdate']>[1];
type V1Update = ShieldedV1Update;
export type Probed<T> = T & {
    readonly chainVersionProbe: () => Promise<bigint>;
};
export type ShieldedSyncUpdate = {
    readonly kind: 'Pass';
    readonly pass: ShieldedPassView;
    readonly port: ShieldedPort;
    readonly secretKeys: ledger.ZswapSecretKeys;
    readonly now: Date;
    readonly nodeHeight: number | undefined;
} | {
    readonly kind: 'History';
    /** The protocol version of the blocks these transactions are in: the SDK takes one a result. */
    readonly protocolVersion: number;
    readonly changes: readonly {
        readonly hash: string;
        readonly protocolVersion: number;
        readonly received: readonly ledger.QualifiedShieldedCoinInfo[];
        readonly spent: readonly ledger.QualifiedShieldedCoinInfo[];
    }[];
} | {
    /** Between passes: every height up to `height` was compared on the device and holds nothing of the wallet's. */
    readonly kind: 'Advance';
    readonly height: number;
    readonly nodeHeight: number | undefined;
    readonly blockTimeMs: number | undefined;
    readonly secretKeys: ledger.ZswapSecretKeys;
} | {
    readonly kind: 'Stale';
    readonly reason: string;
};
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
export declare const makeUmbraShieldedSyncService: (connection: UmbraConnection, portFactory: ShieldedPortFactory, stats?: ShieldedStats) => (configuration: object) => V2.Sync.SyncService<CoreWallet, ledger.ZswapSecretKeys, ShieldedSyncUpdate>;
export declare const makeUmbraShieldedSyncCapability: (connection: UmbraConnection) => () => V2.Sync.SyncCapability<CoreWallet, ShieldedSyncUpdate, V2.Sync.ChangesResult>;
/**
 * The shielded wallet class for a connection: `UmbraShieldedWallet(connection, portFactory,
 * configuration).startWithSeed(seed)`.
 */
export declare const UmbraShieldedWallet: <TConfiguration extends Shielded.DefaultShieldedConfiguration>(connection: UmbraConnection, portFactory: ShieldedPortFactory, configuration: TConfiguration, stats?: ShieldedStats) => Shielded.ForkingShieldedWalletClass<V1Update, ShieldedSyncUpdate, Probed<TConfiguration>>;
export {};
