package com.binu.identity

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.ByteBuffer
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.KeyPair
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.security.KeyFactory
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** P-256 ECDH + HKDF-SHA256 + AES-256-GCM. Matches drm/binu_drm/page_crypto.py. */
internal object BinuDrmPageCrypto {
    private val info = "binu-drm-page-v1".toByteArray(Charsets.US_ASCII)
    private val magic = "BINUPG01".toByteArray(Charsets.US_ASCII)
    private val keystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private data class Session(val publicKey: ByteArray, val softwareKey: KeyPair?)
    private val sessions = HashMap<String, Session>()
    private var staleCleared = false

    @Synchronized fun begin(): Map<String, String> {
        if (!staleCleared) {
            // A process crash bypasses end(); old per-viewer aliases are unusable
            // after restart and must not accumulate in AndroidKeyStore.
            val aliases = keystore.aliases()
            while (aliases.hasMoreElements()) {
                val existing = aliases.nextElement()
                if (existing.startsWith("binu.drm.page.")) keystore.deleteEntry(existing)
            }
            staleCleared = true
        }
        val handle = UUID.randomUUID().toString()
        val alias = "binu.drm.page.$handle"
        // AndroidKeyStore ECDH is available from API 31. Earlier devices use
        // an ephemeral in-process key, never persisted or exposed to JS.
        val hardware = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
        val generator = if (hardware) KeyPairGenerator.getInstance("EC", "AndroidKeyStore")
                        else KeyPairGenerator.getInstance("EC")
        if (hardware) {
            generator.initialize(
                KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_AGREE_KEY)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .build()
            )
        } else generator.initialize(ECGenParameterSpec("secp256r1"))
        val pair = generator.generateKeyPair()
        val publicKey = point((pair.public as ECPublicKey).w)
        sessions[handle] = Session(publicKey, if (hardware) null else pair)
        return mapOf("handle" to handle, "publicKey" to Base64.encodeToString(publicKey, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING))
    }

    @Synchronized fun end(handle: String) {
        val removed = sessions.remove(handle) ?: return
        removed.publicKey.fill(0)
        if (removed.softwareKey == null) keystore.deleteEntry("binu.drm.page.$handle")
        BinuDrmPageView.current()?.let { view -> view.post { view.clear(handle) } }
    }

    @Synchronized fun isActive(handle: String): Boolean = sessions.containsKey(handle)

    @Synchronized fun open(handle: String, viewerId: String, page: Int, envelope: ByteArray): ByteArray {
        require(viewerId.matches(Regex("[A-Za-z0-9_-]{32}")) && page in 1..10000)
        require(envelope.size in 102..(25 * 1024 * 1024) && envelope.copyOfRange(0, 8).contentEquals(magic))
        val session = sessions[handle] ?: throw IllegalStateException("Viewer key expired")
        val publicKey = session.publicKey
        val privateKey = (session.softwareKey?.private ?: keystore.getKey("binu.drm.page.$handle", null)) as? PrivateKey
            ?: throw IllegalStateException("Viewer key unavailable")
        val serverPub = envelope.copyOfRange(8, 73)
        val nonce = envelope.copyOfRange(73, 85)
        val recipient = privateKey // Keep the hardware key inside AndroidKeyStore.
        val spec = (session.softwareKey?.public as? ECPublicKey
            ?: keystore.getCertificate("binu.drm.page.$handle").publicKey as ECPublicKey).params
        val serverPoint = ECPoint(
            java.math.BigInteger(1, serverPub.copyOfRange(1, 33)),
            java.math.BigInteger(1, serverPub.copyOfRange(33, 65))
        )
        require(serverPub[0] == 4.toByte())
        val peer = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(serverPoint, spec))
        val agreement = KeyAgreement.getInstance("ECDH")
        agreement.init(recipient)
        agreement.doPhase(peer, true)
        val secret = agreement.generateSecret()
        val binding = viewerId.toByteArray(Charsets.US_ASCII) + ByteBuffer.allocate(4).putInt(page).array()
        val salt = MessageDigest.getInstance("SHA-256").digest(info + binding)
        val extract = Mac.getInstance("HmacSHA256")
        extract.init(SecretKeySpec(salt, "HmacSHA256"))
        val prk = extract.doFinal(secret)
        secret.fill(0)
        val expand = Mac.getInstance("HmacSHA256")
        expand.init(SecretKeySpec(prk, "HmacSHA256"))
        val key = expand.doFinal(info + publicKey + serverPub + byteArrayOf(1))
        prk.fill(0)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        key.fill(0)
        cipher.updateAAD(magic + binding)
        return cipher.doFinal(envelope, 85, envelope.size - 85)
    }

    private fun point(point: ECPoint): ByteArray {
        fun coord(value: java.math.BigInteger): ByteArray {
            val raw = value.toByteArray()
            require(raw.size <= 33)
            return ByteArray(32).also { raw.copyInto(it, 32 - minOf(raw.size, 32), maxOf(0, raw.size - 32)) }
        }
        return byteArrayOf(4) + coord(point.affineX) + coord(point.affineY)
    }
}
