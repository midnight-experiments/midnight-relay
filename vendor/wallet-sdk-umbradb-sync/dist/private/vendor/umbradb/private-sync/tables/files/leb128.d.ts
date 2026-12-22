/**
 * Unsigned LEB128: seven bits a byte, low bits first, the high bit set on every byte but the last. Values up to 2^64 −
 * 1, read only in their shortest form, so every value has one encoding and two servers write the same bytes.
 */
/** The largest value: 2^64 − 1. */
export declare const LEB128_MAX: bigint;
/** `value` as unsigned LEB128. */
export declare function encodeLeb128(value: number | bigint): Uint8Array;
/**
 * The value at `at` in `bytes` and where the next one starts. Refuses an encoding that ends with the bytes, one longer
 * than its value's shortest (a last byte of 0 after others), and a value past 2^64 − 1.
 */
export declare function decodeLeb128(bytes: Uint8Array, at: number): {
    value: bigint;
    next: number;
};
