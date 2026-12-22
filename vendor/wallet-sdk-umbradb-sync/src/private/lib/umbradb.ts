/**
 * The client-side library of UmbraDB's private sync, vendored from the commit
 * `packages/umbradb-sync/vendor/umbradb/COMMIT` names, through the web wallet's own vendored copy: the table layer, the
 * Merkle library, the date map's reader, the ledger hash helper and the IPIR+SP client layer. The files are in
 * `../vendor/umbradb/` (under `src/` so the package's `rootDir` holds them); `NOTES.md` lists the one-line change three
 * of them carry.
 */

export * from '../vendor/umbradb/private-sync/tables/index.js';
export {
  decodeDateMap,
  dateMapDay,
  dateMapPointer,
  type DateMap,
} from '../vendor/umbradb/private-sync/tables/files/date-map.js';
export {
  degrade,
  GROUP_DEPTH,
  groupLevels,
  groupRootOf,
  GROUP_SIZE,
  NODE_BYTES,
  type GroupRoots,
  type MerklePath,
  merklePath,
  type PathOptions,
  rootFromGroups,
  TREE_DEPTH,
  type TreeHash,
  type TreeId,
  UpperMemo,
} from '../vendor/umbradb/private-sync/merkle/index.js';
export { generationValue, ledgerTreeHash, type LedgerHashFunctions } from '../vendor/umbradb/ledger/merkle-hash.js';
export {
  instantiateIpirClient,
  type IpirClient,
  type IpirRequestState,
  type IpirTableClient,
  IPIR_CLIENT_WASM_SHA256,
} from '../vendor/umbradb/private-sync/ipir-sp/client/index.js';

/**
 * The digest a `.sha256` file of `universal-gpu-reinspire-client` gives (`<hex> <name>`). The wallet loads the IPIR+SP
 * client's WebAssembly that repository ships (`packages/umbradb-sync/vendor/universal-client/ipir-sp-client.wasm`) and
 * checks it against the digest shipped beside it, which the page's build compiles in (and Node reads from the same
 * folder), in place of the client layer's own ({@link IPIR_CLIENT_WASM_SHA256}, the build UmbraDB commits).
 */
export function shippedDigest(text: string): string {
  const hex = text.trim().split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`not a SHA-256 digest file: ${JSON.stringify(text.slice(0, 80))}`);
  return hex;
}
