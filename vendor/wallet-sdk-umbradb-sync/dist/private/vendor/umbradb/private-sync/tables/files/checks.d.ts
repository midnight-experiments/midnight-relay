/**
 * Checks shared by the public files and the date map. It imports nothing, so the date map's reader, which uses it, can
 * be imported by a Web wallet as it is.
 */
/** `value`, checked to be a whole number from `min` that JavaScript holds exactly. */
export declare function checkWhole(value: number, what: string, min?: number): number;
