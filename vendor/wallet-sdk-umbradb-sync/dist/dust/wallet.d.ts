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
import * as Dust from '@midnightntwrk/wallet-sdk-dust-wallet';
import * as V1 from '@midnightntwrk/wallet-sdk-dust-wallet/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import type { UmbraConnection } from '../connection.js';
import { type BlockDataReads } from './block-data.js';
import { DustGate, type DustDatingStats } from './dating.js';
import type { DustPassView, DustPort, DustPortFactory } from './port.js';
type CoreWallet = V2.CoreWallet;
declare const CoreWallet: typeof V2.CoreWallet;
type V1Update = Parameters<ReturnType<typeof V1.SyncService.makeDefaultSyncCapability>['applyUpdate']>[1];
export type DustSyncUpdate = {
    readonly kind: 'Pass';
    readonly pass: DustPassView;
    readonly port: DustPort;
    readonly secretKey: ledger.DustSecretKey;
    readonly nodeHeight: number | undefined;
    /** The update's number at the gate (`dating.ts`). */
    readonly seq?: number;
} | {
    readonly kind: 'History';
    readonly seq?: number;
    readonly protocolVersion: number;
    readonly changes: readonly {
        readonly hash: string;
        readonly protocolVersion: number;
        readonly received: readonly ledger.QualifiedDustOutput[];
        readonly spent: readonly ledger.QualifiedDustOutput[];
    }[];
} | {
    /** Between passes: every height up to `height` was compared on the device and holds nothing of the wallet's. */
    readonly kind: 'Advance';
    readonly seq?: number;
    readonly height: number;
    readonly nodeHeight: number | undefined;
} | {
    readonly kind: 'Stale';
    readonly seq?: number;
    readonly reason: string;
};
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
/**
 * Finds the transaction of each Dust movement that appeared while following and has no entry yet.
 *
 * It uses only what the wallet holds (`ties.ts`): a fee by the identifiers of the transaction this wallet built, new Dust
 * by the wallet's NIGHT row. A movement neither covers gets no entry and is counted (`historyUntied`); nothing is asked
 * for it.
 */
export declare class DustHistory {
    #private;
    constructor(connection: UmbraConnection, stats: DustStats | undefined);
    resolve(pass: DustPassView): Promise<Extract<DustSyncUpdate, {
        kind: 'History';
    }>['changes']>;
}
export declare const makeUmbraDustSyncService: (connection: UmbraConnection, portFactory: DustPortFactory, gate: DustGate, stats?: DustStats) => (configuration: V2.SyncService.DefaultSyncConfiguration) => V2.SyncService.SyncService<CoreWallet, ledger.DustSecretKey, DustSyncUpdate>;
export declare const makeUmbraDustSyncCapability: (connection: UmbraConnection, gate: DustGate) => () => V2.SyncService.SyncCapability<CoreWallet, DustSyncUpdate, V2.SyncService.ChangesResult>;
/**
 * The Dust wallet class for a connection: `UmbraDustWallet(connection, portFactory,
 * configuration).startWithSeed(seed)`.
 */
export declare const UmbraDustWallet: (connection: UmbraConnection, portFactory: DustPortFactory, configuration: Dust.DefaultDustConfiguration, stats?: DustStats) => Dust.ForkingDustWalletClass<V1Update, DustSyncUpdate>;
export {};
