/**
 * UmbraDB's `generations` topics over one WebSocket: `shielded.generations` and `dust.generations`, one message
 * a height, carrying the bytes that height added to the public files a wallet keeps current.
 *
 * The socket sends one frame per height the indexer commits, in order. A listener gets each message of its topic, and
 * `gap` when heights may have been missed: a frame that is not the next height, or a new connection. Nothing is
 * replayed after a gap: the listener reads the files over HTTP. Every subscriber gets the same bytes, so the socket
 * tells the server nothing of the wallet but that a client follows.
 */
export type GenerationsTopic = 'shielded.generations' | 'dust.generations';
export type TopicEvent = {
    readonly kind: 'generation';
    /** The height whose generation was published. */
    readonly height: number;
    /** Per name of a public file, the bytes the height added. */
    readonly entries: Readonly<Record<string, Uint8Array>>;
} | {
    readonly kind: 'gap';
};
export type TopicListener = (event: TopicEvent) => void;
export interface TopicStats {
    /** Frames received, one a height. */
    frames: number;
    /** Messages given to a listener. */
    messages: number;
    /** Bytes of the frames received. */
    bytesDown: number;
    /** Connections opened after the first. */
    reconnects: number;
    /** Gaps given to the listeners. */
    gaps: number;
}
export declare class GenerationTopics {
    #private;
    readonly stats: TopicStats;
    /**
     * `umbradbUrl` is the API base (`http://…`); the socket is the same host with `ws` in place of `http`. `topics`: the
     * ones subscribed, both by default.
     */
    constructor(umbradbUrl: string, log?: (line: string) => void, topics?: readonly GenerationsTopic[]);
    /** A frame came within the last 30 s on an open socket. */
    get live(): boolean;
    /** Messages of `topic` from now on. The socket opens with the first listener. Returns how to stop listening. */
    listen(topic: GenerationsTopic, listener: TopicListener): () => void;
    close(): void;
}
