/**
 * The wallet's half of a shielded output (`shielded/read-record.md`): the six pads of the entry's point, elements 1 to
 * 5 rebuilt from the read record, the coin decrypted as the ledger does, and its commitment recomputed with the
 * wallet's own coin public key. A match of the commitments file is settled when the commitment's first 16 bytes are the
 * record's.
 */
import type { Kernel } from '../vendor/universal-client/scan/web/kernel.js';
import type { Ledger } from '../platform.js';
/** A shielded coin as the ledger's package takes it. */
export interface Coin {
    /** 32 bytes, hex. */
    readonly nonce: string;
    /** The token type, 32 bytes, hex. */
    readonly type: string;
    readonly value: bigint;
}
/**
 * The coin elements 1 to 5 (5 × 32 bytes) decrypt to under `pads` (6 × 32 bytes), or undefined when a message is out of
 * its range.
 */
export declare function coinOf(elements: Uint8Array, pads: Uint8Array): Coin | undefined;
export interface SettledCoin {
    readonly coin: Coin;
    /** The coin's whole commitment, hex. */
    readonly commitment: string;
}
/**
 * Settles a match of the commitments file with the record read at its position. A reason when the record is not the
 * wallet's coin, or the cells are not the record's: the caller cannot tell the two apart.
 */
export declare function settleOutput(ledger: Ledger, kernel: Kernel, entry: Uint8Array, record: Uint8Array, keys: {
    readonly scanSecret: Uint8Array;
    readonly coinPublicKey: string;
}): SettledCoin | {
    readonly reason: string;
};
