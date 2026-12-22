// The chain reads the localnet suites check the relay against, with no midnight-indexer: a transaction's outcome,
// block and identifiers from UmbraDB's transaction route, its bytes from the node's block (UmbraDB keeps none), and the
// ledger parameters of the block before it from UmbraDB.

import * as ledger from '@midnightntwrk/ledger-v9';

import type { TestEnv } from './env.ts';

export const SPECK_PER_DUST = 10n ** 15n;

export function dust(specks: bigint): number {
  return Number(specks) / 1e15;
}

/** A stored transaction as UmbraDB's `GET /chain/transaction` answers it. */
export interface StoredTx {
  /** Hex without `0x`. */
  hash: string;
  outcome: 'success' | 'partial' | 'failure';
  height: number;
  /** Hex without `0x`. */
  blockHash: string;
  blockTime: string;
  /** Hex without `0x`. */
  identifiers: string[];
}

const bare = (h: string) => h.replace(/^0x/, '');

async function getJson<T>(env: TestEnv, path: string): Promise<T> {
  const res = await fetch(`${env.umbradbUrl}${path}`);
  const body = (await res.json()) as T & { error?: unknown };
  if (!res.ok) throw new Error(`UmbraDB answered ${res.status} on ${path}: ${JSON.stringify(body.error ?? body)}`);
  return body;
}

/** Waits until UmbraDB stores the transaction with `identifier` (or hash), and returns the first one stored. */
export async function waitForTx(env: TestEnv, id: { identifier: string } | { hash: string }, timeoutMs = 120_000): Promise<StoredTx> {
  const query = 'identifier' in id ? `identifier=0x${bare(id.identifier)}` : `hash=0x${bare(id.hash)}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { transactions } = await getJson<{ transactions: Record<string, any>[] }>(env, `/chain/transaction?${query}`);
    const t = transactions[0];
    if (t) {
      return {
        hash: bare(t.hash),
        outcome: t.outcome,
        height: Number(t.height),
        blockHash: bare(t.blockHash),
        blockTime: String(t.blockTime),
        identifiers: (t.identifiers ?? []).map(bare),
      };
    }
    if (Date.now() > deadline) throw new Error(`UmbraDB stored no transaction with ${query} within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

/** A SCALE compact integer at `at`: its value and the offset after it. */
function compact(b: Uint8Array, at: number): [number, number] {
  const mode = b[at]! & 3;
  if (mode === 0) return [b[at]! >> 2, at + 1];
  if (mode === 1) return [(b[at]! | (b[at + 1]! << 8)) >> 2, at + 2];
  if (mode === 2) return [((b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16)) >>> 2) + b[at + 3]! * 2 ** 22, at + 4];
  throw new Error('a compact integer above 2^30 in an extrinsic');
}

/**
 * The bytes of the transaction with this hash in the node's block: the `Vec<u8>` argument of an unsigned extrinsic
 * (`Midnight::send_mn_transaction`), the one whose bytes deserialize to a transaction with that hash.
 */
async function bytesFromNode(env: TestEnv, blockHash: string, hash: string): Promise<Uint8Array> {
  const rpcUrl = env.nodeUrl.replace(/^ws(s?):/, 'http$1:');
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'chain_getBlock', params: [`0x${blockHash}`] }),
  });
  const json = (await res.json()) as { result?: { block: { extrinsics: string[] } } };
  if (!json.result) throw new Error(`the node has no block 0x${blockHash}`);
  for (const hex of json.result.block.extrinsics) {
    const b = Buffer.from(bare(hex), 'hex');
    try {
      const [, body] = compact(b, 0);
      if ((b[body]! & 0x80) !== 0) continue; // signed: governance calls only
      const [len, start] = compact(b, body + 3); // version byte, pallet index, call index
      const bytes = b.subarray(start, start + len);
      if (bytes.length !== len) continue;
      const tx = ledger.Transaction.deserialize('signature', 'proof', 'binding', bytes);
      if (tx.transactionHash() === hash) return new Uint8Array(bytes);
    } catch {
      // Not a Midnight transaction.
    }
  }
  throw new Error(`no extrinsic of block 0x${blockHash} carries transaction ${hash}`);
}

/** An included transaction: what UmbraDB stores of it, its bytes from the node, and the ledger parameters of the block
 *  before the one that holds it. */
export interface IncludedTx extends StoredTx {
  raw: Uint8Array;
  /** The ledger parameters in force after the block before it, hex without `0x`. */
  parametersBefore: string;
}

export async function includedTx(env: TestEnv, identifier: string): Promise<IncludedTx> {
  const t = await waitForTx(env, { identifier });
  const raw = await bytesFromNode(env, t.blockHash, t.hash);
  const p = await getJson<{ parameters: string }>(env, `/chain/parameters?height=${t.height - 1}`);
  return { ...t, raw, parametersBefore: bare(p.parameters) };
}
