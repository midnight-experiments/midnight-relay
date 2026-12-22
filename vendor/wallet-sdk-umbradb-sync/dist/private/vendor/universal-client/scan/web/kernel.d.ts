/**
 * The scan kernel (`../kernel/pss-kernel.wasm`, built by `../kernel/build.sh` from `../kernel/src/lib.rs`): the
 * ledger's own Rust for the test of a commitments-file entry, the six pads of a ciphertext's point, Poseidon of two
 * elements, a coin's commitment and the encryption public key. Web APIs only, so one file serves Node, a page and a Web
 * Worker. The bytes are checked against the kernel's recorded digest before the module is compiled.
 *
 * The module lists wasm-bindgen placeholder imports (from a dependency of the ledger's crates) that its exports never
 * call; each is bound to a function that throws.
 */
/** Bytes of one entry of `file/commitments`: the compressed point (32) and the first 4 bytes of element 0. */
export declare const ENTRY_BYTES = 36;
/** The SHA-256 of the kernel (`../kernel/pss-kernel.wasm.sha256`). */
export declare const KERNEL_SHA256 = "b34f9b0003e1b1f96b8c46cdc6acaf5e98ff9a07ba1106bad2babdf79fbcfe36";
/** A decrypted coin. */
export interface KernelCoin {
    readonly value: bigint;
    readonly tokenType: Uint8Array;
    readonly nonce: Uint8Array;
}
/** Checks the kernel's bytes against {@link KERNEL_SHA256} and compiles them. The module can be sent to workers. */
export declare function compileKernel(bytes: Uint8Array | ArrayBuffer): Promise<WebAssembly.Module>;
/** One instance of the kernel. Each thread makes its own. */
export declare class Kernel {
    #private;
    constructor(module: WebAssembly.Module);
    /**
     * Tests 36-byte entries with the encryption secret's scalar (32 bytes little-endian); returns the indexes, relative
     * to `entries`, whose 4 bytes are the secret's pad 0 for the entry's point. An entry of zeros never matches.
     */
    scan(entries: Uint8Array, secret: Uint8Array): number[];
    /** The six pads Poseidon(k, i), i = 0 to 5, of a point (6 × 32 bytes), or null for a point the ledger refuses. */
    pads(point: Uint8Array, secret: Uint8Array): Uint8Array | null;
    /** Poseidon of two field elements (32 bytes little-endian each), the ledger's `transient_hash(&[a, b])`. */
    hash2(a: Uint8Array, b: Uint8Array): Uint8Array;
    /** `coinCommitment(coin, coinPublicKey)`, 32 bytes. */
    commitment(coin: KernelCoin, coinPublicKey: Uint8Array): Uint8Array;
    /** The encryption public key `G × secret`, 32 bytes compressed. */
    publicKey(secret: Uint8Array): Uint8Array;
}
