/**
 * The manifest: one JSON document per sync module per height, holding only what a wallet cannot compute. Everything
 * else follows from it by the rules of `./derive.ts`, which the server and a wallet both run.
 *
 * - **Described once, as data.** `MANIFEST_NAMES` gives each name of each sync module, its fields and its file and table
 *   sizes. The parser, the writer and the derivation rules read it; nothing else lists the names or fields.
 * - **Minimal.** A field that does not apply to a name is absent, never null, and an absent name (a submodule that did
 *   not start) is not in the document.
 * - **Canonical for given values.** The writer gives one writing for one set of values, in whatever order they come: the
 *   keys in a fixed order (the top level, then the names in the module's order, then each name's fields in
 *   `NAME_FIELDS` order), compact JSON with no final newline, integers as JSON numbers (safe integers only), hashes,
 *   roots and etags as 64 lower-case hex digits, `blockTime` as `YYYY-MM-DDTHH:MM:SSZ`, and the Dust parameters as
 *   decimal strings, since they are 64-bit. Two servers at one height hold the same values, and so write the same
 *   bytes, only when they built their tables at the same record counts with the same chunk (the shapes follow each
 *   server's build history: `./capacity.ts`) and their windows start at the same height.
 * - **Strict.** The parser refuses an unknown `format` or key, a profile this code does not implement, a missing or
 *   mistyped field, a field the name must not have, and values that contradict each other (a shape the profile does not
 *   admit, a group table wider than 8 column blocks, columns that cannot hold the records, `changed` of the wrong
 *   length, a name without the name its count comes from). `cols` is the columns served; a larger `cols` than the
 *   records need is accepted, up to the width a table of the name may have. It also refuses what a wallet could not
 *   compute with exactly or at all: more tables than a call has requests (`profile.callRequests`: each table gets at
 *   least one), and a file longer than 2^53 − 1 bytes. A text with a key written twice in one object is refused too:
 *   JSON parsers differ on which value it holds. White space and key order are free.
 * - **The nullifier file.** `nullifiers` holds each nullifier's first 7 bytes, in chain order. A wallet compares them
 *   with its coins' nullifiers to learn a spend, so the nullifier table is not read at a sync: only when a wallet shows
 *   where a coin was spent, the records at every position its coin's nullifier matched (record i for entry i).
 * - **A table not served.** A name whose table the server stopped serving (no layout of the tables a call takes holds its
 *   records) keeps its file: its entry then has its file's fields only, the table's ({@link TABLE_FIELDS}) absent
 *   together. A name is otherwise whole or absent.
 */
import { type Profile } from './profile.js';
import { type NamedTable } from './capacity.js';
/** The manifest format this code reads and writes. It also fixes groups of 256 leaves and the record layouts. */
export declare const MANIFEST_FORMAT = 1;
/** Entries a chunk of the Dust spend file holds, fixed by the format. */
export declare const SPEND_CHUNK_ENTRIES = 4096;
/** The two sync modules. */
export type SyncModule = 'mod-shielded' | 'mod-dust';
/** Every field a name may have, in the canonical order. */
export declare const NAME_FIELDS: readonly ["fileBytes", "chunkEntries", "tableBytes", "entries", "leaves", "tables", "rows", "cols", "root", "openRoot", "changed", "etag"];
/** A field of a name. */
export type NameField = (typeof NAME_FIELDS)[number];
/** What the manifest holds for one name of one sync module, and what its file and table are. */
export interface NameDescription {
    readonly module: SyncModule;
    readonly name: string;
    /** Its fields, in the canonical order; each is required. */
    readonly fields: readonly NameField[];
    /** Bytes of one entry of `file/<name>`, when its entries have a fixed size. */
    readonly fileBytes?: number;
    /** Entries per chunk, for the Dust spend file (its entries vary in size). */
    readonly chunkEntries?: number;
    /** Bytes of one record of `query/<name>`, when the name has a table. */
    readonly tableBytes?: number;
    /** For a group table: the name and field that give its tree's size. */
    readonly tree?: {
        readonly name: string;
        readonly field: 'entries' | 'leaves';
    };
    /**
     * For a name with a table, when a wallet queries it: `sync`, at a sync, so it keeps the masks of every block served
     * current; `spend`, needed only to spend and read at a time of the wallet's own, not as part of a sync, while it
     * keeps the masks of every block served current at each sync as for `sync`; `history`, only to show where a coin was
     * spent, downloading then the masks of every block served at the height it reads, and none at a sync.
     */
    readonly readAt?: 'sync' | 'spend' | 'history';
    /** What `file/<name>` holds, for the client document. */
    readonly file: string;
    /** What a record's key is, when the name has a table. */
    readonly key?: string;
}
/**
 * The fields of a name's table: present together, or absent together when the table is not served and the name keeps
 * its file alone.
 */
export declare const TABLE_FIELDS: readonly NameField[];
/**
 * The names of both sync modules, in each module's canonical order. Which names carry `changed` (the tables whose
 * records change in place; per table and column block, the last height any cell of the block changed) is their
 * `fields`: adding it to a name is that entry.
 */
export declare const MANIFEST_NAMES: readonly NameDescription[];
/** The names of a sync module, in its canonical order. */
export declare function manifestNames(module: SyncModule): readonly NameDescription[];
/** The description of a name of a module; throws for a name the module does not have. */
export declare function describeName(module: SyncModule, name: string): NameDescription;
/** The table of a described name (its record size, layout and default chunk), or `undefined` for a file alone. */
export declare function tableOfName(description: NameDescription): NamedTable | undefined;
/**
 * Whether the manifest serves `name`'s table at its height: the name is present, has a table, and its entry holds the
 * table's fields (a name whose table is not served holds its file's alone).
 */
export declare function servesTable(manifest: Manifest, name: string): boolean;
/** The Dust parameters in force at the height, as decimal strings (each a 64-bit unsigned integer). */
export interface DustParameters {
    readonly nightDustRatio: string;
    readonly generationDecayRate: string;
    readonly dustGracePeriodSeconds: string;
}
/**
 * What the manifest holds for one name: the fields its description gives, each present, but the table's when the table
 * is not served ({@link TABLE_FIELDS}).
 */
export interface NameEntry {
    readonly fileBytes?: number;
    readonly chunkEntries?: number;
    readonly tableBytes?: number;
    readonly entries?: number;
    readonly leaves?: number;
    readonly tables?: number;
    readonly rows?: number;
    readonly cols?: number;
    readonly root?: string;
    readonly openRoot?: string;
    /**
     * Per table, per served column block (`cols / ring` of them), the last height at which any cell of the block changed:
     * a record appended to it or one changed in place. A block no record has written yet carries the height its unit was
     * first served. A wallet reads again the blocks whose height is above its copy's, and every block of a unit new to it
     * whatever its height (`changesSince`).
     */
    readonly changed?: readonly (readonly number[])[];
    /**
     * The file's `etag`, as the file route sends it: SHA-256 over the chain's genesis, the ledger era (`eraFirstHeight`,
     * 0 when absent), the module, the name and the SHA-256 of the file's bytes
     * (`docs/private-sync/common/public-files.md`).
     */
    readonly etag: string;
}
/** A sync module's manifest at one height. */
export interface Manifest {
    /** The module whose route served it; the JSON does not repeat it. */
    readonly module: SyncModule;
    readonly format: number;
    readonly genesis: string;
    readonly height: number;
    readonly blockHash: string;
    readonly blockTime: string;
    readonly oldestHeight: number;
    readonly globalTtl: number;
    /** Dust only: the first height of the ledger era served. */
    readonly eraFirstHeight?: number;
    /** Dust only. */
    readonly parameters?: DustParameters;
    readonly profile: Profile;
    /** The names present, by name. */
    readonly names: Readonly<Record<string, NameEntry>>;
}
/** A manifest the parser or the writer refuses, with every problem found as `path: problem`. */
export declare class ManifestError extends Error {
    readonly issues: readonly string[];
    constructor(issues: readonly string[]);
}
/**
 * Reads the manifest of `module` from its JSON text (or an already-parsed JSON value). Refuses, with a `ManifestError`,
 * anything but a manifest of this format, of one of `profiles`, with exactly its names' fields, and a text with a key
 * written twice in one object. White space and key order are free.
 */
export declare function parseManifest(module: SyncModule, input: string | unknown, profiles?: readonly Profile[]): Manifest;
/** The manifest's JSON value with its keys in the canonical order (keys the format does not know go last). */
export declare function manifestJson(manifest: Manifest): Record<string, unknown>;
/**
 * The manifest's canonical bytes as text: compact JSON, keys in the canonical order, no final newline. Throws a
 * `ManifestError` for a manifest the parser would refuse, so a server never writes one.
 */
export declare function writeManifest(manifest: Manifest, profiles?: readonly Profile[]): string;
