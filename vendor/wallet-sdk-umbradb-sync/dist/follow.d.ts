import type { GenerationsTopic, GenerationTopics } from './topics.js';
/** `[blocks, spread]`: a read waits a whole number of blocks drawn evenly from blocks − spread to blocks + spread. */
export type PrivacyBlocks = readonly [blocks: number, spread: number];
/**
 * `PRIVACY_BLOCKS="2 1"` as `[2, 1]`; unset or empty is `[0, 0]`. Throws for anything else that is not two whole
 * numbers.
 */
export declare function privacyBlocksOf(text: string | undefined): PrivacyBlocks;
/** The blocks one read waits: never below 0. */
export declare const drawWait: ([blocks, spread]: PrivacyBlocks) => number;
export interface LastPass {
    /** The height of the last pass; undefined when it failed. */
    readonly height: number | undefined;
    /** False while something of it waits for a later pass. */
    readonly complete: boolean;
    /** When it started, `Date.now()`. */
    readonly at: number;
}
export interface FollowOptions {
    readonly privacyBlocks: PrivacyBlocks;
    /** Seconds before a failed pass is tried again, and the least time before the pass after an incomplete one. */
    readonly retrySeconds: number;
    /** Seconds after which a pass is made with or without a match, so the roots held stay usable for a spend. */
    readonly refreshSeconds: number;
}
export interface FollowStats {
    /** Messages compared on the device. */
    peeked: number;
    /** Messages or probes that held something of the wallet's. */
    matches: number;
    /** Reads of the files over HTTP after a gap. */
    probes: number;
    /** Why each pass after the first was made. */
    reasons: Record<string, number>;
    /** The blocks the last match waited. */
    lastWait: number | undefined;
}
export declare class FollowClosed extends Error {
    constructor();
}
export declare class PartFollow {
    #private;
    readonly stats: FollowStats;
    constructor(topics: GenerationTopics, topic: GenerationsTopic, peek: (entries: Readonly<Record<string, Uint8Array>>) => Promise<boolean>, probe: () => Promise<{
        height: number;
        matched: boolean;
    }>, options: FollowOptions, log?: (line: string) => void);
    /** The height up to which nothing of the wallet waits, and whether messages still come. */
    get state(): {
        readonly clean: number | undefined;
        readonly live: boolean;
    };
    /** Makes the next pass due at once, whatever the last one was: a spend needs a newer date (`dust/dating.ts`). */
    force(): void;
    close(): void;
    /** Resolves when the pass after `last` is due, with why. Rejects with {@link FollowClosed} once closed. */
    due(last: LastPass): Promise<string>;
}
