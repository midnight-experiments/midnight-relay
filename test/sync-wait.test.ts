// What the relay does while its wallet reads Dust. After each of its transactions the wallet reads its change from
// UmbraDB and is not synced meanwhile: 6 to 8 s on Preprod, far less here, so a pass-through holds UmbraDB's answers
// to keep the read open. Needs the localnet of test/localnet/ and the compiled counter; skipped without them.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { generateMnemonic } from '@scure/bip39';
import { wordlist as english } from '@scure/bip39/wordlists/english.js';

import { GENESIS_SEED, localnet } from './helpers/env.ts';
import { startRelay, type RelayProcess } from './helpers/relay-process.ts';
import { waitForTx } from './helpers/umbradb.ts';
import { passThrough } from './helpers/umbradb-proxy.ts';

const env = localnet();
const skip = env === undefined ? 'no localnet: set AA00083_RUN_ENV or the TEST_* URLs' : false;

const DUST_READ = /^\/dust\/\d+\/(query|masks)\//;

async function post(relay: RelayProcess, route: string, tx: string) {
  const t0 = Date.now();
  const res = await fetch(`${relay.url}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tx }),
  });
  return { status: res.status, retryAfter: res.headers.get('retry-after'), json: (await res.json()) as Record<string, any>, ms: Date.now() - t0 };
}

async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  for (const deadline = Date.now() + 60_000; !(await holds()); await delay(100)) {
    assert.ok(Date.now() < deadline, `not within 60 s: ${what}`);
  }
}

describe('a request while the wallet reads Dust', { skip }, () => {
  let umbradb: Awaited<ReturnType<typeof passThrough>>;
  const proved: string[] = [];
  before(async () => {
    umbradb = await passThrough(env!.umbradbUrl);
    const { provedDeploy } = await import('./helpers/counter-client.ts');
    for (let i = 0; i < 4; i++) proved.push(Buffer.from((await provedDeploy(env!, { url: 'http://127.0.0.1:9' })).bytes).toString('hex'));
  });
  after(() => {
    umbradb?.server.closeAllConnections();
    umbradb?.server.close();
  });

  it('after a spend: a balanced transaction is submitted at once, and a new one is balanced when the read ends', async () => {
    const relay = await startRelay({ env: { ...env!, umbradbUrl: umbradb.url }, seed: GENESIS_SEED });
    try {
      const balanced = await post(relay, '/balance', proved[0]!);
      assert.equal(balanced.status, 200, JSON.stringify(balanced.json));
      umbradb.state.held = DUST_READ;
      const spent = await post(relay, '/relay', proved[1]!);
      assert.equal(spent.status, 200, JSON.stringify(spent.json));
      await until('the wallet reads its change', async () => (await relay.status()).synced === false);

      const submitting = post(relay, '/submit', balanced.json.tx);
      const balancing = post(relay, '/balance', proved[2]!);
      const submitted = await submitting;
      const stillReading = (await relay.status()).synced === false;
      await delay(1_000);
      umbradb.state.held = undefined;
      const next = await balancing;
      assert.deepEqual(
        { submit: [submitted.status, submitted.json.error], balance: [next.status, next.json.error] },
        { submit: [200, undefined], balance: [200, undefined] },
      );
      assert.ok(stillReading, 'the submission did not wait for the read');
      assert.equal((await waitForTx(env!, { identifier: submitted.json.txId })).outcome, 'success');
    } finally {
      umbradb.state.held = undefined;
      await relay.stop();
    }
  });

  it('a wallet out of sync for longer than RELAY_SYNC_WAIT_MS: 503, and the next request does not wait again', async () => {
    umbradb.state.held = DUST_READ;
    const relay = await startRelay({
      env: { ...env!, umbradbUrl: umbradb.url },
      seed: generateMnemonic(english, 256),
      extraEnv: { RELAY_SYNC_WAIT_MS: '5000' },
      waitSynced: false,
    });
    try {
      await until('the relay is connected to UmbraDB', async () => (await relay.status()).umbradb.connect === 'ok');
      const [first, second] = await Promise.all([post(relay, '/balance', proved[3]!), post(relay, '/relay', proved[3]!)]);
      for (const r of [first, second]) {
        assert.deepEqual([r.status, r.retryAfter, r.json.error], [503, '10', 'the relay wallet is not synced yet']);
        assert.ok(r.ms > 1_000 && r.ms < 7_000, `answered after ${r.ms} ms`);
      }
    } finally {
      umbradb.state.held = undefined;
      await relay.stop();
    }
  });
});
