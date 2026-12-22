/**
 * What a sync cost: for each phase, the requests it sent, the bytes up and down (bodies only), and its time, split into
 * the time spent waiting for the server and the wallet's own work.
 *
 * The shielded and the Dust syncs run at the same time: each counts to a lane of the sync's meter ({@link Meter.lane}),
 * which has a phase of its own and writes to the same list of phases and requests.
 */
export interface RequestLog {
    readonly phase: string;
    readonly method: string;
    /** The route after the base URL, without its query string's values that could identify nothing anyway. */
    readonly path: string;
    readonly status: number;
    readonly bytesUp: number;
    readonly bytesDown: number;
    readonly ms: number;
    /** When it was sent, in milliseconds after the meter's start. */
    readonly at?: number;
}
export interface PhaseCost {
    readonly phase: string;
    /** When it began, in milliseconds after the meter's start: phases of two lanes overlap. */
    at: number;
    /** HTTP requests of any kind. */
    requests: number;
    /** PIR calls among them (`POST …/query/<name>`). */
    calls: number;
    bytesUp: number;
    bytesDown: number;
    /** Wall time of the phase. */
    ms: number;
    /** Time of it spent in requests (summed: requests sent at the same time each count). */
    networkMs: number;
    /** A short note: how many entries, candidates, coins. */
    note?: string;
}
interface Shared {
    readonly phases: PhaseCost[];
    readonly requests: RequestLog[];
    readonly origin: number;
}
export declare class Meter {
    #private;
    readonly phases: PhaseCost[];
    readonly requests: RequestLog[];
    constructor(now?: () => number, shared?: Shared);
    /** A meter writing to this one's phases and requests with a current phase of its own: for work beside other work. */
    lane(): Meter;
    /** Runs `body` as phase `name`; requests made meanwhile on this lane are counted to it. Phases of a lane do not nest. */
    phase<T>(name: string, body: (note: (text: string) => void) => Promise<T>): Promise<T>;
    record(log: Omit<RequestLog, 'phase' | 'at'>): void;
    /** The sums of every phase; `ms` is the wall time from the first phase's start to the last one's end. */
    totals(): Omit<PhaseCost, 'phase' | 'note' | 'at'>;
}
export {};
