// iOS 알림 서비스 extension(targets/notification-service)의 편지 +1 규칙이 안드로이드 `LetterPushReceiver` 와
// 같은지 · 편지 Live Activity(iOS 17.2+ · `targets/widget/LetterActivityLetters.swift`)를 한 번만 세는지 · 쓴 스냅샷을
// 위젯(`targets/widget/WidgetStore.swift`)이 그대로 읽는지 — 맥에서:
//
//   cd app-rn
//   swiftc -o /tmp/binu-letter-push targets/notification-service/LetterPush.swift \
//     targets/widget/WidgetStore.swift targets/widget/LetterActivityLetters.swift \
//     modules/binu-widget/tools/check_ios_letter_push.swift && /tmp/binu-letter-push
//
// App Group 대신 임시 UserDefaults 묶음에 쓰고, 끝나면 지운다.

import Foundation

@main
enum CheckLetterPush {
    static var failures = 0
    static var checks = 0
    static var suites: [String] = []

    static func expect(_ ok: Bool, _ what: String) {
        checks += 1
        if !ok {
            failures += 1
            print("✗ \(what)")
        }
    }

    static func fresh() -> UserDefaults {
        let suite = "binu.check-letter-push.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: suite)!
        suites.append(suite)
        return d
    }

    /// 앱 모듈 `SharedWidgetStore` 가 `sync` 뒤에 남기는 모양.
    static func signedIn(letters: Int, muted: [String] = [], latest: [String: Any]? = nil) -> UserDefaults {
        let d = fresh()
        let snap: [String: Any] = [
            "version": 1,
            "signedIn": true,
            "letters": letters,
            "latest": latest ?? NSNull(),
            "mutedKeys": muted,
            "events": [["id": "e1", "title": "회의", "startAt": 1_792_560_000_000, "endAt": 1_792_563_600_000]],
            "weather": ["lat": 37.5665, "lon": 126.978],
        ]
        let data = try! JSONSerialization.data(withJSONObject: snap)
        d.set(String(data: data, encoding: .utf8)!, forKey: LetterPushStore.keySnapshot)
        d.set(true, forKey: LetterPushStore.keyGameActive)
        return d
    }

    static func widget(_ d: UserDefaults) -> WidgetSnapshot? {
        guard let raw = d.string(forKey: WidgetStore.keySnapshot), let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }

    static func main() {
        let at = Date(timeIntervalSince1970: 1_792_560_123)
        let atMs = Int64(1_792_560_123_000)

        // --- 어떤 푸시가 편지인가 ---------------------------------------------------------------
        let oneToOne = PushLetter(userInfo: ["sender": "u_alice", "aps": ["alert": ["title": "민지"]]], title: "민지")
        expect(oneToOne == PushLetter(userInfo: ["sender": "u_alice"], title: "민지"), "1:1 content-free 푸시는 편지")
        expect(oneToOne?.key == "u_alice" && oneToOne?.openPath == nil, "1:1 은 방을 몰라 채팅 목록을 연다")
        let group = PushLetter(userInfo: ["sender": "u_bob", "conversationId": "g_42"], title: "철수")
        expect(group?.key == "g_42" && group?.openPath == "/chat/g_42", "단톡(레거시) 은 그 방을 연다")
        expect(PushLetter(userInfo: ["type": "friend_request", "requestId": "r1"], title: "친구 요청") == nil, "친구 요청은 편지가 아니다")
        expect(PushLetter(userInfo: ["type": "friend_request", "sender": "u_alice"], title: "x") == nil, "type 이 붙으면 편지가 아니다")
        expect(PushLetter(userInfo: [:], title: "BINU") == nil, "sender 가 없으면 편지가 아니다")
        expect(PushLetter(userInfo: ["sender": ""], title: "BINU") == nil, "빈 sender 는 편지가 아니다")
        expect(PushLetter(userInfo: ["sender": "u_a", "conversationId": "sd_1"], title: "x") == nil, "비밀 1:1 은 올리지 않는다")
        expect(PushLetter(userInfo: ["sender": "u_a", "conversationId": "sg_1"], title: "x") == nil, "비밀 단톡은 올리지 않는다")
        expect(PushLetter(userInfo: ["sender": "u_a"], title: "  ")?.name == nil, "빈 제목은 이름 없음")
        expect(PushLetter(userInfo: ["sender": "u_a", "conversationId": "g_a b"], title: "x")?.openPath == "/chat/g_a%20b", "방 id 는 encodeURIComponent 처럼")

        // --- App Group ---------------------------------------------------------------------------
        expect(LetterPushStore.appGroupId(extensionBundleId: "com.klstudio.binu.notification-service") == "group.com.klstudio.binu", "운영 그룹")
        expect(LetterPushStore.appGroupId(extensionBundleId: "com.klstudio.binu.dev.notification-service") == "group.com.klstudio.binu.dev", "dev 그룹")
        expect(LetterPushStore.appGroupId(extensionBundleId: "com.klstudio.binu.widget") == nil, "모르는 번들은 쓰지 않는다")
        expect(LetterPushStore.appGroupId(extensionBundleId: ".notification-service") == nil, "접미뿐이면 쓰지 않는다")
        expect(LetterPushStore.appGroupId(extensionBundleId: nil) == nil, "번들 ID 가 없으면 쓰지 않는다")
        expect(LetterPushStore.noteLetter(oneToOne!, at: at, defaults: nil) == false, "저장소가 없으면 그냥 지나간다")

        // --- +1 · 최근 편지 · 게임 접기 ----------------------------------------------------------
        let d = signedIn(letters: 2)
        expect(LetterPushStore.noteLetter(oneToOne!, at: at, defaults: d), "로그인 스냅샷이면 쓴다")
        if let w = widget(d) {
            expect(w.letters == 3, "편지 +1 (실제 \(w.letters))")
            expect(w.latest == Letter(name: "민지", key: "u_alice", openPath: nil, at: atMs), "최근 편지 = 이 사람 (실제 \(String(describing: w.latest)))")
            expect(w.signedIn && w.events.count == 1 && w.weather == WeatherPoint.seoul, "다른 값은 그대로")
        } else {
            expect(false, "위젯이 스냅샷을 읽는다")
        }
        expect(d.bool(forKey: LetterPushStore.keyGameActive) == false, "편지가 오면 게임을 접는다")
        let raw = (try? JSONSerialization.jsonObject(with: d.string(forKey: LetterPushStore.keySnapshot)!.data(using: .utf8)!)) as? [String: Any]
        expect(raw?["version"] as? Int == 1 && (raw?["latest"] as? [String: Any])?["openPath"] is NSNull, "JSON null 모양을 지킨다")

        LetterPushStore.noteLetter(group!, at: at.addingTimeInterval(5), defaults: d)
        expect(widget(d)?.letters == 4 && widget(d)?.latest?.key == "g_42" && widget(d)?.latest?.name == "철수", "두 번째 편지 — 숫자 · 최근 편지")

        // 앱이 다시 돌면 `sync` 가 정확한 값으로 덮는다(BinuWidgetModule.sync 와 같은 모양으로 덮어 본다).
        let synced = signedIn(letters: 1)
        LetterPushStore.noteLetter(oneToOne!, at: at, defaults: synced)
        expect(widget(synced)?.letters == 2, "sync 기준점 위에 +1")

        // --- 쓰지 않는 경우 ----------------------------------------------------------------------
        let none = fresh()
        expect(LetterPushStore.noteLetter(oneToOne!, at: at, defaults: none) == false && none.string(forKey: LetterPushStore.keySnapshot) == nil, "스냅샷이 없으면(앱을 안 열었다 · 로그아웃) 쓰지 않는다")

        let out = fresh()
        out.set(#"{"version":1,"signedIn":false,"letters":0,"latest":null,"mutedKeys":[]}"#, forKey: LetterPushStore.keySnapshot)
        out.set(true, forKey: LetterPushStore.keyGameActive)
        expect(LetterPushStore.noteLetter(oneToOne!, at: at, defaults: out) == false && widget(out)?.letters == 0, "로그아웃 상태면 쓰지 않는다")
        expect(out.bool(forKey: LetterPushStore.keyGameActive), "쓰지 않으면 게임도 그대로")

        let mutedSender = signedIn(letters: 2, muted: ["u_alice"])
        expect(LetterPushStore.noteLetter(oneToOne!, at: at, defaults: mutedSender) == false && widget(mutedSender)?.letters == 2, "알림 끈 1:1 방은 올리지 않는다")
        let mutedRoom = signedIn(letters: 2, muted: ["g_42"])
        expect(LetterPushStore.noteLetter(group!, at: at, defaults: mutedRoom) == false && widget(mutedRoom)?.letters == 2, "알림 끈 단톡은 올리지 않는다")

        let broken = fresh()
        broken.set("{not json", forKey: LetterPushStore.keySnapshot)
        expect(LetterPushStore.noteLetter(oneToOne!, at: at, defaults: broken) == false && broken.string(forKey: LetterPushStore.keySnapshot) == "{not json", "깨진 스냅샷은 건드리지 않는다")

        let negative = signedIn(letters: -3)
        LetterPushStore.noteLetter(oneToOne!, at: at, defaults: negative)
        expect(widget(negative)?.letters == 1, "음수는 0 에서 센다")

        // Signal 경로 단톡 푸시(`push_content_free_to_recipient`)는 data 가 `{sender}` 뿐이라 단톡인지 모른다 — 확장에서는
        // 단톡 알림 끄기(`g_…`)가 걸리지 않고, 그 사람과의 1:1 을 꺼 두면 단톡 편지도 오르지 않는다. 안드로이드 receiver 와
        // 같고 다음 `sync` 에서 맞춰진다(README). 고치려면 서버가 단톡 data 에 `conversationId` 를 실어야 한다 — 지금 동작을 못박아 둔다.
        let signalGroup = PushLetter(userInfo: ["sender": "u_bob"], title: "철수")!
        let groupMuted = signedIn(letters: 2, muted: ["g_42"])
        expect(LetterPushStore.noteLetter(signalGroup, at: at, defaults: groupMuted) && widget(groupMuted)?.letters == 3, "Signal 단톡 푸시는 방을 몰라 단톡 알림 끄기가 걸리지 않는다(안드로이드와 같다)")
        let directMuted = signedIn(letters: 2, muted: ["u_bob"])
        expect(!LetterPushStore.noteLetter(signalGroup, at: at, defaults: directMuted) && widget(directMuted)?.letters == 2, "그 사람과의 1:1 을 꺼 두면 Signal 단톡 편지도 오르지 않는다(안드로이드와 같다)")

        // --- 아이폰 17.2+ · 편지 Live Activity ---------------------------------------------------------
        // push-to-start 토큰이 있으면 서버는 alert 대신 Live Activity 로 알린다 — 확장이 돌지 않는다. 위젯 extension 이
        // 그릴 때 · 앱이 볼 때 `LetterActivityLetters.note` 로 센다.
        func noteLA(
            _ d: UserDefaults, id: String = "A1", room: String = "u_alice", count: Int,
            line: String = "민지한테 편지 왔어!", kind: String = "letter", path: String? = nil, at t: Date = at
        ) -> Bool {
            LetterActivityLetters.note(
                activityId: id, kind: kind, roomKey: room, count: count, openPath: path ?? "/chat/" + room,
                line: line, at: t, defaults: d
            )
        }
        func seen(_ d: UserDefaults) -> [String: Any]? {
            let raw = (try? JSONSerialization.jsonObject(with: d.string(forKey: LetterActivityLetters.keySnapshot)!.data(using: .utf8)!)) as? [String: Any]
            return raw?[LetterActivityLetters.keySeen] as? [String: Any]
        }

        expect(LetterActivityLetters.keySnapshot == WidgetStore.keySnapshot && LetterActivityLetters.keySnapshot == LetterPushStore.keySnapshot, "Live Activity 도 같은 스냅샷 키에 쓴다")
        expect(LetterActivityLetters.keyGameActive == LetterPushStore.keyGameActive, "Live Activity 도 같은 게임 키를 접는다")

        let la = signedIn(letters: 2)
        expect(noteLA(la, count: 1), "띄우기 — 로그인 스냅샷이면 쓴다")
        if let w = widget(la) {
            expect(w.letters == 3, "띄우기 — 편지 +1 (실제 \(w.letters))")
            expect(w.latest == Letter(name: "민지", key: "u_alice", openPath: "/chat/u_alice", at: atMs), "최근 편지 = 이 방 · 큰 글씨의 이름 (실제 \(String(describing: w.latest)))")
            expect(w.signedIn && w.events.count == 1 && w.weather == WeatherPoint.seoul, "Live Activity — 다른 값은 그대로")
        } else {
            expect(false, "위젯이 Live Activity 가 쓴 스냅샷을 읽는다")
        }
        expect(la.bool(forKey: LetterPushStore.keyGameActive) == false, "Live Activity 편지도 게임을 접는다")
        la.set(true, forKey: LetterPushStore.keyGameActive)
        expect(!noteLA(la, count: 1) && widget(la)?.letters == 3, "같은 상태를 다시 그려도(잠금화면 · 아일랜드 · 앱) 한 번만 센다")
        expect(la.bool(forKey: LetterPushStore.keyGameActive), "다시 그리기만 하면 게임도 그대로")
        expect(noteLA(la, count: 3, at: at.addingTimeInterval(60)) && widget(la)?.letters == 5, "숫자 올리기 — 늘어난 만큼(서버가 기다리며 센 편지까지)")
        expect(!noteLA(la, count: 2) && widget(la)?.letters == 5, "예전 상태는 세지 않는다")
        expect(noteLA(la, id: "A2", count: 1) && widget(la)?.letters == 6, "같은 방을 새로 띄우면 1부터 다시 센다")
        expect(noteLA(la, id: "G1", room: "g_42", count: 1, line: "철수한테 편지 왔어!") && widget(la)?.latest?.key == "g_42" && widget(la)?.latest?.name == "철수" && widget(la)?.latest?.openPath == "/chat/g_42", "단톡 Live Activity 는 그 방을 연다")

        // 앱과 위젯이 같은 상태를 같은 순간에 써도 두 번 더하지 않는다 — 둘 다 같은 기준에서 같은 값을 쓴다.
        let other = fresh()
        other.set(la.string(forKey: LetterActivityLetters.keySnapshot), forKey: LetterActivityLetters.keySnapshot)
        expect(noteLA(la, id: "B1", count: 1) && noteLA(other, id: "B1", count: 1) && widget(la) == widget(other) && widget(la)?.letters == 8, "앱 · 위젯이 같은 기준에서 쓰면 같은 값 — 나중 쪽이 이겨도 +1")

        // 다른 쓰는 쪽(알림 서비스 extension · 위젯 "나중에")이 고쳐 써도 센 기록이 남는다.
        LetterPushStore.noteLetter(oneToOne!, at: at, defaults: la)
        expect(widget(la)?.letters == 9 && !noteLA(la, id: "A2", count: 1) && widget(la)?.letters == 9, "알림 서비스 extension 이 고쳐 써도 같은 편지를 다시 세지 않는다")
        if var snap = widget(la) {
            snap.latest = nil
            WidgetStore.save(snap, defaults: la)
            expect(widget(la)?.latest == nil && widget(la)?.letters == 9, "위젯 \"나중에\" — 말풍선만 내린다")
            expect(seen(la)?["A2"] != nil && !noteLA(la, id: "A2", count: 1) && widget(la)?.letters == 9, "위젯 \"나중에\" 뒤에도 같은 편지를 다시 세지 않는다")
            let raw = (try? JSONSerialization.jsonObject(with: la.string(forKey: WidgetStore.keySnapshot)!.data(using: .utf8)!)) as? [String: Any]
            expect(raw?["latest"] is NSNull && raw?["version"] as? Int == 1, "WidgetStore.save 도 JSON null 모양을 지킨다")
        } else {
            expect(false, "위젯이 스냅샷을 읽는다(나중에)")
        }

        let laMuted = signedIn(letters: 2, muted: ["g_42"])
        expect(!noteLA(laMuted, id: "G2", room: "g_42", count: 2) && widget(laMuted)?.letters == 2, "알림 끈 단톡 — Live Activity 는 방 id 를 알아 건너뛴다")
        expect(!noteLA(laMuted, id: "S1", room: "sd_1", count: 1) && !noteLA(laMuted, id: "S2", room: "sg_1", count: 1) && widget(laMuted)?.letters == 2, "비밀방 Live Activity 는 절대 올리지 않는다")
        expect(!noteLA(laMuted, id: "E1", room: "evt_1", count: 1, kind: "event") && !noteLA(laMuted, id: "Z1", count: 0) && widget(laMuted)?.letters == 2, "일정 Live Activity · 0 편지는 세지 않는다")
        expect(!noteLA(laMuted, id: "", count: 1) && !noteLA(laMuted, id: "Y1", room: "", count: 1), "id · 방이 없으면 세지 않는다")
        expect(!noteLA(fresh(), count: 1), "스냅샷이 없으면(앱을 안 열었다 · 로그아웃) Live Activity 도 쓰지 않는다")
        expect(!noteLA(out, count: 1) && widget(out)?.letters == 0, "로그아웃 상태면 Live Activity 도 쓰지 않는다")
        expect(LetterActivityLetters.note(activityId: "A1", kind: "letter", roomKey: "u_a", count: 1, openPath: "", line: "x", at: at, defaults: nil) == false, "Live Activity — 저장소가 없으면 그냥 지나간다")

        let unknown = signedIn(letters: 0)
        expect(noteLA(unknown, count: 1, line: "BINU", path: "") && widget(unknown)?.latest?.name == nil && widget(unknown)?.latest?.openPath == nil, "모르는 큰 글씨면 이름 없음(위젯이 \"누군가\") · 빈 경로는 null")
        expect(LetterActivityLetters.senderName(line: "민지한테 편지 왔어!") == "민지", "한국어 큰 글씨에서 이름")
        expect(LetterActivityLetters.senderName(line: "A letter from Minji!") == "Minji", "영어 큰 글씨에서 이름")
        expect(LetterActivityLetters.senderName(line: "한테 편지 왔어!") == nil && LetterActivityLetters.senderName(line: "A letter from !") == nil && LetterActivityLetters.senderName(line: "새 메시지") == nil, "이름이 없거나 모르는 모양이면 nil")

        let prune = signedIn(letters: 0)
        _ = noteLA(prune, id: "old", count: 1)
        expect(noteLA(prune, id: "new", count: 1, at: at.addingTimeInterval(LetterActivityLetters.keepSeen + 60)) && seen(prune)?["old"] == nil && seen(prune)?["new"] != nil && widget(prune)?.letters == 2, "하루 지난 기록은 지운다")

        for suite in suites { UserDefaults.standard.removePersistentDomain(forName: suite) }
        if failures == 0 {
            print("✓ 편지 푸시 \(checks)개 확인")
        } else {
            print("✗ \(failures)/\(checks) 실패")
            exit(1)
        }
    }
}
