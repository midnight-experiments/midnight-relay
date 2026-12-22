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
import * as Shielded from '@midnightntwrk/wallet-sdk-shielded';
import * as V1 from '@midnightntwrk/wallet-sdk-shielded/v1';
import * as V2 from '@midnightntwrk/wallet-sdk-shielded/v2';
import { makeShieldedHistoryService } from '../history/directory.js';
import { assertLedger9, refuseSaveAndRestore } from '../no-restore.js';
import { makeUmbraShieldedSyncCapability, } from './wallet.js';
/** One update, synced at the head `connect` read, then nothing until the wallet stops. */
const standInSyncService = (connection) => () => ({
    updates: (_state, secretKeys) => Stream.concat(Stream.make({
        kind: 'Advance',
        height: connection.startHead.height,
        nodeHeight: connection.startHead.height,
        blockTimeMs: undefined,
        secretKeys,
    }), Stream.never),
});
/**
 * The stand-in shielded wallet class for a connection: `UmbraShieldedStandIn(connection,
 * configuration).startWithSeed(seed)`.
 */
export const UmbraShieldedStandIn = (connection, configuration) => {
    assertLedger9(connection.protocolVersion, configuration.forks, 'shielded');
    return refuseSaveAndRestore(Shielded.CustomForkingShieldedWallet({ ...configuration, chainVersionProbe: () => Promise.resolve(connection.protocolVersion) }, { builder: new V1.V1Builder().withDefaults(), configuration }, {
        builder: new V2.V2Builder()
            .withDefaults()
            .withSync(standInSyncService(connection), makeUmbraShieldedSyncCapability(connection))
            .withTransactionHistory(makeShieldedHistoryService(connection.directory))
            .withStartAuxDefaults()
            .withMigration(() => V2.Migration.makeCrossLedgerMigration()),
        configuration,
    }), 'shielded');
};
