/**
 * The shielded part of a wallet that syncs only Dust (`connect({ shielded: false })`): an SDK shielded wallet that holds
 * no coin and reads nothing.
 *
 * - Its one update says it is synced at UmbraDB's head when `connect` ran, so the facade reads synced once the Dust and
 *   unshielded parts are. Its address and keys are the seed's, as for a synced one.
 * - It is never asked to balance: its caller balances Dust (and unshielded) only. A shielded balance or transfer finds
 *   no coin.
 * - `start`, `stop` and the revert methods change only its empty state: no request is made.
 */
import { Stream } from 'effect';
import type * as ledger from '@midnightntwrk/ledger-v9';
import * as Shielded from '@midnightntwrk/wallet-sdk-shielded';
import * as V1 from '@midnightntwrk/wallet-sdk-shielded/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-shielded/v2';
import type { UmbraConnection } from '../connection.js';
import { makeShieldedHistoryService } from '../history/directory.js';
import { assertLedger9, refuseSaveAndRestore } from '../no-restore.js';
import {
  makeUmbraShieldedSyncCapability,
  type Probed,
  type ShieldedSyncUpdate,
  type ShieldedV1Update,
} from './wallet.js';

type CoreWallet = V2.CoreWallet;

/** One update, synced at the head `connect` read, then nothing until the wallet stops. */
const standInSyncService =
  (connection: UmbraConnection) =>
  (): V2.Sync.SyncService<CoreWallet, ledger.ZswapSecretKeys, ShieldedSyncUpdate> => ({
    updates: (_state, secretKeys) =>
      Stream.concat(
        Stream.make<ShieldedSyncUpdate[]>({
          kind: 'Advance',
          height: connection.startHead.height,
          nodeHeight: connection.startHead.height,
          blockTimeMs: undefined,
          secretKeys,
        }),
        Stream.never,
      ),
  });

/**
 * The stand-in shielded wallet class for a connection: `UmbraShieldedStandIn(connection,
 * configuration).startWithSeed(seed)`.
 */
export const UmbraShieldedStandIn = <TConfiguration extends Shielded.DefaultShieldedConfiguration>(
  connection: UmbraConnection,
  configuration: TConfiguration,
): Shielded.ForkingShieldedWalletClass<ShieldedV1Update, ShieldedSyncUpdate, Probed<TConfiguration>> => {
  assertLedger9(connection.protocolVersion, configuration.forks, 'shielded');
  return refuseSaveAndRestore(
    Shielded.CustomForkingShieldedWallet(
      { ...configuration, chainVersionProbe: () => Promise.resolve(connection.protocolVersion) },
      { builder: new V1.V1Builder().withDefaults(), configuration },
      {
        builder: new V2.V2Builder()
          .withDefaults()
          .withSync(standInSyncService(connection), makeUmbraShieldedSyncCapability(connection))
          .withTransactionHistory(makeShieldedHistoryService(connection.directory))
          .withStartAuxDefaults()
          .withMigration(() => V2.Migration.makeCrossLedgerMigration()),
        configuration,
      },
    ),
    'shielded',
  );
};
