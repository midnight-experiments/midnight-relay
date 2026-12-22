/** Byte helpers shared by the wallet's code. Web APIs only. */
export declare function toHex(bytes: Uint8Array): string;
export declare function fromHex(hex: string, length?: number): Uint8Array;
export declare function equalBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function concatBytes(parts: readonly Uint8Array[]): Uint8Array;
/** Little-endian bytes as an unsigned integer. */
export declare function leToBigInt(bytes: Uint8Array): bigint;
/** An unsigned integer as `length` little-endian bytes. */
export declare function bigIntToLe(value: bigint, length?: number): Uint8Array;
export declare function sha256(bytes: Uint8Array): Promise<Uint8Array>;
export declare function sha256Hex(bytes: Uint8Array): Promise<string>;
export declare const isZeroHex: (hex: string) => boolean;
