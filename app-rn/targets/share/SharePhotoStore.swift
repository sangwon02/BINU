import Foundation
import ImageIO
import UniformTypeIdentifiers

/// `MEDIA_ALBUM_MAX` (src/features/chats/normal-media-body-codec.ts).
let shareMaxPhotos = 10

/// `INLINE_MEDIA_MAX_BYTES` (src/crypto/normal/media/media.ts).
private let maxPhotoBytes = 48 * 1024 * 1024

/// 변환할 때 풀어 놓는 긴 변의 상한. extension 은 쓸 수 있는 메모리가 적어서 4800만 화소 사진을 그대로
/// 풀면 시스템이 extension 을 끝낸다.
private let maxConvertedSide = 4096

private let jpegQuality = 0.9
private let probeSide = 64

/// 저장소에 넣은 사진 한 장.
struct StoredPhoto {
    let file: String
    let mimeType: String
    let fileSize: Int
    let width: Int
    let height: Int

    var manifestEntry: [String: Any] {
        ["file": file, "mimeType": mimeType, "fileSize": fileSize, "width": width, "height": height]
    }
}

/// 사진 한 장을 묶음 폴더에 넣는다. 규칙은 README.md(정리 규칙) · 안드로이드는 `SharePhotoStore.kt`.
///
/// 공유한 앱이 말하는 형식 · 파일 이름은 믿지 않는다 — 파일 앞부분으로 형식을 고르고, 풀어 볼 수 있어야
/// 이미지로 친다. 파일 이름은 순번으로 만든다.
enum SharePhotoStore {
    private struct KeptFormat {
        let fileExtension: String
        let mimeType: String
    }

    private static let jpeg = KeptFormat(fileExtension: "jpg", mimeType: "image/jpeg")
    private static let png = KeptFormat(fileExtension: "png", mimeType: "image/png")
    private static let gif = KeptFormat(fileExtension: "gif", mimeType: "image/gif")
    private static let webp = KeptFormat(fileExtension: "webp", mimeType: "image/webp")

    /// 쓸 수 없는 사진이면 nil. `loadFileRepresentation` 콜백 안에서 불러야 한다 — 콜백이 끝나면 임시
    /// 파일이 사라진다.
    static func store(source: URL, directory: URL, index: Int) -> StoredPhoto? {
        guard let size = fileSize(source), size > 0, size <= maxPhotoBytes else { return nil }
        guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
              let pixels = uprightPixelSize(image)
        else { return nil }
        if let format = sniff(source) {
            return keep(source: source, image: image, pixels: pixels, format: format, directory: directory, index: index)
        }
        return convertToJpeg(image: image, pixels: pixels, directory: directory, index: index)
    }

    private static func fileSize(_ url: URL) -> Int? {
        try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize
    }

    private static func sniff(_ url: URL) -> KeptFormat? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 12), head.count == 12 else { return nil }
        let bytes = [UInt8](head)
        if bytes.starts(with: [0xFF, 0xD8, 0xFF]) { return jpeg }
        if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return png }
        if bytes.starts(with: Array("GIF8".utf8)) { return gif }
        if bytes.starts(with: Array("RIFF".utf8)), bytes[8...].starts(with: Array("WEBP".utf8)) { return webp }
        return nil
    }

    /// 말풍선 칸 크기가 맞도록 EXIF 회전을 넓이 · 높이에 반영한다(5~8 은 가로세로가 바뀐다).
    private static func uprightPixelSize(_ image: CGImageSource) -> (width: Int, height: Int)? {
        guard CGImageSourceGetCount(image) > 0,
              let properties = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
              width > 0, height > 0
        else { return nil }
        let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        return (5...8).contains(orientation) ? (height, width) : (width, height)
    }

    /// 머리만 보면 깨진 파일도 지나간다. 아주 작게 한 번 풀어 본다.
    private static func isDecodable(_ image: CGImageSource) -> Bool {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: probeSide,
        ]
        return CGImageSourceCreateThumbnailAtIndex(image, 0, options as CFDictionary) != nil
    }

    private static func keep(
        source: URL,
        image: CGImageSource,
        pixels: (width: Int, height: Int),
        format: KeptFormat,
        directory: URL,
        index: Int
    ) -> StoredPhoto? {
        guard isDecodable(image) else { return nil }
        let target = directory.appendingPathComponent("\(index).\(format.fileExtension)")
        guard (try? FileManager.default.copyItem(at: source, to: target)) != nil,
              let size = fileSize(target)
        else { return nil }
        return StoredPhoto(
            file: target.lastPathComponent,
            mimeType: format.mimeType,
            fileSize: size,
            width: pixels.width,
            height: pixels.height
        )
    }

    /// 축소본 경로를 쓰면 풀어 놓는 크기가 상한으로 묶이고, 회전도 픽셀에 굽혀 방향이 그대로 남는다.
    private static func convertToJpeg(
        image: CGImageSource,
        pixels: (width: Int, height: Int),
        directory: URL,
        index: Int
    ) -> StoredPhoto? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(max(pixels.width, pixels.height), maxConvertedSide),
        ]
        guard let upright = CGImageSourceCreateThumbnailAtIndex(image, 0, options as CFDictionary) else {
            return nil
        }
        let target = directory.appendingPathComponent("\(index).jpg")
        guard let destination = CGImageDestinationCreateWithURL(
            target as CFURL,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else { return nil }
        let quality: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: jpegQuality]
        CGImageDestinationAddImage(destination, upright, quality as CFDictionary)
        guard CGImageDestinationFinalize(destination),
              let size = fileSize(target),
              size <= maxPhotoBytes
        else {
            try? FileManager.default.removeItem(at: target)
            return nil
        }
        return StoredPhoto(
            file: target.lastPathComponent,
            mimeType: jpeg.mimeType,
            fileSize: size,
            width: upright.width,
            height: upright.height
        )
    }
}
