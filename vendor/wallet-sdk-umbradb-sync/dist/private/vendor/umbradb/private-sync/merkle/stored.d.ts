/**
 * A tree root as `core-ledger-state` stores it (`core_ledger_state.states`: `zswap_root`, `dust_commitment_root`,
 * `dust_generation_root`): the ledger's untagged serialization of the field element, a SCALE compact integer
 * (`ScaleBigInt`) of its little-endian bytes. The zero root is the one byte `00`; any other is a length byte (0x73 for
 * 32 bytes) and the bytes up to the last non-zero one.
 */
/** The root `stored` holds, as 32 little-endian bytes. Refuses an encoding that is not canonical or not one element. */
export declare function rootFromStored(stored: Uint8Array): Uint8Array;
