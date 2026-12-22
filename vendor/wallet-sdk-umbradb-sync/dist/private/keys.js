/**
 * The keys the private sync uses, from the SDK's own key objects. Nothing is derived from a mnemonic or a seed here:
 * the caller derives `ZswapSecretKeys` and `DustSecretKey` as the SDK does (`WalletSeeds.fromMasterSeed`, then
 * `ZswapSecretKeys.fromSeed(seeds.shielded)` and `DustSecretKey.fromSeed(seeds.dust)`).
 *
 * The scan needs one value the key objects do not expose directly: the encryption secret key's scalar. It is read from
 * the ledger package's explicit serialization (`yesIKnowTheSecurityImplicationsOfThis_serialize`) and checked against
 * the package's own encryption public key. It is held in memory by the sync object, zeroed by its `close()`, and never
 * logged, stored or sent.
 */
import { equalBytes, fromHex } from './lib/bytes.js';
import { encryptionSecretKeyScalar } from './vendor/universal-client/scan/web/secret-key.js';
/** The shielded sync's keys from the SDK's `ZswapSecretKeys`. Throws when the scalar does not give the public key. */
export function shieldedKeysOf(kernel, zswap) {
    const scanSecret = encryptionSecretKeyScalar(zswap.encryptionSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize());
    if (!equalBytes(kernel.publicKey(scanSecret), fromHex(zswap.encryptionPublicKey, 32))) {
        scanSecret.fill(0);
        throw new Error("the encryption secret key's scalar does not give the ledger's encryption public key");
    }
    return { zswap, coinPublicKey: zswap.coinPublicKey, scanSecret };
}
export function dustKeysOf(dust) {
    return { dust, dustPublicKey: dust.publicKey };
}
