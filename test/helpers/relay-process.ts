// Starts the relay as a child process, as an operator would (`node src/main.ts`), and keeps every log line it writes,
// so tests can check the log order (scenario 3) and that no line carries a secret. Every relay a test starts writes a
// connection log (connection-log.ts): `connectionsOutside` lists any attempt that is not to UmbraDB, the node or the
// relay's proof server.

import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { placesOutside, readConnectionLog, type ConnectionEntry } from './connection-log.ts';
import type { TestEnv } from './env.ts';

const RELAY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface LogLine {
  t: string;
  level: string;
  msg: string;
  [k: string]: unknown;
}

export interface RelayProcess {
  url: string;
  port: number;
  child: ChildProcess;
  /** Every stdout and stderr line, as written. */
  raw: string[];
  /** The stdout lines that parse as JSON. */
  lines: LogLine[];
  status(token?: string): Promise<Record<string, any>>;
  stop(): Promise<number | null>;
  /** The first `/status` whose `umbradb.connect` is `state`, or the last one read when none is within 30 s. */
  connectState(state: string, token?: string): Promise<Record<string, any>>;
  /** The relay's connection attempts that went anywhere but UmbraDB, the node and its proof server. */
  connectionsOutside(): ConnectionEntry[];
}

export interface StartOptions {
  env: TestEnv;
  seed: string;
  extraEnv?: Record<string, string>;
  /** A file the raw log is appended to (evidence). */
  logFile?: string;
  waitSynced?: boolean;
}

export function relayEnv(o: StartOptions): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '/tmp',
    RELAY_MNEMONIC: o.seed,
    RELAY_NETWORK_ID: 'undeployed',
    RELAY_NODE: o.env.nodeUrl,
    RELAY_UMBRADB_URL: o.env.umbradbUrl,
    RELAY_PROOF_SERVER: o.env.relayProofServer,
    RELAY_PORT: '0',
    ...o.extraEnv,
  };
}

const NODE_ARGS = ['--disable-warning=ExperimentalWarning', '--import', './test/helpers/connection-log.ts', 'src/main.ts'];

/** host:port of a URL, the default port written out. */
function placeOf(url: string): string {
  const u = new URL(url);
  const secure = u.protocol === 'https:' || u.protocol === 'wss:';
  return `${u.hostname}:${u.port || (secure ? '443' : '80')}`;
}

/** The places a relay started with `env` may connect to: UmbraDB, the node, its proof server. */
export function allowedPlaces(env: Pick<TestEnv, 'nodeUrl' | 'umbradbUrl' | 'relayProofServer'>): string[] {
  return [placeOf(env.umbradbUrl), placeOf(env.nodeUrl), placeOf(env.relayProofServer)];
}

/**
 * Runs main.ts and resolves with its exit code, its output and its connection attempts, for processes expected to stop
 * by themselves.
 */
export function runRelayToExit(
  env: Record<string, string>,
  timeoutMs = 30_000,
): Promise<{ code: number | null; raw: string[]; connections: ConnectionEntry[] }> {
  const connectionLog = path.join(mkdtempSync(path.join(tmpdir(), 'relay-connections-')), 'connections.jsonl');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, NODE_ARGS, {
      cwd: RELAY_DIR,
      env: { ...env, RELAY_TEST_CONNECTION_LOG: connectionLog },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const raw: string[] = [];
    const onData = (b: Buffer) => raw.push(...b.toString('utf8').split('\n').filter(Boolean));
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`the relay did not exit within ${timeoutMs} ms: ${raw.join(' | ')}`));
    }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      try {
        resolve({ code, raw, connections: readConnectionLog(connectionLog) });
      } catch (e) {
        reject(e);
      }
    });
  });
}

export async function startRelay(o: StartOptions): Promise<RelayProcess> {
  const connectionLog = path.join(mkdtempSync(path.join(tmpdir(), 'relay-connections-')), 'connections.jsonl');
  const child = spawn(process.execPath, NODE_ARGS, {
    cwd: RELAY_DIR,
    env: { ...relayEnv(o), RELAY_TEST_CONNECTION_LOG: connectionLog },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const raw: string[] = [];
  const lines: LogLine[] = [];
  let pending = '';
  let resolvePort: (p: number) => void;
  let rejectPort: (e: Error) => void;
  const portPromise = new Promise<number>((res, rej) => {
    resolvePort = res;
    rejectPort = rej;
  });
  const take = (text: string, stream: string) => {
    pending += text;
    const parts = pending.split('\n');
    pending = parts.pop()!;
    for (const line of parts) {
      if (!line) continue;
      raw.push(line);
      if (o.logFile) appendFileSync(o.logFile, `${line}\n`);
      if (stream !== 'stdout') continue;
      try {
        const j = JSON.parse(line) as LogLine;
        lines.push(j);
        if (j.msg === 'listening') resolvePort(Number(j.port));
      } catch {
        // not JSON: kept in raw
      }
    }
  };
  child.stdout!.on('data', (b: Buffer) => take(b.toString('utf8'), 'stdout'));
  child.stderr!.on('data', (b: Buffer) => take(b.toString('utf8'), 'stderr'));
  const exited = new Promise<number | null>((res) => child.on('exit', (code) => res(code)));
  void exited.then((code) => rejectPort(new Error(`the relay exited (${code}) before listening: ${raw.slice(-5).join(' | ')}`)));

  const late = setTimeout(() => rejectPort(new Error('the relay did not listen within 60 s')), 60_000);
  const port = await portPromise.finally(() => clearTimeout(late));
  const url = `http://127.0.0.1:${port}`;
  const status = async (token?: string) => {
    const res = await fetch(`${url}/status`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    return (await res.json()) as Record<string, any>;
  };
  const proc: RelayProcess = {
    url,
    port,
    child,
    raw,
    lines,
    status,
    stop: async () => {
      if (child.exitCode !== null) return child.exitCode;
      child.kill('SIGTERM');
      return exited;
    },
    connectState: async (state, token) => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const s = await status(token);
        if (s.umbradb?.connect === state || Date.now() > deadline) return s;
        await new Promise((r) => setTimeout(r, 200));
      }
    },
    connectionsOutside: () => placesOutside(readConnectionLog(connectionLog), allowedPlaces(o.env)),
  };
  if (o.waitSynced !== false) {
    const token = o.extraEnv?.RELAY_TOKEN;
    const deadline = Date.now() + 180_000;
    for (;;) {
      const s = await status(token);
      if (s.synced === true) break;
      if (Date.now() > deadline) throw new Error('the relay wallet did not sync within 180 s');
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
  return proc;
}

export function workDir(base: string, name: string): string {
  const d = path.join(base, name);
  mkdirSync(d, { recursive: true });
  return d;
}
