import Foundation
import UIKit
import UniformTypeIdentifiers

/// 공유 받은 항목을 고른 순서대로 **한 장씩** 저장소에 넣는다. 한꺼번에 풀면 extension 메모리를 넘는다.
final class ShareBatchImporter {
    enum Outcome {
        case ready(directory: URL, photos: [StoredPhoto], skipped: Int)
        case nothingUsable
        case storageFailed
    }

    private let inbox: ShareInbox
    private let providers: [NSItemProvider]
    private var directory: URL?
    private var photos: [StoredPhoto] = []
    private var skipped = 0
    private var completion: ((Outcome) -> Void)?

    init(inbox: ShareInbox, providers: [NSItemProvider]) {
        self.inbox = inbox
        self.providers = providers
    }

    /// `completion` 은 아무 스레드에서나 불린다.
    func run(completion: @escaping (Outcome) -> Void) {
        self.completion = completion
        guard let directory = try? inbox.createBatchDirectory() else {
            completion(.storageFailed)
            return
        }
        self.directory = directory
        importPhoto(at: 0, into: directory)
    }

    private func importPhoto(at index: Int, into directory: URL) {
        guard index < providers.count else {
            finish(directory)
            return
        }
        guard photos.count < shareMaxPhotos else {
            skipped += providers.count - index
            finish(directory)
            return
        }
        let provider = providers[index]
        guard let type = Self.preferredImageType(of: provider) else {
            skipped += 1
            importPhoto(at: index + 1, into: directory)
            return
        }
        // 다음 장은 이 콜백이 끝난 뒤에야 시작한다. 그래서 photos · skipped 에 동시 접근이 없다.
        _ = provider.loadFileRepresentation(forTypeIdentifier: type) { [self] url, _ in
            // iCloud 에서 못 받은 사진이면 url 이 nil 이다 — 그 사진만 뺀다.
            let stored = url.flatMap { source in
                autoreleasepool {
                    SharePhotoStore.store(source: source, directory: directory, index: photos.count)
                }
            }
            if let stored {
                photos.append(stored)
            } else {
                skipped += 1
            }
            DispatchQueue.global(qos: .userInitiated).async { [self] in
                importPhoto(at: index + 1, into: directory)
            }
        }
    }

    private func finish(_ directory: URL) {
        if photos.isEmpty {
            try? FileManager.default.removeItem(at: directory)
            completion?(.nothingUsable)
        } else {
            completion?(.ready(directory: directory, photos: photos, skipped: skipped))
        }
    }

    /// 그대로 둘 수 있는 형식이 있으면 그것을 받는다 — HEIC 변환은 메모리를 많이 쓴다.
    private static func preferredImageType(of provider: NSItemProvider) -> String? {
        let images = provider.registeredTypeIdentifiers.filter { identifier in
            // 라이브 포토 묶음은 사진 파일이 아니다. 같이 등록된 정지 사진을 받는다.
            guard !identifier.contains("live-photo"), let type = UTType(identifier) else { return false }
            return type.conforms(to: .image)
        }
        let kept: [UTType] = [.jpeg, .png, .gif, .webP]
        let direct = images.first { identifier in
            guard let type = UTType(identifier) else { return false }
            return kept.contains { type.conforms(to: $0) }
        }
        if let chosen = direct ?? images.first { return chosen }
        return provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) ? UTType.image.identifier : nil
    }
}
