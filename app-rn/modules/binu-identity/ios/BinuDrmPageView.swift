import ExpoModulesCore
import CryptoKit
import Foundation
import UIKit

final class BinuDrmPageView: ExpoView {
    static weak var active: BinuDrmPageView?
    private let image = UIImageView()
    private var displayedHandle: String?

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        image.contentMode = .scaleAspectFit
        addSubview(image)
        Self.active = self
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        image.frame = bounds
    }

    func show(_ bytes: Data, handle: String) throws {
        guard let decoded = UIImage(data: bytes),
              decoded.size.width > 0, decoded.size.width <= 1600,
              decoded.size.height > 0, decoded.size.height <= 1600 else {
            throw NSError(domain: "BinuDrm", code: 2)
        }
        image.image = decoded
        displayedHandle = handle
    }

    func clear(handle: String? = nil) {
        if let handle, displayedHandle != handle { return }
        image.image = nil
        displayedHandle = nil
    }

    deinit {
        if Self.active === self { Self.active = nil }
    }
}

enum BinuDrmPageCrypto {
    private enum PageKey {
        case enclave(SecureEnclave.P256.KeyAgreement.PrivateKey)
        case software(P256.KeyAgreement.PrivateKey)

        var publicKey: P256.KeyAgreement.PublicKey {
            switch self {
            case .enclave(let key): return key.publicKey
            case .software(let key): return key.publicKey
            }
        }

        func shared(with peer: P256.KeyAgreement.PublicKey) throws -> SharedSecret {
            switch self {
            case .enclave(let key): return try key.sharedSecretFromKeyAgreement(with: peer)
            case .software(let key): return try key.sharedSecretFromKeyAgreement(with: peer)
            }
        }
    }

    private static var sessions: [String: PageKey] = [:]
    private static let lock = NSLock()
    private static let info = Data("binu-drm-page-v1".utf8)
    private static let magic = Data("BINUPG01".utf8)

    static func begin() throws -> [String: String] {
        let key: PageKey = try SecureEnclave.isAvailable
            ? .enclave(SecureEnclave.P256.KeyAgreement.PrivateKey())
            : .software(P256.KeyAgreement.PrivateKey())
        let handle = UUID().uuidString
        lock.lock()
        sessions[handle] = key
        lock.unlock()
        let encoded = key.publicKey.x963Representation.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return ["handle": handle, "publicKey": encoded]
    }

    static func end(_ handle: String) {
        lock.lock()
        sessions.removeValue(forKey: handle)
        lock.unlock()
        DispatchQueue.main.async { BinuDrmPageView.active?.clear(handle: handle) }
    }

    static func isActive(_ handle: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return sessions[handle] != nil
    }

    static func open(_ handle: String, viewerId: String, page: Int, encoded: String) throws -> Data {
        guard viewerId.range(of: "^[A-Za-z0-9_-]{32}$", options: .regularExpression) != nil,
              (1...10000).contains(page),
              let envelope = Data(base64Encoded: encoded),
              envelope.count >= 102, envelope.count <= 25 * 1024 * 1024,
              envelope.prefix(8) == magic else { throw NSError(domain: "BinuDrm", code: 3) }
        lock.lock()
        let key = sessions[handle]
        lock.unlock()
        guard let key else { throw NSError(domain: "BinuDrm", code: 4) }
        let serverPub = Data(envelope[8..<73])
        let nonce = Data(envelope[73..<85])
        let peer = try P256.KeyAgreement.PublicKey(x963Representation: serverPub)
        let shared = try key.shared(with: peer)
        var bigPage = UInt32(page).bigEndian
        let binding = Data(viewerId.utf8) + withUnsafeBytes(of: &bigPage) { Data($0) }
        let salt = Data(SHA256.hash(data: info + binding))
        let symmetric = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: salt,
            sharedInfo: info + key.publicKey.x963Representation + serverPub,
            outputByteCount: 32
        )
        let ciphertext = Data(envelope[85..<(envelope.count - 16)])
        let tag = Data(envelope.suffix(16))
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: ciphertext, tag: tag)
        return try AES.GCM.open(box, using: symmetric, authenticating: magic + binding)
    }
}
