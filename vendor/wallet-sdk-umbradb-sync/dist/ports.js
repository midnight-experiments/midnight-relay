import { PartFollow } from './follow.js';
import { buildDustState, buildZswapState, createDustSync, createShieldedSync, } from './private/index.js';
import { rootOf } from './private/state/collapsed.js';
const optionsOf = (connection) => ({
    umbradbUrl: connection.options.umbradbUrl,
    genesis: connection.genesis,
    threads: connection.options.threads ?? 8,
    fetch: connection.fetch,
    ...(connection.options.onPrivateCall === undefined ? {} : { onCall: connection.options.onPrivateCall }),
    ...(connection.options.onLog === undefined ? {} : { onLog: connection.options.onLog }),
});
/**
 * A part's follower: it listens to the part's `generations` topic from before the first pass, and says when each later
 * pass is due (`follow.ts`): a message that holds something of the wallet's, a pass that left something unsettled or
 * failed, or roots about to leave the window a spend may use. No pass is made on a clock.
 */
const followOf = (connection, part, peek, probe) => new PartFollow(connection.topics, part === 'shielded' ? 'shielded.generations' : 'dust.generations', peek, probe, {
    privacyBlocks: connection.options.privacyBlocks,
    retrySeconds: connection.options.followSeconds,
    refreshSeconds: connection.refreshSeconds[part],
}, connection.options.onLog);
const none = new Uint8Array(0);
export const shieldedPort = async (connection, keys) => {
    const sync = await createShieldedSync(optionsOf(connection), keys);
    const follow = followOf(connection, 'shielded', (entries) => sync.peek({ commitments: entries['commitments'] ?? none, nullifiers: entries['nullifiers'] ?? none }), () => sync.probe());
    connection.onClose(() => {
        follow.close();
        return sync.close();
    });
    let before;
    let last;
    const raw = new WeakMap();
    return {
        following: () => follow.state,
        followStats: follow.stats,
        pass: async () => {
            if (before !== undefined)
                await follow.due(before);
            const at = Date.now();
            // A pass after a failed one is at a new height: the same calls at the same height would read nothing new.
            before = { height: undefined, complete: false, at };
            const pass = await sync.pass({ waitForNewHeight: last !== undefined });
            before = { height: pass.height, complete: pass.complete, at };
            last = pass;
            const view = {
                height: pass.height,
                blockHash: pass.blockHash,
                blockTimeMs: Date.parse(pass.blockTime),
                complete: pass.complete,
                ms: pass.cost.ms,
                root: rootOf(pass.root),
                size: pass.treeSize,
                coins: pass.coins.map((coin) => ({
                    position: coin.position,
                    nonce: coin.nonce,
                    nullifier: coin.nullifier,
                    type: coin.type,
                    value: coin.value,
                    status: coin.status.kind === 'held-back' ? { kind: 'held-back' } : coin.status,
                })),
                dateMap: pass.dateMap,
            };
            raw.set(view, pass);
            return view;
        },
        build: (view, secretKeys) => {
            const pass = raw.get(view);
            if (pass === undefined)
                throw new Error('the pass was not made by this port');
            return buildZswapState(pass, secretKeys);
        },
        reject: async (view) => {
            if (last === undefined || raw.get(view) !== last)
                return;
            last = undefined;
            // A pass that was not applied is read again as a failed one is: after the retry time.
            if (before !== undefined)
                before = { height: undefined, complete: false, at: before.at };
            await sync.rejectLast();
        },
        close: () => {
            follow.close();
            return sync.close();
        },
    };
};
const dustOutput = (coin, owner) => ({
    initialValue: coin.initialValue,
    owner,
    nonce: coin.nonce,
    seq: coin.seq,
    ctime: new Date(coin.ctime),
    backingNight: coin.backingNight,
    mtIndex: BigInt(coin.mtIndex),
});
export const dustPort = async (connection, key) => {
    const sync = await createDustSync(optionsOf(connection), key);
    const follow = followOf(connection, 'dust', (entries) => sync.peek({
        spends: entries['spends'] ?? none,
        firstCoins: entries['first-coins'] ?? none,
        firstCoinsChanges: entries['first-coins-changes'] ?? none,
    }), () => sync.probe());
    connection.onClose(() => {
        follow.close();
        return sync.close();
    });
    const owner = key.publicKey;
    let before;
    let last;
    let passing = false;
    const raw = new WeakMap();
    return {
        following: () => follow.state,
        followStats: follow.stats,
        // A pass under way is at a newer height than the last one: it is the pass asked for.
        force: () => {
            if (!passing)
                follow.force();
        },
        pass: async () => {
            if (before !== undefined)
                await follow.due(before);
            const at = Date.now();
            // A pass after a failed one is at a new height: the same calls at the same height would read nothing new.
            before = { height: undefined, complete: false, at };
            passing = true;
            const pass = await sync.pass({ waitForNewHeight: last !== undefined }).finally(() => {
                passing = false;
            });
            before = { height: pass.height, complete: pass.complete, at };
            last = pass;
            const spends = [];
            for (const chain of pass.chains) {
                for (const spend of chain.spends) {
                    spends.push({
                        spent: dustOutput(spend.spent, owner),
                        created: dustOutput(spend.created, owner),
                        fee: spend.fee,
                        // The spend file gives whole seconds.
                        declaredTimeMs: spend.declaredTime * 1000,
                        fromHeight: spend.chunkFirstHeight,
                        // Inclusive: the next chunk's first entry can be in the same block.
                        beforeHeight: spend.nextChunkFirstHeight,
                    });
                }
            }
            const view = {
                height: pass.height,
                blockHash: pass.blockHash,
                blockTimeMs: Date.parse(pass.blockTime),
                complete: pass.complete,
                ms: pass.cost.ms,
                commitmentRoot: rootOf(pass.commitmentRoot),
                generationRoot: rootOf(pass.generationRoot),
                commitmentSize: pass.commitmentTreeSize,
                generationSize: pass.generationTreeSize,
                coins: pass.chains
                    .filter((chain) => chain.status === 'settled')
                    .map((chain) => ({ coin: dustOutput(chain.last, owner), nullifier: chain.lastNullifier, spent: false })),
                spends,
            };
            raw.set(view, pass);
            return view;
        },
        build: (view, secretKey, pending, unknown) => {
            const pass = raw.get(view);
            if (pass === undefined)
                throw new Error('the pass was not made by this port');
            return buildDustState(pass, secretKey, pending, (report) => unknown?.(report.unknownPending));
        },
        reject: async (view) => {
            if (last === undefined || raw.get(view) !== last)
                return;
            last = undefined;
            // A pass that was not applied is read again as a failed one is: after the retry time.
            if (before !== undefined)
                before = { height: undefined, complete: false, at: before.at };
            await sync.rejectLast();
        },
        close: () => {
            follow.close();
            return sync.close();
        },
    };
};
