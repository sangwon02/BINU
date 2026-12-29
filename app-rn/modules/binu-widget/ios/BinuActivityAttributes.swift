// ⚠️ 이 파일은 두 곳에 똑같이 있다 — 앱 쪽(modules/binu-widget/ios)과 위젯 쪽(targets/widget/_shared).
// ActivityKit 은 타입 이름 · Codable 모양으로 둘을 같은 것으로 본다. 한쪽만 고치면 Live Activity 가
// 뜨지 않는다. `npx jest __tests__/features/widget` 이 두 파일이 같은지 검사한다.

import ActivityKit
import Foundation

/// BINU Live Activity(다이내믹 아일랜드 · 잠금화면). 두 종류다:
///
/// - `event`: 내 일정 한 시간 전부터 시작까지 카운트다운. 앱이 켜져 있을 때 앱이 시작한다.
/// - `letter`: 편지 도착. 앱이 꺼져 있을 때 오므로 서버의 APNs push-to-start 로 시작한다.
///
/// **본문은 담지 않는다** — 잠금화면에 그대로 보인다. 이름 · 일정 제목 · 시각 · 개수뿐이다.
/// 시각은 epoch **초**(Double)다 — APNs 의 content-state JSON 을 그대로 디코딩하기 위해서다
/// (`Date` 의 기본 디코딩은 2001년 기준이라 서버 값과 어긋난다).
@available(iOS 16.1, *)
struct BinuActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// `"event"` | `"letter"`
        var kind: String
        /// 말풍선 첫 줄(흰색).
        var line1: String
        /// 말풍선 둘째 줄(시안).
        var line2: String
        /// 카운트다운 끝(일정 시작). 없으면 카운트다운을 그리지 않는다.
        var targetAt: Double?
        /// 진행 막대의 시작(보통 일정 한 시간 전).
        var fromAt: Double?
        /// 누르면 여는 앱 경로(`/schedule` · `/chat/<id>`).
        var openPath: String
        /// 안 읽은 편지 수(letter).
        var count: Int
        /// 일정 제목(event) — 다이내믹 아일랜드 펼침 "1시간 뒤 팀 회식". 옛 앱 · 서버 푸시에는 없다.
        var title: String? = nil
    }

    /// 일정 id 또는 편지 방 id — 같은 것에 Live Activity 를 두 번 띄우지 않는다.
    var activityId: String
}
