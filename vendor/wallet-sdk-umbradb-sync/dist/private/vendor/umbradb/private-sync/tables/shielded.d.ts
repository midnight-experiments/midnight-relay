/**
 * The formats of `mod-shielded`'s files and records that a wallet and the server both read: pure functions of bytes.
 *
 * **An entry of `file/commitments`** is 36 bytes per shielded output, in tree order, so entry i is bytes [36 i, 36 i +
 * 36) and i is the output's tree position. It is the first 36 bytes of the output's 224-byte ciphertext: the sender's
 * point (32 bytes, compressed) and the first 4 bytes of element 0, which encrypts zero, so it equals the first pad
 * `Poseidon(k, 0)`. A wallet computes the pad from the point with its encryption secret and compares 4 bytes: a match
 * is a candidate, its own output or another's sharing the 4 bytes, settled by the output's record. An output with no
 * ciphertext (a contract owns it, or its sender left the ciphertext out) has an entry of 36 zero bytes, which matches
 * no key. `docs/private-sync/shielded/commitments-file.md` is the client document.
 *
 * **A read record** is 98 bytes per shielded output, record p for tree position p, read by PIR from the table of
 * `commitments`: the commitment's first 16 bytes, then elements 1 to 5 of the ciphertext shortened to 82 bytes (element
 * 1's low byte, element 2 whole, element 3's low byte, element 4 whole, element 5's low 16 bytes). Element i is
 * `Poseidon(k, i) + m_i` in the BLS12-381 scalar field, and a wallet computes every pad, so a message of b bytes needs
 * only its element's low b bytes; a message of 31 bytes plus its pad passes the prime about once in 200, so elements 2
 * and 4 are kept whole. An output with no ciphertext has the commitment's 16 bytes and 82 zero bytes. A wallet rebuilds
 * the five elements from its pads (`rebuildElements`), decrypts the coin, recomputes its commitment with its own key
 * and compares the 16 bytes. `docs/private-sync/shielded/read-record.md` is the client document.
 */
/** Bytes of a shielded output's ciphertext: the point, then six elements of 32 bytes. */
export declare const OUTPUT_CIPHERTEXT_BYTES = 224;
/** Bytes of the point at the start of a ciphertext and of an entry. */
export declare const COMMITMENT_POINT_BYTES = 32;
/** Bytes of element 0 an entry keeps after the point: the 4 bytes a wallet compares with its pad. */
export declare const COMMITMENT_TAG_BYTES = 4;
/** Bytes of one entry of `file/commitments`. */
export declare const COMMITMENT_ENTRY_BYTES: number;
/** The parts of an entry a wallet's scan takes. */
export interface CommitmentEntryParts {
    /** The ciphertext's point, its 32-byte compressed encoding. */
    readonly point: Uint8Array;
    /** The first 4 bytes of element 0 (little-endian, as the element is). */
    readonly tag: Uint8Array;
}
/**
 * The entry of an output in `file/commitments`: its ciphertext's first 36 bytes, or 36 zero bytes for an output with no
 * ciphertext (`null`). Throws for a ciphertext of another length than 224 bytes.
 */
export declare function commitmentEntry(ciphertext: Uint8Array | null): Uint8Array;
/**
 * The point and 4 bytes of an entry, as copies; `undefined` for an entry of 36 zero bytes (an output with no
 * ciphertext, which a scan skips). Throws for an entry of another length than 36 bytes.
 */
export declare function commitmentEntryParts(entry: Uint8Array): CommitmentEntryParts | undefined;
/** Bytes of a shielded output's commitment. */
export declare const OUTPUT_COMMITMENT_BYTES = 32;
/** Bytes of a ciphertext's element: a field element, little-endian. */
export declare const CIPHERTEXT_ELEMENT_BYTES = 32;
/** The BLS12-381 scalar field's prime, in which the ciphertext's elements and the pads live. */
export declare const SCALAR_FIELD_PRIME = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
/** Bytes of the commitment a read record keeps: its first 16. */
export declare const READ_RECORD_COMMITMENT_BYTES = 16;
/** Elements 1 to 5 as a read record keeps them, in order: the element and its low bytes kept. */
export declare const READ_RECORD_ELEMENTS: readonly (readonly [element: number, kept: number])[];
/** Bytes of the shortened elements 1 to 5. */
export declare const READ_RECORD_ELEMENT_BYTES: number;
/** Bytes of one read record. */
export declare const READ_RECORD_BYTES: number;
/** The parts of a read record a wallet takes. */
export interface ReadRecordParts {
    /** The output's commitment's first 16 bytes. */
    readonly commitment: Uint8Array;
    /** Elements 1 to 5 shortened, 82 bytes; absent for an output with no ciphertext (82 zero bytes). */
    readonly elements?: Uint8Array;
}
/**
 * The read record of an output: its commitment's first 16 bytes, then elements 1 to 5 of its ciphertext shortened, or
 * 82 zero bytes for an output with no ciphertext (`null`). Throws for a commitment of another length than 32 bytes or a
 * ciphertext of another length than 224.
 */
export declare function readRecord(commitment: Uint8Array, ciphertext: Uint8Array | null): Uint8Array;
/**
 * The commitment's 16 bytes and the shortened elements of a read record, as copies; no elements when they are 82 zero
 * bytes (an output with no ciphertext). Throws for a record of another length than 98 bytes.
 */
export declare function readRecordParts(record: Uint8Array): ReadRecordParts;
/**
 * Elements 1 to 5 whole, 5 × 32 bytes little-endian, from a read record's shortened elements and the ciphertext's six
 * pads (`pads`: 6 × 32 bytes, pad i = `Poseidon(k, i)` little-endian, as the wallet computes them from the point of its
 * commitments file entry). An element kept whole is copied; one kept to its low b bytes is `pad + m` in the field,
 * where `m = (low − pad) mod 2^(8b)`. Pads that are not the ciphertext's give other elements, not an error: the
 * decryption then fails, or the commitment check does. Throws for inputs of other lengths.
 */
export declare function rebuildElements(shortened: Uint8Array, pads: Uint8Array): Uint8Array;
