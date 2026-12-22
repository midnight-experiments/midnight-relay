import * as Shielded from '@midnightntwrk/wallet-sdk-shielded';
import type { UmbraConnection } from '../connection.js';
import { type Probed, type ShieldedSyncUpdate, type ShieldedV1Update } from './wallet.js';
/**
 * The stand-in shielded wallet class for a connection: `UmbraShieldedStandIn(connection,
 * configuration).startWithSeed(seed)`.
 */
export declare const UmbraShieldedStandIn: <TConfiguration extends Shielded.DefaultShieldedConfiguration>(connection: UmbraConnection, configuration: TConfiguration) => Shielded.ForkingShieldedWalletClass<ShieldedV1Update, ShieldedSyncUpdate, Probed<TConfiguration>>;
