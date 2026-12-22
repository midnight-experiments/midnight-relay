import type { ContractAddress, IntentHash, RawTokenType } from "@midnight-ntwrk/midnight-js-protocol/v9";
import {
  FailEntirely,
  FailFallible,
  type FinalizedTxRead,
  type FinalizedTxRecord,
  type LedgerTransaction,
  type ReadMethod,
  SegmentFail,
  type SegmentStatus,
  SegmentSuccess,
  SucceedEntirely,
  type TxStatus,
  type UnshieldedUtxo,
  type UnshieldedUtxos,
} from "@midnight-ntwrk/midnight-js-types";

import { eraOf } from "./era.ts";
import { UmbraDBProviderError } from "./errors.ts";
import { plainHex } from "./hex.ts";
import { addressFromKey, ContractDeploy, Transaction } from "./ledger.ts";
import { packPosition } from "./positions.ts";
import type { Outcome, TransactionRow } from "./routes.ts";

const decode = (handle: LedgerTransaction<"Finalized", "v9">) => handle.deserialize({ v9: Transaction });

/** A finalized ledger 9 transaction, decoded with midnight-js's ledger copy. */
export type DecodedTransaction = ReturnType<typeof decode>;

/** A transaction submitted through `keepSubmissions`, kept in memory for the provider's life. */
export type KeptSubmission = {
  /** The id the wrapped `MidnightProvider` returned for it. */
  readonly txId: string;
  /** The handle that was submitted; a record of this transaction carries it as `tx`. */
  readonly handle: LedgerTransaction<"Finalized", "v9">;
  readonly transaction: DecodedTransaction;
  /** `transactionHash()`, hex without `0x`. */
  readonly hash: string;
  readonly identifiers: readonly string[];
  /** The contract addresses its deploys create. */
  readonly deployAddresses: readonly string[];
  /**
   * The head height the provider last read before the submission. A row of the transaction route at or below it is a
   * different transaction with the same hash: the submitted one cannot be in a block that existed before it was sent.
   */
  readonly headHeight: number;
};

/**
 * Decodes a finalized handle before it is submitted. A handle that is not a ledger 9 transaction fails here, before
 * anything reaches the network.
 */
export const decodeSubmission = (
  handle: LedgerTransaction<"Finalized">,
): { readonly handle: LedgerTransaction<"Finalized", "v9">; readonly transaction: DecodedTransaction } => {
  const transaction = handle.deserialize({ v9: Transaction });
  if (handle.era !== "v9") {
    throw new UmbraDBProviderError(`a ${handle.era} transaction cannot be kept; the provider keeps ledger 9 transactions`);
  }
  return { handle: handle as LedgerTransaction<"Finalized", "v9">, transaction };
};

export const deployAddressesOf = (transaction: DecodedTransaction): string[] => {
  const addresses: string[] = [];
  for (const intent of transaction.intents?.values() ?? []) {
    for (const action of intent.actions) if (action instanceof ContractDeploy) addresses.push(plainHex(action.address));
  }
  return addresses;
};

const STATUS: Readonly<Record<Outcome, TxStatus>> = {
  success: SucceedEntirely,
  partial: FailFallible,
  failure: FailEntirely,
};

const segmentStatusMapOf = (row: TransactionRow): Map<number, SegmentStatus> | undefined => {
  if (row.outcome !== "partial" || row.segments === null) return undefined;
  return new Map(row.segments.map((s) => [s.segment, s.success ? SegmentSuccess : SegmentFail]));
};

/**
 * The unshielded outputs a kept transaction created and the inputs it spent: guaranteed offers unless the whole
 * transaction failed, and a fallible offer only when its segment is known to have succeeded.
 */
const unshieldedOf = (
  transaction: DecodedTransaction,
  status: TxStatus,
  segmentStatus: Map<number, SegmentStatus> | undefined,
): UnshieldedUtxos => {
  const created: UnshieldedUtxo[] = [];
  const spent: UnshieldedUtxo[] = [];
  if (status === FailEntirely) return { created, spent };
  for (const [segment, intent] of transaction.intents ?? new Map()) {
    const intentHash = intent.intentHash(segment) as IntentHash;
    const fallibleApplied = status === SucceedEntirely || segmentStatus?.get(segment) === SegmentSuccess;
    for (const offer of [intent.guaranteedUnshieldedOffer, fallibleApplied ? intent.fallibleUnshieldedOffer : undefined]) {
      if (offer === undefined) continue;
      for (const output of offer.outputs) {
        created.push({ owner: output.owner as ContractAddress, intentHash, tokenType: output.type as RawTokenType, value: output.value });
      }
      for (const input of offer.inputs) {
        spent.push({
          owner: addressFromKey(input.owner) as ContractAddress,
          intentHash: input.intentHash as IntentHash,
          tokenType: input.type as RawTokenType,
          value: input.value,
        });
      }
    }
  }
  return { created, spent };
};

const timestampOf = (row: TransactionRow): number => {
  const ms = Date.parse(row.blockTime);
  if (Number.isNaN(ms)) throw new UmbraDBProviderError(`the transaction route gave blockTime ${JSON.stringify(row.blockTime)}, not an RFC 3339 time`);
  return ms;
};

/**
 * A finalized-transaction record from a transaction route row: the row's hash and identifiers (none where the server
 * stored none). A transaction the provider kept gives its id, and, when the stored transaction is the one submitted
 * (same hash), its handle as `tx` and its unshielded effects. A submitter that balanced it again stored another
 * transaction: its record has no `tx` and no unshielded effects, as does any transaction the provider did not keep,
 * whose `txId` is "". Fees are placeholders for every record.
 */
export const buildRecord = (
  row: TransactionRow,
  source: { readonly kept: KeptSubmission } | { readonly txHash: string },
  method: ReadMethod,
): FinalizedTxRead => {
  const keptSource = "kept" in source ? source.kept : undefined;
  /** The kept submission when the stored transaction is the one submitted. */
  const kept = keptSource !== undefined && keptSource.hash === row.hash ? keptSource : undefined;
  const era = eraOf(row.protocolVersion, `${method}'s transaction at height ${row.height}`);
  const status = STATUS[row.outcome];
  const segmentStatusMap = segmentStatusMapOf(row);
  const base: FinalizedTxRecord = {
    status,
    txId: keptSource?.txId ?? "",
    identifiers: row.identifiers ?? [],
    txHash: row.hash,
    blockHash: row.blockHash,
    blockHeight: row.height,
    blockTimestamp: timestampOf(row),
    blockAuthor: null,
    indexerId: packPosition(row.height, row.txIndex, "txIndex"),
    protocolVersion: row.protocolVersion,
    fees: { paidFees: "0", estimatedFees: "0" },
    segmentStatusMap,
    unshielded: kept === undefined ? { created: [], spent: [] } : unshieldedOf(kept.transaction, status, segmentStatusMap),
  };
  if (era === "v9") return kept === undefined ? { ...base, era } : { ...base, era, tx: kept.handle };
  // A kept handle is a ledger 9 one; given beside a v8 era, midnight-js's own handle check refuses the record.
  return kept === undefined
    ? { ...base, era }
    : { ...base, era, tx: kept.handle as unknown as LedgerTransaction<"Finalized", "v8"> };
};
