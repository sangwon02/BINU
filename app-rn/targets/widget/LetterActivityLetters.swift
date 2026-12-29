// ⚠️ 이 파일은 두 곳에 똑같이 있다 — 앱 쪽(modules/binu-widget/ios)과 위젯 쪽(targets/widget). 한쪽만 고치면
// 앱과 위젯이 같은 Live Activity 를 다르게 센다. `npx jest __tests__/features/widget` 이 두 파일이 같은지 검사한다.
// Foundation 만 쓴다 — 맥에서 `modules/binu-widget/tools/check_ios_letter_push.swift` 로 바로 돌려 본다(README iOS 절).

import Foundation

/// 편지 Live Activity → 홈 위젯 편지 수 · 보낸 사람. iOS 17.2+ 에서 앱이 꺼져 있을 때 온 편지.
///
/// push-to-start 토큰이 있는 아이폰에는 서버가 편지를 alert 대신 Live Activity 로 알린다(`server/binu_server/
/// services/push.py` `_push_letter_activity` · #172). alert 가 없으니 알림 서비스 extension 이 돌지 않는다. 대신
/// Live Activity 의 content-state(방 · 그 방 편지 수 · 큰 글씨)로 위젯 스냅샷(README 계약 2)을 올린다. 두 곳에서 부른다.
///
/// - 위젯 extension 이 편지 Live Activity 를 그릴 때(`BinuLiveActivity.swift`) — 띄울 때 · 숫자가 오를 때마다.
/// - 앱이 편지 Live Activity 를 볼 때(`LetterActivityTokens`) — push-to-start 로 뜨면 시스템이 update 토큰을 받으라고
///   앱을 백그라운드로 깨운다. 위젯 쪽이 못 쓴 경우의 받침이다.
///
/// 같은 Activity 를 몇 번 보든(잠금화면 · 아일랜드 접힘 · 펼침 · 최소, 앱 · 위젯 둘 다) 한 번만 센다. Activity 마다 이미
/// 센 숫자를 스냅샷 안 `letterActivities` 에 적어 두고 그보다 늘어난 만큼만 더한다. 숫자와 기록을 스냅샷 한 값으로 함께
/// 쓰므로, 앱과 위젯이 같은 상태를 같은 순간에 써도 두 번 더해지지 않는다(둘 다 같은 값을 쓴다).
///
/// 규칙은 알림 서비스 extension(`targets/notification-service/LetterPush.swift`)과 같다 — 로그인한 스냅샷에만 ·
/// 알림 끈 방은 건너뛴다 · 비밀방은 절대 올리지 않는다 · 숫자는 앱이 다시 돌면 `sync` 가 정확한 값으로 덮는다.
enum LetterActivityLetters {
    /// `SharedWidgetStore.keySnapshot` · `WidgetStore.keySnapshot` 과 같다.
    static let keySnapshot = "snapshot"
    /// `GameStore.keyActive` 와 같다 — 편지가 오면 게임을 접는다(`SharedWidgetStore.closeGame`).
    static let keyGameActive = "gameActive"
    /// 스냅샷 안 `{ <Activity id>: { count, at } }` — iOS 만 쓴다. 앱 `sync` · 알림 서비스 extension · 위젯
    /// `WidgetStore.save` 는 모르는 키를 지우지 않는다.
    static let keySeen = "letterActivities"
    /// Live Activity 는 길어야 12시간(8시간 + 잠금화면 4시간) 남는다 — 하루 지난 기록은 지운다.
    static let keepSeen: TimeInterval = 24 * 60 * 60

    /// 큰 글씨(서버 `letter_line`)에서 보낸 사람 이름 — `"민지한테 편지 왔어!"` · 영어 기기 `"A letter from Minji!"`.
    /// 모르는 모양이면 nil(위젯이 "누군가" 로 그린다).
    static func senderName(line: String) -> String? {
        let text = line.trimmingCharacters(in: .whitespacesAndNewlines)
        let name: Substring
        if text.hasSuffix(koreanSuffix) {
            name = text.dropLast(koreanSuffix.count)
        } else if text.hasPrefix(englishPrefix), text.hasSuffix("!"), text.count > englishPrefix.count + 1 {
            name = text.dropFirst(englishPrefix.count).dropLast()
        } else {
            return nil
        }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static let koreanSuffix = "한테 편지 왔어!"
    private static let englishPrefix = "A letter from "

    /// 편지 Live Activity 하나의 지금 상태를 위젯에 올린다. 바꿨으면 true(위젯을 다시 그린다).
    ///
    /// - `activityId`: Activity 하나의 id(`Activity.id` = 위젯의 `ActivityViewContext.activityID`). 같은 방이라도
    ///   새로 띄우면 새 id 다 — 서버는 그 방 숫자를 1부터 다시 센다.
    /// - `roomKey`: attributes 의 `activityId` — 1:1 이면 상대 username, 단톡이면 `g_…`. 알림 끄기 · 말풍선 방.
    /// - `count` · `openPath` · `line`: content-state 의 그 방 편지 수 · `/chat/<id>` · 큰 글씨.
    @discardableResult
    static func note(
        activityId: String,
        kind: String,
        roomKey: String,
        count: Int,
        openPath: String,
        line: String,
        at date: Date,
        defaults: UserDefaults?
    ) -> Bool {
        guard kind == "letter", !activityId.isEmpty, !roomKey.isEmpty, count > 0 else { return false }
        // 비밀방(1:1 `sd_` · 단톡 `sg_`)은 서버가 아예 알리지 않지만, 혹시 와도 위젯에는 올리지 않는다.
        if roomKey.hasPrefix("sd_") || roomKey.hasPrefix("sg_") { return false }
        guard let defaults,
              let raw = defaults.string(forKey: keySnapshot),
              let data = raw.data(using: .utf8),
              var snapshot = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return false }
        guard (snapshot["signedIn"] as? NSNumber)?.boolValue == true else { return false }
        let muted = Set(((snapshot["mutedKeys"] as? [Any]) ?? []).compactMap { $0 as? String })
        if muted.contains(roomKey) { return false }

        let nowMs = Int64(date.timeIntervalSince1970 * 1000)
        let cutoffMs = nowMs - Int64(keepSeen * 1000)
        var seen = ((snapshot[keySeen] as? [String: Any]) ?? [:]).filter { _, value in
            guard let at = ((value as? [String: Any])?["at"] as? NSNumber)?.int64Value else { return false }
            return at >= cutoffMs
        }
        let counted = (((seen[activityId] as? [String: Any])?["count"]) as? NSNumber)?.intValue ?? 0
        // 같은 상태를 다시 그렸거나(이미 셌다) 예전 상태다 — 아무것도 바꾸지 않는다.
        guard count > counted else { return false }

        let letters = max(0, (snapshot["letters"] as? NSNumber)?.intValue ?? 0)
        snapshot["letters"] = letters + (count - counted)
        snapshot["latest"] = [
            "name": senderName(line: line).map { $0 as Any } ?? NSNull(),
            "key": roomKey,
            "openPath": openPath.isEmpty ? (NSNull() as Any) : (openPath as Any),
            "at": NSNumber(value: nowMs),
        ] as [String: Any]
        seen[activityId] = ["count": count, "at": NSNumber(value: nowMs)] as [String: Any]
        snapshot[keySeen] = seen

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
