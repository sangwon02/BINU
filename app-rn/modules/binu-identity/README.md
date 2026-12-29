# binu-identity · Expo Module

Hardware-KEK-backed BINU identity keypair storage. Implements the JS-side
`IdentityKeyProvider` interface (`app-rn/src/crypto/normal/identity/`) with
Android Keystore-wrapped `EncryptedSharedPreferences` / iOS Keychain backends.

Spec: [`docs/PROTOCOL_SPEC.md` § 3](../../../docs/PROTOCOL_SPEC.md#3-identity-layer)

## Why

The Phase 1 Signal protocol port needs a single Ed25519 `identity_priv` per
user that

- lives for the lifetime of the install
- signs `signed_prekey` rotations and sender certs
- backs X3DH DH1 (identity_priv → X25519 → DH with peer)
- **never crosses the JS bridge** — signing / DH happen inside the native
  module

`expo-secure-store` stores opaque bytes and always brings them into JS memory
on read — good enough for random device ids, wrong for a lifetime signing key.
This custom module keeps the seed in native memory only, wrapped at rest by a
hardware-backed KEK (Android) or Keychain data protection (iOS).

## Status

**Production (Phase 1 M6 native · shipped).** Kotlin + Swift bodies are the
real thing; the JS layer continues to fall back to `MockIdentityKeyProvider`
(in-memory `@noble` Ed25519) under Expo Go / Jest / before the first
`npx expo run:*` build so existing crypto tests keep passing.

## API

Native module name: `BinuIdentity` (used by
`requireOptionalNativeModule('BinuIdentity')`).

All I/O uses base64 strings so we do not depend on JSI-only Uint8Array
marshalling.

| Method                                            | Purpose                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `ensureIdentityKey(alias): Promise<string>`       | Create the keypair if missing; return `base64(identity_pub · 32B)`.     |
| `getIdentityPub(alias): Promise<string>`          | Read the current `identity_pub`. Rejects if not created.                |
| `sign(alias, messageBase64): Promise<string>`     | Ed25519 sign inside the module. Returns `base64(raw 64B sig, r‖s)`.     |
| `computeDh(alias, peerPubBase64): Promise<string>`| Ed25519 → X25519 conversion + X25519 DH inside the module.              |
| `clearIdentity(alias): Promise<void>`             | Delete the alias. Idempotent.                                           |

## Android · design

### Storage layout

- File: `<app>/shared_prefs/binu.identity.xml`
  (`EncryptedSharedPreferences` · androidx.security).
- Key encryption: AES-256-SIV over the pref keys, AES-256-GCM over values.
- KEK: `MasterKey` (`AndroidKeyStore` alias `_androidx_security_master_key_`),
  AES-256-GCM, backed by **StrongBox** where available (Pixel 3+, Galaxy S22+,
  etc.), otherwise TrustZone TEE. StrongBox is requested best-effort with
  automatic fallback on `StrongBoxUnavailableException`.
- Payload: two entries per alias
  - `<alias>.priv` → base64(32-byte Ed25519 seed)
  - `<alias>.pub`  → base64(32-byte Ed25519 public point)

### Why not native AndroidKeyStore Ed25519 (API 33+)?

Android Keystore's Ed25519 support (API 33+) is (a) fragmented across OEM
KeyMint HALs and (b) does **not** expose Ed25519 → X25519 seed conversion nor
arbitrary scalar multiplication on the resulting X25519 private key. The
Signal protocol we ship requires both (`sign` for signed_prekey + `computeDh`
for X3DH DH1), so a Keystore-native Ed25519 key would still need the seed
extracted to do DH — which Keystore forbids for `PURPOSE_SIGN` keys anyway.

Instead, we keep a single code path across API 24-35: the seed lives
double-encrypted (AES-GCM value, AES-SIV key) inside a file whose KEK never
leaves the TEE. Signing / DH primitives run in-process via Google Tink
(Apache-2.0, Google-audited).

### Curves

- Ed25519 sign: `com.google.crypto.tink.subtle.Ed25519Sign`.
- Pub-from-seed: `Ed25519Sign.KeyPair.newKeyPairFromSeed(seed).publicKey`.
- X25519 DH: `com.google.crypto.tink.subtle.X25519.computeSharedSecret(...)`.
- Ed25519 seed → X25519 priv: SHA-512(seed)[0..32] with RFC 7748 clamp.
  Matches JS-side `@noble/curves` `ed25519.utils.toMontgomerySecret`
  byte-for-byte.

### Zeroization

`ByteArray.fill(0)` is called in `finally` on every seed / scratch buffer:
`ensureIdentityKey`, `sign`, `computeDh`, `readSeed`, `ed25519SeedToX25519Priv`.
Base64 strings live only as long as the encoding / decoding call.

### Build & run

```powershell
cd C:\binu_2\app-rn
npx expo prebuild --clean --platform android
npx expo run:android
```

Dependencies (see `android/build.gradle`):

- `androidx.security:security-crypto:1.1.0-alpha06`
- `com.google.crypto.tink:tink-android:1.13.0`

SDK levels:

- `compileSdk` / `targetSdk` 35
- `minSdk` 26 (Android 8) — Tink primitives + androidx.security both support.

## iOS · design

### Storage layout

- `SecItemAdd` / `SecItemUpdate` / `SecItemCopyMatching` / `SecItemDelete`
  with `kSecClass = kSecClassGenericPassword`.
- `kSecAttrService`: `com.binu.identity.priv` / `com.binu.identity.pub`
  (distinct services so deleting priv does not touch pub and vice versa).
- `kSecAttrAccount`: `<alias>` supplied by the JS caller (default
  `binu.identity.ed25519.v1`).
- `kSecAttrAccessible`: `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
  (available after first unlock; **excluded from encrypted device backups** so
  the seed never migrates to another phone).
- `kSecAttrSynchronizable`: `false` — never uploaded to iCloud Keychain.

  > **Why ThisDeviceOnly (Phase 3).** The module-device credential must not
  > migrate. Plain `AfterFirstUnlock` still rides an iTunes/Finder/iCloud
  > *device backup* to a new phone; the module would then see the same
  > `device_pub` and classify the replacement phone as OWNER, bypassing the
  > CLAIM_OWNER (QR) flow (docs/PHASE3_MODULE_BINDING_FSM.md §5.2). Trade-off:
  > the Signal identity key also stops surviving a phone swap — on par with
  > Android, whose Keystore KEK was never in backups either.

### Secure Enclave trade-off

**Choice: software Ed25519 in Keychain.**

Apple Secure Enclave only supports P-256 (`kSecAttrTokenIDSecureEnclave` is
paired with `kSecAttrKeyTypeECSECPrimeRandom`). Our protocol needs Ed25519
for identity signing and X25519 for X3DH DH1, so we cannot delegate signing
to the Secure Enclave without changing the on-wire type. Options considered:

1. **(chosen)** Software Ed25519 via Apple `CryptoKit`
   (`Curve25519.Signing.PrivateKey`) with the raw 32B seed stored in Keychain
   under `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`. Signing runs
   in-process, not in SE. Confidentiality-at-rest comes from data protection,
   `synchronizable=false`, and the `ThisDeviceOnly` no-migration guarantee.
2. Switch identity to P-256 to use SE. Deviates from the Signal spec (Ed25519
   is the on-wire type in signed prekeys, sender certs, safety-number
   input) — filed as an Open Question in `PROTOCOL_SPEC` § 3.2 / § 20 and
   requires a spec amendment before we adopt it.

### Curves

- Ed25519 keygen / sign: `CryptoKit.Curve25519.Signing.PrivateKey`.
- X25519 DH: `CryptoKit.Curve25519.KeyAgreement.PrivateKey`
  + `sharedSecretFromKeyAgreement(with:)`.
- Ed25519 seed → X25519 priv: `SHA512(seed)[0..32]` with RFC 7748 clamp.
  Matches JS-side `@noble/curves` `ed25519.utils.toMontgomerySecret`
  byte-for-byte.

`SharedSecret.withUnsafeBytes { Data($0) }` copies the 32-byte shared secret
out for base64 encoding. This is unavoidable — the JS side has to consume
the bytes.

### Build & run

```powershell
cd C:\binu_2\app-rn
npx expo prebuild --clean --platform ios
cd ios && pod install && cd ..
npx expo run:ios
```

Podspec (`ios/BinuIdentity.podspec`):

- `s.platforms = { :ios => '15.1', :tvos => '15.1' }` — CryptoKit Curve25519
  requires iOS 13+; we align with the app's baseline SDK.
- `s.dependency 'ExpoModulesCore'`.
- No external CocoaPods — CryptoKit + Security are system frameworks.

## On-device verification checklist

Run these scenarios on a real device after the first `npx expo run:*`.
Copy this list into the PR body and check items off as you go.

1. **Fresh install.** `identityPub()` first call returns a 32-byte base64 pub
   (44 chars, no `=` padding — decoded length 32). No exception.
2. **Persistence.** Kill and relaunch app. `identityPub()` returns the same
   32 bytes as the fresh-install call.
3. **Sign round-trip.** In dev JS, call `sign(alias, msg)` and verify
   with `@noble/curves` `ed25519.verify(sig, msg, pub)` → `true`. Repeat with
   a 1-byte msg, a 1 KB msg, and an empty msg.
4. **DH parity.** Generate a peer X25519 keypair in JS (@noble). Call
   `computeDh(alias, peerPub)` on-device and `x25519(ed25519PrivToX25519(...),
   peerPub)` in JS with the same seed — bytes must match. (For the on-device
   seed you can only compare via the JS-side mock provider.)
5. **Reinstall wipe.** Uninstall the app, reinstall, run — `identityPub()`
   returns a **different** 32 bytes. On iOS this depends on the app's Keychain
   access group; the default (no group) is per-app and cleared on uninstall
   from iOS 10.3+.
6. **Lockout.** On Android, factory reset → re-provision the same account →
   old signatures no longer round-trip (expected: keys wiped with the TEE).
   On iOS, restore the app from a device backup on a **different** device →
   Keychain items do not restore because `synchronizable=false`.
7. **iCloud backup.** Back up device to iCloud, restore on a different device.
   The BINU identity must NOT be present. Confirm with a fresh
   `ensureIdentityKey()` returning a new 32-byte pub.
8. **StrongBox.** On a Pixel 3+ or Galaxy S22+, `adb logcat | grep -i
   strongbox` while calling `ensureIdentityKey()` for the first time. Expect
   at least one `StrongBox` log line from `AndroidKeyStore` during
   `MasterKey.build()`. On a device without StrongBox (older Pixel, most
   emulators), a `StrongBoxUnavailableException` is caught and the module
   silently falls back to TrustZone TEE.
9. **Concurrent access.** Fire `sign` + `computeDh` from JS in
   `Promise.all([...])` five times over. All ten resolve with valid outputs.
10. **Clear + re-ensure.** Call `clearIdentity(alias)` then
    `ensureIdentityKey(alias)` — the new pub must differ from the old.
    Second `clearIdentity(alias)` back-to-back must not throw (idempotent).

## Known limitations

- **Android:** the Ed25519 seed briefly resides in the app process heap
  during sign / DH. The KEK stays in the TEE, so an attacker who reads
  `/data/data/<pkg>/shared_prefs/binu.identity.xml` off the filesystem
  cannot decrypt the seed. Root + heap dump attack surface is documented
  in `PROTOCOL_SPEC` § 3.2 (rationale).
- **Android:** StrongBox is best-effort. On non-supporting hardware you get
  TrustZone TEE, which is still hardware-isolated but attestation semantics
  differ. Verify per PROTOCOL_SPEC § 3.4 (attestation follow-up).
- **iOS:** identity uses software Ed25519, not Secure Enclave P-256 — spec
  deviation tracked in PROTOCOL_SPEC § 3.2 / § 20.
- **iOS:** `Curve25519.KeyAgreement.PublicKey(rawRepresentation:)` will
  throw if `peerPub` is on the small-order subgroup — we surface this as
  `E_BAD_ARG` (invalid peer public key).

## Troubleshooting

| Symptom                                                                        | Likely cause / fix                                                                                                                                                                    |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NativeIdentityKeyProvider: native module 'BinuIdentity' unavailable`           | Running under Expo Go / Jest. Do a dev build (`npx expo run:android`/`ios`). Under Jest this is expected — the mock provider takes over.                                              |
| Android build fails: `Could not find com.google.crypto.tink:tink-android`       | Gradle plugin missing `google()` repo — check `android/build.gradle` (root `allprojects.repositories` should include `google()` and `mavenCentral()`, both are Expo defaults).         |
| Android build fails: `androidx.security:security-crypto` version resolution    | The `1.1.0-alpha06` line is intentional — the `1.0.x` stable line is deprecated by AndroidX for API 33+ StrongBox. If you must downgrade, drop StrongBox by removing the request call. |
| iOS build fails: `Cannot find 'Curve25519' in scope`                            | Ensure `import CryptoKit`. Confirm deployment target ≥ 13.0 (podspec sets 15.1 by default).                                                                                           |
| iOS `computeDh` rejects with `peerPub not a valid X25519 point`                 | The caller passed an Ed25519 public key by mistake. Convert on the JS side first (`ed25519PubToX25519`), or hand it an X25519 pub directly.                                           |
| Android `E_MASTER_KEY` on first launch                                          | AndroidKeyStore locked or corrupt — usually after a `Settings → Reset options → Reset network / bluetooth settings` clearing user credentials. Uninstall + reinstall the app to fix.  |
| iOS `Keychain SecItemAdd failed: OSStatus=-34018`                               | Missing `Keychain Sharing` entitlement in dev; add `entitlements` via `expo-build-properties` or the default Xcode template. `-25300` (`errSecItemNotFound`) is expected on cold read. |
| Signature verify fails but bytes look right                                     | Message must be the **raw** bytes signed on-device; the JS caller must pass `toBase64(rawBytes)`, not `toBase64(hex(rawBytes))`. Double-check the encoding on both sides.              |
| DH result differs from `MockIdentityKeyProvider`                                | The mock uses the same `@noble` `toMontgomerySecret` under the hood — a mismatch means either seed drift (device seed differs from mock seed) or a bug. File it, don't ship it.        |

## Files

```
modules/binu-identity/
├── expo-module.config.json          · autolinking
├── index.ts                         · JS entry (thin passthrough)
├── package.json                     · module manifest
├── README.md                        · this file
├── android/
│   ├── build.gradle                 · Kotlin build config + Tink + androidx.security
│   └── src/main/
│       ├── AndroidManifest.xml
│       └── java/com/binu/identity/BinuIdentityModule.kt
└── ios/
    ├── BinuIdentity.podspec         · CocoaPods spec (iOS 15.1+)
    └── BinuIdentityModule.swift     · CryptoKit + Keychain implementation
```

## Related JS

- `app-rn/src/crypto/normal/identity/identity-key-provider.ts` — the FROZEN
  interface every backend implements.
- `app-rn/src/crypto/normal/identity/native-identity.ts` — TS wrapper.
- `app-rn/src/crypto/normal/identity/mock-identity-provider.ts` — Jest / dev
  fallback.
- `app-rn/src/crypto/normal/identity/keystore-identity-provider.ts` — factory
  and legacy `_testLoad` provider.
- `app-rn/src/crypto/normal/primitives/ed25519.ts` —
  `ed25519PrivToX25519` (SHA-512 clamp) used by the JS mock; the native side
  reproduces the same math.
