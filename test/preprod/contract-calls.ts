// Whether a network accepts a contract deploy and a contract call through a running relay: a Compact 0.36.1 counter
// on the relay's test packages (midnight-js 5.0.1, ledger-v9 1.0.2; the fixture of test/relay.test.ts), deployed
// through POST /balance and /submit, then, after the relay is restarted, one `increment` through POST /relay. No
// midnight-indexer: the page side reads the chain through the UmbraDB provider, each transaction is recorded with
// UmbraDB's outcome, block and block time, and its fee is the ledger's for its bytes from the node (`erasedFee`)
// beside the fee its DUST spend declares. Writes `<TEST_WORK_DIR>/results.json` and prints one line per step. At its
// end it checks the run (`checks` in the results): both transactions stored as a success, the restart synced within
// 10 s with the same DUST coins and no less DUST, the relay refused no connection and read no shielded route, and this
// driver asked only the relay, UmbraDB, the node and the user's proof server. Exit 0 when every check passes, else 1.
//
// Not part of `npm test`: it spends the relay's DUST (two transactions). Run it from the repository's root with Node 24:
//   node --disable-warning=ExperimentalWarning test/preprod/contract-calls.ts
// Between the two transactions it waits (up to 15 minutes) for the relay to be stopped and started again, and records
// the restart's sync. Settings (environment):
//   TEST_RELAY_URL, TEST_RELAY_TOKEN_FILE   the running relay (synced) and its bearer token
//   TEST_UMBRADB_URL                        the UmbraDB the page side reads (the relay's own, or another of the network)
//   TEST_NODE_URL                           the network's node (ws:// or wss://): each transaction's bytes
//   TEST_USER_PROOF_SERVER                  proves the counter's circuits
//   TEST_FIXTURES_DIR                       the compiled counter (test/fixtures/counter.compact), with its keys
//   TEST_WORK_DIR                           a new directory for this run: logs, results
//   TEST_NETWORK_ID                         default `preprod`

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { createUnprovenCallTx, deployContract } from '@midnight-ntwrk/midnight-js-contracts';

import { counterModule, counterProviders } from '../helpers/counter-client.ts';
import type { TestEnv } from '../helpers/env.ts';
import { declaredIn, erasedFee } from '../helpers/fees.ts';
import { dust, includedTx } from '../helpers/umbradb.ts';

const e = process.env;
function need(name: string): string {
  const v = e[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}
for (const gone of ['TEST_INDEXER_HTTP', 'TEST_INDEXER_WS', 'TEST_INDEXER_PROJECT_ID']) {
  if (e[gone]) throw new Error(`${gone} is set: this driver reads no midnight-indexer (TEST_UMBRADB_URL)`);
}

const relayUrl = need('TEST_RELAY_URL');
const token = e.TEST_RELAY_TOKEN_FILE ? readFileSync(e.TEST_RELAY_TOKEN_FILE, 'utf8').trim() : undefined;
const work = need('TEST_WORK_DIR');
const networkId = e.TEST_NETWORK_ID?.trim() || 'preprod';
const env = {
  nodeUrl: need('TEST_NODE_URL'),
  umbradbUrl: need('TEST_UMBRADB_URL').replace(/\/$/, ''),
  relayProofServer: '',
  userProofServer: need('TEST_USER_PROOF_SERVER'),
  fixturesDir: need('TEST_FIXTURES_DIR'),
  workDir: work,
} satisfies TestEnv;

if (existsSync(path.join(work, 'results.json'))) throw new Error(`${work} already holds a run: use a new directory`);
mkdirSync(work, { recursive: true });

const say = (msg: string) => process.stdout.write(`${new Date().toISOString()} ${msg}\n`);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Every request this driver sends, by host, and each relay call with its time: the deploy's /balance and /submit are
// the page providers' own requests.
const hosts: Record<string, number> = {};
const relayCalls: { route: string; status: number; ms: number; at: string }[] = [];
const nodeFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts[url.host] = (hosts[url.host] ?? 0) + 1;
  const t0 = Date.now();
  const res = await nodeFetch(input, init);
  if (url.origin === new URL(relayUrl).origin && url.pathname !== '/status') {
    relayCalls.push({ route: url.pathname, status: res.status, ms: Date.now() - t0, at: new Date(t0).toISOString() });
  }
  return res;
}) as typeof fetch;

async function relayFetch(route: string, body?: unknown): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${relayUrl}${route}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/**
 * Waits until the relay has nothing pending (its last DUST spend applied) and its last Dust pass is at `passAtLeast`
 * or above (the block of the last transaction it paid for), then returns its balances and counters.
 */
async function relayIdle(timeoutMs = 180_000, passAtLeast = 0): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, json: s } = await relayFetch('/status').catch(() => ({ status: 0, json: null }));
    const passed = (s?.umbradb?.dust?.lastPassHeight ?? 0) >= passAtLeast;
    if (status === 200 && s.synced && s.pendingTransactions === 0 && s.coins?.dustPending === 0 && passed) {
      return { at: new Date().toISOString(), startedAt: s.startedAt, syncedAt: s.syncedAt, dustSpecks: s.balances.dustSpecks, coins: s.coins, relay: s.relay, umbradb: s.umbradb };
    }
    if (Date.now() > deadline) throw new Error('the relay did not become idle');
    await delay(3_000);
  }
}

/** UmbraDB's record of a transaction, its bytes' fees, and the time it was stored. */
async function stored(txId: string) {
  const t = await includedTx(env, txId);
  return {
    txId,
    hash: t.hash,
    outcome: t.outcome,
    height: t.height,
    blockTime: t.blockTime,
    declaredFeeDust: dust(declaredIn(t.raw)),
    ledgerFeeDust: dust(erasedFee(t.raw, t.parametersBefore)),
  };
}

const results: Record<string, any> = { networkId, startedAt: new Date().toISOString() };
const save = () => writeFileSync(path.join(work, 'results.json'), JSON.stringify({ ...results, hosts, relayCalls }, null, 2));
results.relayBefore = await relayIdle(10_000);
save();

const relay = { url: relayUrl, token };
const { compiled } = await counterModule(env);
const { providers, submitted } = await counterProviders(env, relay, env.userProofServer, networkId);
const counter: Record<string, any> = { stack: 'Compact 0.36.1, midnight-js 5.0.1, ledger-v9 1.0.2', proofServer: env.userProofServer };
results.counter = counter;

say('counter: deploy (POST /balance, POST /submit)');
const t0 = Date.now();
const deployed: any = await deployContract(providers, { compiledContract: compiled } as any);
const deployAnsweredAt = Date.now();
counter.address = String(deployed.deployTxData.public.contractAddress);
counter.deploy = { ms: deployAnsweredAt - t0, submitted, status: String(deployed.deployTxData.public.status), ...(await stored(String(deployed.deployTxData.public.txId))) };
say(`counter: deploy ${counter.deploy.outcome} at block ${counter.deploy.height}`);
save();
const idle = await relayIdle(180_000, Number(counter.deploy.height));
counter.changeSpendableMs = Date.parse(idle.at) - deployAnsweredAt;
counter.relayAfterDeploy = idle;
save();

say('restart the relay now (stop it, start it again); waiting up to 15 minutes');
const restartDeadline = Date.now() + 15 * 60_000;
for (;;) {
  const { status, json: s } = await relayFetch('/status').catch(() => ({ status: 0, json: null }));
  if (status === 200 && s.startedAt !== idle.startedAt && s.synced) break;
  if (Date.now() > restartDeadline) throw new Error('the relay was not restarted within 15 minutes');
  await delay(2_000);
}
const restarted = await relayIdle();
counter.restart = {
  startedAt: restarted.startedAt,
  syncedAt: restarted.syncedAt,
  syncMs: Date.parse(restarted.syncedAt) - Date.parse(restarted.startedAt),
  dustBefore: idle.dustSpecks,
  dustAfter: restarted.dustSpecks,
  dustAvailableBefore: idle.coins.dustAvailable,
  dustAvailableAfter: restarted.coins.dustAvailable,
};
say(`relay restarted: synced in ${counter.restart.syncMs} ms`);
save();

say('counter: increment (POST /relay)');
const unproven: any = await createUnprovenCallTx(providers, {
  compiledContract: compiled,
  contractAddress: counter.address,
  circuitId: 'increment',
} as any);
const t1 = Date.now();
const proved: any = await providers.proofProvider.proveTx(unproven.private.unprovenTx);
const proveMs = Date.now() - t1;
const t2 = Date.now();
const r = await relayFetch('/relay', { tx: hex(proved.serialize()) });
counter.increment = { proveMs, relayMs: Date.now() - t2, relayStatus: r.status, relayAnswer: r.json };
if (r.status === 200) counter.increment.stored = await stored(r.json.txId);
say(`counter: increment answered ${r.status}${counter.increment.stored ? ` ${counter.increment.stored.outcome} at block ${counter.increment.stored.height}` : `: ${JSON.stringify(r.json)}`}`);
save();
counter.relayAfter = await relayIdle();
results.endedAt = new Date().toISOString();

const hostOf = (u: string) => new URL(u.replace(/^ws/, 'http')).host;
const allowedHosts = new Set([hostOf(relayUrl), hostOf(env.umbradbUrl), hostOf(env.nodeUrl), hostOf(env.userProofServer)]);
const byArea: Record<string, unknown> = counter.relayAfter.umbradb?.requests?.byArea ?? {};
const checks: { check: string; pass: boolean; detail?: unknown }[] = [
  { check: 'the deploy is stored as a success', pass: counter.deploy.outcome === 'success', detail: counter.deploy.outcome },
  { check: 'the restart synced within 10 s', pass: counter.restart.syncMs <= 10_000, detail: counter.restart.syncMs },
  {
    check: 'the restart holds the same DUST coins and no less DUST',
    pass:
      counter.restart.dustAvailableAfter === counter.restart.dustAvailableBefore &&
      BigInt(counter.restart.dustAfter) >= BigInt(counter.restart.dustBefore),
    detail: counter.restart,
  },
  {
    check: 'the increment through /relay is stored as a success',
    pass: counter.increment.relayStatus === 200 && counter.increment.stored?.outcome === 'success',
    detail: counter.increment.stored?.outcome ?? counter.increment.relayAnswer,
  },
  {
    check: 'the relay refused no connection and read no shielded route',
    pass: counter.relayAfter.umbradb?.requests?.refusedElsewhere === 0 && !('shielded' in byArea),
    detail: counter.relayAfter.umbradb?.requests,
  },
  {
    check: 'this driver asked only the relay, UmbraDB, the node and the proof server',
    pass: Object.keys(hosts).every((h) => allowedHosts.has(h)),
    detail: Object.keys(hosts),
  },
];
results.checks = checks;
save();
for (const c of checks) say(`${c.pass ? 'pass' : 'FAIL'}: ${c.check}`);
say(`done; hosts asked: ${Object.keys(hosts).join(', ')}`);
process.exit(checks.every((c) => c.pass) ? 0 : 1);
