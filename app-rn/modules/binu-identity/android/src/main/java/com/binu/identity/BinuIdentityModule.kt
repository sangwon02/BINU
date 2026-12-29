package com.binu.identity

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import com.google.crypto.tink.subtle.Ed25519Sign
import com.google.crypto.tink.subtle.X25519
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * BinuIdentityModule · Android backend for BINU identity_priv (Ed25519).
 * Wire spec: PROTOCOL_SPEC § 3.2 (Android).
 *
 * ## Signal-equivalent design
 *
 * The 32-byte Ed25519 seed is encrypted at rest with **AES-256-GCM**, whose
 * key (KEK) is generated and held **inside AndroidKeyStore** — hardware
 * backed (TEE / StrongBox best-effort), non-extractable. The ciphertext + IV
 * are stored in a plain SharedPreferences file. This matches the Signal
 * Android pattern (see Signal-Android · `AndroidKeyStoreCipherProvider` /
 * `EncryptedPreferences`) and avoids the abandoned
 * `androidx.security:security-crypto:1.1.0-alpha06` (last updated 2022 · no
 * stable release · Tink primitives clash with Samsung's crypto stack on Galaxy
 * A24 / One UI 6, causing `EncryptedSharedPreferences.create` to throw).
 *
 * ### At-rest layout
 *
 * ```
 * AndroidKeyStore
 *   └─ alias "binu.master.<userAlias>"   AES-256-GCM · TEE / StrongBox
 *
 * SharedPreferences file "binu.identity"  (plain XML · ciphertext-only)
 *   ├─ "<userAlias>.priv.iv"  base64(12B GCM IV)
 *   ├─ "<userAlias>.priv.ct"  base64(seed ciphertext ‖ 16B GCM tag)
 *   └─ "<userAlias>.pub"      base64(32B Ed25519 pub)
 * ```
 *
 * The KEK is created with `setRandomizedEncryptionRequired(true)`, which forces
 * the JCA provider to generate a **fresh IV per encryption** — reusing an IV
 * with the same key throws `InvalidAlgorithmParameterException`. We call
 * `cipher.init(ENCRYPT_MODE, key)` with no IV so the platform assigns one, then
 * persist `cipher.iv` alongside the ciphertext.
 *
 * ### In-memory hygiene
 *
 * The seed is materialised only during `sign` / `computeDh`, then zero-filled
 * via `ByteArray.fill(0)` in a `finally` block. This mirrors Signal's own
 * `byte[]` handling — the seed is never held on a long-lived reference.
 *
 * ### Ed25519 / X25519 math
 *
 * We use Google Tink's `Ed25519Sign` and `X25519.computeSharedSecret` (Apache
 * 2.0 · well-audited). These are pure crypto primitives — they touch neither
 * the AndroidKeyStore nor `security-crypto`, so the Samsung Tink clash does
 * not apply. AndroidKeyStore's native Ed25519 (API 33+) is skipped because
 * it does not expose Ed25519 → X25519 conversion, which we need for X3DH DH1.
 *
 * ### Failure model
 *
 * If `Cipher.doFinal` throws during a `sign` / `computeDh` (e.g. the
 * keystore key was removed by a factory reset, or the app was reinstalled
 * without a matching backup restore, or hardware key attestation was
 * invalidated), we throw `E_IDENTITY_LOST` **without** silently regenerating
 * a new identity — that would break the Signal-protocol invariant
 * "identity_pub is device-stable" and cause every peer to see a Safety Number
 * change with no explanation. The caller is expected to prompt the user to
 * clear + re-register.
 *
 * ## Concurrency
 *
 * `SharedPreferences` and the AndroidKeyStore `KeyStore` façade are both
 * thread-safe; the base64 codec is stateless. No further synchronization
 * required.
 */
class BinuIdentityModule : Module() {

    override fun definition() = ModuleDefinition {
        Name("BinuIdentity")

        View(BinuDrmPageView::class) {}

        AsyncFunction("beginDrmPageSession") { ->
            BinuDrmPageCrypto.begin()
        }

        AsyncFunction("endDrmPageSession") { handle: String ->
            BinuDrmPageCrypto.end(handle)
        }

        AsyncFunction("renderDrmPage") { handle: String, viewerId: String, page: Int, encoded: String ->
            val envelope = Base64.decode(encoded, Base64.DEFAULT)
            try {
                val jpeg = BinuDrmPageCrypto.open(handle, viewerId, page, envelope)
                try {
                    BinuDrmPageView.current()?.display(jpeg, handle)
                        ?: throw IllegalStateException("Native DRM view unavailable")
                } finally {
                    jpeg.fill(0)
                }
            } finally {
                envelope.fill(0)
            }
        }

        AsyncFunction("ensureIdentityKey") { alias: String ->
            ensureIdentityKey(alias)
        }

        AsyncFunction("getIdentityPub") { alias: String ->
            getIdentityPub(alias)
        }

        AsyncFunction("sign") { alias: String, messageBase64: String ->
            sign(alias, messageBase64)
        }

        AsyncFunction("computeDh") { alias: String, peerPubBase64: String ->
            computeDh(alias, peerPubBase64)
        }

        AsyncFunction("clearIdentity") { alias: String ->
            clearIdentity(alias)
        }
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * If a keypair already exists for this alias, decrypt the stored seed
     * (test-only, to prove the KEK still works), zero it, and return the pub.
     * Otherwise generate a fresh seed via `SecureRandom`, derive the pub via
     * Tink `Ed25519Sign.KeyPair.newKeyPairFromSeed`, and persist
     * `iv + ciphertext + pub` before returning.
     */
    private fun ensureIdentityKey(alias: String): String {
        val prefs = openPrefs()
        val existingPub = prefs.getString(pubKey(alias), null)
        val existingIv = prefs.getString(privIvKey(alias), null)
        val existingCt = prefs.getString(privCtKey(alias), null)
        if (existingPub != null && existingIv != null && existingCt != null) {
            // Prove the KEK still decrypts the stored seed. Any failure here
            // means the identity is unrecoverable — surface it now, not on a
            // later sign() call that has no obvious recovery UX.
            val seed = decryptSeed(alias, existingIv, existingCt)
            seed.fill(0)
            return existingPub
        }

        // Fresh keypair. Wrap in try/finally so the seed is zeroed regardless.
        val seed = ByteArray(SEED_LEN)
        try {
            SecureRandom().nextBytes(seed)
            val pub = try {
                Ed25519Sign.KeyPair.newKeyPairFromSeed(seed).publicKey
            } catch (t: Throwable) {
                throw IdentityException("E_KEYGEN", "Ed25519 keypair generation failed", t)
            }

            val kek = getOrCreateMasterKey(masterAlias(alias))
            val (iv, ct) = encryptSeed(kek, seed)

            val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
            val ctB64 = Base64.encodeToString(ct, Base64.NO_WRAP)
            val pubB64 = Base64.encodeToString(pub, Base64.NO_WRAP)

            val commit = prefs.edit()
                .putString(privIvKey(alias), ivB64)
                .putString(privCtKey(alias), ctB64)
                .putString(pubKey(alias), pubB64)
                .commit()
            if (!commit) {
                throw IdentityException("E_STORE", "SharedPreferences commit failed")
            }
            return pubB64
        } finally {
            seed.fill(0)
        }
    }

    private fun getIdentityPub(alias: String): String {
        val prefs = openPrefs()
        return prefs.getString(pubKey(alias), null)
            ?: throw IdentityException("E_NO_IDENTITY", "Identity for '$alias' not found")
    }

    private fun sign(alias: String, messageBase64: String): String {
        val message = try {
            Base64.decode(messageBase64, Base64.NO_WRAP)
        } catch (t: Throwable) {
            throw IdentityException("E_BAD_ARG", "messageBase64 is not valid base64", t)
        }
        val seed = readSeed(alias)
        try {
            val signer = try {
                Ed25519Sign(seed)
            } catch (t: Throwable) {
                throw IdentityException("E_SIGN_INIT", "Ed25519Sign init failed", t)
            }
            val sig = try {
                signer.sign(message)
            } catch (t: Throwable) {
                throw IdentityException("E_SIGN", "Ed25519 sign failed", t)
            }
            return Base64.encodeToString(sig, Base64.NO_WRAP)
        } finally {
            seed.fill(0)
        }
    }

    private fun computeDh(alias: String, peerPubBase64: String): String {
        val peerPub = try {
            Base64.decode(peerPubBase64, Base64.NO_WRAP)
        } catch (t: Throwable) {
            throw IdentityException("E_BAD_ARG", "peerPubBase64 is not valid base64", t)
        }
        if (peerPub.size != X25519_LEN) {
            throw IdentityException(
                "E_BAD_ARG",
                "peerPub must be 32 bytes · got ${peerPub.size}",
            )
        }

        val seed = readSeed(alias)
        try {
            val xPriv = ed25519SeedToX25519Priv(seed)
            try {
                val shared = try {
                    X25519.computeSharedSecret(xPriv, peerPub)
                } catch (t: Throwable) {
                    throw IdentityException("E_DH", "X25519 DH failed", t)
                }
                return Base64.encodeToString(shared, Base64.NO_WRAP)
            } finally {
                xPriv.fill(0)
            }
        } finally {
            seed.fill(0)
        }
    }

    /**
     * Fully wipe both the AndroidKeyStore master alias and every pref entry
     * for this user alias. After this call, `ensureIdentityKey(alias)` will
     * generate a brand-new keypair — the caller is responsible for propagating
     * the identity_pub change (Safety Number reset) to peers.
     */
    private fun clearIdentity(alias: String) {
        val prefs = openPrefs()
        prefs.edit()
            .remove(privIvKey(alias))
            .remove(privCtKey(alias))
            .remove(pubKey(alias))
            .apply()

        try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (ks.containsAlias(masterAlias(alias))) {
                ks.deleteEntry(masterAlias(alias))
            }
        } catch (_: Throwable) {
            // Best-effort: prefs entries are gone, so the on-disk ciphertext
            // is already unusable. A dangling KeyStore alias is harmless.
        }
    }

    // -------------------------------------------------------------------------
    // AndroidKeyStore master key (KEK)
    // -------------------------------------------------------------------------

    private val context: Context
        get() = appContext.reactContext
            ?: throw Exceptions.ReactContextLost()

    private fun openPrefs(): SharedPreferences =
        context.getSharedPreferences(PREFS_FILE, Context.MODE_PRIVATE)

    /**
     * Fetch the AES-256-GCM master key for this alias from AndroidKeyStore.
     * Creates it (hardware backed · StrongBox best-effort) if absent.
     *
     * `KeyStore.getEntry` variants are avoided — for symmetric AES keys the
     * plain `getKey(alias, null)` path is both simpler and, on some OEMs,
     * more reliable (SecretKeyEntry-vs-Entry generics sometimes surprise the
     * Kotlin compiler on older AGP versions).
     */
    private fun getOrCreateMasterKey(alias: String): SecretKey {
        val ks = try {
            KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        } catch (t: Throwable) {
            throw IdentityException("E_KEYSTORE", "AndroidKeyStore unavailable", t)
        }

        (ks.getKey(alias, null) as? SecretKey)?.let { return it }

        // No existing key — generate one. Try StrongBox first, fall back to TEE.
        val useStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
        try {
            return generateMasterKey(alias, useStrongBox = useStrongBox)
        } catch (_: StrongBoxUnavailableException) {
            // Device advertises StrongBox but the unit is busy / absent.
            return generateMasterKey(alias, useStrongBox = false)
        } catch (t: Throwable) {
            // Some OEMs throw a plain ProviderException wrapping the StrongBox
            // failure — retry without StrongBox before giving up.
            if (useStrongBox) {
                try {
                    return generateMasterKey(alias, useStrongBox = false)
                } catch (t2: Throwable) {
                    throw IdentityException("E_MASTER_KEY", "master AES-GCM keygen failed", t2)
                }
            }
            throw IdentityException("E_MASTER_KEY", "master AES-GCM keygen failed", t)
        }
    }

    private fun generateMasterKey(alias: String, useStrongBox: Boolean): SecretKey {
        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            // Force JCA to assign a fresh IV per encryption. This is the same
            // safety net Signal uses to prevent (key, nonce) reuse.
            .setRandomizedEncryptionRequired(true)
            // No biometric / lock-screen gate: identity ops fire during app
            // boot and background message decrypt, both of which happen with
            // no UI. Signal-Android takes the same stance for its identity KEK.
            .setUserAuthenticationRequired(false)

        if (useStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setIsStrongBoxBacked(true)
        }

        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        kg.init(builder.build())
        return kg.generateKey()
    }

    // -------------------------------------------------------------------------
    // AES-256-GCM · encrypt / decrypt of the Ed25519 seed
    // -------------------------------------------------------------------------

    /**
     * Encrypt the 32B seed under the KEK. Returns (iv, ciphertext‖tag).
     * The IV is taken from `cipher.iv` — with
     * `setRandomizedEncryptionRequired(true)` we MUST NOT pass a caller-chosen
     * IV to `Cipher.init(...)`, or `InvalidAlgorithmParameterException` fires.
     */
    private fun encryptSeed(kek: SecretKey, seed: ByteArray): Pair<ByteArray, ByteArray> {
        try {
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORM)
            cipher.init(Cipher.ENCRYPT_MODE, kek)
            val ct = cipher.doFinal(seed)
            val iv = cipher.iv
            return iv to ct
        } catch (t: Throwable) {
            throw IdentityException("E_ENCRYPT", "AES-GCM encrypt failed", t)
        }
    }

    /**
     * Decrypt the seed given `iv` and `ct`. Any failure (key mismatch after
     * reinstall, hardware key gone) throws `E_IDENTITY_LOST` and wipes the
     * corrupted state — see the KDoc's "Failure model" note.
     */
    private fun decryptSeed(alias: String, ivB64: String, ctB64: String): ByteArray {
        val iv = try {
            Base64.decode(ivB64, Base64.NO_WRAP)
        } catch (t: Throwable) {
            throw IdentityException("E_CORRUPT", "stored IV is not valid base64", t)
        }
        val ct = try {
            Base64.decode(ctB64, Base64.NO_WRAP)
        } catch (t: Throwable) {
            throw IdentityException("E_CORRUPT", "stored ciphertext is not valid base64", t)
        }
        if (iv.size != GCM_IV_LEN) {
            throw IdentityException("E_CORRUPT", "IV length is ${iv.size}, expected $GCM_IV_LEN")
        }

        val kek = try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            (ks.getKey(masterAlias(alias), null) as? SecretKey)
                ?: run {
                    // ⚠️ 앱 재설치 · 데이터 클리어 · 후 · SharedPreferences 는 · 지워졌지만
                    // AndroidKeyStore · 마스터 키 · 는 · OS 스코프 · 남아있거나 · 그 반대의
                    // 경우 · 발생 가능. 어느 쪽이든 · seed 는 · 이미 · 복호 불가 · 상태
                    // (identity 손실 확정). 여기서 · 남은 · 반쪽 · 상태 · (prefs) · 를
                    // 강제 · 정리 · 하지 · 않으면 · 다음 · ensureIdentityKey · 호출 · 시
                    // 이 · 같은 · 에러 · 무한 · 재발 · (existingPub != null 브랜치 · 재진입).
                    // 정리 · 후 · IDENTITY_LOST · 던져 · 상위 · UX · 가 · 명시적 · 재등록
                    // 흐름 · 유도.
                    wipeCorruptedIdentity(alias)
                    throw IdentityException(
                        "E_IDENTITY_LOST",
                        "master AES-GCM key for '$alias' is missing — identity is unrecoverable · corrupted state wiped",
                    )
                }
        } catch (e: IdentityException) {
            throw e
        } catch (t: Throwable) {
            throw IdentityException("E_KEYSTORE", "AndroidKeyStore load failed", t)
        }

        val cipher = try {
            Cipher.getInstance(AES_GCM_TRANSFORM).apply {
                init(Cipher.DECRYPT_MODE, kek, GCMParameterSpec(GCM_TAG_BITS, iv))
            }
        } catch (t: Throwable) {
            throw IdentityException("E_DECRYPT_INIT", "AES-GCM decrypt init failed", t)
        }

        val seed = try {
            cipher.doFinal(ct)
        } catch (t: Throwable) {
            // AEADBadTagException / IllegalBlockSizeException — the ciphertext
            // and the current KEK disagree. The identity is gone. Wipe the
            // corrupted state so a subsequent ensureIdentityKey can start
            // clean, but do NOT auto-regenerate here (would silently swap
            // identity_pub · Signal-protocol invariant).
            wipeCorruptedIdentity(alias)
            throw IdentityException(
                "E_IDENTITY_LOST",
                "AES-GCM decrypt failed — identity for '$alias' is unrecoverable",
                t,
            )
        }
        if (seed.size != SEED_LEN) {
            seed.fill(0)
            throw IdentityException(
                "E_CORRUPT",
                "decrypted seed length is ${seed.size}, expected $SEED_LEN",
            )
        }
        return seed
    }

    private fun wipeCorruptedIdentity(alias: String) {
        try {
            openPrefs().edit()
                .remove(privIvKey(alias))
                .remove(privCtKey(alias))
                .remove(pubKey(alias))
                .apply()
        } catch (_: Throwable) { /* best effort */ }
        try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (ks.containsAlias(masterAlias(alias))) {
                ks.deleteEntry(masterAlias(alias))
            }
        } catch (_: Throwable) { /* best effort */ }
    }

    /**
     * Load + decrypt the on-disk seed. Callers MUST zero the returned array in
     * a finally block.
     */
    private fun readSeed(alias: String): ByteArray {
        val prefs = openPrefs()
        val ivB64 = prefs.getString(privIvKey(alias), null)
            ?: throw IdentityException("E_NO_IDENTITY", "Identity IV for '$alias' not found")
        val ctB64 = prefs.getString(privCtKey(alias), null)
            ?: throw IdentityException("E_NO_IDENTITY", "Identity ciphertext for '$alias' not found")
        return decryptSeed(alias, ivB64, ctB64)
    }

    // -------------------------------------------------------------------------
    // Curve helpers
    // -------------------------------------------------------------------------

    /**
     * Ed25519 seed → X25519 private scalar per RFC 8032 § 5.1.5 + RFC 7748 § 5.
     *
     *   digest = SHA-512(seed)                     (64 B)
     *   scalar = digest[0..32)                     (32 B)
     *   scalar[0]  &= 0xF8                         (clamp low)
     *   scalar[31] &= 0x7F                         (clamp high bit)
     *   scalar[31] |= 0x40                         (set second-highest)
     *
     * This is the standard Signal-style conversion — the JS side does the same
     * thing in `crypto/normal/identity/primitives.ts` so shared secrets match.
     */
    private fun ed25519SeedToX25519Priv(seed: ByteArray): ByteArray {
        require(seed.size == SEED_LEN) { "seed must be $SEED_LEN B" }
        val digest = MessageDigest.getInstance("SHA-512").digest(seed)
        try {
            val scalar = digest.copyOfRange(0, X25519_LEN)
            scalar[0] = (scalar[0].toInt() and 0xF8).toByte()
            scalar[31] = (scalar[31].toInt() and 0x7F or 0x40).toByte()
            return scalar
        } finally {
            digest.fill(0)
        }
    }

    // -------------------------------------------------------------------------
    // Key naming
    // -------------------------------------------------------------------------

    private fun masterAlias(userAlias: String): String = "$MASTER_ALIAS_PREFIX$userAlias"
    private fun privIvKey(alias: String): String = "$alias.priv.iv"
    private fun privCtKey(alias: String): String = "$alias.priv.ct"
    private fun pubKey(alias: String): String = "$alias.pub"

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    private class IdentityException(
        code: String,
        message: String,
        cause: Throwable? = null,
    ) : CodedException(code, message, cause)

    companion object {
        private const val PREFS_FILE = "binu.identity"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val AES_GCM_TRANSFORM = "AES/GCM/NoPadding"
        private const val MASTER_ALIAS_PREFIX = "binu.master."
        private const val SEED_LEN = 32
        private const val X25519_LEN = 32
        private const val GCM_IV_LEN = 12
        private const val GCM_TAG_BITS = 128
    }
}
