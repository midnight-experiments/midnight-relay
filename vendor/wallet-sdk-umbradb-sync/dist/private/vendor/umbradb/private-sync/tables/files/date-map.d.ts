/**
 * The date map: `file/date-map` of a sync module, so a wallet that knows its date downloads each file from that date on
 * instead of from the start.
 *
 * | Bytes                     | Hold                                                                                                                                                                                       |
 * | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
 * | 0 to 7                    | T0, u64 little-endian, seconds since 1970-01-01 UTC, rounded down: the time of the block holding the files' first entry (genesis for `mod-shielded`, the era's first block for `mod-dust`) |
 * | Then, per day j = 0, 1, … | A pair of unsigned LEB128 integers, one per counter of the module: for day 0 the counters themselves, for each later day their growth since the day before                                 |
 *
 * - **Pointer j** is the counters before the first block whose time is on or after T0 + 86,400 j: the first entry of that
 *   block in each file, the sum of pairs 0 to j. The day is the pair's index, so no pointer carries its date.
 * - **The counters** are the module's two files: `mod-shielded` the commitments (the output's tree position) and the
 *   nullifiers (the nullifiers before it), `mod-dust` the spends and the first coins. This code is the same for both.
 * - **The writer** is given each block in chain order, its time and the counters before it, and appends one pair when a
 *   block is the first on or after the next day's start; when a block comes after days with none, it appends a pair for
 *   each of those days too (zero growth), so the pair's index stays the day. The file is append-only.
 * - **A module's sequence at each block:** `step = writer.block(time, before)`, append `step.bytes` to the file at the
 *   block's height, then `step.commit()`. The writer moves on only at the commit, so a block whose append failed is
 *   given again to the same writer and gives the same bytes. At a start, or after a failed append once the file is
 *   opened again, a module may instead resume a writer from the file's bytes ({@link DateMapWriter.resume}) and give
 *   again every block after the file's height.
 * - **A wallet** with date D reads the whole file and takes pointer j = ⌊(D − T0) / 86,400⌋, kept within 0 and the days −
 *   1 (`entries` in the manifest).
 *
 * A block's time is whole seconds since 1970-01-01 UTC, rounded down: a block time with a fraction of a second is given
 * without it. It follows from the chain alone, so every server writes the same bytes. The reader imports nothing of
 * Node.js and no package; this file imports only `checks.ts` and `leb128.ts` of its folder, which import nothing, so a
 * Web wallet copies the three files as they are.
 */
/** Seconds in a day of the date map. */
export declare const DAY_SECONDS = 86400;
/** The bytes of T0, at the start of the file. */
export declare const DATE_MAP_T0_BYTES = 8;
/** A pointer, or a block's counters: one count per file of the module. */
export type DateMapCounters = readonly [number, number];
/** A date map, decoded. */
export interface DateMap {
    /** Seconds since 1970-01-01 UTC. */
    readonly t0: number;
    /** Pointer j of each day j: the counters before the first block of the day. */
    readonly pointers: readonly DateMapCounters[];
}
/** A block's bytes for the date map, and the step that moves the writer past the block. */
export interface DateMapStep {
    /** The bytes to append for the block: none for most blocks. */
    readonly bytes: Uint8Array;
    /**
     * Moves the writer past the block: called once its bytes are appended. Refused for a step made before the writer last
     * moved (committed already, or another step committed since).
     */
    commit(): void;
}
/**
 * Writes a date map block by block: each block gives the bytes to append to the file, and moves the writer on only when
 * its step is committed, after the append.
 */
export declare class DateMapWriter {
    #private;
    /**
     * A writer that continues the date map `bytes` (none for a new one): the file's bytes as a start found them. A module
     * then gives again every block after the file's height, each step committed after its append.
     */
    static resume(bytes: Uint8Array): DateMapWriter;
    /** T0; undefined before the first block. */
    get t0(): number | undefined;
    /** The days written: the manifest's `entries`. */
    get days(): number;
    /**
     * The step of the next block in chain order: its time (whole seconds since 1970-01-01 UTC, rounded down) and the
     * counters before it. The first block writes T0 and day 0; a later one a pair for each day whose start it is the
     * first block on or after; most blocks write nothing. The writer is not changed until the step is committed, so a
     * block given again before that gives the same bytes.
     */
    block(time: number, before: DateMapCounters): DateMapStep;
}
/** The date map `bytes`, decoded. Refuses a file shorter than T0 and one pair, a pair cut short, and a sum past 2^53. */
export declare function decodeDateMap(bytes: Uint8Array): DateMap;
/** The day of `date` (seconds since 1970-01-01 UTC) in `map`: ⌊(date − T0) / 86,400⌋, kept within 0 and the last day. */
export declare function dateMapDay(map: DateMap, date: number): number;
/**
 * The pointer for `date`, stepped back `stepBackDays` days: where a wallet of that date starts each file. The day is
 * {@link dateMapDay}'s, less the step back, never below 0. The step back is a whole number from 0 (none by default),
 * which a wallet draws afresh at each first sync, so the first byte it reads of a file does not give the server its
 * date; this function draws nothing.
 */
export declare function dateMapPointer(map: DateMap, date: number, stepBackDays?: number): DateMapCounters;
