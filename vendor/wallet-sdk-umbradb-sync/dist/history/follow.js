var _a;
import { listBlocks, refOf } from './blocks.js';
export class FollowedBlocks {
    /** After a longer gap than this the older blocks are not read: the wallet was not following. */
    static MAX_WINDOW = 200;
    /** Blocks kept. A movement is tied from these only. */
    static KEPT = 512;
    #connection;
    #read = new Map();
    #asked = new Map();
    /** Every height up to this one was read, or left out as part of a gap. */
    #cursor;
    requests = 0;
    bytes = 0;
    constructor(connection) {
        this.#connection = connection;
    }
    #ask(heights) {
        const missing = heights.filter((height) => !this.#read.has(height) && !this.#asked.has(height));
        const start = (height, asked) => {
            this.#asked.set(height, asked);
            asked.then((block) => {
                if (this.#asked.get(height) === asked)
                    this.#asked.delete(height);
                this.#read.set(height, block);
                while (this.#read.size > _a.KEPT)
                    this.#read.delete(this.#read.keys().next().value);
            }, () => {
                if (this.#asked.get(height) === asked)
                    this.#asked.delete(height);
            });
        };
        // One read for each run of consecutive heights.
        for (let i = 0; i < missing.length;) {
            let j = i + 1;
            while (j < missing.length && missing[j] === missing[j - 1] + 1)
                j++;
            const run = missing.slice(i, j);
            const blocks = this.#list(run[0], run.at(-1));
            for (const height of run)
                start(height, blocks.then((answer) => answer.get(height) ?? []));
            i = j;
        }
        // The promises of this call, held here: what is kept can change while they run.
        return heights.map((height) => {
            const held = this.#read.get(height);
            return held !== undefined ? Promise.resolve(held) : this.#asked.get(height);
        });
    }
    /** The blocks `from` to `to`, each as its transactions with the zswap positions they added. */
    async #list(from, to) {
        const listed = await listBlocks(this.#connection, from, to, false, (bytes) => {
            this.requests++;
            this.bytes += bytes;
        });
        const out = new Map();
        for (const block of listed) {
            const added = new Map();
            for (const o of block.zswap?.outputs ?? []) {
                const position = Number(o.treeIndex);
                const range = added.get(o.txIndex);
                if (range === undefined)
                    added.set(o.txIndex, [position, position + 1]);
                else {
                    range[0] = Math.min(range[0], position);
                    range[1] = Math.max(range[1], position + 1);
                }
            }
            out.set(Number(block.height), block.transactions.map((tx) => {
                const zswap = added.get(tx.txIndex);
                return { ...refOf(block, tx.txIndex), ...(zswap === undefined ? {} : { zswap }) };
            }));
        }
        // Every height of the range is answered: one the route left out would be held as empty.
        for (let height = from; height <= to; height++)
            if (!out.has(height))
                throw new Error(`the block range route did not list block ${height}`);
        return out;
    }
    /**
     * Reads every block not read yet up to `upTo`, from the connection's cursor (or from `after` the first time). Called
     * by each part on each of its rounds, with or without a movement. Fails when a block could not be read: the cursor
     * stays, and the next call asks for the same heights again.
     */
    async upTo(after, upTo) {
        let from = Math.min(this.#cursor ?? after, after);
        // A gap wider than the window: the older blocks are left out.
        if (upTo - from > _a.MAX_WINDOW)
            from = upTo - _a.MAX_WINDOW;
        if (upTo <= from)
            return;
        // Kept before the read: a first read that fails is asked again from the same height, whatever the caller's
        // `after` is by then.
        this.#cursor = from;
        await Promise.all(this.#ask(Array.from({ length: upTo - from }, (_, i) => from + 1 + i)));
        this.#cursor = Math.max(this.#cursor, upTo);
    }
    /** A transaction by height and index, from a block already read: no request. */
    read(height, txIndex) {
        return this.#read.get(height)?.find((tx) => tx.txIndex === txIndex);
    }
    /**
     * The transaction, in the blocks after `after` up to `upTo` already read, that added a zswap position. No request.
     */
    adding(position, after, upTo) {
        for (let height = after + 1; height <= upTo; height++) {
            for (const tx of this.#read.get(height) ?? []) {
                const range = tx.zswap;
                if (range !== undefined && range[0] <= position && position < range[1])
                    return tx;
            }
        }
        return undefined;
    }
    /**
     * The transaction, in the blocks after `after` up to `upTo` already read, that carries one of `identifiers`. No
     * request. A transaction merged with another party's keeps its identifiers and has another hash.
     */
    withIdentifier(identifiers, after, upTo) {
        const wanted = new Set(identifiers);
        if (wanted.size === 0)
            return undefined;
        for (let height = after + 1; height <= upTo; height++)
            for (const tx of this.#read.get(height) ?? [])
                if (tx.identifiers.some((one) => wanted.has(one)))
                    return tx;
        return undefined;
    }
    /** Whether every block after `after` up to `upTo` is held: a movement not found in them is in none of them. */
    holds(after, upTo) {
        for (let height = after + 1; height <= upTo; height++)
            if (!this.#read.has(height))
                return false;
        return true;
    }
}
_a = FollowedBlocks;
