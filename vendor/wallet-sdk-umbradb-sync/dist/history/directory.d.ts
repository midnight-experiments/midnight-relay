import * as ShieldedV2 from '@midnightntwrk/wallet-sdk-shielded/v2';
import * as DustV2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import type { TransactionRef } from './blocks.js';
export declare class TransactionDirectory {
    #private;
    /** Keeps the first inclusion given for a hash; identifiers given later fill in when the first had none. */
    add(ref: TransactionRef): void;
    get(hash: string): TransactionRef | undefined;
    /** Sets the Dust the wallet spent in a transaction: the sum of its own confirmed spends there. */
    setDustSpent(hash: string, amount: bigint): void;
    /** The Dust the wallet spent in a transaction, or `undefined` when it has no confirmed spend there. */
    dustSpent(hash: string): bigint | undefined;
    get size(): number;
}
/** The shielded wallet's history service: the SDK's own writer, details from the directory. */
export declare const makeShieldedHistoryService: (directory: TransactionDirectory) => typeof ShieldedV2.TransactionHistory.makeDefaultTransactionHistoryService;
/** The Dust wallet's history service: as above, and `fees` is the Dust the wallet's own spends took. */
export declare const makeDustHistoryService: (directory: TransactionDirectory) => typeof DustV2.TransactionHistory.makeDefaultTransactionHistoryService;
