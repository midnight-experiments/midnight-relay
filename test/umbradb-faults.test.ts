// What the relay does when UmbraDB fails or changes under it. A Dust read that fails while a fee is built: 503, try
// again. A chain that moves to another protocol version: the sync package ends its connection, and the relay stops with
// code 1, so the service that runs it starts it again. Needs the localnet of test/localnet/ and the compiled counter;
// skipped without them. UmbraDB is read through a pass-through on this machine that can change its answers. The relay's
// wallet is new and empty, so this suite needs no turn with the genesis wallet.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import { after, before, describe, it } from 'node:test';

import { generateMnemonic } from '@scure/bip39';
import { wordlist as english } from '@scure/bip39/wordlists/english.js';

import { localnet } from './helpers/env.ts';
import { startRelay, type RelayProcess } from './helpers/relay-process.ts';

const env = localnet();
const skip = env === undefined ? 'no localnet: set AA00083_RUN_ENV or the TEST_* URLs' : false;

/** UmbraDB's answers as they are; 503 for each route `down` matches; with `upgraded`, the next protocol version. */
async function passThrough(umbradbUrl: string) {
  const state: { down: RegExp | undefined; upgraded: boolean } = { down: undefined, upgraded: false };
  const target = new URL(umbradbUrl);
  const server: Server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    if (state.down?.test(req.url!)) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'not-ready', message: 'down for this test' } }));
      return;
    }
    const answer = await fetch(new URL(req.url!, target), {
      method: req.method!,
      ...(parts.length > 0 ? { body: Buffer.concat(parts), headers: { 'content-type': req.headers['content-type'] ?? 'application/json' } } : {}),
    });
    const headers: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      if (!/^(content-length|content-encoding|transfer-encoding|connection|keep-alive)$/.test(name)) headers[name] = value;
    });
    let body = Buffer.from(await answer.arrayBuffer());
    if (state.upgraded && req.url!.startsWith('/chain/')) {
      body = Buffer.from(body.toString('utf8').replace(/"protocolVersion":(\d+)/g, (_, version: string) => `"protocolVersion":${Number(version) + 100}`));
    }
    res.writeHead(answer.status, headers).end(body);
  });
  // The topics socket, byte for byte.
  server.on('upgrade', (req, socket, head) => {
    const upstream = connect(Number(target.port), target.hostname, () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.reduce((text, part, i) => text + part + (i % 2 ? '\r\n' : ': '), '')}\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    for (const side of [socket, upstream]) side.on('error', () => (socket.destroy(), upstream.destroy()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { state, server, url: `http://127.0.0.1:${address.port}` };
}

describe('UmbraDB fails or changes while the relay runs', { skip }, () => {
  let umbradb: Awaited<ReturnType<typeof passThrough>>;
  let relay: RelayProcess;
  before(async () => {
    umbradb = await passThrough(env!.umbradbUrl);
    relay = await startRelay({ env: { ...env!, umbradbUrl: umbradb.url }, seed: generateMnemonic(english, 256) });
  });
  after(async () => {
    await relay?.stop();
    umbradb?.server.closeAllConnections();
    umbradb?.server.close();
  });

  // The wallet holds no DUST, so the fee falls short and the package reads UmbraDB again, which fails.
  for (const [what, down, failedPasses] of [
    ['UmbraDB does not answer for Dust', /^\/dust\//, 0],
    ['the private read of Dust fails', /^\/dust\/\d+\/(query|masks)\//, 1],
  ] as const) {
    it(`${what} while a fee is built: 503 with Retry-After, not a fault of the transaction`, async () => {
      const { provedDeploy } = await import('./helpers/counter-client.ts');
      const { bytes } = await provedDeploy(env!, { url: relay.url });
      umbradb.state.down = down;
      const res = await fetch(`${relay.url}/balance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tx: Buffer.from(bytes).toString('hex') }),
      });
      const text = await res.text();
      umbradb.state.down = undefined;
      assert.equal(res.status, 503, text);
      assert.equal(res.headers.get('retry-after'), '10');
      assert.match(text, /cannot be dated yet/);
      assert.equal((await relay.status()).umbradb.dust.failedPasses, failedPasses);
    });
  }

  it('the relay follows the chain, then stops with code 1 at the first block of the new version', async () => {
    const height = async () => (await relay.status()).umbradb.head as number;
    const from = await height();
    for (const deadline = Date.now() + 40_000; (await height()) <= from; ) {
      assert.ok(Date.now() < deadline, 'the relay follows the blocks');
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.equal(relay.child.exitCode, null);
    assert.ok((await relay.status()).umbradb.requests.topicFrames > 0, 'the topic frames are counted');

    umbradb.state.upgraded = true;
    const code = await Promise.race([
      new Promise<number | null>((resolve) => relay.child.once('exit', resolve)),
      new Promise<'running'>((resolve) => setTimeout(resolve, 60_000, 'running').unref()),
    ]);
    assert.equal(code, 1);
    const ended = relay.lines.filter((l) => l.msg.startsWith('the connection to UmbraDB ended'));
    assert.equal(ended.length, 1);
    assert.match(String(ended[0]!.error), /protocol version/);
    assert.deepEqual(relay.connectionsOutside(), []);
  });
});
