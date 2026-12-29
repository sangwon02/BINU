import Foundation
import WidgetKit

/// 앱과 위젯이 함께 쓰는 App Group 저장소. 계약은 `modules/binu-widget/README.md`(계약 2).
///
/// **본문은 담지 않는다** — App Group UserDefaults 는 SQLCipher 밖의 평문이고, 홈 · 잠금화면은
/// 누구나 본다. 이름 · 시각 · 개수 · 내 일정 제목뿐이다.
enum BinuAppGroup {
    /// 위젯 번들 ID 는 `<앱 번들 ID>.widget` 이다(expo-target.config.js).
    static var appBundleId: String {
        let own = Bundle.main.bundleIdentifier ?? "com.klstudio.binu.widget"
        return own.hasSuffix(".widget") ? String(own.dropLast(".widget".count)) : own
    }

    /// app.config.ts 와 같은 규칙 — `group.<앱 번들 ID>`.
    static var id: String { "group." + appBundleId }

    static var defaults: UserDefaults? { UserDefaults(suiteName: id) }

    /// 앱이 sync 때 적어 둔 딥링크 스킴. 아직 없으면 번들 ID 로 짐작한다(dev 앱은 `binu-dev`).
    static var urlScheme: String {
        if let saved = defaults?.string(forKey: WidgetStore.keyURLScheme), !saved.isEmpty { return saved }
        return appBundleId.hasSuffix(".dev") ? "binu-dev" : "binu"
    }

    /// `openPath`(`/chat/…`) → `binu://chat/…`. 우리 앱 스킴만 쓴다.
    static func url(for path: String) -> URL? {
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        return URL(string: "\(urlScheme)://\(trimmed)")
    }
}

/// 가장 최근 편지 하나 — 누가 · 언제만.
struct Letter: Codable, Equatable {
    var name: String?
    var key: String?
    var openPath: String?
    /// epoch ms
    var at: Int64

    var arrivedAt: Date { Date(timeIntervalSince1970: TimeInterval(at) / 1000) }
}

/// 내 일정 하나(앱의 "Add to Schedule"). 사용자가 확인한 제목 · 시각 · 장소뿐이다.
struct WidgetEvent: Codable, Equatable {
    var id: String
    var title: String
    var startAt: Int64
    var endAt: Int64
    var place: String?
    /// 함께하는 사람 — 일정을 등록한 대화의 이름(1:1 상대 · 단톡 이름). 앱이 채운다.
    var with: String?

    var start: Date { Date(timeIntervalSince1970: TimeInterval(startAt) / 1000) }
    var end: Date { Date(timeIntervalSince1970: TimeInterval(endAt) / 1000) }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        startAt = try c.decode(Int64.self, forKey: .startAt)
        endAt = (try? c.decodeIfPresent(Int64.self, forKey: .endAt)) ?? startAt
        place = try? c.decodeIfPresent(String.self, forKey: .place)
        with = try? c.decodeIfPresent(String.self, forKey: .with)
    }
}

struct WeatherPoint: Codable, Equatable {
    var lat: Double
    var lon: Double

    /// 위치 권한 없이 쓰는 기본 지점 — 서울시청.
    static let seoul = WeatherPoint(lat: 37.5665, lon: 126.978)
}

/// 위젯이 그리는 데 필요한 전부. 안드로이드 `WidgetStore.kt` 와 같은 JSON 이다.
struct WidgetSnapshot: Codable, Equatable {
    var version: Int = 1
    var signedIn: Bool = false
    var letters: Int = 0
    var latest: Letter?
    var mutedKeys: [String] = []
    var events: [WidgetEvent] = []
    var weather: WeatherPoint? = .seoul
    /// 설정에서 고른 마스티콘 id(`MasticonCharacter`). 없으면 라임.
    var masticon: String?
    /// 앱에서 안읽은 편지를 다 읽은 시각(epoch ms) — iOS sync 가 안읽음이 0 이 되는 순간 적는다.
    /// 위젯이 잠깐 "편지 다 읽었다!" 하고 반긴다(대사 조건 `readWithinMin`).
    var readAt: Int64?

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = (try? c.decodeIfPresent(Int.self, forKey: .version)) ?? 1
        signedIn = (try? c.decodeIfPresent(Bool.self, forKey: .signedIn)) ?? false
        letters = max(0, (try? c.decodeIfPresent(Int.self, forKey: .letters)) ?? 0)
        latest = try? c.decodeIfPresent(Letter.self, forKey: .latest)
        mutedKeys = (try? c.decodeIfPresent([String].self, forKey: .mutedKeys)) ?? []
        // 일정 하나가 깨져 있어도 나머지는 살린다.
        let raw = (try? c.decodeIfPresent([FailableEvent].self, forKey: .events)) ?? []
        events = raw.compactMap(\.value)
        weather = (try? c.decodeIfPresent(WeatherPoint.self, forKey: .weather)) ?? .seoul
        masticon = try? c.decodeIfPresent(String.self, forKey: .masticon)
        readAt = try? c.decodeIfPresent(Int64.self, forKey: .readAt)
    }

    private struct FailableEvent: Decodable {
        let value: WidgetEvent?
        init(from decoder: Decoder) throws { value = try? WidgetEvent(from: decoder) }
    }
}

/// 마지막으로 받아 둔 날씨. [WeatherSource] 가 쓴다.
struct Weather: Codable, Equatable {
    var kind: String
    var tempC: Int
    /// epoch ms
    var fetchedAt: Int64
}

enum WidgetStore {
    static let keySnapshot = "snapshot"
    static let keyWeather = "weather"
    static let keyURLScheme = "urlScheme"

    static func snapshot() -> WidgetSnapshot {
        guard let raw = BinuAppGroup.defaults?.string(forKey: keySnapshot),
              let data = raw.data(using: .utf8),
              let snap = try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
        else { return WidgetSnapshot() }
        return snap
    }

    /// 모르는 키는 지우지 않는다 — 편지 Live Activity 를 이미 센 기록(`LetterActivityLetters.keySeen`) · 앞으로 생길 키.
    /// 앱 `SharedWidgetStore.update` · 알림 서비스 extension 과 같다. 기록이 지워지면 같은 편지를 다시 센다.
    static func save(_ snapshot: WidgetSnapshot, defaults: UserDefaults? = BinuAppGroup.defaults) {
        guard let defaults,
              let data = try? JSONEncoder().encode(snapshot),
              var next = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return }
        if let raw = defaults.string(forKey: keySnapshot),
           let old = raw.data(using: .utf8).flatMap({ try? JSONSerialization.jsonObject(with: $0) }) as? [String: Any] {
            for (key, value) in old where !knownKeys.contains(key) { next[key] = value }
        }
        // 내린 편지는 JSON null 로 — 앱 · 안드로이드 스냅샷과 같은 모양(`latest: null`).
        if next["latest"] == nil { next["latest"] = NSNull() }
        guard JSONSerialization.isValidJSONObject(next),
              let out = try? JSONSerialization.data(withJSONObject: next),
              let raw = String(data: out, encoding: .utf8)
        else { return }
        defaults.set(raw, forKey: keySnapshot)
    }

    /// `WidgetSnapshot` 이 읽고 쓰는 키 — 그 밖은 `save` 가 그대로 둔다.
    static let knownKeys: Set<String> = ["version", "signedIn", "letters", "latest", "mutedKeys", "events", "weather", "masticon", "readAt"]

    static var weather: Weather? {
        get {
            guard let raw = BinuAppGroup.defaults?.string(forKey: keyWeather),
                  let data = raw.data(using: .utf8)
            else { return nil }
            return try? JSONDecoder().decode(Weather.self, from: data)
        }
        set {
            guard let value = newValue,
                  let data = try? JSONEncoder().encode(value),
                  let raw = String(data: data, encoding: .utf8)
            else {
                BinuAppGroup.defaults?.removeObject(forKey: keyWeather)
                return
            }
            BinuAppGroup.defaults?.set(raw, forKey: keyWeather)
        }
    }
}
