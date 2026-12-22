/**
 * The public files as the wallet keeps them (`docs/private-sync/common/public-files.md`): each file's tail read from
 * the bytes held, the copy checked against the answer's `ETag` when it is held from byte 0, and what the wallet does
 * with a read it cannot keep. The files of a module are read at the same time (FR-017): with no manifest to pin them,
 * each is read on its own.
 */
import { type FileEtagContext } from '../lib/etag.js';
import type { Manifest } from '../lib/umbradb.js';
import { FileShrank } from '../net/http.js';
import { type SyncContext } from './common.js';
/** A copy held from byte 0 whose `etag`, computed again with the bytes a read brought, is not the answer's `ETag`. */
export declare class EtagMismatch extends Error {
    readonly name = "EtagMismatch";
    readonly file: string;
    readonly computed: string;
    readonly given: string | undefined;
    /** The server's height the answer carried (`X-Umbra-Height`). */
    readonly height: number | undefined;
    constructor(file: string, computed: string, given: string | undefined, height?: number);
}
/** Whether a read failed because the copy is not the server's file: the manifest settles what happened. */
export declare const notTheFile: (error: unknown) => error is EtagMismatch | FileShrank;
/** A file the wallet holds: its bytes from byte `offset` of the file, entries of `align` bytes. */
export interface HeldFile {
    readonly name: string;
    readonly bytes: Uint8Array;
    /** The byte of the file the copy begins at: 0, or a start date's pointer. */
    readonly offset: number;
    readonly align: number;
}
export interface FileRead {
    /** The copy with the bytes read appended. */
    readonly bytes: Uint8Array;
    /** The bytes the read brought. */
    readonly added: number;
    /** Whether the copy was checked against the `ETag` of the answer that reached the file's end. */
    readonly checked: boolean;
    /** The server's height its answers gave (`X-Umbra-Height`). */
    readonly height?: number | undefined;
    /** The `ETag` of the answer that reached the file's end, for a check made once the genesis is known. */
    readonly etag?: string | undefined;
}
/**
 * Whether a file's `etag` can be computed: the wallet knows its chain and era (a first update learns them from its
 * manifest).
 */
export declare const knowsContext: (context: FileEtagContext) => boolean;
/**
 * Reads a file's missing bytes as of the target height T (`GET /<module>/<T>/file/<name>`, `Range: bytes=<held>-`), and
 * for a copy held from byte 0 computes its `etag` again over the copy with the new bytes, against T's `ETag`: a
 * difference throws {@link EtagMismatch}, a file shorter than the copy {@link FileShrank}, and nothing is returned to
 * append. A copy held from a date's pointer cannot be checked; a first update's are checked against its manifest.
 */
export declare function readFile(ctx: SyncContext, held: HeldFile, context: FileEtagContext, height: number, onWait?: (text: string) => void): Promise<FileRead>;
/**
 * Checks the files held from byte 0 against the `etag`s of a manifest they are aligned with (each holds exactly its
 * count): `files` maps a name to its bytes. Returns the names checked; throws {@link EtagMismatch} for the first that
 * differs.
 */
export declare function checkAgainst(manifest: Manifest, context: (name: string) => FileEtagContext, files: Readonly<Record<string, Uint8Array | undefined>>): Promise<string[]>;
/**
 * One file of a module's reads: `read` keeps what it read in the wallet only once it passed; `again` reads the file
 * from where the copy begins.
 */
export interface FileTask {
    readonly name: string;
    read(): Promise<FileRead | number>;
    again(): Promise<FileRead | number>;
}
/** What `readFiles` did: per file the bytes (or entries) added, and the files checked against their `ETag`. */
export interface FilesRead {
    readonly added: Map<string, number>;
    readonly checked: string[];
    /** Files read again from where the copy begins, after a read that was not the file held. */
    readonly again: string[];
    /** The highest server height the answers gave (`X-Umbra-Height`): the block clock of a read off the topic. */
    height: number | undefined;
}
/**
 * Reads a module's files at the same time and keeps each read that passed. A file whose read was not the file held
 * ({@link notTheFile}) is settled after the others: the wallet reads the manifest of the target height (or of the height
 * that answer carried), and `checkManifest` throws a `Restart` for another chain or ledger era; otherwise the file is
 * read again from where the copy begins and checked again, and a second failure is an error. Any other failure is
 * thrown once every read has ended.
 */
export declare function readFiles(ctx: SyncContext, tasks: readonly FileTask[], checkManifest: (manifest: Manifest) => void, target?: number): Promise<FilesRead>;
