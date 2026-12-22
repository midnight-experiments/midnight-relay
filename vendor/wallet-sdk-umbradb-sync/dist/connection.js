/**
 * The connection every UmbraDB-synced part of a wallet shares. `connect` runs before any wallet is built and fails
 * closed: no wallet starts unless UmbraDB answers, is of the node's chain, and is at ledger 9 or later.
 *
 * Nothing here or in the parts asks the midnight-indexer: a read UmbraDB cannot answer fails.
 */
import { DayBlocks } from './history/blocks.js';
import { FollowedBlocks } from './history/follow.js';
import { TransactionDirectory } from './history/directory.js';
import { privacyBlocksOf } from './follow.js';
import { GenerationTopics } from './topics.js';
import { NightOutputs, OwnDustSpends } from './dust/ties.js';
export class UmbraConnectError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'UmbraConnectError';
        this.code = code;
    }
}
const bare = (hex) => hex.replace(/^0x/, '').toLowerCase();
export async function connect(options) {
    const f = options.fetch ?? globalThis.fetch;
    const base = options.umbradbUrl.replace(/\/$/, '');
    const resolved = {
        umbradbUrl: base,
        nodeRpcUrl: options.nodeRpcUrl,
        networkId: options.networkId,
        ledger9From: options.ledger9From,
        maxBehindBlocks: options.maxBehindBlocks ?? 5,
        pollSeconds: options.pollSeconds ?? 4,
        threads: options.threads ?? 8,
        history: options.history ?? true,
        shielded: options.shielded ?? true,
        followSeconds: options.followSeconds ?? 30,
        privacyBlocks: options.privacyBlocks ?? privacyBlocksOf(process.env['PRIVACY_BLOCKS']),
        ...(options.onPrivateCall === undefined ? {} : { onPrivateCall: options.onPrivateCall }),
        ...(options.onLog === undefined ? {} : { onLog: options.onLog }),
    };
    const getJson = async (path) => {
        let response;
        try {
            response = await f(base + path, { signal: AbortSignal.timeout(20_000) });
        }
        catch (error) {
            throw new UmbraConnectError('umbradb-unreachable', `UmbraDB did not answer ${path}: ${String(error)}`);
        }
        if (!response.ok) {
            const text = (await response.text()).slice(0, 200);
            throw new UmbraConnectError(response.status === 404 ? 'module-not-served' : 'bad-response', `UmbraDB answered ${response.status} on ${path}: ${text}`);
        }
        try {
            return (await response.json());
        }
        catch {
            throw new UmbraConnectError('bad-response', `UmbraDB answered ${path} with a body that is not JSON`);
        }
    };
    const rpc = async (method, params) => {
        let response;
        try {
            response = await f(options.nodeRpcUrl, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
                signal: AbortSignal.timeout(20_000),
            });
        }
        catch (error) {
            throw new UmbraConnectError('node-unreachable', `the node did not answer ${method}: ${String(error)}`);
        }
        let json;
        try {
            json = (await response.json());
        }
        catch {
            throw new UmbraConnectError('node-unreachable', `the node answered ${method} with a body that is not JSON`);
        }
        if (!response.ok || json.result === undefined) {
            throw new UmbraConnectError('node-unreachable', `the node refused ${method}: ${JSON.stringify(json.error ?? response.status)}`);
        }
        return json.result;
    };
    const head = async () => {
        const h = await getJson('/chain/head');
        const height = Number(h?.height);
        if (!Number.isSafeInteger(height) ||
            height < 0 ||
            typeof h.hash !== 'string' ||
            typeof h.blockTime !== 'string' ||
            !Number.isSafeInteger(h.protocolVersion)) {
            throw new UmbraConnectError('bad-response', 'UmbraDB answered /chain/head without a height, hash, time and protocol version');
        }
        return { height, hash: bare(h.hash), blockTime: h.blockTime, protocolVersion: h.protocolVersion };
    };
    /**
     * Whether UmbraDB serves the module of a route, read from a request that matches nothing: a 404 `not-found` (no module
     * answers the path) or `identifiers-unavailable` (mod-chain without core-tx-identifiers) is a module not served;
     * `served` says which other answer is the route's own.
     */
    const probe = async (path, module, served) => {
        let response;
        try {
            response = await f(base + path, { signal: AbortSignal.timeout(20_000) });
        }
        catch (error) {
            throw new UmbraConnectError('umbradb-unreachable', `UmbraDB did not answer ${path}: ${String(error)}`);
        }
        const body = (await response.json().catch(() => undefined));
        const code = typeof body?.error?.code === 'string' ? body.error.code : undefined;
        if ((response.status === 404 && code === 'not-found') || code === 'identifiers-unavailable')
            throw new UmbraConnectError('module-not-served', `UmbraDB does not serve ${module} (${path}: ${response.status} ${code})`);
        if (!served(response.status, code))
            throw new UmbraConnectError('bad-response', `UmbraDB answered ${path} with ${response.status} ${code ?? ''}`.trim());
    };
    let nodeHead;
    const nodeFinalized = () => {
        const now = Date.now();
        if (nodeHead === undefined || now - nodeHead.at > 6000) {
            const value = (async () => {
                const hash = await rpc('chain_getFinalizedHead', []);
                const header = await rpc('chain_getHeader', [hash]);
                return { height: Number.parseInt(header.number, 16), hash: bare(hash) };
            })();
            nodeHead = { at: now, value };
            value.catch(() => {
                nodeHead = undefined;
            });
        }
        return nodeHead.value;
    };
    // 1. UmbraDB answers, its chain is in ledger 9 or later (before it, every Dust route answers 503), and it serves the
    // modules a wallet needs (mod-shielded only when the shielded part syncs).
    const at = await head();
    if (BigInt(at.protocolVersion) < options.ledger9From) {
        throw new UmbraConnectError('before-ledger-9', `UmbraDB's head is at protocol version ${at.protocolVersion}, before ledger 9 (${options.ledger9From})`);
    }
    const shielded = resolved.shielded
        ? await getJson('/shielded/manifest')
        : undefined;
    const dust = await getJson('/dust/manifest');
    // mod-unshielded: its rows route without an address is refused as an invalid request.
    await probe('/unshielded/outputs', 'mod-unshielded', (status, code) => status === 400 && code === 'invalid-request');
    // core-tx-identifiers: a lookup by an identifier no transaction has answers no transaction.
    await probe('/chain/transaction?identifier=0x00', 'core-tx-identifiers', (status) => status === 200);
    // 2. One chain: the sync modules read and the node name the same genesis block.
    const hash64 = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(bare(value));
    const nodeGenesisRaw = await rpc('chain_getBlockHash', [0]);
    if (!hash64(nodeGenesisRaw))
        throw new UmbraConnectError('node-unreachable', 'the node gave a malformed genesis hash');
    if (!hash64(dust.genesis) || (shielded !== undefined && !hash64(shielded.genesis)))
        throw new UmbraConnectError('bad-response', 'UmbraDB gave a malformed genesis hash');
    const nodeGenesis = bare(nodeGenesisRaw);
    const genesis = bare(dust.genesis);
    if ((shielded !== undefined && bare(shielded.genesis) !== genesis) || nodeGenesis !== genesis) {
        throw new UmbraConnectError('wrong-chain', `genesis differs: mod-dust ${genesis}, ` +
            (shielded === undefined ? '' : `mod-shielded ${bare(shielded.genesis)}, `) +
            `node ${nodeGenesis}`);
    }
    const eraFirstHeight = Number(dust.eraFirstHeight);
    if (dust.eraFirstHeight === undefined ||
        dust.eraFirstHeight === null ||
        !Number.isSafeInteger(eraFirstHeight) ||
        eraFirstHeight < 0) {
        throw new UmbraConnectError('bad-response', 'mod-dust manifest has no valid eraFirstHeight');
    }
    // The chain module is of the same chain as the sync modules.
    const zero = await getJson('/chain/block?height=0');
    if (!hash64(zero.block?.hash))
        throw new UmbraConnectError('bad-response', "mod-chain's block 0 has a malformed hash");
    if (bare(zero.block.hash) !== genesis) {
        throw new UmbraConnectError('wrong-chain', `mod-chain's block 0 is ${bare(zero.block.hash)}, the sync modules name ${genesis}`);
    }
    // How long a path stays usable for a spend: a shielded root `global_ttl` (ledger 9), a Dust root the grace period.
    // Without mod-shielded, `global_ttl` comes from the ledger parameters at the head.
    const globalTtl = Number(shielded !== undefined
        ? shielded.globalTtl
        : (await getJson(`/chain/parameters?height=${at.height}`)).globalTtl);
    const grace = Number(dust.parameters?.dustGracePeriodSeconds);
    if (!Number.isSafeInteger(grace) || grace <= 0)
        throw new UmbraConnectError('bad-response', 'mod-dust manifest has no valid dustGracePeriodSeconds');
    const refreshSeconds = {
        shielded: options.refreshSeconds?.shielded ?? (Number.isFinite(globalTtl) && globalTtl > 0 ? globalTtl / 2 : 1800),
        dust: options.refreshSeconds?.dust ?? grace / 3,
    };
    const topics = new GenerationTopics(base, resolved.onLog, resolved.shielded ? ['shielded.generations', 'dust.generations'] : ['dust.generations']);
    const releases = [() => topics.close()];
    const connection = {
        options: resolved,
        fetch: f,
        genesis,
        protocolVersion: BigInt(at.protocolVersion),
        eraFirstHeight,
        dustGraceSeconds: grace,
        startHead: at,
        topics,
        refreshSeconds,
        dayBlocks: undefined,
        followed: undefined,
        directory: new TransactionDirectory(),
        nightOutputs: new NightOutputs(),
        ownDustSpends: new OwnDustSpends(),
        onClose: (release) => void releases.push(release),
        close: async () => {
            for (const release of releases.splice(0).reverse())
                await release();
        },
        getJson,
        head,
        nodeFinalized,
        lastPasses: {},
    };
    return { ...connection, dayBlocks: new DayBlocks(connection), followed: new FollowedBlocks(connection) };
}
