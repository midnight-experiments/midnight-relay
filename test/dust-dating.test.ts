// The Dust dating gate of the vendored sync package (vendor/wallet-sdk-umbradb-sync/src/dust/dating.ts), on its built
// output: a spend is dated at the last applied Dust pass, with no Dust update applied between the date and the build.
// A pass given to the SDK just before a spend is applied before the date is taken; a pass that arrives while a spend is
// built waits until the spend returns. No chain and no server: the connection is two fields.

import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, it } from 'node:test';

import { DustGate, isShortOfDust } from '@midnightntwrk/wallet-sdk-umbradb-sync';

const GRACE_SECONDS = 10_800;
const T10 = Date.parse('2026-12-21T10:00:00Z');
const T11 = T10 + 6_000;

/** A connection with only what the gate reads; `head` is UmbraDB's head height. */
function connectionAt(head: { height: number }) {
  return {
    dustGraceSeconds: GRACE_SECONDS,
    head: async () => ({ height: head.height, hash: '00', blockTime: new Date().toISOString(), protocolVersion: 0 }),
  } as unknown as ConstructorParameters<typeof DustGate>[0];
}

/** What the SDK does with an update the gate numbered: applies it, a pass with its block. */
function applyLater(gate: DustGate, seq: number, ms: number, pass?: { height: number; blockTimeMs: number }) {
  return delay(ms).then(() => gate.applied(seq, pass));
}

const ttlIn = (ms: number) => new Date(Date.now() + ms);

describe('Dust dating gate', () => {
  it('waits for a pass given just before the spend, and dates the spend at it', async () => {
    const gate = new DustGate(connectionAt({ height: 11 }));
    gate.applied(await gate.emit(), { height: 10, blockTimeMs: T10 });
    // A pass is given to the SDK; it is applied 150 ms later.
    const seq = await gate.emit();
    const applying = applyLater(gate, seq, 150, { height: 11, blockTimeMs: T11 });
    const dates: number[] = [];
    await gate.dated(undefined, isShortOfDust, async (date) => void dates.push(date.getTime()));
    await applying;
    assert.deepEqual(dates, [T11]);
    assert.equal(gate.stats.dated, 1);
  });

  it('holds back a pass that arrives while a spend is built', async () => {
    const gate = new DustGate(connectionAt({ height: 11 }));
    gate.applied(await gate.emit(), { height: 10, blockTimeMs: T10 });
    const order: string[] = [];
    let date: number | undefined;
    const spend = gate.dated(undefined, isShortOfDust, async (at) => {
      date = at.getTime();
      order.push('build started');
      await delay(200);
      order.push('build ended');
    });
    await delay(20);
    // The sync service has a pass to give: it may give it only once the spend returned.
    const given = gate.emit().then((seq) => {
      order.push('pass given');
      gate.applied(seq, { height: 11, blockTimeMs: T11 });
    });
    await Promise.all([spend, given]);
    assert.deepEqual(order, ['build started', 'build ended', 'pass given']);
    assert.equal(date, T10);
    assert.equal(gate.lastPass?.height, 11);
  });

  it('runs one pass when the last one is too old for the TTL, and dates at the new one', async () => {
    const gate = new DustGate(connectionAt({ height: 20 }));
    const old = Date.now() - GRACE_SECONDS * 1000 + 60_000;
    gate.applied(await gate.emit(), { height: 10, blockTimeMs: old });
    const fresh = Date.now() - 6_000;
    gate.setForce(() => {
      void gate.emit().then((seq) => applyLater(gate, seq, 50, { height: 20, blockTimeMs: fresh }));
    });
    const dates: number[] = [];
    // A TTL 10 minutes away: the old pass's grace ends 1 minute from now.
    await gate.dated(ttlIn(600_000), isShortOfDust, async (date) => void dates.push(date.getTime()));
    assert.deepEqual(dates, [fresh]);
    assert.equal(gate.stats.passesForSpends, 1);
  });

  it('refuses a TTL that the pass made for it still cannot cover', async () => {
    const gate = new DustGate(connectionAt({ height: 20 }));
    const old = Date.now() - GRACE_SECONDS * 1000 + 60_000;
    gate.applied(await gate.emit(), { height: 10, blockTimeMs: old });
    gate.setForce(() => {
      void gate.emit().then((seq) => applyLater(gate, seq, 20, { height: 11, blockTimeMs: old + 6_000 }));
    });
    let called = false;
    await assert.rejects(
      gate.dated(ttlIn(600_000), isShortOfDust, async () => {
        called = true;
      }),
      /too old for a TTL/,
    );
    assert.equal(called, false);
  });

  it('runs one pass when the Dust at the date is short and UmbraDB has a newer block', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: T10 + 3_600_000 });
    const head = { height: 30 };
    const gate = new DustGate(connectionAt(head));
    gate.applied(await gate.emit(), { height: 10, blockTimeMs: T10 + 3_000_000 });
    // The pass was applied 30 s ago.
    t.mock.timers.setTime(T10 + 3_630_000);
    gate.setForce(() => {
      void gate.emit().then((seq) => gate.applied(seq, { height: 30, blockTimeMs: T10 + 3_620_000 }));
    });
    const dates: number[] = [];
    const result = await gate.dated(ttlIn(600_000), isShortOfDust, async (date) => {
      dates.push(date.getTime());
      if (dates.length === 1) throw Object.assign(new Error('Insufficient funds'), { _tag: 'Wallet.InsufficientFunds' });
      return 'balanced';
    });
    assert.equal(result, 'balanced');
    assert.deepEqual(dates, [T10 + 3_000_000, T10 + 3_620_000]);
    // A second shortfall right after: no pass for it within 30 s of the last, the error goes to the caller.
    await assert.rejects(
      gate.dated(ttlIn(600_000), isShortOfDust, async () => {
        throw new Error('insufficient funds');
      }),
      /insufficient funds/,
    );
    assert.equal(gate.stats.passesForSpends, 1);
  });

  it('runs spends one at a time', async () => {
    const gate = new DustGate(connectionAt({ height: 10 }));
    gate.applied(await gate.emit(), { height: 10, blockTimeMs: T10 });
    const order: string[] = [];
    const spend = (name: string) =>
      gate.dated(undefined, isShortOfDust, async () => {
        order.push(`${name} in`);
        await delay(30);
        order.push(`${name} out`);
      });
    await Promise.all([spend('a'), spend('b')]);
    assert.deepEqual(order, ['a in', 'a out', 'b in', 'b out']);
  });
});
