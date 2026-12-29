import ExpoModulesCore
import Foundation

/// 앱(JS) ↔ 공유 저장소 브리지. JS 는 `modules/binu-share-intake/index.ts` 로 부른다.
///
/// 사진은 공유 extension(`targets/share`)이 App Group 컨테이너에 넣는다. 앱은 같은 폴더를 직접 읽고
/// 지운다. 저장소 계약은 README.md.
public final class BinuShareIntakeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("BinuShareIntake")

        /// iOS 는 보내지 않는다 — extension 이 앱을 깨울 방법이 없어서 앱이 앞으로 올 때 목록을 읽는다.
        /// 안드로이드와 JS 코드를 맞추려고 이름만 둔다.
        Events("onShareReceived")

        AsyncFunction("listPendingShares") { () -> [[String: Any]] in
            ShareInboxStore.list()
        }

        AsyncFunction("deleteShareBatch") { (id: String) in
            ShareInboxStore.delete(id: id)
        }

        AsyncFunction("deleteSharedPhoto") { (id: String, file: String) in
            ShareInboxStore.deletePhoto(id: id, file: file)
        }

        AsyncFunction("clearShares") {
            ShareInboxStore.clear()
        }
    }
}

private enum ShareInboxStore {
    private static let manifestName = "manifest.json"
    private static let publishedMaxAge: TimeInterval = 72 * 60 * 60
    private static let unpublishedMaxAge: TimeInterval = 60 * 60

    /// app.config.ts · targets/share/expo-target.config.js 와 같은 규칙 — `group.<앱 번들 ID>`.
    private static var root: URL? {
        guard let bundleId = Bundle.main.bundleIdentifier else { return nil }
        return FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: "group." + bundleId)?
            .appendingPathComponent("share-inbox", isDirectory: true)
    }

    /// 오래된 순. 지날 때 기한이 지난 폴더를 지운다.
    static func list() -> [[String: Any]] {
        guard let root else { return [] }
        let directories = (try? FileManager.default.contentsOfDirectory(
            at: root,
            includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey]
        )) ?? []
        let now = Date()
        let batches = directories.compactMap { readBatch($0, now: now) }
        return batches.sorted { a, b in
            let aAt = a["createdAt"] as? Double ?? 0
            let bAt = b["createdAt"] as? Double ?? 0
            if aAt != bAt { return aAt < bAt }
            return (a["id"] as? String ?? "") < (b["id"] as? String ?? "")
        }
    }

    static func delete(id: String) {
        guard UUID(uuidString: id) != nil, let root else { return }
        try? FileManager.default.removeItem(at: root.appendingPathComponent(id, isDirectory: true))
    }

    /// 보낸 사진 한 장. manifest 는 그대로 둔다 — 없어진 파일은 목록이 뺀다.
    static func deletePhoto(id: String, file: String) {
        guard UUID(uuidString: id) != nil, let root,
              file.range(of: "^[0-9]+\\.[a-z]+$", options: .regularExpression) != nil
        else { return }
        try? FileManager.default.removeItem(
            at: root.appendingPathComponent(id, isDirectory: true).appendingPathComponent(file)
        )
    }

    static func clear() {
        guard let root else { return }
        try? FileManager.default.removeItem(at: root)
    }

    private static func readBatch(_ directory: URL, now: Date) -> [String: Any]? {
        let values = try? directory.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey])
        guard values?.isDirectory == true else { return nil }
        let manifest = directory.appendingPathComponent(manifestName)
        guard FileManager.default.fileExists(atPath: manifest.path) else {
            // 아직 쓰는 중이거나 extension 이 끝나 남은 폴더다.
            let modified = values?.contentModificationDate ?? now
            if now.timeIntervalSince(modified) > unpublishedMaxAge { remove(directory) }
            return nil
        }
        guard let batch = parse(manifest: manifest, directory: directory),
              let createdAt = batch["createdAt"] as? Double,
              let photos = batch["photos"] as? [[String: Any]],
              !photos.isEmpty,
              now.timeIntervalSince1970 - createdAt / 1000 <= publishedMaxAge
        else {
            remove(directory)
            return nil
        }
        return batch
    }

    private static func parse(manifest: URL, directory: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: manifest),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let createdAt = (json["createdAt"] as? NSNumber)?.doubleValue,
              let entries = json["photos"] as? [[String: Any]]
        else { return nil }
        // 없는 사진은 이미 보내서 지운 것이다. 못 보낸 사진(`skipped`)이 아니다.
        let photos = entries.compactMap { readPhoto($0, directory: directory) }
        return [
            "id": directory.lastPathComponent,
            "createdAt": createdAt,
            "photos": photos,
            "skipped": (json["skipped"] as? NSNumber)?.intValue ?? 0,
        ]
    }

    private static func readPhoto(_ entry: [String: Any], directory: URL) -> [String: Any]? {
        guard let name = entry["file"] as? String,
              let mimeType = entry["mimeType"] as? String,
              let fileSize = (entry["fileSize"] as? NSNumber)?.doubleValue,
              let width = (entry["width"] as? NSNumber)?.intValue,
              let height = (entry["height"] as? NSNumber)?.intValue
        else { return nil }
        let file = directory.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return [
            "uri": file.absoluteString,
            "fileName": name,
            "mimeType": mimeType,
            "fileSize": fileSize,
            "width": width,
            "height": height,
        ]
    }

    private static func remove(_ directory: URL) {
        try? FileManager.default.removeItem(at: directory)
    }
}
