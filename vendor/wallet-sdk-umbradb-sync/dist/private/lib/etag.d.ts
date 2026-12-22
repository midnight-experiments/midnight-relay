/**
 * The `etag` of a public file of the private sync modules (`docs/private-sync/common/public-files.md`, "The `etag`"):
 * the SHA-256 of the file's identity and of the SHA-256 of its bytes, in lower-case hex. The manifest names it, and the
 * file route sends it as the `ETag` header. The server's own (`src/private-sync/tables/files/etag.ts`, not copied: it
 * uses Node.js's `crypto`) gives the same value; Web APIs only here.
 *
 *     etag = SHA-256( "umbradb-file-etag-1"      19 ASCII bytes
 *       ‖ 0x00
 *       ‖ genesis                    32 bytes
 *       ‖ era                        8 bytes, unsigned, little-endian
 *       ‖ length(module) ‖ module    unsigned LEB128, then ASCII
 *       ‖ length(name)   ‖ name      unsigned LEB128, then ASCII
 *       ‖ SHA-256(file bytes) )      32 bytes
 *
 * A length is unsigned LEB128, which under 128 is one byte holding the length. A name is at most 64 characters
 * (`NAME`), so each length is written here as that one byte.
 */
export declare const FILE_ETAG_DOMAIN = "umbradb-file-etag-1";
/** Who a file is: what its `etag` hashes beside the hash of its bytes. */
export interface FileEtagContext {
    /** The chain's genesis hash, 64 lower-case hex digits: the manifest's `genesis`. */
    readonly genesis: string;
    /** The manifest's `eraFirstHeight`; 0 for a module whose manifest has none (`mod-shielded`). */
    readonly era: number;
    /** `mod-shielded`, `mod-dust`. */
    readonly module: string;
    /** The name the file route serves the file at: `commitments`, `spends-chunks`, … */
    readonly name: string;
}
/** The bytes the outer hash takes, for a file of `context` whose bytes hash to `contentHash` (32 bytes). */
export declare function fileEtagInput(context: FileEtagContext, contentHash: Uint8Array): Uint8Array;
/** The `etag` of a file of `context` whose bytes hash to `contentHash`, lower-case hex. */
export declare function fileEtag(context: FileEtagContext, contentHash: Uint8Array): Promise<string>;
/** The `etag` of a file of `context` whose bytes are `bytes`: their SHA-256 once, then the outer hash. */
export declare function etagOfBytes(context: FileEtagContext, bytes: Uint8Array): Promise<string>;
