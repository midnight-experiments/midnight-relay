/**
 * The Dust service's `blockData` from UmbraDB: the block a transaction is priced at (its ledger parameters, time and
 * Dust roots). The SDK's own read asks the midnight-indexer (`BlockHash`); this one never does.
 *
 * - All ten fields describe one block. With the shielded part, the newest block is the newest one both sync modules
 *   have a manifest of (a manifest can trail UmbraDB's head by a block): the two latest manifests are read, the lower
 *   height is taken, and the block and the ledger parameters are read at it. Without it, the newest block is the Dust
 *   manifest's. A manifest of another block is not used.
 * - An older height is asked by the SDK only to date a spend it was given no time for, which this package never lets
 *   happen (`dating.ts`). Inside UmbraDB's manifest window it is read like the newest block; once it left the window,
 *   the Dust roots and sizes are the ones the wallet's last Dust pass kept, and the zswap tree size is the shielded
 *   part's when its last pass is of the same block.
 * - What UmbraDB cannot give for an older height (it serves no tree size or root of a block outside the manifest
 *   window) is not made up: the read fails, and is counted.
 */
import * as ledger from '@midnightntwrk/ledger-v9';
import { Effect } from 'effect';
import type * as V2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import type { UmbraConnection } from '../connection.js';
type Service = V2.SyncService.SyncService<V2.CoreWallet, ledger.DustSecretKey, unknown>;
/** The Dust service's block read, as the SDK declares it. */
export type BlockDataRead = Service['blockData'];
export type BlockData = Effect.Effect.Success<ReturnType<BlockDataRead>>;
type Codecs = NonNullable<V2.SyncService.DefaultSyncConfiguration['ledgerParametersCodecs']>;
/** Block reads answered from UmbraDB, and reads of an older height UmbraDB no longer serves (they fail). */
export interface BlockDataReads {
    umbradb: number;
    refused?: number;
    /** Why the last read of an older height failed. */
    lastRefusal?: string;
}
/**
 * A tree root as the SDK compares it with the wallet's own (`dustTreeRoots`): SCALE compact, bare lowercase hex, the
 * midnight-indexer's encoding.
 */
export declare const rootText: (root: bigint) => string;
/** Makes the `blockData` of a connection. Every read is UmbraDB's; one it cannot answer fails. */
export declare const makeUmbraBlockData: (connection: UmbraConnection, configuration: {
    readonly ledgerParametersCodecs?: Codecs | undefined;
}, reads?: BlockDataReads) => BlockDataRead;
/**
 * The facade's `fetchBlockData` (validation's newest block), from UmbraDB: so no SDK default that reads the
 * midnight-indexer is left in a facade built with this package.
 */
export declare const makeUmbraBlockDataFetcher: (connection: UmbraConnection, configuration?: {
    readonly ledgerParametersCodecs?: Codecs | undefined;
}) => (() => Promise<{
    hash: string;
    height: number;
    protocolVersion: number;
    ledgerParameters: ledger.LedgerParameters;
    timestamp: Date;
}>);
export {};
