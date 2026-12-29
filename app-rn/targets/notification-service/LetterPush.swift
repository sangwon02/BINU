import Foundation

// 푸시 하나 → 위젯 편지 +1. Foundation 만 쓴다 — 맥에서 `modules/binu-widget/tools/check_ios_letter_push.swift`
// 로 바로 돌려 본다(README iOS 절).
//
// 규칙의 정본은 안드로이드 `modules/binu-widget/android/src/main/java/com/binu/widget/LetterPushReceiver.kt`,
// 저장 키 · 스냅샷 모양의 정본은 `modules/binu-widget/ios/BinuWidgetModule.swift` 의 `SharedWidgetStore`
// (위젯은 `targets/widget/WidgetStore.swift` · `GameStore.swift` 로 같은 키를 읽는다). apple-targets 의
// `_shared` 는 extension ↔ 앱 공유라 extension 끼리는 코드를 나눌 수 없어서, 여기에 꼭 필요한 키만 옮겨 둔다 —
// 위 파일에서 키 이름을 바꾸면 여기도 함께 바꾼다(jest `ios-widget.test.ts` 가 검사).

/// 일반채팅 FCM 에서 읽은 "누가 보냈다". 본문은 없다 — 서버 푸시가 content-free 다
/// (제목 = 보낸 사람 닉네임 · 본문 고정 · data = `{sender}`, 레거시 단톡 경로는 `conversationId` 도).
struct PushLetter: Equatable {
    /// 보낸 사람 화면 이름 — 알림 제목. 비어 있으면 nil.
    let name: String?
    /// 보낸 사람 username(`data.sender`).
    let sender: String
    /// 방 id — 레거시 단톡 경로만 싣는다. 일반 1:1 방 id 는 상대 username 이라 `sender` 와 같다.
    let conversationId: String?

    /// 이 편지의 방. 앱이 `sync` 의 `unreadKeys` 로 "이 방은 다 읽었다" 를 알려 줄 때 이 값으로 내린다.
    var key: String { conversationId ?? sender }

    /// 1:1 인지 단톡인지 푸시만으로는 모른다 — 방 id 를 알 때만 바로 열고, 아니면 nil(채팅 목록).
    var openPath: String? {
        guard let conversationId else { return nil }
        // JS `homeWidgetLetter` 의 `encodeURIComponent` 와 같은 글자만 그대로 둔다.
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_.!~*'()")
        let encoded = conversationId.addingPercentEncoding(withAllowedCharacters: allowed) ?? conversationId
        return "/chat/" + encoded
    }

    /// 일반채팅 푸시가 아니면 nil.
    /// - `type` 이 붙은 푸시(친구 요청 `friend_request` 등)는 편지가 아니다 — 채팅 푸시는 `type` 을 싣지 않는다.
    /// - `sender` 가 없으면 채팅 푸시가 아니다(안드로이드와 같다).
    /// - 비밀방(1:1 `sd_` · 단톡 `sg_`)은 서버가 아예 보내지 않지만, 혹시 와도 위젯에는 올리지 않는다.
    init?(userInfo: [AnyHashable: Any], title: String?) {
        if Self.text(userInfo["type"]) != nil { return nil }
        guard let sender = Self.text(userInfo["sender"]) else { return nil }
        let conversationId = Self.text(userInfo["conversationId"])
        if let id = conversationId, id.hasPrefix("sd_") || id.hasPrefix("sg_") { return nil }
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.name = trimmed.isEmpty ? nil : title
        self.sender = sender
        self.conversationId = conversationId
    }

    private static func text(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }
}

/// App Group UserDefaults 의 위젯 스냅샷(README 계약 2)에 편지 하나를 더한다.
enum LetterPushStore {
    /// `SharedWidgetStore.keySnapshot` · `WidgetStore.keySnapshot` 과 같다.
    static let keySnapshot = "snapshot"
    /// `GameStore.keyActive` 와 같다 — 편지가 오면 게임을 접는다(`SharedWidgetStore.closeGame`).
    static let keyGameActive = "gameActive"
    /// expo-target.config.js 의 `bundleIdentifier`.
    static let bundleSuffix = ".notification-service"

    /// 앱 · 위젯과 같은 규칙 — `group.<앱 번들 ID>`. 이 extension 의 번들 ID 는 `<앱 번들 ID>.notification-service`.
    /// 접미가 다르면(모르는 빌드) 엉뚱한 그룹에 쓰지 않도록 nil.
    static func appGroupId(extensionBundleId: String?) -> String? {
        guard let own = extensionBundleId, own.hasSuffix(bundleSuffix), own.count > bundleSuffix.count else {
            return nil
        }
        return "group." + String(own.dropLast(bundleSuffix.count))
    }

    /// 편지 +1 · 가장 최근 편지 = 이 사람 · 게임 접기. 바꿨으면 true(위젯을 다시 그린다).
    ///
    /// 안드로이드 `LetterPushReceiver` 와 같은 규칙:
    /// - 로그인한 스냅샷이 없으면(앱을 아직 안 열었거나 로그아웃 · `clear`) 아무것도 하지 않는다.
    /// - 알림을 끈 방(`mutedKeys` — 앱이 `sync` 때 적는다)이면 아무것도 하지 않는다.
    /// - 숫자는 +1 만 한다. 앱이 다시 돌면 `sync` 가 정확한 안읽음 수로 덮는다.
    ///
    /// 스냅샷은 사전으로 읽고 고쳐 쓴다 — 모르는 키(일정 · 날씨 · 앞으로 생길 키)를 지우지 않는다.
    @discardableResult
    static func noteLetter(_ letter: PushLetter, at date: Date, defaults: UserDefaults?) -> Bool {
        guard let defaults,
              let raw = defaults.string(forKey: keySnapshot),
              let data = raw.data(using: .utf8),
              var snapshot = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return false }
        guard (snapshot["signedIn"] as? NSNumber)?.boolValue == true else { return false }
        let muted = Set(((snapshot["mutedKeys"] as? [Any]) ?? []).compactMap { $0 as? String })
        if muted.contains(letter.key) || muted.contains(letter.sender) { return false }

        let letters = max(0, (snapshot["letters"] as? NSNumber)?.intValue ?? 0)
        snapshot["letters"] = letters + 1
        snapshot["latest"] = [
            "name": letter.name.map { $0 as Any } ?? NSNull(),
            "key": letter.key,
            "openPath": letter.openPath.map { $0 as Any } ?? NSNull(),
            "at": NSNumber(value: Int64(date.timeIntervalSince1970 * 1000)),
        ] as [String: Any]

        guard JSONSerialization.isValidJSONObject(snapshot),
              let out = try? JSONSerialization.data(withJSONObject: snapshot),
              let next = String(data: out, encoding: .utf8)
        else { return false }
        defaults.set(next, forKey: keySnapshot)
        // 게임 중이었어도 편지가 먼저다. 판은 그대로 둔다 — 앱 `noteLetter` 와 같다.
        defaults.set(false, forKey: keyGameActive)
        return true
    }
}
