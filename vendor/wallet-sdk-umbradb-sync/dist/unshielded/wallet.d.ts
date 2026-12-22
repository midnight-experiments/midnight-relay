import * as Unshielded from '@midnightntwrk/wallet-sdk-unshielded-wallet';
import * as V1 from '@midnightntwrk/wallet-sdk-unshielded-wallet/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-unshielded-wallet/v2';
import type { UmbraConnection } from '../connection.js';
type DefaultCapability = ReturnType<typeof V2.Sync.makeDefaultSyncCapability>;
/** The SDK's own update type, derived: it is not exported by name. */
export type UnshieldedSyncUpdate = Parameters<DefaultCapability['applyUpdate']>[1];
type CoreWallet = Parameters<DefaultCapability['applyUpdate']>[0];
type V1Update = Parameters<ReturnType<typeof V1.Sync.makeDefaultSyncCapability>['applyUpdate']>[1];
type Probed<T> = T & {
    readonly chainVersionProbe: () => Promise<bigint>;
};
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
export declare const makeUmbraUnshieldedSyncService: (connection: UmbraConnection, stats?: UnshieldedStats) => (configuration: Parameters<typeof V2.Sync.makeDefaultSyncCapability>[0] & {
    readonly txHistoryStorage?: {
        get(hash: string): Promise<{
            readonly identifiers: readonly string[];
        } | undefined>;
    };
}) => V2.Sync.SyncService<CoreWallet, UnshieldedSyncUpdate>;
/** The SDK's default capability, with a throw turned into its typed failure. */
export declare const makeUmbraUnshieldedSyncCapability: typeof V2.Sync.makeDefaultSyncCapability;
/**
 * The unshielded wallet class for a connection: `UmbraUnshieldedWallet(connection,
 * configuration).startWithPublicKey(key)`. It starts at the connection's protocol version; the ledger 8 variant is
 * never chosen.
 */
export declare const UmbraUnshieldedWallet: <TConfiguration extends Unshielded.DefaultUnshieldedConfiguration>(connection: UmbraConnection, configuration: TConfiguration, stats?: UnshieldedStats) => Unshielded.ForkingUnshieldedWalletClass<V1Update, UnshieldedSyncUpdate, Probed<TConfiguration>>;
export {};
