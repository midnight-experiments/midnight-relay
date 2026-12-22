// Where the relay may connect (src/egress.ts): UmbraDB, the node and the proof server. Anything else, the
// midnight-indexer's placeholder port included, is refused before a connection is made, by fetch and by WebSocket.
// Its own file: the guard replaces this process's global fetch and WebSocket.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';

import { EgressRefused, egressCounts, installEgress, placeOf } from '../src/egress.ts';

describe('the egress guard', () => {
  it('lets UmbraDB, the node and the proof server through, counts UmbraDB by area, and refuses the rest', async () => {
    // Another place, which a redirect from UmbraDB names: it must never be asked.
    let elsewhereAsked = 0;
    const elsewhere = createServer((_req, res) => {
      elsewhereAsked++;
      res.end('{}');
    });
    await new Promise<void>((r) => elsewhere.listen(0, '127.0.0.1', () => r()));
    const elsewherePort = (elsewhere.address() as { port: number }).port;
    const server = createServer((req, res) => {
      if (req.url?.startsWith('/redirect')) {
        res.writeHead(307, { location: `http://127.0.0.1:${elsewherePort}/api/v4/graphql` });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path: req.url }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      installEgress({
        umbradbUrl: `http://127.0.0.1:${port}`,
        nodeWsUrl: 'ws://127.0.0.1:3/',
        nodeRpcUrl: 'http://127.0.0.1:3/',
        proofServerUrl: 'http://127.0.0.1:4',
      });
      const head = await fetch(`http://127.0.0.1:${port}/chain/head`);
      assert.equal(head.status, 200);
      await head.json();
      await fetch(`http://127.0.0.1:${port}/dust/5/query/paths`, { method: 'POST', body: new Uint8Array(10) }).then((r) => r.arrayBuffer());
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(egressCounts.umbradb.chain?.requests, 1);
      assert.equal(egressCounts.privateCalls.requests, 1);
      assert.equal(egressCounts.privateCalls.bytesUp, 10);
      assert.equal(egressCounts.umbradb.dust, undefined, 'a private call is counted apart');

      for (const url of ['http://127.0.0.1:9/api/v4/graphql', 'https://indexer.preprod.midnight.network/api/v4/graphql']) {
        await assert.rejects(fetch(url, { method: 'POST', body: '{}' }), EgressRefused);
      }
      assert.throws(() => new WebSocket('ws://127.0.0.1:9/api/v4/graphql/ws'), EgressRefused);
      assert.equal(egressCounts.refused, 3);

      // A redirect is never followed, a POST's body included.
      await assert.rejects(fetch(`http://127.0.0.1:${port}/redirect`, { method: 'POST', body: 'private' }));
      await assert.rejects(fetch(`http://127.0.0.1:${port}/redirect`));
      assert.equal(elsewhereAsked, 0);
    } finally {
      server.close();
      elsewhere.close();
    }
  });

  it('tells places apart by TLS, host and port', () => {
    assert.notEqual(placeOf(new URL('https://foo:443')), placeOf(new URL('http://sfoo:443')));
    assert.equal(placeOf(new URL('wss://node.example/')), placeOf(new URL('https://node.example:443/x')));
    assert.notEqual(placeOf(new URL('http://127.0.0.1:10620')), placeOf(new URL('http://127.0.0.1:9')));
  });
});
