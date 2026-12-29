import ActivityKit
import AppIntents

/// 편지 Live Activity 의 "나중에" — 앱을 열지 않고 다이내믹 아일랜드에서 내린다.
///
/// `LiveActivityIntent` 는 앱 프로세스에서 돈다(위젯 extension 은 Live Activity 를 끝낼 수 없다). 그래서
/// `_shared/` 에 두어 앱 타깃과 위젯 타깃에 같이 들어가게 한다(@bacons/apple-targets 규칙). 서버는 다음
/// 편지 때 update 토큰이 죽은 것을 보고 새로 띄운다.
@available(iOS 17.0, *)
struct LetterLaterIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "나중에"
    static var isDiscoverable: Bool = false

    @Parameter(title: "activityId")
    var activityId: String

    init() {}

    init(activityId: String) {
        self.activityId = activityId
    }

    func perform() async throws -> some IntentResult {
        for activity in Activity<BinuActivityAttributes>.activities
        where activity.attributes.activityId == activityId && activity.content.state.kind == "letter" {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        return .result()
    }
}

/// 일정 Live Activity 의 "나중에" — 2026-10-31 시안. 앱을 열지 않고 내린다.
///
/// 앱이 앞으로 돌아올 때마다 `syncLiveActivity` 가 같은 일정을 다시 띄우므로, 내린 일정 id 를 App Group 에
/// 적어 둔다(`keyDismissed`). 앱 모듈(`BinuLiveActivities.sync`)이 그 id 면 다시 띄우지 않는다.
/// 이 intent 는 앱 프로세스에서 돈다 — 그래서 App Group 은 앱 번들 ID 로 찾는다.
@available(iOS 17.0, *)
struct EventLaterIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "나중에"
    static var isDiscoverable: Bool = false
    static let keyDismissed = "eventActivityDismissed"

    @Parameter(title: "activityId")
    var activityId: String

    init() {}

    init(activityId: String) {
        self.activityId = activityId
    }

    func perform() async throws -> some IntentResult {
        if let bundleId = Bundle.main.bundleIdentifier {
            UserDefaults(suiteName: "group." + bundleId)?.set(activityId, forKey: Self.keyDismissed)
        }
        for activity in Activity<BinuActivityAttributes>.activities
        where activity.attributes.activityId == activityId && activity.content.state.kind == "event" {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        return .result()
    }
}
