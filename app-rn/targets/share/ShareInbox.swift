import Foundation

/// 공유 받은 사진 저장소 — `<App Group 컨테이너>/share-inbox/<batchId>/`. 형식은
/// modules/binu-share-intake/README.md. 앱 쪽은 `BinuShareIntakeModule.swift` 가 같은 폴더를 읽고 지운다.
///
/// App Group 은 앱 · 위젯과 같은 규칙 `group.<앱 번들 ID>`. 이 extension 의 번들 ID 는 `<앱 번들 ID>.share`.
struct ShareInbox {
    private static let bundleSuffix = ".share"
    private static let directoryName = "share-inbox"
    private static let manifestName = "manifest.json"

    private let root: URL

    init?(extensionBundleId: String?) {
        guard let own = extensionBundleId, own.hasSuffix(Self.bundleSuffix) else { return nil }
        let appBundleId = String(own.dropLast(Self.bundleSuffix.count))
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group." + appBundleId
        ) else { return nil }
        root = container.appendingPathComponent(Self.directoryName, isDirectory: true)
    }

    /// manifest 를 쓰기 전까지 이 폴더는 미공개다. 도중에 죽으면 앱이 1시간 뒤 지운다.
    func createBatchDirectory() throws -> URL {
        var inbox = root
        try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
        // 사진을 iCloud · 기기 백업에 싣지 않는다. 안의 묶음 폴더까지 함께 빠진다.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try inbox.setResourceValues(values)
        let directory = inbox.appendingPathComponent(UUID().uuidString.lowercased(), isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        return directory
    }

    /// `.atomic` 은 임시 파일에 쓰고 rename 한다. manifest 는 맨 마지막에 써서 묶음을 공개한다.
    func publish(directory: URL, photos: [StoredPhoto], skipped: Int) throws {
        let manifest: [String: Any] = [
            "id": directory.lastPathComponent,
            "createdAt": Int64(Date().timeIntervalSince1970 * 1000),
            "skipped": skipped,
            "photos": photos.map { $0.manifestEntry },
        ]
        let data = try JSONSerialization.data(withJSONObject: manifest)
        try data.write(to: directory.appendingPathComponent(Self.manifestName), options: .atomic)
    }
}

/// 앱 번들 ID 에서 딥링크 스킴을 고른다 — 운영 `binu` · dev `binu-dev`(app.config.ts).
enum ShareAppLink {
    static func url(extensionBundleId: String?) -> URL? {
        let isDev = extensionBundleId?.hasSuffix(".dev.share") ?? false
        return URL(string: (isDev ? "binu-dev" : "binu") + "://share")
    }
}
