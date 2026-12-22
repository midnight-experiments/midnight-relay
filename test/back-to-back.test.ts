// Twenty transactions through POST /relay, each posted as soon as the one before is answered, without waiting for
// either to be included: every balance must date its fee at a Dust pass that holds the spends before it, or the node
// refuses it (custom error 170, a Dust spend whose roots or time the ledger does not hold). None may be refused; each
// is stored as a success; the time each balance waited for a Dust pass is in its log line (`dustPassMs`).
//
// The transactions are counter deploys proved by the client alone: each makes a contract of its own, so none depends
// on another's state. Needs the localnet of test/localnet/ (see its README) and the compiled counter; skipped without.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { GENESIS_SEED, localnet } from './helpers/env.ts';
import { startRelay, workDir, type RelayProcess } from './helpers/relay-process.ts';
import { type StoredTx, waitForTx } from './helpers/umbradb.ts';

const env = localnet();
const skip = env === undefined ? 'no localnet: set AA00083_RUN_ENV or the TEST_* URLs' : false;

const COUNT = 20;
const TOKEN = `b2b-test-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('twenty transactions back to back through /relay', { skip }, () => {
  let relay: RelayProcess;
  let run: string;
  const results: Record<string, unknown> = { startedAt: new Date().toISOString() };

  before(async () => {
    run = workDir(env!.workDir, `b2b-${new Date().toISOString().replace(/[:.]/g, '')}`);
    relay = await startRelay({ env: env!, seed: GENESIS_SEED, extraEnv: { RELAY_TOKEN: TOKEN }, logFile: path.join(run, 'relay.log') });
  });

  after(async () => {
    if (relay) results.exitCode = await relay.stop();
    if (run) writeFileSync(path.join(run, 'results.json'), JSON.stringify(results, null, 2));
  });

  it('none is refused, each is stored as a success, and the waits for a Dust pass are logged', async () => {
    const client = await import('./helpers/counter-client.ts');
    const relayOpts = { url: relay.url, token: TOKEN };
    const proved: Uint8Array[] = [];
    const t0 = Date.now();
    for (let i = 0; i < COUNT; i++) proved.push((await client.provedDeploy(env!, relayOpts)).bytes);
    results.proveAllMs = Date.now() - t0;

    const from = relay.lines.length;
    const answers: Record<string, any>[] = [];
    const t1 = Date.now();
    for (const bytes of proved) {
      const res = await fetch(`${relay.url}/relay`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ tx: hex(bytes) }),
      });
      const json = (await res.json()) as Record<string, any>;
      assert.equal(res.status, 200, `transaction ${answers.length + 1}: ${JSON.stringify(json)}`);
      answers.push(json);
    }
    results.relayAllMs = Date.now() - t1;
    for (const a of answers) {
      for (const attempt of a.feeAttempts ?? []) {
        assert.notEqual(attempt.node?.data, 'Custom error: 170', `refused for its Dust: ${JSON.stringify(attempt)}`);
      }
    }
    const stored: StoredTx[] = [];
    for (const a of answers) stored.push(await waitForTx(env!, { identifier: a.txId }));
    for (const t of stored) assert.equal(t.outcome, 'success');
    assert.equal(new Set(stored.map((t) => t.hash)).size, COUNT);

    const balanced = relay.lines.slice(from).filter((l) => l.msg === 'balanced');
    assert.equal(balanced.length, COUNT + answers.reduce((n, a) => n + (a.feeRetries ?? 0), 0));
    const status = await relay.status(TOKEN);
    assert.deepEqual(relay.connectionsOutside(), []);
    results.transactions = answers.map((a, i) => ({
      txId: a.txId,
      height: stored[i]!.height,
      balanceMs: a.balanceMs,
      totalMs: a.totalMs,
      feeRetries: a.feeRetries,
      dustPassMs: balanced[i]?.dustPassMs ?? null,
    }));
    results.dust = status.umbradb.dust;
    results.heights = { first: stored[0]!.height, last: stored.at(-1)!.height };
  });
});
