// Loaded with `node --import ./test/helpers/connection-log.ts` into a relay the tests start: writes one JSON line for
// every TCP connection attempt (`tcp`, host and port, before any answer) and for every fetch (`http`, method, origin
// and path) to the file in RELAY_TEST_CONNECTION_LOG. The tests read it to check that the relay connected only to
// UmbraDB, the node and the proof server (`placesOutside`), the midnight-indexer's placeholder port included. Its first
// line (`start`, with the process id) says it was loaded: a log without it, or no log at all, fails the read, so a
// relay started without the hooks cannot pass for one that connected nowhere.

import { appendFileSync, readFileSync } from 'node:fs';
import net from 'node:net';

const file = process.env.RELAY_TEST_CONNECTION_LOG;

export interface ConnectionEntry {
  kind: 'start' | 'tcp' | 'http';
  host: string;
  port: number;
  method?: string;
  path?: string;
}

function write(entry: ConnectionEntry): void {
  if (file) appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

if (file) {
  write({ kind: 'start', host: '', port: process.pid });
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (first && typeof first === 'object') {
      const o = first as { host?: string; port?: number | string; path?: string };
      if (o.path === undefined) write({ kind: 'tcp', host: o.host ?? 'localhost', port: Number(o.port) });
    } else if (typeof first === 'number' || typeof first === 'string') {
      if (typeof first === 'number' || /^\d+$/.test(first))
        write({ kind: 'tcp', host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(first) });
    }
    return (connect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
  const fetch0 = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    try {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      write({ kind: 'http', host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)), method, path: u.pathname });
    } catch {
      // A URL fetch itself refuses.
    }
    return fetch0(input, init);
  }) as typeof fetch;
}

/** The connection attempts of a log; throws when the log is missing or its process never loaded the hooks. */
export function readConnectionLog(path: string): ConnectionEntry[] {
  const entries = readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ConnectionEntry);
  if (entries[0]?.kind !== 'start') throw new Error(`${path} was not written by connection-log.ts`);
  return entries.filter((e) => e.kind !== 'start');
}

/** The attempts to a host:port outside `allowed` (each `host:port`). */
export function placesOutside(entries: readonly ConnectionEntry[], allowed: readonly string[]): ConnectionEntry[] {
  const ok = new Set(allowed.map((a) => a.toLowerCase()));
  return entries.filter((e) => !ok.has(`${e.host}:${e.port}`.toLowerCase()));
}
