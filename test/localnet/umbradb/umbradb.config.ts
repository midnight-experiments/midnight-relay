// UmbraDB for the relay's localnet: the chain of the local node (`undeployed`), every module the relay and its tests
// read, all from block 0, and no mod-shielded, so the tests also show that the relay starts and pays without it.
//   - mod-chain with core-tx-identifiers: the head, blocks, ledger parameters, a transaction by hash or identifier;
//   - mod-unshielded with core-unshielded: the relay wallet's NIGHT;
//   - mod-dust with its four file modules: the relay wallet's Dust, by private sync;
//   - mod-contracts: the counter's state, for the UmbraDB provider in the tests.
// Its settings come from the environment (see ../README.md); the container image sets them.
import {
  CORE_BLOCK_PARSED,
  CORE_CHAIN_EVENTS,
  CORE_CONTRACT_LOGS,
  CORE_CONTRACT_STATES,
  CORE_CONTRACT_TX_STATES,
  CORE_DUST_GENERATIONS,
  CORE_DUST_SPENDS,
  CORE_LEDGER_PARAMETERS,
  CORE_LEDGER_STATE,
  CORE_TX_IDENTIFIERS,
  CORE_TX_RESULTS,
  CORE_UNSHIELDED,
  coreEntry,
  defineConfig,
  MOD_CHAIN,
  MOD_CONTRACTS,
  MOD_DUST,
  MOD_DUST_FIRST_COINS,
  MOD_DUST_GENERATION_PATHS,
  MOD_DUST_PATHS,
  MOD_DUST_SPENDS,
  MOD_UNSHIELDED,
} from "umbradb";

// Node.js's process, declared here so the check needs no @types/node beside the configuration.
declare const process: { readonly env: Readonly<Record<string, string | undefined>> };

const setting = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`set ${name} (test/localnet/README.md)`);
  return value;
};

const dataDir = setting("UMBRADB_DATA_DIR");

export const modules = [
  MOD_CHAIN,
  MOD_CONTRACTS,
  MOD_UNSHIELDED,
  MOD_DUST,
  MOD_DUST_SPENDS,
  MOD_DUST_FIRST_COINS,
  MOD_DUST_PATHS,
  MOD_DUST_GENERATION_PATHS,
];

export default defineConfig({
  history: `${dataDir}/umbradb.history.json`,
  entries: [
    coreEntry({
      start: 0,
      config: {
        network: "undeployed",
        node: setting("UMBRADB_NODE_URL"),
        database: {
          kind: "postgres",
          host: setting("UMBRADB_PG_HOST"),
          port: Number(setting("UMBRADB_PG_PORT")),
          user: "postgres",
          name: "umbradb",
          ssl: "disable",
        },
        listen: { api: setting("UMBRADB_API_LISTEN"), admin: setting("UMBRADB_ADMIN_LISTEN") },
      },
    }),
    CORE_CHAIN_EVENTS.entry({ start: 0, config: {} }),
    CORE_BLOCK_PARSED.entry({ start: 0, config: {} }),
    CORE_TX_IDENTIFIERS.entry({ start: 0, config: {} }),
    CORE_TX_RESULTS.entry({ start: 0, config: {} }),
    CORE_LEDGER_STATE.entry({ start: 0, config: {} }),
    CORE_LEDGER_PARAMETERS.entry({ start: 0, config: {} }),
    CORE_CONTRACT_STATES.entry({ start: 0, config: {} }),
    CORE_CONTRACT_LOGS.entry({ start: 0, config: {} }),
    CORE_CONTRACT_TX_STATES.entry({ start: 0, config: {} }),
    CORE_DUST_SPENDS.entry({ start: 0, config: {} }),
    CORE_DUST_GENERATIONS.entry({ start: 0, config: {} }),
    CORE_UNSHIELDED.entry({ start: 0, config: {} }),
    MOD_CHAIN.entry({ start: 0, config: {} }),
    MOD_CONTRACTS.entry({ start: 0, config: {} }),
    MOD_UNSHIELDED.entry({ start: 0, config: {} }),
    MOD_DUST.entry({ start: 0, config: { folder: `${dataDir}/mod-dust` } }),
    MOD_DUST_SPENDS.entry({ start: 0, config: {} }),
    MOD_DUST_FIRST_COINS.entry({ start: 0, config: {} }),
    MOD_DUST_PATHS.entry({ start: 0, config: {} }),
    MOD_DUST_GENERATION_PATHS.entry({ start: 0, config: {} }),
  ],
});
