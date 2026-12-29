import ExpoModulesCore
import Foundation
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit
#endif

/// 앱(JS) → iOS 위젯 브리지. JS 는 `src/features/widget/home-widget.ts` 에서 부른다.
///
/// 안드로이드 `BinuWidgetModule.kt` 와 같은 이름 · 같은 JSON 계약(README 계약 1 · 2)이다. 위젯
/// extension(`targets/widget`)은 App Group UserDefaults 의 `snapshot` 을 읽어 그린다.
public final class BinuWidgetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("BinuWidget")

        /// 편지 Live Activity 토큰 — `{ activityId: string | null, token }`. activityId 가 null 이면
        /// push-to-start 토큰. JS(`use-live-activity-tokens.ts`)가 서버에 올린다.
        Events("onLiveActivityToken")

        /// 앱이 백그라운드로 깨어날 때(서버가 Live Activity 를 띄운 직후 update 토큰을 받으라고
        /// 시스템이 깨운다)도 토큰을 놓치지 않게 모듈이 만들어질 때부터 듣는다. JS 가 붙기 전에 온
        /// 토큰은 `liveActivityTokens()` 로 다시 읽는다.
        OnCreate {
            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                LetterActivityTokens.shared.start { [weak self] payload in
                    self?.sendEvent("onLiveActivityToken", payload)
                }
            }
            #endif
        }

        /// `{ signedIn, letters, unreadKeys: string[], mutedKeys: string[], events: Event[] }`
        ///
        /// 말풍선의 편지가 이미 읽은 방 · 알림 끈 방 것이거나 안읽음이 0 이면 내린다.
        Function("sync") { (json: String) in
            guard let o = WidgetJSON.object(json) else { return }
            let unread = Set(WidgetJSON.strings(o["unreadKeys"]))
            let muted = WidgetJSON.strings(o["mutedKeys"])
            let letters = max(0, (o["letters"] as? NSNumber)?.intValue ?? 0)
            SharedWidgetStore.update { s in
                var next = s
                if let latest = s["latest"] as? [String: Any] {
                    let key = latest["key"] as? String
                    let readOrGone = key.map { !unread.contains($0) } ?? false
                    let isMuted = key.map { muted.contains($0) } ?? false
                    let keep = letters > 0 && !readOrGone && !isMuted
                    next["latest"] = keep ? (latest as Any) : (NSNull() as Any)
                }
                next["signedIn"] = (o["signedIn"] as? NSNumber)?.boolValue ?? false
                // 안읽은 편지를 앱에서 다 읽은 순간 — 위젯이 잠깐 "편지 다 읽었다!" 하고 반긴다
                // (대사 조건 `readWithinMin` · 2026-11-03 시안 "다 읽음").
                let before = (s["letters"] as? NSNumber)?.intValue ?? 0
                if before > 0 && letters == 0 {
                    next["readAt"] = Int64(Date().timeIntervalSince1970 * 1000)
                }
                next["letters"] = letters
                next["mutedKeys"] = muted
                next["events"] = (o["events"] as? [Any]) ?? []
                // 설정에서 고른 마스티콘 — 위젯 · 다이내믹 아일랜드가 이 캐릭터를 그린다(2026-10-31).
                next["masticon"] = WidgetJSON.nonEmpty(o["masticon"]).map { $0 as Any } ?? NSNull()
                return next
            }
            SharedWidgetStore.saveURLScheme()
            SharedWidgetStore.reloadWidgets()
        }

        /// 새 편지 — 이름 · 방만. 본문은 넘기지 않는다. `{ name, key, openPath, at }`
        Function("noteLetter") { (json: String) in
            guard let o = WidgetJSON.object(json) else { return }
            let at = (o["at"] as? NSNumber)?.int64Value ?? Int64(Date().timeIntervalSince1970 * 1000)
            let key = WidgetJSON.nonEmpty(o["key"])
            let before = SharedWidgetStore.snapshot()
            guard (before["signedIn"] as? NSNumber)?.boolValue == true else { return }
            if let key, WidgetJSON.strings(before["mutedKeys"]).contains(key) { return }
            let previousAt = ((before["latest"] as? [String: Any])?["at"] as? NSNumber)?.int64Value ?? 0
            if previousAt > at { return }
            SharedWidgetStore.update { s in
                var next = s
                let letter: [String: Any] = [
                    "name": WidgetJSON.orNull(WidgetJSON.nonEmpty(o["name"])),
                    "key": WidgetJSON.orNull(key),
                    "openPath": WidgetJSON.orNull(WidgetJSON.nonEmpty(o["openPath"])),
                    "at": NSNumber(value: at),
                ]
                next["latest"] = letter
                return next
            }
            SharedWidgetStore.closeGame()
            SharedWidgetStore.reloadWidgets()
        }

        /// 로그아웃 · 계정 전환 — 이전 계정의 이름 · 숫자 · 일정이 홈 · 잠금화면에 남지 않게.
        Function("clear") {
            SharedWidgetStore.clear()
            SharedWidgetStore.reloadWidgets()
            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                BinuLiveActivities.endAll()
            }
            #endif
        }

        /// iOS 는 앱이 홈 화면에 위젯을 놓아 줄 수 없다 — 사용자가 직접 추가한다.
        Function("requestPin") { () -> Bool in
            false
        }

        Function("isPinned") { () -> Bool in
            false
        }

        /// 지금까지 받은 Live Activity 토큰 — `{ start: string | null, letters: { activityId, token }[] }`.
        Function("liveActivityTokens") { () -> [String: Any] in
            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                return LetterActivityTokens.shared.snapshot()
            }
            #endif
            return ["start": NSNull(), "letters": [Any]()]
        }

        /// 떠 있는 편지 Live Activity 를 모두 내린다 — 앱을 열었으면 편지는 앱이 보여 준다.
        AsyncFunction("endLetterActivities") {
            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                await LetterActivityTokens.shared.endAll()
            }
            #endif
        }

        /// 이 방 메시지를 서버가 편지 Live Activity(다이내믹 아일랜드)로 이미 알렸나 — 알렸으면 그 한 건을
        /// 쓰고 true. 앱이 백그라운드에서 배너를 띄우기 직전에 묻는다(`chat-notifications.ts`).
        Function("takeLetterBannerCredit") { (roomKey: String) -> Bool in
            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                return LetterBannerCredits.take(roomKey: roomKey)
            }
            #endif
            return false
        }

        /// 다음 일정 하나(또는 null) — 한 시간 안이면 Live Activity 로 카운트다운한다.
        /// `{ event: { id, title, startAt, endAt, place? } | null }`
        Function("syncLiveActivity") { (json: String) in
            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                BinuLiveActivities.sync(json)
            }
            #endif
        }
    }
}

enum WidgetJSON {
    static func object(_ json: String) -> [String: Any]? {
        guard let data = json.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    static func strings(_ value: Any?) -> [String] {
        ((value as? [Any]) ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty }
    }

    /// JSON 의 null — 안드로이드 스냅샷과 같은 모양을 지킨다.
    static func orNull(_ value: String?) -> Any {
        if let value { return value }
        return NSNull()
    }

    static func nonEmpty(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }
}

/// App Group UserDefaults 의 위젯 스냅샷(README 계약 2). 위젯 extension 의 `WidgetStore.swift` 가
/// 같은 키를 읽는다. 앱과 위젯이 둘 다 쓰므로 JSON 을 통째로 읽고 고쳐 쓴다.
enum SharedWidgetStore {
    static let keySnapshot = "snapshot"
    static let keyWeather = "weather"
    static let keyURLScheme = "urlScheme"

    /// app.config.ts · targets/widget/expo-target.config.js 와 같은 규칙 — `group.<앱 번들 ID>`.
    static var defaults: UserDefaults? {
        guard let bundleId = Bundle.main.bundleIdentifier else { return nil }
        return UserDefaults(suiteName: "group." + bundleId)
    }

    static func empty() -> [String: Any] {
        [
            "version": 1,
            "signedIn": false,
            "letters": 0,
            "latest": NSNull(),
            "mutedKeys": [String](),
            "events": [Any](),
            "weather": ["lat": 37.5665, "lon": 126.978],
        ]
    }

    static func snapshot() -> [String: Any] {
        guard let raw = defaults?.string(forKey: keySnapshot),
              let parsed = WidgetJSON.object(raw)
        else { return empty() }
        return empty().merging(parsed) { _, new in new }
    }

    static func update(_ change: ([String: Any]) -> [String: Any]) {
        let next = change(snapshot())
        guard JSONSerialization.isValidJSONObject(next),
              let data = try? JSONSerialization.data(withJSONObject: next),
              let raw = String(data: data, encoding: .utf8)
        else { return }
        defaults?.set(raw, forKey: keySnapshot)
    }

    /// 위젯 미니게임 판(`targets/widget/GameStore.swift` 와 같은 키).
    static let gameKeys = ["game", "gameActive", "gameLastAt", "gameHitRow", "gameMenuAt"]

    /// 로그아웃 · 계정 전환 — 미니게임 점수(최고 점수 포함)도 지운다(README 계약 5).
    static func clear() {
        defaults?.removeObject(forKey: keySnapshot)
        defaults?.removeObject(forKey: keyWeather)
        for key in gameKeys { defaults?.removeObject(forKey: key) }
    }

    /// 새 편지 — 게임 중이었어도 편지가 먼저다(알림이 게임에 묻히지 않게). 판은 그대로 둔다.
    static func closeGame() {
        defaults?.set(false, forKey: "gameActive")
    }

    /// 위젯의 딥링크 스킴 — 운영 `binu` · dev `binu-dev`(app.config.ts). Info.plist 에서 읽는다.
    static func saveURLScheme() {
        let types = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? []
        let schemes = types.flatMap { ($0["CFBundleURLSchemes"] as? [String]) ?? [] }
        guard let scheme = schemes.first(where: { $0.hasPrefix("binu") }) else { return }
        defaults?.set(scheme, forKey: keyURLScheme)
    }

    static func reloadWidgets() {
        WidgetCenter.shared.reloadAllTimelines()
    }
}

#if canImport(ActivityKit)
/// 일정 카운트다운 Live Activity. 시작 한 시간 전 ~ 시작 30분 뒤에만 띄운다(JS 가 그 창의 일정만
/// 넘긴다). 앱이 앞에 있을 때만 시작할 수 있다 — 앱이 꺼져 있을 때는 서버 push-to-start 의 몫(README).
@available(iOS 16.2, *)
enum BinuLiveActivities {
    static let window: TimeInterval = 60 * 60
    static let nowWindow: TimeInterval = 30 * 60
    /// `targets/widget/_shared/LetterLaterIntent.swift` 의 `EventLaterIntent.keyDismissed` 와 같은 키.
    static let dismissedKey = "eventActivityDismissed"

    static func sync(_ json: String) {
        let existing = Activity<BinuActivityAttributes>.activities.filter { $0.content.state.kind == "event" }
        guard let o = WidgetJSON.object(json),
              let event = o["event"] as? [String: Any],
              let id = WidgetJSON.nonEmpty(event["id"]),
              let title = WidgetJSON.nonEmpty(event["title"]),
              let startMs = (event["startAt"] as? NSNumber)?.doubleValue
        else {
            end(existing)
            return
        }
        // 사용자가 "나중에" 로 내린 일정은 다시 띄우지 않는다(`EventLaterIntent`).
        if SharedWidgetStore.defaults?.string(forKey: dismissedKey) == id {
            end(existing)
            return
        }
        let start = Date(timeIntervalSince1970: startMs / 1000)
        let now = Date()
        guard start.timeIntervalSince(now) <= window, now < start.addingTimeInterval(nowWindow) else {
            end(existing)
            return
        }
        let place = WidgetJSON.nonEmpty(event["place"])
        let state = BinuActivityAttributes.ContentState(
            kind: "event",
            line1: "\(whenLabel(start)) \(short(title))\(subject(title)) 있어요!",
            line2: place.map { "\($0)에서 만나요. 일정을 열어 드릴까요?" } ?? "일정을 열어 드릴까요?",
            targetAt: start.timeIntervalSince1970,
            fromAt: start.addingTimeInterval(-window).timeIntervalSince1970,
            openPath: "/schedule",
            count: 0,
            title: title
        )
        // 시작 시각이 지나면 stale — 위젯이 "지금 약속 시간이야!" 로 바꿔 그린다.
        let content = ActivityContent(state: state, staleDate: start)

        if let current = existing.first(where: { $0.attributes.activityId == id }) {
            end(existing.filter { $0.id != current.id })
            Task { await current.update(content) }
            return
        }
        end(existing)
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        do {
            _ = try Activity.request(
                attributes: BinuActivityAttributes(activityId: id),
                content: content,
                pushType: nil
            )
        } catch {
            // 앱이 백그라운드거나 사용자가 Live Activity 를 껐다 — 위젯 카운트다운은 그대로 돈다.
        }
    }

    static func endAll() {
        end(Activity<BinuActivityAttributes>.activities)
    }

    private static func end(_ activities: [Activity<BinuActivityAttributes>]) {
        for activity in activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    private static func short(_ title: String) -> String {
        title.count > 10 ? String(title.prefix(10)) + "…" : title
    }

    /// "회의가" · "수업이" — 받침에 맞춘 주격 조사.
    private static func subject(_ word: String) -> String {
        guard let last = word.unicodeScalars.last, (0xAC00...0xD7A3).contains(last.value) else { return "이" }
        return (last.value - 0xAC00) % 28 != 0 ? "이" : "가"
    }

    /// "오늘 저녁 6시" · "내일 아침 9시 30분" — 2026-10-31 시안 문구.
    private static func whenLabel(_ date: Date, calendar: Calendar = .current) -> String {
        let day: String
        if calendar.isDateInToday(date) {
            day = "오늘"
        } else if calendar.isDateInTomorrow(date) {
            day = "내일"
        } else {
            let c = calendar.dateComponents([.month, .day], from: date)
            day = "\(c.month ?? 0)월 \(c.day ?? 0)일"
        }
        let c = calendar.dateComponents([.hour, .minute], from: date)
        let hour = c.hour ?? 0
        let minute = c.minute ?? 0
        let part: String
        switch hour {
        case 0..<5: part = "새벽"
        case 5..<11: part = "아침"
        case 11..<14: part = "점심"
        case 14..<18: part = "오후"
        default: part = "저녁"
        }
        let h12 = hour % 12 == 0 ? 12 : hour % 12
        return "\(day) \(part) \(h12)시" + (minute > 0 ? " \(minute)분" : "")
    }
}
#endif

#if canImport(ActivityKit)
/// 편지 Live Activity 토큰 — 서버(`services/push.py`)가 이 토큰으로 다이내믹 아일랜드를 띄우고(push-to-start ·
/// iOS 17.2+) 숫자를 올린다(update). 편지 Live Activity 는 서버만 띄운다 — 앱은 토큰을 모아 올리고, 앱이
/// 열리면 내린다. 본 편지 숫자는 홈 위젯에도 올린다(`LetterActivityLetters`).
@available(iOS 16.2, *)
final class LetterActivityTokens {
    static let shared = LetterActivityTokens()

    private let lock = NSLock()
    private var started = false
    private var startToken: String?
    private var letterTokens: [String: String] = [:]
    private var observed = Set<String>()
    private var emit: (([String: Any]) -> Void)?

    func start(emit: @escaping ([String: Any]) -> Void) {
        lock.lock()
        self.emit = emit
        let first = !started
        started = true
        lock.unlock()
        guard first else { return }

        if #available(iOS 17.2, *) {
            Task {
                for await data in Activity<BinuActivityAttributes>.pushToStartTokenUpdates {
                    self.record(activityId: nil, token: data.hexString)
                }
            }
        }
        for activity in Activity<BinuActivityAttributes>.activities {
            observe(activity)
        }
        Task {
            for await activity in Activity<BinuActivityAttributes>.activityUpdates {
                self.observe(activity)
            }
        }
    }

    func snapshot() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return [
            "start": startToken.map { $0 as Any } ?? NSNull(),
            "letters": letterTokens.map { ["activityId": $0.key, "token": $0.value] },
        ]
    }

    func endAll() async {
        let letters = Activity<BinuActivityAttributes>.activities.filter { $0.content.state.kind == "letter" }
        for activity in letters {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        lock.lock()
        letterTokens.removeAll()
        lock.unlock()
    }

    private func observe(_ activity: Activity<BinuActivityAttributes>) {
        guard activity.content.state.kind == "letter" else { return }
        lock.lock()
        let fresh = observed.insert(activity.id).inserted
        lock.unlock()
        guard fresh else { return }
        let activityId = activity.attributes.activityId
        // 홈 위젯 편지 수도 올린다 — 위젯 extension 이 그릴 때 못 썼을 때의 받침. push-to-start 로 뜬 편지는
        // 시스템이 update 토큰을 받으라고 앱을 깨우므로 앱이 꺼져 있어도 여기를 지난다. 한 번만 센다.
        Self.noteWidget(activity.id, roomKey: activityId, state: activity.content.state)
        Task {
            for await content in activity.contentUpdates {
                Self.noteWidget(activity.id, roomKey: activityId, state: content.state)
            }
        }
        Task {
            for await data in activity.pushTokenUpdates {
                self.record(activityId: activityId, token: data.hexString)
            }
        }
        Task {
            for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
                self.lock.lock()
                self.letterTokens.removeValue(forKey: activityId)
                self.lock.unlock()
            }
        }
    }

    private static let widgetLock = NSLock()

    /// 편지 Live Activity 의 지금 숫자를 홈 위젯 스냅샷에 올린다 — 위젯 extension 의 `LetterActivityWidgetNote` 와
    /// 같은 규칙(`LetterActivityLetters`)이라 둘 다 봐도 한 번만 센다.
    private static func noteWidget(_ id: String, roomKey: String, state: BinuActivityAttributes.ContentState) {
        widgetLock.lock()
        let changed = LetterActivityLetters.note(
            activityId: id,
            kind: state.kind,
            roomKey: roomKey,
            count: state.count,
            openPath: state.openPath,
            line: state.line1,
            at: Date(),
            defaults: SharedWidgetStore.defaults
        )
        widgetLock.unlock()
        if changed { SharedWidgetStore.reloadWidgets() }
    }

    private func record(activityId: String?, token: String) {
        lock.lock()
        if let activityId {
            letterTokens[activityId] = token
        } else {
            startToken = token
        }
        let emit = self.emit
        lock.unlock()
        emit?(["activityId": activityId.map { $0 as Any } ?? NSNull(), "token": token])
    }
}

/// 서버가 편지 Live Activity 로 알린 메시지에는 앱이 배너를 또 띄우지 않는다 (2026-10-27).
///
/// 편지 Live Activity 의 숫자(`count`)는 서버가 그 방 메시지를 다이내믹 아일랜드로 알린 횟수다. 서버가
/// 띄우면 시스템이 앱을 백그라운드로 깨우고, 앱은 밀린 그 메시지를 받아 배너를 또 띄웠다 — 다이내믹
/// 아일랜드와 배너가 겹쳤다. Activity 마다 "배너를 건너뛴 수" 를 적어 두고 숫자가 그보다 크면 한 건을
/// 쓴다. 숫자가 그대로면(앱이 살아서 받아 서버가 알리지 않았다) 배너가 유일한 알림이라 그대로 띄운다.
/// 프로세스가 죽었다 깨어나도 다시 세지 않게 UserDefaults 에 둔다. 앱이 앞으로 나오면 편지 Live Activity
/// 는 내려가고(`use-live-activity-tokens.ts`) 다음 편지는 새 Activity 라 기록도 새로 시작한다.
@available(iOS 16.2, *)
enum LetterBannerCredits {
    private static let key = "binu.letterBannerCredits"
    private static let lock = NSLock()

    static func take(roomKey: String) -> Bool {
        let all = Activity<BinuActivityAttributes>.activities
        let letters = all.filter {
            $0.content.state.kind == "letter" && $0.attributes.activityId == roomKey
                && $0.activityState == .active
        }
        lock.lock()
        defer { lock.unlock() }
        // 내려간 Activity 의 기록은 지운다.
        let live = Set(all.map(\.id))
        var used = (UserDefaults.standard.dictionary(forKey: key) as? [String: Int] ?? [:])
            .filter { live.contains($0.key) }
        var took = false
        for activity in letters {
            let n = used[activity.id] ?? 0
            if activity.content.state.count > n {
                used[activity.id] = n + 1
                took = true
                break
            }
        }
        UserDefaults.standard.set(used, forKey: key)
        return took
    }
}

private extension Data {
    /// APNs 토큰 바이트 → 16진수 — 서버가 FCM `live_activity_token` 에 그대로 싣는다.
    var hexString: String { map { String(format: "%02x", $0) }.joined() }
}
#endif
