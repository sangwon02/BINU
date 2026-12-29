import AppIntents
import WidgetKit

/// 홈 위젯의 "나중에" — 말풍선의 편지를 내린다(안드로이드 `ACTION_LATER` 와 같다). 앱은 열리지
/// 않는다. 숫자(letters)는 그대로 — 앱이 다시 돌면 `sync` 가 정확한 값으로 맞춘다.
struct LaterIntent: AppIntent {
    static var title: LocalizedStringResource = "나중에"
    static var isDiscoverable: Bool = false

    func perform() async throws -> some IntentResult {
        var snapshot = WidgetStore.snapshot()
        snapshot.latest = nil
        WidgetStore.save(snapshot)
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}
