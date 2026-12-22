/**
 * The ledger's Merkle tree hash, from a vendored ledger package, for the private sync Merkle library
 * (`../private-sync/merkle/`), which takes its hash as a {@link TreeHash} and imports nothing from here.
 *
 * Every package (`v8`, `v9`) exports what it needs, with no change to the ledger build:
 *
 * - `node`: `transientHash` over two field atoms, the ledger's `transient_hash(&[left, right])`. A field atom is the
 *   element's little-endian bytes without their trailing zero bytes (the package refuses an untrimmed one), and so is
 *   the hash it returns; both are 32 bytes here;
 * - `leaf`: `degradeToTransient` of the stored 32-byte value, its bytes 0 to 30 as a field element.
 *
 * What a position of each tree stores (its leaf is `leaf` of it):
 *
 * - The Zswap commitment tree: the coin commitment (a `zswap-output` event's `commitment`);
 * - The Dust commitment tree: the Dust commitment, a field element, as 32 little-endian bytes (a `dust-spend-processed`
 *   event's `commitment`, or the package's `dustCommitment` of a `dust-initial-utxo` event's output). The ledger stores
 *   `upgrade_from_transient` of it, its bytes 0 to 30, so the leaf drops its byte 31 too;
 * - The Dust generation tree: the generation record's hash, {@link generationValue}, rewritten in place when the record's
 *   Night is spent (a `dust-generation-dtime-update` event's `leafHash`).
 */
import type { TreeHash } from '../private-sync/merkle/index.js';
/** One field atom of an alignment, as the packages declare it. */
interface FieldAtom {
    readonly tag: 'atom';
    readonly value: {
        readonly tag: 'field';
    };
}
/** What the hash takes from a vendored ledger package (every one exports both). */
export interface LedgerHashFunctions {
    transientHash(align: FieldAtom[], value: Uint8Array[]): Uint8Array[];
    degradeToTransient(value: Uint8Array[]): Uint8Array[];
}
/** A Dust generation record, as the packages' `DustGenerationInfo` gives it. */
export interface GenerationRecord {
    /** The Night's value, in stars. */
    readonly value: bigint;
    /** The owner's Dust public key, a field element. */
    readonly owner: bigint;
    /** The Night output's initial nonce: 32 bytes (the packages give it as hex). */
    readonly nonce: Uint8Array;
    /** The time the Night was spent, in seconds; undefined while it is unspent (the ledger's `Timestamp::MAX`). */
    readonly dtime: bigint | undefined;
}
/** The tree hash of a vendored ledger package. */
export declare function ledgerTreeHash(ledger: LedgerHashFunctions): TreeHash;
/**
 * The value a generation record's position stores: the ledger's `merkle_hash`, `upgrade_from_transient` of
 * `transient_hash` over the record's field representation (value, owner, the nonce's byte 31 then its bytes 0 to 30,
 * dtime in seconds), so 32 bytes whose byte 31 is zero.
 */
export declare function generationValue(ledger: LedgerHashFunctions, record: GenerationRecord): Uint8Array;
export {};
