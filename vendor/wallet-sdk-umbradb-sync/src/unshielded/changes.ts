/**
 * UmbraDB's `unshielded.changes` topic for one address, on its own WebSocket.
 *
 * - The socket sends one frame per height UmbraDB commits, in order. A frame carries the address's message when the block
 *   created or spent one of its outputs, and no message otherwise.
 * - `gap` stands for heights that may have been missed: a new connection, or more events than the reader took. Nothing is
 *   replayed after a gap: the reader asks `getChanges` over HTTP from the height it holds.
 * - The subscription names the address. UmbraDB is given the same address by the HTTP reads of its rows.
 */

/** An output a block created or spent, with the index of the transaction that did. */
export interface ChangeRow {
  readonly intentHash: string;
  readonly outputNo: number;
  readonly tokenType: string;
  readonly value: string;
  readonly txIndex: number;
  /** Null when the server runs without `core-dust-generations`. */
  readonly registeredForDustGeneration: boolean | null;
}

export type ChangeEvent =
  | {
      readonly kind: 'block';
      readonly height: number;
      /** Empty lists when the block did not touch the address. */
      readonly created: readonly ChangeRow[];
      readonly spent: readonly ChangeRow[];
      /** The block has more changes of the address than a message carries: its rows are read over HTTP. */
      readonly incomplete: boolean;
    }
  | { readonly kind: 'gap' };

export interface ChangesStats {
  /** Frames received, one a height. */
  frames: number;
  /** Frames that carried a change of the address. */
  messages: number;
  /** Bytes of the frames received. */
  bytesDown: number;
  /** Connections opened after the first. */
  reconnects: number;
  /** Gaps given to the reader. */
  gaps: number;
}

export const CHANGES_TOPIC = 'unshielded.changes';
/** Seconds without a frame after which the socket no longer counts as live (a frame comes with every block). */
const LIVE_SECONDS = 30;
const RECONNECT_SECONDS = [1, 2, 5, 10, 30];
/** Events held for a reader that does not take them; beyond it they become one gap. */
const MAX_HELD = 1024;

const isRow = (row: unknown): row is ChangeRow => {
  const r = row as Partial<ChangeRow> | null;
  return (
    r !== null &&
    typeof r === 'object' &&
    typeof r.intentHash === 'string' &&
    typeof r.tokenType === 'string' &&
    typeof r.value === 'string' &&
    Number.isSafeInteger(r.outputNo) &&
    Number.isSafeInteger(r.txIndex) &&
    (r.registeredForDustGeneration === null || typeof r.registeredForDustGeneration === 'boolean')
  );
};

export class UnshieldedChanges {
  readonly #url: string;
  readonly #address: string;
  readonly #log: ((line: string) => void) | undefined;
  readonly #events: ChangeEvent[] = [];
  #wake: (() => void) | undefined;
  #socket: WebSocket | undefined;
  #closed = false;
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastFrameAt = 0;
  #opened = 0;
  readonly stats: ChangesStats = { frames: 0, messages: 0, bytesDown: 0, reconnects: 0, gaps: 0 };

  /** `umbradbUrl` is the API base (`http://…`); the socket is the same host with `ws` in place of `http`. */
  constructor(umbradbUrl: string, address: string, log?: (line: string) => void) {
    this.#url = umbradbUrl.replace(/^http/, 'ws').replace(/\/$/, '');
    this.#address = address;
    this.#log = log;
    this.#open();
  }

  /** A frame came within the last 30 s on an open socket. */
  get live(): boolean {
    return this.#socket?.readyState === 1 && Date.now() - this.#lastFrameAt < LIVE_SECONDS * 1000;
  }

  /** The next event, in order; undefined when none came within `waitMs` or the listener is closed. One reader. */
  async next(waitMs: number): Promise<ChangeEvent | undefined> {
    if (this.#events.length === 0 && !this.#closed) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          this.#wake = undefined;
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        this.#wake = done;
      });
    }
    return this.#events.shift();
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
    this.#wake?.();
  }

  #push(event: ChangeEvent): void {
    // A reader that stopped taking events must not keep every block: one gap stands for what was dropped.
    if (this.#events.length >= MAX_HELD) this.#events.splice(0, this.#events.length, { kind: 'gap' });
    this.#events.push(event);
    this.#wake?.();
  }

  #gap(why: string): void {
    this.stats.gaps++;
    this.#log?.(`unshielded topic: gap (${why}); the changes are read over HTTP`);
    this.#push({ kind: 'gap' });
  }

  #open(): void {
    const socket = new WebSocket(this.#url);
    this.#socket = socket;
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'subscribe', topics: { [CHANGES_TOPIC]: { address: [this.#address] } } }));
    });
    socket.addEventListener('message', (message: MessageEvent) => {
      if (socket !== this.#socket) return;
      const text = typeof message.data === 'string' ? message.data : '';
      this.stats.bytesDown += text.length;
      let frame: {
        type?: string;
        height?: string | number | null;
        messages?: {
          topic?: string;
          value?: { address?: string; incompleteResponse?: boolean; spent?: unknown; created?: unknown };
        }[];
      };
      try {
        frame = JSON.parse(text) as typeof frame;
      } catch {
        return;
      }
      if (frame.type === 'subscribed') {
        this.#attempt = 0;
        this.#lastFrameAt = Date.now();
        this.#log?.(`unshielded topic: subscribed at height ${String(frame.height)}`);
        // Heights committed while no socket was open were not sent: the reader asks for the changes once.
        if (this.#opened++ > 0) {
          this.stats.reconnects++;
          this.#gap('a new connection');
        }
        return;
      }
      if (frame.type === 'error') {
        // A refused subscription brings no frame: the socket is opened again, with the usual wait.
        this.#log?.(`unshielded topic: UmbraDB answered an error: ${text.slice(0, 200)}`);
        try {
          socket.close();
        } catch {
          // Closing.
        }
        return;
      }
      if (frame.type !== 'height') return;
      const height = Number(frame.height);
      if (!Number.isSafeInteger(height)) return;
      this.stats.frames++;
      this.#lastFrameAt = Date.now();
      const created: ChangeRow[] = [];
      const spent: ChangeRow[] = [];
      let incomplete = false;
      for (const one of frame.messages ?? []) {
        if (one.topic !== CHANGES_TOPIC || one.value === undefined || one.value.address !== this.#address) continue;
        const value = one.value;
        if (
          value.incompleteResponse === true ||
          !Array.isArray(value.created) ||
          !Array.isArray(value.spent) ||
          !value.created.every(isRow) ||
          !value.spent.every(isRow)
        ) {
          // A message without its rows, or one that does not decode: the block's changes are read over HTTP.
          incomplete = true;
          continue;
        }
        created.push(...(value.created as ChangeRow[]));
        spent.push(...(value.spent as ChangeRow[]));
      }
      if (incomplete || created.length > 0 || spent.length > 0) this.stats.messages++;
      this.#push({ kind: 'block', height, created, spent, incomplete });
    });
    const lost = (): void => {
      if (socket !== this.#socket) return;
      this.#socket = undefined;
      if (this.#closed) return;
      const wait = RECONNECT_SECONDS[Math.min(this.#attempt++, RECONNECT_SECONDS.length - 1)]!;
      this.#log?.(`unshielded topic: the socket closed; connecting again in ${wait} s`);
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
