/* Sealed box compatibile con libsodium (crypto_box_seal), come richiesto da GitHub per i secrets.
   Usa tweetnacl (nacl) e blake2b. */
(function (g) {
  g.sealBox = function (message, publicKey) {
    const eph = g.nacl.box.keyPair();
    const nonceIn = new Uint8Array(64);
    nonceIn.set(eph.publicKey, 0); nonceIn.set(publicKey, 32);
    const nonce = g.blake2b(nonceIn, null, 24);
    const box = g.nacl.box(message, nonce, publicKey, eph.secretKey);
    const out = new Uint8Array(32 + box.length);
    out.set(eph.publicKey, 0); out.set(box, 32);
    return out;
  };
})(typeof window !== 'undefined' ? window : globalThis);
