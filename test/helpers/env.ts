// The localnet the tests run against. Either every TEST_* URL is set (a container on the compose network uses the
// service names), or AA00083_RUN_ENV names the localnet's run.env and the URLs are its 127.0.0.1 ports (a host run).
// TEST_FIXTURES_DIR is required either way; with neither set, the suites that need a localnet skip.

import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface TestEnv {
  nodeUrl: string;
  indexerHttp: string;
  indexerWs: string;
  relayProofServer: string;
  userProofServer: string;
  /** The compiled test fixtures (the counter contract, Compact 0.36.1), with a node_modules link to the relay's. */
  fixturesDir: string;
  /** Where the relay keeps its wallet state and the tests their logs. */
  workDir: string;
}

function runEnvPorts(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && m[1]!.endsWith('_PORT')) out.set(m[1]!, m[2]!);
  }
  return out;
}

export function localnet(): TestEnv | undefined {
  const e = process.env;
  if (!e.TEST_NODE_URL && !e.AA00083_RUN_ENV) return undefined;
  if (!e.TEST_FIXTURES_DIR) throw new Error('set TEST_FIXTURES_DIR to the compiled counter fixtures (see test/localnet/README.md)');
  const dirs = {
    fixturesDir: e.TEST_FIXTURES_DIR,
    workDir: e.TEST_WORK_DIR ?? path.join(tmpdir(), 'midnight-relay-tests'),
  };
  if (e.TEST_NODE_URL) {
    return {
      nodeUrl: e.TEST_NODE_URL,
      indexerHttp: e.TEST_INDEXER_HTTP!,
      indexerWs: e.TEST_INDEXER_WS!,
      relayProofServer: e.TEST_RELAY_PROOF_SERVER!,
      userProofServer: e.TEST_USER_PROOF_SERVER!,
      ...dirs,
    };
  }
  const runEnv = e.AA00083_RUN_ENV!;
  const p = runEnvPorts(runEnv);
  const port = (name: string) => {
    const v = p.get(name);
    if (!v) throw new Error(`${runEnv} has no ${name}`);
    return v;
  };
  return {
    nodeUrl: `ws://127.0.0.1:${port('AA00083_NODE_PORT')}`,
    indexerHttp: `http://127.0.0.1:${port('AA00083_INDEXER_PORT')}/api/v4/graphql`,
    indexerWs: `ws://127.0.0.1:${port('AA00083_INDEXER_PORT')}/api/v4/graphql/ws`,
    relayProofServer: `http://127.0.0.1:${port('AA00083_PROOF_PORT')}`,
    userProofServer: `http://127.0.0.1:${port('AA00083_USER_PROOF_PORT')}`,
    ...dirs,
  };
}

/** The localnet's genesis-funded wallet seed (the standard Midnight localnet genesis seed). */
export const GENESIS_SEED = '0000000000000000000000000000000000000000000000000000000000000001';
