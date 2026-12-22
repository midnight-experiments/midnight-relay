/**
 * Save and restore are not built for the UmbraDB-synced parts: every entry point fails before it reads its input. A
 * snapshot holds a sync position; an indexer-synced position is an event or transaction id, an UmbraDB-synced one is a
 * height, and restoring one as the other would silently skip or replay.
 */
export class NotYetImplementedError extends Error {
  constructor(what: string) {
    super(`${what} is not implemented for a wallet synced from UmbraDB`);
    this.name = 'NotYetImplementedError';
  }
}

/** The wallet class with `restore`, `tryRestore` and `serializeState` failing. Returns the same class. */
export function refuseSaveAndRestore<TClass extends { prototype: object }>(walletClass: TClass, part: string): TClass {
  // Measurement only (test/save-restore-check.ts): lets the SDK's own save and restore through.
  if (process.env['UMBRADB_ALLOW_SAVE_RESTORE'] === '1') return walletClass;
  const statics = walletClass as unknown as Record<string, unknown>;
  for (const name of ['restore', 'tryRestore']) {
    if (typeof statics[name] === 'function') {
      statics[name] = () => {
        throw new NotYetImplementedError(`${part} ${name}()`);
      };
    }
  }
  const prototype = walletClass.prototype as Record<string, unknown>;
  if (typeof prototype['serializeState'] === 'function') {
    prototype['serializeState'] = () => Promise.reject(new NotYetImplementedError(`${part} serializeState()`));
  }
  return walletClass;
}

/**
 * Fails unless the connection's protocol version is in the wallet's ledger 9 range, so the ledger 8 variant never
 * starts.
 */
export function assertLedger9(protocolVersion: bigint, forks: { readonly v9: bigint }, part: string): void {
  if (protocolVersion < forks.v9) {
    throw new Error(
      `${part}: UmbraDB is at protocol version ${protocolVersion}, before the wallet's ledger 9 fork (${forks.v9})`,
    );
  }
}
