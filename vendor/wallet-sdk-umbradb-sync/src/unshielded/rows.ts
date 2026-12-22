/**
 * Unshielded rows of UmbraDB's `mod-unshielded`, and their conversion to the SDK's per-transaction updates.
 *
 * - A row is one output of the address: where it was created, where it was spent if it was, and its Dust registration
 *   flag (null when the server runs without `core-dust-generations`).
 * - The SDK takes one update per transaction, in chain order, each naming its transaction's hash, block and outcome. Rows
 *   carry no hash, so each transaction's hash, kind, outcome and identifiers are read from UmbraDB's block at the row's
 *   height.
 * - A block's changes from the topic `unshielded.changes` become the same rows: a created output takes the block's
 *   height and time, a spent one is the held row with where it was spent.
 */
import type { UmbraConnection } from '../connection.js';
import type { ChangeRow } from './changes.js';

export interface UnshieldedRow {
  readonly intentHash: string;
  readonly outputNo: number;
  readonly tokenType: string;
  readonly value: string;
  readonly height: string;
  readonly txIndex: number;
  /** RFC 3339, whole seconds. */
  readonly blockTime: string;
  readonly spentHeight: string | null;
  readonly spentTxIndex: number | null;
  readonly registeredForDustGeneration: boolean | null;
}

interface RowsAnswer {
  readonly height: string;
  readonly hash: string;
  readonly outputs: readonly UnshieldedRow[];
  readonly nextCursor: string | null;
}

interface BlockAnswer {
  readonly block: {
    readonly height: string;
    readonly hash: string;
    readonly blockTime: string;
    readonly protocolVersion: number;
    readonly transactions:
      | readonly {
          readonly hash: string;
          readonly txIndex: number;
          readonly kind: 'regular' | 'system';
          readonly outcome: 'success' | 'partial' | 'failure';
          readonly segments: readonly { segment: number; success: boolean }[] | null;
          /** Null below the height `core-tx-identifiers` was turned on at; empty for a system transaction. */
          readonly identifiers: readonly string[] | null;
        }[]
      | null;
  };
}

/** A transaction's position in the SDK's cursor: its height and its index in the block. */
export const POSITION_SHIFT = 2 ** 20;
export const positionOf = (height: number, txIndex: number): number => {
  const position = height * POSITION_SHIFT + txIndex;
  if (
    !Number.isSafeInteger(height) ||
    height < 0 ||
    !Number.isSafeInteger(txIndex) ||
    txIndex < 0 ||
    txIndex >= POSITION_SHIFT ||
    !Number.isSafeInteger(position)
  ) {
    throw new Error(`height ${height} and transaction index ${txIndex} do not make a position`);
  }
  return position;
};

/** A row as UmbraDB must give it; anything else fails the pass. */
function checkRow(row: UnshieldedRow, snapshotHeight: number): void {
  const hex = /^(0x)?[0-9a-fA-F]{64}$/;
  const height = Number(row.height);
  const spent = row.spentHeight === null ? null : Number(row.spentHeight);
  const ok =
    hex.test(row.intentHash) &&
    hex.test(row.tokenType) &&
    /^[0-9]+$/.test(row.value) &&
    Number.isSafeInteger(row.outputNo) &&
    row.outputNo >= 0 &&
    Number.isSafeInteger(height) &&
    height >= 0 &&
    height <= snapshotHeight &&
    Number.isSafeInteger(row.txIndex) &&
    row.txIndex >= 0 &&
    !Number.isNaN(Date.parse(row.blockTime)) &&
    (row.registeredForDustGeneration === null || typeof row.registeredForDustGeneration === 'boolean') &&
    (row.spentHeight === null) === (row.spentTxIndex === null) &&
    (spent === null ||
      (Number.isSafeInteger(spent) &&
        spent <= snapshotHeight &&
        Number.isSafeInteger(row.spentTxIndex) &&
        row.spentTxIndex! >= 0 &&
        (spent > height || (spent === height && row.spentTxIndex! >= row.txIndex))));
  if (!ok) throw new Error(`mod-unshielded gave a malformed row for output ${row.intentHash}#${row.outputNo}`);
}

/** The NIGHT token type: 32 zero bytes. */
const NIGHT = '0'.repeat(64);
const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();
const STATUS = { success: 'SUCCESS', partial: 'PARTIAL_SUCCESS', failure: 'FAILURE' } as const;

export interface UtxoWithMeta {
  readonly utxo: {
    readonly value: bigint;
    readonly owner: string;
    readonly type: string;
    readonly intentHash: string;
    readonly outputNo: number;
  };
  readonly meta: { readonly ctime: Date; readonly registeredForDustGeneration: boolean };
}

/** The decoded shape of the SDK's `UnshieldedUpdate`, as its default capability takes it. */
export interface UnshieldedTransactionUpdate {
  readonly type: 'UnshieldedTransaction';
  readonly status: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
  readonly createdUtxos: readonly UtxoWithMeta[];
  readonly spentUtxos: readonly UtxoWithMeta[];
  readonly transaction: {
    readonly id: number;
    readonly hash: string;
    readonly type: 'RegularTransaction' | 'SystemTransaction';
    readonly protocolVersion: number;
    readonly identifiers?: readonly string[];
    readonly block: { readonly hash: string; readonly height: number; readonly timestamp: Date };
    readonly transactionResult?: {
      readonly status: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS';
      readonly segments: readonly { id: number; success: boolean }[] | null;
    };
  };
}

const keyOf = (row: { readonly intentHash: string; readonly outputNo: number }): string =>
  `${bare(row.intentHash)}#${row.outputNo}`;

export class UnshieldedRows {
  readonly #blocks = new Map<number, Promise<BlockAnswer['block']>>();
  /** The outputs the address holds unspent, by output: where an output a topic message names as spent was created. */
  readonly #held = new Map<string, UnshieldedRow>();
  /** Requests sent to UmbraDB by this reader, for measurements. */
  requests = 0;

  readonly connection: UmbraConnection;
  /** The address as UmbraDB's routes take it (Bech32m). */
  readonly address: string;

  constructor(connection: UmbraConnection, address: string) {
    this.connection = connection;
    this.address = address;
  }

  /** Every row of the address (`outputs`), or the rows changed above `since` (`changes`), and the height they are as of. */
  async read(since: number | undefined): Promise<{ rows: UnshieldedRow[]; height: number }> {
    const rows: UnshieldedRow[] = [];
    let cursor: string | null = null;
    let height = -1;
    let hash = '';
    const seen = new Set<string>();
    do {
      const path: string =
        `/unshielded/${since === undefined ? 'outputs' : 'changes'}?address=${this.address}&limit=1000` +
        (since === undefined ? '' : `&since=${since}`) +
        (cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`);
      this.requests++;
      const answer: RowsAnswer = await this.connection.getJson<RowsAnswer>(path);
      // Every page is of one snapshot: the cursor carries its height.
      const pageHeight = Number(answer.height);
      if (!Number.isSafeInteger(pageHeight) || (height >= 0 && (pageHeight !== height || answer.hash !== hash))) {
        throw new Error(`mod-unshielded changed its snapshot between pages (${height} then ${answer.height})`);
      }
      height = pageHeight;
      hash = answer.hash;
      for (const row of answer.outputs) checkRow(row, pageHeight);
      rows.push(...answer.outputs);
      if (answer.nextCursor !== null && seen.has(answer.nextCursor))
        throw new Error('mod-unshielded repeated a cursor');
      if (answer.nextCursor !== null) seen.add(answer.nextCursor);
      cursor = answer.nextCursor;
    } while (cursor !== null);
    return { rows, height };
  }

  /** Keeps what `rows` say of the outputs held: an unspent one is held, a spent one is not. */
  remember(rows: readonly UnshieldedRow[]): void {
    for (const row of rows) if (row.spentHeight === null) this.#held.set(keyOf(row), row);
    // A NIGHT output, spent or not, is what a first Dust coin was made from: the Dust part ties new Dust by it.
    for (const row of rows)
      if (bare(row.tokenType) === NIGHT)
        this.connection.nightOutputs.add({
          intentHash: row.intentHash,
          outputNo: row.outputNo,
          height: Number(row.height),
          txIndex: row.txIndex,
        });
    for (const row of rows) if (row.spentHeight !== null) this.#held.delete(keyOf(row));
  }

  /**
   * A block's changes from the topic, as rows. Undefined when a spent output is not one this reader holds, or differs
   * from the one held: the block's changes are then read over HTTP, which gives every row whole.
   */
  async fromBlock(
    height: number,
    created: readonly ChangeRow[],
    spent: readonly ChangeRow[],
  ): Promise<UnshieldedRow[] | undefined> {
    const block = await this.#block(height);
    const rows = new Map<string, UnshieldedRow>();
    for (const one of created) {
      rows.set(keyOf(one), {
        intentHash: one.intentHash,
        outputNo: one.outputNo,
        tokenType: one.tokenType,
        value: one.value,
        height: String(height),
        txIndex: one.txIndex,
        blockTime: block.blockTime,
        spentHeight: null,
        spentTxIndex: null,
        registeredForDustGeneration: one.registeredForDustGeneration,
      });
    }
    for (const one of spent) {
      const key = keyOf(one);
      // An output created and spent in this block is in both lists.
      const held = rows.get(key) ?? this.#held.get(key);
      if (held === undefined || held.value !== one.value || bare(held.tokenType) !== bare(one.tokenType))
        return undefined;
      rows.set(key, { ...held, spentHeight: String(height), spentTxIndex: one.txIndex });
    }
    const list = [...rows.values()];
    for (const row of list) checkRow(row, height);
    return list;
  }

  #block(height: number): Promise<BlockAnswer['block']> {
    let block = this.#blocks.get(height);
    if (block === undefined) {
      this.requests++;
      block = this.connection.getJson<BlockAnswer>(`/chain/block?height=${height}`).then((answer) => {
        if (Number(answer.block.height) !== height || Number.isNaN(Date.parse(answer.block.blockTime))) {
          throw new Error(`UmbraDB answered block ${answer.block.height} for ${height}`);
        }
        return answer.block;
      });
      // Bounded: the oldest reads go when the map grows.
      if (this.#blocks.size >= 512) for (const key of [...this.#blocks.keys()].slice(0, 256)) this.#blocks.delete(key);
      this.#blocks.set(height, block);
      // A failed read is not kept.
      block.catch(() => this.#blocks.delete(height));
    }
    return block;
  }

  /**
   * Rows as the SDK's updates above `after` (a position), in chain order. An output listed twice must agree with
   * itself; a transaction UmbraDB's block does not list fails the conversion: nothing is filled in.
   */
  async toUpdates(rows: readonly UnshieldedRow[], after: number): Promise<UnshieldedTransactionUpdate[]> {
    const byKey = new Map<string, UnshieldedRow>();
    for (const row of rows) {
      const key = keyOf(row);
      const held = byKey.get(key);
      if (
        held !== undefined &&
        (held.value !== row.value ||
          held.height !== row.height ||
          held.txIndex !== row.txIndex ||
          held.blockTime !== row.blockTime ||
          held.tokenType !== row.tokenType ||
          (held.spentHeight !== null &&
            row.spentHeight !== null &&
            (held.spentHeight !== row.spentHeight || held.spentTxIndex !== row.spentTxIndex)))
      ) {
        throw new Error(`mod-unshielded listed output ${key} twice with different fields`);
      }
      // The later listing may carry the spend the earlier one lacked.
      byKey.set(key, held === undefined || row.spentHeight !== null ? row : held);
    }

    // Every held NIGHT output of the current Dust era has an explicit flag: a missing one is not read as "not
    // registered".
    const era = this.connection.eraFirstHeight;
    for (const [key, row] of byKey) {
      if (
        row.spentHeight === null &&
        bare(row.tokenType) === NIGHT &&
        Number(row.height) >= era &&
        row.registeredForDustGeneration === null
      ) {
        throw new Error(`UmbraDB gave no Dust registration flag for output ${key} (core-dust-generations not running?)`);
      }
    }

    interface Pending {
      readonly id: number;
      readonly height: number;
      readonly txIndex: number;
      readonly created: UtxoWithMeta[];
      readonly spent: UtxoWithMeta[];
    }
    const txs = new Map<number, Pending>();
    const at = (height: number, txIndex: number): Pending => {
      const id = positionOf(height, txIndex);
      let tx = txs.get(id);
      if (tx === undefined) {
        tx = { id, height, txIndex, created: [], spent: [] };
        txs.set(id, tx);
      }
      return tx;
    };
    for (const row of byKey.values()) {
      const utxo: UtxoWithMeta = {
        utxo: {
          value: BigInt(row.value),
          // As the indexer-synced wallet holds it: the Bech32m address (the SDK's type comment says hexadecimal).
          owner: this.address,
          type: bare(row.tokenType),
          intentHash: bare(row.intentHash),
          outputNo: row.outputNo,
        },
        // The SDK holds an output's creation time in whole seconds.
        meta: {
          ctime: new Date(Math.floor(Date.parse(row.blockTime) / 1000) * 1000),
          registeredForDustGeneration: row.registeredForDustGeneration ?? false,
        },
      };
      at(Number(row.height), row.txIndex).created.push(utxo);
      if (row.spentHeight !== null && row.spentTxIndex !== null)
        at(Number(row.spentHeight), row.spentTxIndex).spent.push(utxo);
    }

    const list = [...txs.values()].filter((t) => t.id > after).sort((a, b) => a.id - b.id);
    const heights = [...new Set(list.map((t) => t.height))];
    for (let k = 0; k < heights.length; k += 32) await Promise.all(heights.slice(k, k + 32).map((h) => this.#block(h)));

    const updates: UnshieldedTransactionUpdate[] = [];
    for (const t of list) {
      const block = await this.#block(t.height);
      const matching = block.transactions?.filter((x) => x.txIndex === t.txIndex) ?? [];
      const tx = matching[0];
      if (
        tx === undefined ||
        matching.length !== 1 ||
        !/^(0x)?[0-9a-fA-F]{64}$/.test(tx.hash) ||
        !(tx.outcome in STATUS) ||
        (tx.kind !== 'regular' && tx.kind !== 'system') ||
        !(tx.identifiers === null || (Array.isArray(tx.identifiers) && tx.identifiers.every((id) => /^(0x)?[0-9a-fA-F]+$/.test(id))))
      ) {
        throw new Error(`UmbraDB's block ${t.height} does not list one well-formed transaction ${t.txIndex}`);
      }
      const status = STATUS[tx.outcome];
      updates.push({
        type: 'UnshieldedTransaction',
        status,
        createdUtxos: t.created,
        spentUtxos: t.spent,
        transaction: {
          id: t.id,
          hash: bare(tx.hash),
          type: tx.kind === 'regular' ? 'RegularTransaction' : 'SystemTransaction',
          protocolVersion: block.protocolVersion,
          ...(tx.identifiers !== null && tx.identifiers.length > 0 ? { identifiers: tx.identifiers.map(bare) } : {}),
          block: { hash: bare(block.hash), height: t.height, timestamp: new Date(Date.parse(block.blockTime)) },
          ...(tx.kind === 'regular'
            ? {
                transactionResult: {
                  status,
                  segments: tx.segments?.map((s) => ({ id: s.segment, success: s.success })) ?? null,
                },
              }
            : {}),
        },
      });
    }
    return updates;
  }
}
