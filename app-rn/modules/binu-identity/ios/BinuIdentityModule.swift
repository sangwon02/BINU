import ExpoModulesCore
import Foundation
import UIKit
import Security
import CryptoKit

/**
 * BinuIdentityModule · iOS Keychain backend for BINU identity_priv (Ed25519).
 * Wire spec: PROTOCOL_SPEC § 3.2 (iOS).
 *
 *   Storage:       iOS Keychain · kSecClassGenericPassword
 *   Service:       com.binu.identity.<kind> (kSecAttrService · kind ∈ priv | pub)
 *   Account:       <alias> passed by JS (default `binu.identity.ed25519.v1`)
 *   Accessibility: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
 *   iCloud sync:   OFF (kSecAttrSynchronizable = false)
 *   Backup:        excluded from encrypted device backup/restore (ThisDeviceOnly)
 *   Payload:       32B Ed25519 seed (priv) · 32B Ed25519 pub
 *
 * ## Secure Enclave trade-off
 *
 * Apple's Secure Enclave only supports NIST P-256 (secp256r1) key material,
 * not Ed25519 nor X25519. The Signal protocol we ship (PROTOCOL_SPEC § 3)
 * mandates Ed25519 for identity signing and X25519 for the DH1 material in
 * X3DH, so we cannot delegate signing to the Secure Enclave without a spec
 * amendment.
 *
 * We instead:
 *
 *   1. Generate an Ed25519 key with `Curve25519.Signing.PrivateKey()` (CryptoKit
 *      internal CSPRNG · Apple-audited).
 *   2. Persist the 32-byte raw seed in the iOS Keychain with
 *      `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (device unlocks once →
 *      available; excluded from encrypted device backups) and
 *      `kSecAttrSynchronizable = false` (never uploaded to iCloud Keychain).
 *      Together these keep the seed from ever reaching another device — the
 *      module-device credential must not migrate, or the CLAIM_OWNER flow is
 *      bypassed (see docs/PHASE3_MODULE_BINDING_FSM.md §5.2).
 *   3. Perform sign / DH in-process inside this native module — the seed never
 *      crosses the JS bridge.
 *
 * This is a documented spec deviation (PROTOCOL_SPEC § 3.2 · iOS · rationale).
 * The `security dump-keychain` audit + the "uninstall wipes Keychain items on
 * iOS 10.3+" default combine to give us confidentiality-at-rest.
 *
 * ## Ed25519 → X25519 conversion
 *
 * CryptoKit does not expose Signal's classic edwards→montgomery private-key
 * conversion. We do it by hand (SHA-512 hash + RFC 7748 clamp) so the shared
 * secret matches @noble/curves' `ed25519.utils.toMontgomerySecret` on the JS
 * side byte-for-byte.
 */
public final class BinuIdentityModule: Module {

    // Distinct services for priv / pub so `SecItemDelete` on one doesn't touch
    // the other. `kSecAttrAccount` still carries the caller-supplied alias.
    private static let servicePriv = "com.binu.identity.priv"
    private static let servicePub  = "com.binu.identity.pub"

    /// Keychain accessibility for every row this module writes.
    ///
    /// `...ThisDeviceOnly` keeps the item out of encrypted device backups, so the
    /// module-device credential can never ride a backup restore onto another phone
    /// (which would let that phone pass as OWNER and skip CLAIM_OWNER).
    /// See docs/PHASE3_MODULE_BINDING_FSM.md §5.2 · §19.2b⑤.
    private static let accessibility = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

    private static let seedLen = 32
    private static let x25519Len = 32

    public func definition() -> ModuleDefinition {
        Name("BinuIdentity")

        View(BinuDrmPageView.self) {}

        AsyncFunction("beginDrmPageSession") { () -> [String: String] in
            try BinuDrmPageCrypto.begin()
        }

        AsyncFunction("endDrmPageSession") { (handle: String) in
            BinuDrmPageCrypto.end(handle)
        }

        AsyncFunction("renderDrmPage") { (handle: String, viewerId: String, page: Int, encoded: String) in
            let bytes = try BinuDrmPageCrypto.open(handle, viewerId: viewerId, page: page, encoded: encoded)
            let show: () throws -> Void = {
                guard BinuDrmPageCrypto.isActive(handle) else {
                    throw NSError(domain: "BinuDrm", code: 6)
                }
                guard let view = BinuDrmPageView.active else {
                    throw NSError(domain: "BinuDrm", code: 5)
                }
                try view.show(bytes, handle: handle)
            }
            if Thread.isMainThread { try show() } else { try DispatchQueue.main.sync(execute: show) }
        }

        AsyncFunction("ensureIdentityKey") { (alias: String) -> String in
            try self.ensureIdentityKey(alias: alias)
        }

        AsyncFunction("getIdentityPub") { (alias: String) -> String in
            try self.getIdentityPub(alias: alias)
        }

        AsyncFunction("sign") { (alias: String, messageBase64: String) -> String in
            try self.sign(alias: alias, messageBase64: messageBase64)
        }

        AsyncFunction("computeDh") { (alias: String, peerPubBase64: String) -> String in
            try self.computeDh(alias: alias, peerPubBase64: peerPubBase64)
        }

        AsyncFunction("clearIdentity") { (alias: String) in
            try self.clearIdentity(alias: alias)
        }

        // 보내기 직전 · 입력창에서 아직 조합 중인 한글을 확정하고 입력창 글 전체를 돌려준다
        // (2026-10-22 · TestFlight 실기기 · iOS 천지인 키보드).
        //
        // 천지인은 마지막 글자의 획(ㅣ · ㆍ)을 조합 중(marked text)으로 들고 있는데, 그 상태로
        // 보내기를 누르면 JS 가 받은 글은 그 획이 빠진 "아ㅇ" 이었다("아야" 를 보냈는데). 조합을
        // 확정(unmarkText)한 뒤의 실제 글을 JS 가 직접 받아 보낸다. 입력창이 포커스가 아니면 nil.
        AsyncFunction("commitTextComposition") { () -> String? in
            guard let responder = BinuFirstResponder.current() else { return nil }
            if let input = responder as? UITextInput, input.markedTextRange != nil {
                input.unmarkText()
            }
            if let textView = responder as? UITextView { return textView.text }
            if let textField = responder as? UITextField { return textField.text }
            return nil
        }.runOnQueue(.main)
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    private func ensureIdentityKey(alias: String) throws -> String {
        if let existingPub = try keychainRead(service: Self.servicePub, account: alias),
           try keychainRead(service: Self.servicePriv, account: alias) != nil {
            // ⚠️ 이미 있는 행의 접근성을 최신 정책으로 끌어올린다 (일회성 마이그레이션).
            //
            // 이 경로는 쓰기를 하지 않으므로, 그냥 두면 `...AfterFirstUnlock` 시절에
            // 만들어진 키가 **영원히 백업 대상으로 남는다.** 그러면 ThisDeviceOnly
            // 계약이 신규 설치에만 적용되어, 기존 사용자는 백업 복원만으로 계속
            // CLAIM_OWNER 를 우회할 수 있다 (§19.2b⑤ · Codex P2).
            //
            // 실패해도 키 자체는 멀쩡하므로 부팅을 막지 않는다 — 다음 호출에서 재시도.
            migrateAccessibilityIfNeeded(alias: alias)
            return existingPub.base64EncodedString()
        }

        let key = Curve25519.Signing.PrivateKey()
        let seed = key.rawRepresentation
        let pub = key.publicKey.rawRepresentation

        guard seed.count == Self.seedLen, pub.count == Self.seedLen else {
            throw IdentityError.internalError(
                "CryptoKit returned unexpected key length seed=\(seed.count) pub=\(pub.count)")
        }

        try keychainWrite(service: Self.servicePriv, account: alias, data: seed)
        try keychainWrite(service: Self.servicePub, account: alias, data: pub)

        return pub.base64EncodedString()
    }

    private func getIdentityPub(alias: String) throws -> String {
        guard let pub = try keychainRead(service: Self.servicePub, account: alias) else {
            throw IdentityError.notFound(alias)
        }
        return pub.base64EncodedString()
    }

    private func sign(alias: String, messageBase64: String) throws -> String {
        guard let message = Data(base64Encoded: messageBase64) else {
            throw IdentityError.badArgument("messageBase64 is not valid base64")
        }
        guard let seed = try keychainRead(service: Self.servicePriv, account: alias) else {
            throw IdentityError.notFound(alias)
        }
        let key: Curve25519.Signing.PrivateKey
        do {
            key = try Curve25519.Signing.PrivateKey(rawRepresentation: seed)
        } catch {
            throw IdentityError.internalError("Ed25519 key init failed: \(error)")
        }
        let signature: Data
        do {
            signature = try key.signature(for: message)
        } catch {
            throw IdentityError.internalError("Ed25519 sign failed: \(error)")
        }
        return signature.base64EncodedString()
    }

    private func computeDh(alias: String, peerPubBase64: String) throws -> String {
        guard let peerPub = Data(base64Encoded: peerPubBase64) else {
            throw IdentityError.badArgument("peerPubBase64 is not valid base64")
        }
        guard peerPub.count == Self.x25519Len else {
            throw IdentityError.badArgument(
                "peerPub must be 32 bytes · got \(peerPub.count)")
        }
        guard let seed = try keychainRead(service: Self.servicePriv, account: alias) else {
            throw IdentityError.notFound(alias)
        }

        let xPrivBytes = Self.ed25519SeedToX25519Priv(seed)
        let xPriv: Curve25519.KeyAgreement.PrivateKey
        do {
            xPriv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: xPrivBytes)
        } catch {
            throw IdentityError.internalError("X25519 priv init failed: \(error)")
        }
        let peer: Curve25519.KeyAgreement.PublicKey
        do {
            peer = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: peerPub)
        } catch {
            throw IdentityError.badArgument("peerPub not a valid X25519 point: \(error)")
        }
        let shared: SharedSecret
        do {
            shared = try xPriv.sharedSecretFromKeyAgreement(with: peer)
        } catch {
            throw IdentityError.internalError("X25519 DH failed: \(error)")
        }
        // SharedSecret is a curated wrapper — copy its raw bytes out.
        let sharedBytes = shared.withUnsafeBytes { Data($0) }
        return sharedBytes.base64EncodedString()
    }

    private func clearIdentity(alias: String) throws {
        // Idempotent · errSecItemNotFound is treated as success.
        try keychainDelete(service: Self.servicePriv, account: alias)
        try keychainDelete(service: Self.servicePub, account: alias)
    }

    // -------------------------------------------------------------------------
    // Keychain helpers
    // -------------------------------------------------------------------------

    private func baseQuery(service: String, account: String) -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
    }

    /// 기존 Keychain 행의 `kSecAttrAccessible` 을 현재 정책으로 갱신한다.
    ///
    /// `SecItemUpdate` 는 값 없이 속성만 바꿀 수 있으므로 시드를 다시 쓰지 않는다
    /// (시드를 재기록하면 실패 시 키를 잃을 위험이 생긴다).
    ///
    /// 이미 올바른 접근성이면 `SecItemUpdate` 는 성공하고 아무 것도 바뀌지 않으므로,
    /// 매 부팅 호출해도 무해하다 (idempotent).
    private func migrateAccessibilityIfNeeded(alias: String) {
        for service in [Self.servicePriv, Self.servicePub] {
            let query = baseQuery(service: service, account: alias) as CFDictionary
            let attrs: [String: Any] = [kSecAttrAccessible as String: Self.accessibility]
            let status = SecItemUpdate(query, attrs as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound {
                // 진단만 남기고 진행한다. 여기서 throw 하면 정상 키를 가진 사용자의
                // 부팅을 막게 되는데, 그 대가가 이 마이그레이션의 가치보다 크다.
                NSLog("[BinuIdentity] accessibility 마이그레이션 실패 service=\(service) status=\(status)")
            }
        }
    }

    private func keychainWrite(service: String, account: String, data: Data) throws {
        // Update-then-add: SecItemUpdate only matches existing rows; when there
        // is no existing row we add. Both paths land on identical accessibility.
        let query = baseQuery(service: service, account: account) as CFDictionary
        let updateAttrs: [String: Any] = [
            kSecValueData as String: data,
            // ⚠️ 접근성도 함께 갱신한다. 값만 바꾸면 기존 행은 예전
            // kSecAttrAccessibleAfterFirstUnlock 을 유지해 백업으로 넘어간다.
            kSecAttrAccessible as String: Self.accessibility,
        ]
        let updateStatus = SecItemUpdate(query, updateAttrs as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus != errSecItemNotFound {
            throw IdentityError.keychain("SecItemUpdate", status: updateStatus)
        }

        var addQuery = baseQuery(service: service, account: account)
        addQuery[kSecValueData as String] = data
        // ⚠️ ...ThisDeviceOnly · 이 항목을 암호화 기기 백업에서 제외한다 (Phase 3).
        //
        // 그냥 ...AfterFirstUnlock 은 kSecAttrSynchronizable=false 로 iCloud Keychain
        // '동기화'만 막을 뿐, iTunes/Finder·iCloud '기기 백업'에는 포함되어 다른 폰으로
        // 복원된다. 그러면 모듈 인증용 device 키가 새 폰에 그대로 살아나 모듈이 그 폰을
        // OWNER 로 판정 → QR 인수(CLAIM_OWNER) 절차가 통째로 우회된다
        // (docs/PHASE3_MODULE_BINDING_FSM.md §5.2 "device_priv 는 폰을 떠나지 않는다").
        //
        // ThisDeviceOnly 로 두면 폰을 바꾼 사용자는 새 키를 만들 수밖에 없고, 모듈은
        // 그를 STRANGER 로 보아 QR 인수를 요구한다 — 설계가 의도한 유일한 기기 교체 경로.
        // 대가: 폰 교체 시 Signal 신원키도 새로 생겨 상대에게 안전번호 변경으로 보인다
        // (Android 는 이미 그렇게 동작 · 근본 해결은 §18.2 백업/escrow).
        addQuery[kSecAttrAccessible as String] = Self.accessibility
        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw IdentityError.keychain("SecItemAdd", status: addStatus)
        }
    }

    private func keychainRead(service: String, account: String) throws -> Data? {
        var query = baseQuery(service: service, account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess else {
            throw IdentityError.keychain("SecItemCopyMatching", status: status)
        }
        return result as? Data
    }

    private func keychainDelete(service: String, account: String) throws {
        let query = baseQuery(service: service, account: account) as CFDictionary
        let status = SecItemDelete(query)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw IdentityError.keychain("SecItemDelete", status: status)
        }
    }

    // -------------------------------------------------------------------------
    // Curve helpers
    // -------------------------------------------------------------------------

    /**
     * Ed25519 seed → X25519 private scalar per RFC 8032 § 5.1.5 + RFC 7748 § 5.
     *
     *   digest = SHA-512(seed)                        (64 B)
     *   scalar = digest[0..32)                        (32 B)
     *   scalar[0]  &= 0xF8                            (clamp low)
     *   scalar[31] &= 0x7F                            (clamp high bit)
     *   scalar[31] |= 0x40                            (set second-highest bit)
     *
     * Matches the JS side (`@noble/curves` `toMontgomerySecret`) byte-for-byte.
     */
    private static func ed25519SeedToX25519Priv(_ seed: Data) -> Data {
        let digest = SHA512.hash(data: seed)
        var scalar = Array(digest.prefix(x25519Len))
        scalar[0] &= 0xF8
        scalar[31] &= 0x7F
        scalar[31] |= 0x40
        return Data(scalar)
    }
}

// -------------------------------------------------------------------------
// Errors
// -------------------------------------------------------------------------

private enum IdentityError: Error, CustomStringConvertible {
    case notFound(String)
    case badArgument(String)
    case keychain(String, status: OSStatus)
    case internalError(String)

    var description: String {
        switch self {
        case .notFound(let alias):
            return "Identity for '\(alias)' not found"
        case .badArgument(let msg):
            return "Invalid argument: \(msg)"
        case .keychain(let op, let status):
            return "Keychain \(op) failed: OSStatus=\(status)"
        case .internalError(let msg):
            return "Internal error: \(msg)"
        }
    }
}

/// 지금 키보드를 잡고 있는 뷰 (`commitTextComposition`). `sendAction(to: nil)` 은 first responder
/// 에게 전달되므로, 그 responder 가 자기 자신을 적어 두게 한다.
private enum BinuFirstResponder {
    private static weak var found: UIResponder?

    static func current() -> UIResponder? {
        found = nil
        UIApplication.shared.sendAction(
            #selector(UIResponder.binu_captureFirstResponder(_:)), to: nil, from: nil, for: nil)
        return found
    }

    fileprivate static func capture(_ responder: UIResponder) {
        found = responder
    }
}

extension UIResponder {
    @objc fileprivate func binu_captureFirstResponder(_ sender: Any?) {
        BinuFirstResponder.capture(self)
    }
}
