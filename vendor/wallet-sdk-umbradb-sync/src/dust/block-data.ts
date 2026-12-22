/**
 * The Dust service's `blockData` from UmbraDB: the block a transaction is priced at (its ledger parameters, time and
 * Dust roots). The SDK's own read asks the midnight-indexer (`BlockHash`); this one never does.
 *
 * - All ten fields describe one block. With the shielded part, the newest block is the newest one both sync modules
 *   have a manifest of (a manifest can trail UmbraDB's head by a block): the two latest manifests are read, the lower
 *   height is taken, and the block and the ledger parameters are read at it. Without it, the newest block is the Dust
 *   manifest's. A manifest of another block is not used.
 * - An older height is asked by the SDK only to date a spend it was given no time for, which this package never lets
 *   happen (`dating.ts`). Inside UmbraDB's manifest window it is read like the newest block; once it left the window,
 *   the Dust roots and sizes are the ones the wallet's last Dust pass kept, and the zswap tree size is the shielded
 *   part's when its last pass is of the same block.
 * - What UmbraDB cannot give for an older height (it serves no tree size or root of a block outside the manifest
 *   window) is not made up: the read fails, and is counted.
 */
import * as ledger from '@midnightntwrk/ledger-v9';
import { Effect, Either } from 'effect';
import type * as V2 from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import { WalletError } from '@midnightntwrk/wallet-sdk-dust-wallet/v2';
import { ProtocolVersion } from '@midnightntwrk/wallet-sdk-abstractions';
import { ScaleBigInt } from '@midnightntwrk/wallet-sdk-address-format';
import { LedgerParametersCodec } from '@midnightntwrk/wallet-sdk-capabilities/codecs';
import type { UmbraConnection } from '../connection.js';
import { type Manifest, parseManifest, type SyncModule, treeSize } from '../private/lib/umbradb.js';
import { rootOf } from '../private/state/collapsed.js';

type Service = V2.SyncService.SyncService<V2.CoreWallet, ledger.DustSecretKey, unknown>;
/** The Dust service's block read, as the SDK declares it. */
export type BlockDataRead = Service['blockData'];
export type BlockData = Effect.Effect.Success<ReturnType<BlockDataRead>>;
type Codecs = NonNullable<V2.SyncService.DefaultSyncConfiguration['ledgerParametersCodecs']>;

/** Block reads answered from UmbraDB, and reads of an older height UmbraDB no longer serves (they fail). */
export interface BlockDataReads {
  umbradb: number;
  refused?: number;
  /** Why the last read of an older height failed. */
  lastRefusal?: string;
}

/** The codecs the SDK reads a block's ledger parameters with when the configuration names none. */
const defaultCodecs: Codecs = Either.getOrThrow(
  LedgerParametersCodec.makeCodecs([
    {
      sinceVersion: ProtocolVersion.MinSupportedVersion,
      codec: LedgerParametersCodec.fromDeserializer((bytes: Uint8Array) => ledger.LedgerParameters.deserialize(bytes)),
    },
  ]),
);

const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();
/** A sync module's area: the first part of its routes. */
const areaOf = (module: SyncModule): 'shielded' | 'dust' => (module === 'mod-shielded' ? 'shielded' : 'dust');

/**
 * A tree root as the SDK compares it with the wallet's own (`dustTreeRoots`): SCALE compact, bare lowercase hex, the
 * midnight-indexer's encoding.
 */
export const rootText = (root: bigint): string => ScaleBigInt.encode(root).toString('hex');

/** A block's header fields. */
interface BlockAt {
  readonly height: number;
  readonly hash: string;
  readonly timeMs: number;
  readonly protocolVersion: number;
}

/** A block's Dust trees. */
interface DustTrees {
  readonly commitmentRoot: bigint;
  readonly generationRoot: bigint;
  readonly commitmentSize: number;
  readonly generationSize: number;
}

/**
 * The `zswapEndIndex` of a block when the shielded part does not sync: the Dust wallet never reads it, and the SDK's own
 * simulator sync fills it with the same value.
 */
const NO_ZSWAP_SIZE = 1;

/** Makes the `blockData` of a connection. Every read is UmbraDB's; one it cannot answer fails. */
export const makeUmbraBlockData = (
  connection: UmbraConnection,
  configuration: { readonly ledgerParametersCodecs?: Codecs | undefined },
  reads: BlockDataReads = { umbradb: 0 },
): BlockDataRead => {
  const withShielded = connection.options.shielded;
  const base = connection.options.umbradbUrl;
  const codecs = configuration.ledgerParametersCodecs ?? defaultCodecs;

  const get = async (path: string): Promise<{ status: number; text: string }> => {
    const response = await connection.fetch(base + path, { signal: AbortSignal.timeout(20_000) });
    return { status: response.status, text: await response.text() };
  };

  /** A module's manifest of a height; `undefined` when the height is not in the server's window (not yet, or no more). */
  const manifestOf = async (module: SyncModule, height: number): Promise<Manifest | undefined> => {
    const { status, text } = await get(`/${areaOf(module)}/${height}/manifest`);
    if (status === 409 || status === 410) return undefined;
    if (status !== 200) throw new Error(`UmbraDB answered ${status} on ${module}'s manifest of ${height}`);
    const manifest = parseManifest(module, text);
    if (manifest.height !== height) throw new Error(`${module}'s manifest of ${height} is of ${manifest.height}`);
    if (manifest.genesis !== connection.genesis) throw new Error(`${module}'s manifest is of another chain`);
    return manifest;
  };

  /** The ledger parameters in force at a height, decoded with the codec of the block's protocol version. */
  const parametersOf = async (at: BlockAt): Promise<ledger.LedgerParameters> => {
    const answer = await connection.getJson<{ height: string; parameters: string }>(
      `/chain/parameters?height=${at.height}`,
    );
    if (Number(answer.height) !== at.height || typeof answer.parameters !== 'string')
      throw new Error(`UmbraDB's ledger parameters of ${at.height} are of ${answer.height}`);
    return Either.getOrThrowWith(
      LedgerParametersCodec.decode(
        codecs,
        ProtocolVersion.ProtocolVersion(BigInt(at.protocolVersion)),
        bare(answer.parameters),
      ),
      (error) => new Error(error.message),
    );
  };

  const blockOf = async (height: number): Promise<BlockAt> => {
    const { block } = await connection.getJson<{
      block: { height: string; hash: string; blockTime: string; protocolVersion: number };
    }>(`/chain/block?height=${height}`);
    if (Number(block.height) !== height) throw new Error(`UmbraDB's block ${height} is of ${block.height}`);
    return {
      height,
      hash: bare(block.hash),
      timeMs: Date.parse(block.blockTime),
      protocolVersion: block.protocolVersion,
    };
  };

  const made = (
    at: BlockAt,
    ledgerParameters: ledger.LedgerParameters,
    zswapSize: number,
    dust: DustTrees,
  ): BlockData => {
    if (!Number.isFinite(at.timeMs)) throw new Error(`UmbraDB's block ${at.height} has no readable time`);
    return {
      height: at.height,
      hash: at.hash,
      protocolVersion: at.protocolVersion,
      ledgerParameters,
      timestamp: new Date(at.timeMs),
      zswapEndIndex: zswapSize,
      dustCommitmentEndIndex: dust.commitmentSize,
      dustGenerationEndIndex: dust.generationSize,
      dustCommitmentMerkleTreeRoot: rootText(dust.commitmentRoot),
      dustGenerationMerkleTreeRoot: rootText(dust.generationRoot),
    };
  };

  const dustOf = (manifest: Manifest): DustTrees => ({
    commitmentRoot: rootOf(manifest.names['paths']!.root!),
    generationRoot: rootOf(manifest.names['generation-paths']!.root!),
    commitmentSize: treeSize(manifest, 'paths'),
    generationSize: treeSize(manifest, 'generation-paths'),
  });

  /** What UmbraDB serves of `at` now: the parameters, and each manifest when the block is in its window. */
  const served = async (at: BlockAt) => {
    const [dust, shielded, parameters] = await Promise.all([
      manifestOf('mod-dust', at.height),
      withShielded ? manifestOf('mod-shielded', at.height) : undefined,
      parametersOf(at),
    ]);
    for (const manifest of [dust, shielded])
      if (manifest !== undefined && bare(manifest.blockHash) !== at.hash)
        throw new Error(`UmbraDB's ${manifest.module} manifest and block ${at.height} name two block hashes`);
    return { dust, shielded, parameters };
  };

  /** A module's latest manifest. */
  const latestOf = async (module: SyncModule): Promise<Manifest> => {
    const { status, text } = await get(`/${areaOf(module)}/manifest`);
    if (status !== 200) throw new Error(`UmbraDB answered ${status} on ${module}'s latest manifest`);
    const manifest = parseManifest(module, text);
    if (manifest.genesis !== connection.genesis) throw new Error(`${module}'s manifest is of another chain`);
    return manifest;
  };

  /**
   * The newest block both sync modules have a manifest of. A module's manifest can trail UmbraDB's head by a block for
   * most of a block time (seen on Preprod: the head read five times in 1.6 s never met the Dust manifest), so the block
   * is taken from the manifests, not from the head: the lower of the two latest ones, and the other module's manifest
   * of that height.
   */
  const newest = async (): Promise<BlockData> => {
    if (!withShielded) {
      const dust = await latestOf('mod-dust');
      const at = await blockOf(dust.height);
      if (bare(dust.blockHash) !== at.hash)
        throw new Error(`UmbraDB's mod-dust manifest and block ${at.height} name two block hashes`);
      return made(at, await parametersOf(at), NO_ZSWAP_SIZE, dustOf(dust));
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 400));
      const [dustLatest, shieldedLatest] = await Promise.all([latestOf('mod-dust'), latestOf('mod-shielded')]);
      const height = Math.min(dustLatest.height, shieldedLatest.height);
      const [at, dust, shielded] = await Promise.all([
        blockOf(height),
        dustLatest.height === height ? dustLatest : manifestOf('mod-dust', height),
        shieldedLatest.height === height ? shieldedLatest : manifestOf('mod-shielded', height),
      ]);
      // The lower height left the other module's window between the two reads: read both again.
      if (dust === undefined || shielded === undefined) continue;
      for (const manifest of [dust, shielded])
        if (bare(manifest.blockHash) !== at.hash)
          throw new Error(`UmbraDB's ${manifest.module} manifest and block ${at.height} name two block hashes`);
      return made(at, await parametersOf(at), treeSize(shielded, 'paths'), dustOf(dust));
    }
    throw new Error("UmbraDB's two sync modules did not have a manifest of one block in three reads");
  };

  /** An older block; `{ refused }` names what UmbraDB cannot give of it. */
  const older = async (height: number): Promise<BlockData | { readonly refused: string }> => {
    const at = await blockOf(height);
    const { dust, shielded, parameters } = await served(at);
    const pass = connection.lastPasses.dust;
    const kept = pass !== undefined && pass.height === height && bare(pass.blockHash) === at.hash ? pass : undefined;
    const trees = dust !== undefined ? dustOf(dust) : kept;
    if (trees === undefined)
      return { refused: `block ${height} left UmbraDB's manifest window and is not the wallet's last Dust pass` };
    if (!withShielded) return made(at, parameters, NO_ZSWAP_SIZE, trees);
    const shieldedPass = connection.lastPasses.shielded;
    const zswapSize =
      shielded !== undefined
        ? treeSize(shielded, 'paths')
        : shieldedPass !== undefined && shieldedPass.height === height && bare(shieldedPass.blockHash) === at.hash
          ? shieldedPass.size
          : undefined;
    if (zswapSize === undefined)
      return { refused: `UmbraDB does not serve the zswap tree size of block ${height}: it left the manifest window` };
    return made(at, parameters, zswapSize, trees);
  };

  const failed = (error: unknown): WalletError.WalletError =>
    new WalletError.OtherWalletError({
      message: `UmbraDB block data: ${error instanceof Error ? error.message : String(error)}`,
      cause: error,
    });

  return (height?: number) =>
    height === undefined
      ? Effect.tap(Effect.tryPromise({ try: newest, catch: failed }), () => Effect.sync(() => void reads.umbradb++))
      : Effect.flatMap(Effect.tryPromise({ try: () => older(height), catch: failed }), (block) => {
          if (!('refused' in block)) {
            reads.umbradb++;
            return Effect.succeed(block);
          }
          reads.refused = (reads.refused ?? 0) + 1;
          reads.lastRefusal = block.refused;
          return Effect.fail(failed(new Error(block.refused)));
        });
};

/**
 * The facade's `fetchBlockData` (validation's newest block), from UmbraDB: so no SDK default that reads the
 * midnight-indexer is left in a facade built with this package.
 */
export const makeUmbraBlockDataFetcher =
  (
    connection: UmbraConnection,
    configuration: { readonly ledgerParametersCodecs?: Codecs | undefined } = {},
  ): (() => Promise<{
    hash: string;
    height: number;
    protocolVersion: number;
    ledgerParameters: ledger.LedgerParameters;
    timestamp: Date;
  }>) =>
  async () => {
    const block = await Effect.runPromise(makeUmbraBlockData(connection, configuration)());
    return {
      hash: block.hash,
      height: block.height,
      protocolVersion: block.protocolVersion,
      ledgerParameters: block.ledgerParameters,
      timestamp: block.timestamp,
    };
  };
