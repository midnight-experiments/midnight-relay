// Entry point. The configuration is read (and the bind address checked) before anything else; the egress guard is
// installed before the wallet SDK and the sync package are loaded, so every request they make goes through it.
// The HTTP server starts before the wallet connects to UmbraDB: until it is synced, /status says why and the other
// routes answer 503.

import { ConfigError, loadConfig, originOf, type RelayConfig } from './config.ts';
import { installEgress } from './egress.ts';
import { policyStatus } from './fee-policy.ts';
import { errorText, log } from './log.ts';

let cfg: RelayConfig;
try {
  cfg = loadConfig();
} catch (e) {
  log('error', 'configuration refused', { error: e instanceof ConfigError ? e.message : errorText(e) });
  process.exit(2);
}

installEgress(cfg);
const { FatalStartError, RelayWallet } = await import('./wallet.ts');
const { startServer } = await import('./server.ts');

process.on('unhandledRejection', (e) => log('error', 'unhandled rejection', { error: errorText(e) }));

log('info', 'starting', {
  networkId: cfg.networkId,
  node: originOf(cfg.nodeWsUrl),
  proofServer: originOf(cfg.proofServerUrl),
  tokenRequired: cfg.token !== undefined,
  corsOrigins: cfg.corsOrigins,
  txTtlMs: cfg.txTtlMs,
  dustWaitMs: cfg.dustWaitMs,
  feePolicy: policyStatus(cfg.feePolicy),
});

const wallet = new RelayWallet(cfg);
cfg.seed.fill(0);
const server = await startServer(cfg, wallet);

let stopping = false;
async function stop(signal: string, code = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  log('info', 'stopping', { signal });
  await server.close().catch(() => undefined);
  await wallet.close().catch((e: unknown) => log('warn', 'wallet close failed', { error: errorText(e) }));
  log('info', 'stopped');
  process.exit(code);
}
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));

wallet.start((error) => {
  log('error', 'the connection to UmbraDB ended: the relay stops, and a new start syncs again', { code: error.code, error: error.message });
  void stop('connection ended', 1);
}).catch((e: unknown) => {
  if (e instanceof FatalStartError) {
    log('error', 'UmbraDB refused: the relay stops', { code: e.code, error: e.message });
    void stop('fatal start', 2);
    return;
  }
  log('error', 'the wallet did not start', { error: errorText(e) });
  void stop('wallet start failed', 1);
});
