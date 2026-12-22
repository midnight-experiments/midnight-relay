/** Seconds between two looks at where a part's following stands. */
export const ADVANCE_SECONDS = 15;
/** The heads UmbraDB gave a connection, oldest first: a head's time is not later than any later block's. */
const heads = new WeakMap();
/**
 * A time not later than the block time of `height`, from the head read (a request with nothing in it, the same from
 * any client). The head is usually a block ahead of the following, so the time given is that of the head seen one
 * look before: reservations expire up to one look late, never early.
 */
async function timeNotAfter(connection, height) {
    let seen = heads.get(connection);
    if (seen === undefined)
        heads.set(connection, (seen = []));
    const head = await connection.head().catch(() => undefined);
    const timeMs = head === undefined ? Number.NaN : Date.parse(head.blockTime);
    if (head !== undefined && Number.isFinite(timeMs) && (seen.at(-1)?.height ?? -1) < head.height) {
        seen.push({ height: head.height, timeMs });
        if (seen.length > 16)
            seen.shift();
    }
    let found;
    for (const entry of seen)
        if (entry.height <= height)
            found = entry.timeMs;
    return found;
}
/**
 * Where the following of `port` stands past `given`: `stale` when UmbraDB's messages stopped, undefined when there is
 * nothing new to give (no later height, or a match waits for its read). Reads the node's finalized head and, with
 * `withTime`, UmbraDB's head; neither request says anything of the wallet.
 */
export async function advanceOf(connection, port, given, withTime = false) {
    const { clean, live } = port.following();
    if (!live)
        return 'stale';
    if (clean === undefined || clean <= given)
        return undefined;
    // Every new block is still read whole for history, with or without a movement, as at a pass.
    if (connection.options.history)
        void connection.followed.upTo(given, clean).catch(() => undefined);
    const [node, blockTimeMs] = await Promise.all([
        connection.nodeFinalized().catch(() => undefined),
        withTime ? timeNotAfter(connection, clean) : undefined,
    ]);
    return { height: clean, nodeHeight: node?.height, blockTimeMs };
}
