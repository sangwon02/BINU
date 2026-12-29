/**
 * Default `RespondPrekeyMaterialProvider` factory · Phase 1 M9 refactor.
 *
 * When Bob receives a first-time envelope from Alice, X3DH respond needs:
 *   • bobIdentityPub (Ed25519) — for AD binding and sender cert cross-check.
 *   • bobSignedPrekeyPriv / bobSignedPrekeyPub (X25519) — for DH1 and DH3.
 *
 * `bobIdentityPriv` is *deliberately absent*: the priv seed lives inside
 * Android Keystore / iOS Keychain via the `BinuIdentity` native module and
 * never enters JS. `respondInboundSession` obtains the DH2 contribution
 * (`x25519(bob_id_priv_x, ek_pub)`) via `identityProvider.dh(peerPub)` inside
 * the TEE.
 *
 * This helper wires the `PrekeyStore.loadCurrentSignedPrekey()` slot into the
 * shape `normal-message-ws` and `normal-group-ws` consume. It returns fresh
 * copies of the signed prekey priv/pub bytes so downstream code may zeroize
 * without corrupting the store.
 */

import type { PrekeyStore } from '@/crypto/normal/prekeys';

import type { RespondPrekeyMaterialProvider } from './normal-message-ws';

export interface BuildDefaultRespondPrekeyMaterialInput {
  identityPub: Uint8Array;
  prekeyStore: PrekeyStore;
}

/**
 * Build a default `RespondPrekeyMaterialProvider` backed by the crypto store's
 * `identityPub` (cached at bootstrap) and the app's `PrekeyStore`
 * (current signed prekey slot).
 */
export function buildDefaultRespondPrekeyMaterial(
  input: BuildDefaultRespondPrekeyMaterialInput,
): RespondPrekeyMaterialProvider {
  return {
    loadRespondMaterial: async () => {
      const spk = await input.prekeyStore.loadCurrentSignedPrekey();
      if (spk === null) {
        throw new Error(
          'respond-prekey-material: no current signed prekey · bootstrap not complete?',
        );
      }
      // Return fresh copies · downstream fill(0)s the priv sample without
      // wrecking the store's canonical copy.
      return {
        bobIdentityPub: new Uint8Array(input.identityPub),
        bobSignedPrekeyPriv: new Uint8Array(spk.privateKey),
        bobSignedPrekeyPub: new Uint8Array(spk.publicKey),
      };
    },
  };
}
