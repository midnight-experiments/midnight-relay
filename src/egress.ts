// Where the relay may connect: UmbraDB, the node and its own proof server, nothing else. `installEgress` wraps the
// global `fetch` and `WebSocket` before the wallet SDK and the sync package are loaded. A request or socket to any other
// place, the midnight-indexer included, is refused before a connection is made and logged by its origin. A request is
// never sent on to where a redirect points: `fetch` follows a redirect without calling the guard again, so every
// request allowed here refuses one. The SDK's node client uses the `ws` package to the node's URL (RELAY_NODE) and
// nothing else.
//
// UmbraDB's requests are counted by area (the first part of the path: chain, dust, unshielded), with bytes up and down;
// a POST is a private call (PIR) and is counted apart. The counts go to /status.

import { log } from './log.ts';

export interface AreaCount {
  requests: number;
  bytesUp: number;
  bytesDown: number;
}

export interface EgressCounts {
  /** UmbraDB's plain reads, by area. */
  umbradb: Record<string, AreaCount>;
  /** UmbraDB's private calls (POST). */
  privateCalls: AreaCount;
  /** UmbraDB sockets opened (topics). */
  umbradbSockets: number;
  node: { requests: number; sockets: number };
  proofServer: { requests: number };
  /** Attempts refused: not UmbraDB, the node or the proof server. */
  refused: number;
}

export const egressCounts: EgressCounts = {
  umbradb: {},
  privateCalls: { requests: 0, bytesUp: 0, bytesDown: 0 },
  umbradbSockets: 0,
  node: { requests: 0, sockets: 0 },
  proofServer: { requests: 0 },
  refused: 0,
};

/** A URL's place: with or without TLS, host and port (the default written out); ws and http (wss and https) are one. */
export function placeOf(url: URL): string {
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  return `${secure ? 'tls' : 'tcp'} ${url.hostname} ${url.port || (secure ? '443' : '80')}`;
}

function urlOf(input: unknown): URL | undefined {
  const raw =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input && typeof input === 'object' && 'url' in input
          ? String((input as { url: unknown }).url)
          : '';
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

function bodyBytes(body: unknown): number {
  if (typeof body === 'string') return Buffer.byteLength(body);
  if (body instanceof Uint8Array) return body.byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  return 0;
}

export class EgressRefused extends TypeError {
  override readonly name = 'EgressRefused';
}

/** Installs the guarded `fetch` and `WebSocket`. Call once, before the SDK is imported. */
export function installEgress(places: { umbradbUrl: string; nodeWsUrl: string; nodeRpcUrl: string; proofServerUrl: string }): void {
  const umbradb = new URL(places.umbradbUrl);
  const umbradbPlace = placeOf(umbradb);
  const umbradbPath = umbradb.pathname.replace(/\/$/, '');
  const nodePlaces = new Set([placeOf(new URL(places.nodeWsUrl)), placeOf(new URL(places.nodeRpcUrl))]);
  const proofPlace = placeOf(new URL(places.proofServerUrl));
  const loggedRefusals = new Set<string>();

  const refuse = (url: URL | undefined, kind: 'request' | 'socket'): never => {
    egressCounts.refused++;
    const origin = url ? url.origin : '[unparsable URL]';
    if (!loggedRefusals.has(origin)) {
      loggedRefusals.add(origin);
      log('error', 'egress refused', { kind, origin, allowed: 'UmbraDB, the node, the proof server' });
    }
    throw new EgressRefused(`the relay connects only to UmbraDB, the node and its proof server, not to ${origin}`);
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = urlOf(input);
    const place = url && placeOf(url);
    if (place === umbradbPlace && url!.pathname.startsWith(umbradbPath)) {
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const area = url!.pathname.slice(umbradbPath.length).split('/')[1] || 'root';
      const count =
        method === 'POST' ? egressCounts.privateCalls : (egressCounts.umbradb[area] ??= { requests: 0, bytesUp: 0, bytesDown: 0 });
      count.requests++;
      count.bytesUp += bodyBytes(init?.body);
      const response = await originalFetch(input, { ...init, redirect: 'error' });
      response
        .clone()
        .arrayBuffer()
        .then(
          (b) => void (count.bytesDown += b.byteLength),
          () => undefined,
        );
      return response;
    }
    if (place !== undefined && nodePlaces.has(place)) egressCounts.node.requests++;
    else if (place === proofPlace) egressCounts.proofServer.requests++;
    else return refuse(url, 'request');
    return originalFetch(input, { ...init, redirect: 'error' });
  }) as typeof fetch;

  const OriginalWebSocket = globalThis.WebSocket;
  class GuardedWebSocket extends OriginalWebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      const url = urlOf(address);
      const place = url && placeOf(url);
      if (place === umbradbPlace) egressCounts.umbradbSockets++;
      else if (place !== undefined && nodePlaces.has(place)) egressCounts.node.sockets++;
      else refuse(url, 'socket');
      super(address, protocols);
    }
  }
  globalThis.WebSocket = GuardedWebSocket as typeof WebSocket;
}
