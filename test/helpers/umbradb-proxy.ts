// UmbraDB read through a pass-through on this machine that can change, refuse or hold its answers.

import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * UmbraDB's answers as they are; 503 for each route `down` matches; with `upgraded`, the next protocol version. An
 * answer to a route `held` matches is given once `held` is undefined again.
 */
export async function passThrough(umbradbUrl: string) {
  const state: { down: RegExp | undefined; held: RegExp | undefined; upgraded: boolean } = { down: undefined, held: undefined, upgraded: false };
  const target = new URL(umbradbUrl);
  const server: Server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    if (state.down?.test(req.url!)) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'not-ready', message: 'down for this test' } }));
      return;
    }
    while (state.held?.test(req.url!)) await delay(50);
    const answer = await fetch(new URL(req.url!, target), {
      method: req.method!,
      ...(parts.length > 0 ? { body: Buffer.concat(parts), headers: { 'content-type': req.headers['content-type'] ?? 'application/json' } } : {}),
    });
    const headers: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      if (!/^(content-length|content-encoding|transfer-encoding|connection|keep-alive)$/.test(name)) headers[name] = value;
    });
    let body = Buffer.from(await answer.arrayBuffer());
    if (state.upgraded && req.url!.startsWith('/chain/')) {
      body = Buffer.from(body.toString('utf8').replace(/"protocolVersion":(\d+)/g, (_, version: string) => `"protocolVersion":${Number(version) + 100}`));
    }
    res.writeHead(answer.status, headers).end(body);
  });
  // The topics socket, byte for byte.
  server.on('upgrade', (req, socket, head) => {
    const upstream = connect(Number(target.port), target.hostname, () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.reduce((text, part, i) => text + part + (i % 2 ? '\r\n' : ': '), '')}\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    for (const side of [socket, upstream]) side.on('error', () => (socket.destroy(), upstream.destroy()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { state, server, url: `http://127.0.0.1:${address.port}` };
}
