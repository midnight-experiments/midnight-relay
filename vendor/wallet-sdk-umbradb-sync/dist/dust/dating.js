/** How long a spend waits for the updates already given to be applied. */
const APPLY_WAIT_MS = 20_000;
/** How long a spend waits for the pass it asked for. */
const PASS_WAIT_MS = 90_000;
/** A pass for Dust that falls short is not asked more often than this: each pass sends several megabytes. */
const SHORT_PASS_EVERY_MS = 30_000;
export class DustDatingError extends Error {
    constructor(message) {
        super(message);
        this.name = 'DustDatingError';
    }
}
/** One wallet's gate between its Dust updates and the spends it builds. */
export class DustGate {
    #connection;
    stats;
    #held = false;
    #emitted = 0;
    #applied = 0;
    #pass;
    #shortPassAt = 0;
    /** Spends, one at a time. */
    #queue = Promise.resolve();
    #onRelease = [];
    #onApply = [];
    /** Asks the Dust part for a pass now; set once its port is open. */
    #force;
    #onPass;
    /** `onPass` is told the block time of each pass whose state was built. */
    constructor(connection, stats = { dated: 0, passesForSpends: 0, updateWaitMs: 0 }, onPass) {
        this.#connection = connection;
        this.stats = stats;
        this.#onPass = onPass;
    }
    /** The last applied pass. */
    get lastPass() {
        return this.#pass;
    }
    /** Gives the gate the way to ask for a pass now. */
    setForce(force) {
        this.#force = force;
    }
    /** Before the sync service gives an update: waits while a spend holds the gate, then numbers the update. */
    async emit() {
        while (this.#held)
            await new Promise((resolve) => this.#onRelease.push(resolve));
        return ++this.#emitted;
    }
    /** The capability applied update `seq`; `pass` when it was a pass whose state was built. */
    applied(seq, pass) {
        if (seq !== undefined && seq > this.#applied)
            this.#applied = seq;
        if (pass !== undefined) {
            this.#pass = { height: pass.height, blockTimeMs: pass.blockTimeMs, appliedAt: Date.now() };
            this.#onPass?.(pass.blockTimeMs);
        }
        for (const wake of this.#onApply.splice(0))
            wake();
    }
    async #until(done, ms) {
        const deadline = Date.now() + ms;
        while (!done()) {
            const left = deadline - Date.now();
            if (left <= 0)
                return false;
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, left);
                this.#onApply.push(() => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
        return true;
    }
    #release() {
        this.#held = false;
        for (const wake of this.#onRelease.splice(0))
            wake();
    }
    /** Asks for a pass after the one applied now and waits until it is applied. */
    async #passNow() {
        const before = this.#pass?.height ?? -1;
        if (this.#force === undefined)
            throw new DustDatingError('the Dust part has not started its sync');
        this.#force();
        this.stats.passesForSpends++;
        if (!(await this.#until(() => (this.#pass?.height ?? -1) > before, PASS_WAIT_MS)))
            throw new DustDatingError(`no Dust pass after height ${before} was applied within ${PASS_WAIT_MS / 1000} s`);
    }
    /** Whether UmbraDB has a block after `height`. */
    async #newerThan(height) {
        const head = await this.#connection.head().catch(() => undefined);
        return head !== undefined && head.height > height;
    }
    /**
     * Runs `call` with the date of the last applied pass, no Dust update applied meanwhile. `ttl` undefined: no check of
     * the date against a TTL. `isShort` says whether a failure is Dust that does not cover the fee.
     */
    dated(ttl, isShort, call) {
        const run = async () => {
            for (let attempt = 0;; attempt++) {
                let again = false;
                this.#held = true;
                try {
                    const waitFrom = Date.now();
                    const appliedAll = await this.#until(() => this.#applied >= this.#emitted, APPLY_WAIT_MS);
                    this.stats.updateWaitMs += Date.now() - waitFrom;
                    if (!appliedAll)
                        throw new DustDatingError(`the Dust updates given were not applied within ${APPLY_WAIT_MS / 1000} s`);
                    const pass = this.#pass;
                    if (pass === undefined)
                        throw new DustDatingError('no Dust pass is applied yet');
                    const validUntil = pass.blockTimeMs + this.#connection.dustGraceSeconds * 1000;
                    if (ttl !== undefined && validUntil < ttl.getTime()) {
                        if (attempt > 0)
                            throw new DustDatingError(`the last Dust pass, at height ${pass.height}, is too old for a TTL of ${ttl.toISOString()}`);
                        again = true;
                    }
                    else {
                        try {
                            const result = await call(new Date(pass.blockTimeMs));
                            this.stats.dated++;
                            return result;
                        }
                        catch (error) {
                            const passAgain = attempt === 0 &&
                                isShort(error) &&
                                Date.now() - Math.max(pass.appliedAt, this.#shortPassAt) >= SHORT_PASS_EVERY_MS &&
                                (await this.#newerThan(pass.height));
                            if (!passAgain)
                                throw error;
                            this.#shortPassAt = Date.now();
                            again = true;
                        }
                    }
                }
                finally {
                    this.#release();
                }
                if (again)
                    await this.#passNow();
            }
        };
        const result = this.#queue.then(run, run);
        this.#queue = result.catch(() => undefined);
        return result;
    }
}
/** Whether an error of the Dust wallet is Dust that does not cover the fee. */
export const isShortOfDust = (error) => {
    const tag = error?._tag;
    if (typeof tag === 'string' && /InsufficientFunds|InsufficientDustForFee/.test(tag))
        return true;
    const text = error instanceof Error ? error.message : String(error);
    return /insufficient funds|could not balance dust/i.test(text);
};
/**
 * Dates the Dust wallet class's `estimateFee` and `balanceTransactions` through `gate` when the caller gives no time. A
 * caller's own time is used as the SDK uses it, unchecked.
 */
export function datedThroughGate(walletClass, gate) {
    const prototype = walletClass.prototype;
    const estimate = prototype.estimateFee;
    const balance = prototype.balanceTransactions;
    if (typeof estimate !== 'function' || typeof balance !== 'function')
        throw new Error('the Dust wallet class has no estimateFee or balanceTransactions');
    prototype.estimateFee = function (transactions, ttl, currentTime) {
        if (currentTime !== undefined)
            return estimate.call(this, transactions, ttl, currentTime);
        return gate.dated(ttl, isShortOfDust, (date) => estimate.call(this, transactions, ttl, date));
    };
    prototype.balanceTransactions = function (transactions, ttl, currentTime) {
        if (currentTime !== undefined)
            return balance.call(this, transactions, ttl, currentTime);
        return gate.dated(ttl, isShortOfDust, (date) => balance.call(this, transactions, ttl, date));
    };
    return walletClass;
}
