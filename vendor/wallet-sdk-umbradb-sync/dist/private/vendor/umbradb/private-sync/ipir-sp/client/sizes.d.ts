/**
 * The IPIR+SP profile `ipir-sp-1` (the manifest's `profile.name`) as the wallet sees it: its constants, the shapes it
 * allows, and every byte length as a function of a table's shape. The same numbers as the Rust client crate's `profile`
 * module (`native/ipir-sp/client/`).
 *
 * | Bytes                     | Formula                       | 2,048 × 2,048 |
 * | ------------------------- | ----------------------------- | ------------- |
 * | one request               | 36 + 27,648 + ⌈49 × rows / 8⌉ | 40,228        |
 * | one answer                | 36 + 32 + ⌈22 × cols / 8⌉     | 5,700         |
 * | a table's published masks | 36 + ⌈58 × cols / 8⌉          | 14,884        |
 * | one decoded row           | 2 × cols                      | 4,096         |
 *
 * A request does not depend on the column count: the setup is the one without the column count.
 */
/** The profile's name in the manifest. */
export declare const PROFILE_NAME = "ipir-sp-1";
/** Ring dimension: a column block is this many columns, and rows and columns are multiples of it. */
export declare const RING = 2048;
/** The most rows of a table. */
export declare const MAX_ROWS = 32768;
/** The most cells of a table. */
export declare const MAX_CELLS: number;
/** The most columns of a table: `MAX_CELLS / RING`, at 2,048 rows. */
export declare const MAX_COLS: number;
/** Every request, answer and mask file starts with a 4-byte magic and the 32-byte setup identifier. */
export declare const HEADER_BYTES = 36;
/** Bytes of the evaluation key in each request: 2 × 2,048 coefficients of 54 bits. */
export declare const KEY_BYTES = 27648;
/** Bits of each query coefficient, one a row. */
export declare const QUERY_BITS = 49;
/** Bits of each answer coefficient, one a column. */
export declare const RESPONSE_BITS = 22;
/** Bits of each published mask coefficient, two a column. */
export declare const MASK_BITS = 29;
/** Bytes of randomness a request draws. */
export declare const RANDOMNESS_BYTES = 32;
/** The row counts the profile allows: 2,048, 4,096, …, 32,768. */
export declare const ROW_COUNTS: readonly number[];
/** Why a row count is refused, or `undefined` when the profile allows it. */
export declare function rowsProblem(rows: number): string | undefined;
/** Why a column count is refused, or `undefined` when the profile allows it. */
export declare function colsProblem(cols: number): string | undefined;
/** Why a shape is refused, or `undefined` when the profile allows it. */
export declare function shapeProblem(rows: number, cols: number): string | undefined;
/** Bytes of one request to a table of `rows` rows. */
export declare function requestBytes(rows: number): number;
/** Bytes of one answer from a table of `cols` columns: header, the request's SHA-256, one coefficient a column. */
export declare function responseBytes(cols: number): number;
/** Bytes of the published masks of a table of `cols` columns. */
export declare function masksBytes(cols: number): number;
