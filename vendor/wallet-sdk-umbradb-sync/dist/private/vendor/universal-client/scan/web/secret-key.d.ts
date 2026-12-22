/**
 * The kernel's secret: the encryption secret key's scalar, 32 bytes little-endian (`SecretKey::repr` in
 * `midnight-transient-crypto`), from the ledger TypeScript package's explicit serialization (spec FR-091).
 *
 * `EncryptionSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize()` writes the key's `Serializable` form:
 * `SecretKey(EmbeddedFr)` derives `Serializable` field by field, and an `EmbeddedFr` serializes as a `ScaleBigInt` of
 * its little-endian representation (`transient-crypto/src/curve.rs`, `field_serialize!`; `serialize/src/util.rs`):
 *
 * - Low 2 bits of the first byte `00`: one byte, value = byte >> 2;
 * - `01`: two bytes, 14-bit value; `10`: four bytes, 30-bit value (6 bits from the first byte, 8 from each next);
 * - `11`: `(first >> 2) + 4` value bytes follow, little-endian, the last non-zero (a uniform 252-bit scalar is almost
 *   always `0x73` followed by its 32 bytes).
 *
 * The tagged form (`…_taggedSerialize()`) is the same bytes after the prefix `midnight:encryption-secret-key[v1]:`. The
 * result must be below the Jubjub scalar field's order; the kernel's `public_key` export lets the caller check it
 * against the package's `encryptionPublicKey`.
 */
/** Order of the Jubjub scalar field (the embedded curve's prime-order subgroup). */
export declare const JUBJUB_SCALAR_ORDER = 6554484396890773809930967563523245729705921265872317281365359162392183254199n;
/** Decodes one `ScaleBigInt`; returns its little-endian value bytes and the bytes consumed. Throws if non-canonical. */
export declare function decodeScaleBigInt(bytes: Uint8Array): {
    value: Uint8Array;
    consumed: number;
};
/**
 * The 32-byte little-endian scalar of a serialized `EncryptionSecretKey` (untagged or tagged). Throws on anything else:
 * trailing bytes, non-canonical encodings, a value of 32 bytes or more that is not below the field's order.
 */
export declare function encryptionSecretKeyScalar(serialized: Uint8Array): Uint8Array;
