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

export type TopicEvent =
  | {
      readonly kind: 'generation';
      /** The height whose generation was published. */
      readonly height: number;
      /** Per name of a public file, the bytes the height added. */
      readonly entries: Readonly<Record<string, Uint8Array>>;
    }
  | { readonly kind: 'gap' };

export type TopicListener = (event: TopicEvent) => void;

/** Seconds without a frame after which the socket no longer counts as live (a frame comes with every block). */
const LIVE_SECONDS = 30;
const RECONNECT_SECONDS = [1, 2, 5, 10, 30];

const fromHex = (hex: string): Uint8Array => {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex))
    throw new RangeError('a topic message holds bytes that are not hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
};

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

export class GenerationTopics {
  readonly #url: string;
  readonly #log: ((line: string) => void) | undefined;
  readonly #listeners = new Map<GenerationsTopic, Set<TopicListener>>();
  #socket: WebSocket | undefined;
  #closed = false;
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The height of the last frame of this connection. */
  #lastFrame: number | undefined;
  #lastFrameAt = 0;
  #opened = 0;
  readonly #topics: readonly GenerationsTopic[];
  readonly stats: TopicStats = { frames: 0, messages: 0, bytesDown: 0, reconnects: 0, gaps: 0 };

  /**
   * `umbradbUrl` is the API base (`http://…`); the socket is the same host with `ws` in place of `http`. `topics`: the
   * ones subscribed, both by default.
   */
  constructor(
    umbradbUrl: string,
    log?: (line: string) => void,
    topics: readonly GenerationsTopic[] = ['shielded.generations', 'dust.generations'],
  ) {
    this.#url = umbradbUrl.replace(/^http/, 'ws').replace(/\/$/, '');
    this.#log = log;
    this.#topics = topics;
  }

  /** A frame came within the last 30 s on an open socket. */
  get live(): boolean {
    return this.#socket?.readyState === 1 && Date.now() - this.#lastFrameAt < LIVE_SECONDS * 1000;
  }

  /** Messages of `topic` from now on. The socket opens with the first listener. Returns how to stop listening. */
  listen(topic: GenerationsTopic, listener: TopicListener): () => void {
    let set = this.#listeners.get(topic);
    if (set === undefined) this.#listeners.set(topic, (set = new Set()));
    set.add(listener);
    if (this.#socket === undefined && this.#timer === undefined && !this.#closed) this.#open();
    return () => void set.delete(listener);
  }

  close(): void {
    this.#closed = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    try {
      socket?.close();
    } catch {
      // Already closed.
    }
  }

  #emit(topic: GenerationsTopic | undefined, event: TopicEvent): void {
    for (const [name, set] of this.#listeners) {
      if (topic !== undefined && name !== topic) continue;
      for (const listener of set) listener(event);
    }
  }

  #gap(why: string): void {
    this.stats.gaps++;
    this.#log?.(`topics: gap (${why}); the files are read over HTTP`);
    this.#emit(undefined, { kind: 'gap' });
  }

  #open(): void {
    const socket = new WebSocket(this.#url);
    this.#socket = socket;
    this.#lastFrame = undefined;
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'subscribe', topics: this.#topics }));
    });
    socket.addEventListener('message', (message: MessageEvent) => {
      if (socket !== this.#socket) return;
      const text = typeof message.data === 'string' ? message.data : '';
      this.stats.bytesDown += text.length;
      let frame: {
        type?: string;
        height?: string | number | null;
        messages?: { topic?: string; value?: { height?: number; entries?: Record<string, string> } }[];
      };
      try {
        frame = JSON.parse(text) as typeof frame;
      } catch {
        return;
      }
      if (frame.type === 'subscribed') {
        this.#attempt = 0;
        this.#lastFrameAt = Date.now();
        this.#lastFrame = frame.height === null || frame.height === undefined ? undefined : Number(frame.height);
        this.#log?.(`topics: subscribed at height ${String(frame.height)}`);
        // Heights committed while no socket was open were not sent: every listener reads the files once.
        if (this.#opened++ > 0) {
          this.stats.reconnects++;
          this.#gap('a new connection');
        }
        return;
      }
      if (frame.type !== 'height') return;
      const height = Number(frame.height);
      if (!Number.isSafeInteger(height)) return;
      this.stats.frames++;
      this.#lastFrameAt = Date.now();
      if (this.#lastFrame !== undefined && height !== this.#lastFrame + 1)
        this.#gap(`frame ${height} after ${this.#lastFrame}`);
      this.#lastFrame = height;
      for (const one of frame.messages ?? []) {
        if (!this.#topics.includes(one.topic as GenerationsTopic) || one.value === undefined) continue;
        const generation = Number(one.value.height);
        if (!Number.isSafeInteger(generation)) continue;
        try {
          const entries: Record<string, Uint8Array> = {};
          for (const [name, hex] of Object.entries(one.value.entries ?? {})) entries[name] = fromHex(hex);
          this.stats.messages++;
          this.#emit(one.topic as GenerationsTopic, { kind: 'generation', height: generation, entries });
        } catch {
          // A message that does not decode is a height not known: the files are read instead.
          this.#gap(`a message of ${String(one.topic)} that does not decode`);
        }
      }
    });
    const lost = (): void => {
      if (socket !== this.#socket) return;
      this.#socket = undefined;
      if (this.#closed) return;
      const wait = RECONNECT_SECONDS[Math.min(this.#attempt++, RECONNECT_SECONDS.length - 1)]!;
      this.#log?.(`topics: the socket closed; connecting again in ${wait} s`);
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        if (!this.#closed) this.#open();
      }, wait * 1000);
    };
    socket.addEventListener('close', lost);
    socket.addEventListener('error', () => {
      try {
        socket.close();
      } catch {
        // Closing.
      }
      lost();
    });
  }
}
