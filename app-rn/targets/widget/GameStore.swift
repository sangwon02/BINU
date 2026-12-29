import AppIntents
import Foundation
import WidgetKit

/// 지금 보여 줄 게임 화면 — 판 하나 + 이번 턴의 폭발 자리 + 편지 화면으로 돌아갈 시각.
struct GameScreen: Equatable {
    let state: InvaderGame.State
    /// 이번 턴에 명중했다면 버그가 맞은 높이(걸음 · 반 줄 단위, `enemyRow` 와 같다). 규칙은 명중하자마자
    /// 새 버그를 내보내므로 상태만으로는 폭발 자리를 알 수 없다 — 턴을 넘긴 쪽(`GameStore.apply`)이 적어 둔다.
    let hitRow: Int?
    let until: Date
}

/// 미니게임 판 — App Group 에 둔다(위젯을 다시 그려도 이어서 한다). 키는 안드로이드
/// `WidgetStore.kt` 와 같다: `game` · `gameActive` · `gameLastAt` · `gameHitRow`.
/// 로그아웃하면 앱 모듈(`SharedWidgetStore.clear`)이 점수까지 지운다.
enum GameStore {
    static let keyGame = "game"
    static let keyActive = "gameActive"
    static let keyLastAt = "gameLastAt"
    static let keyHitRow = "gameHitRow"
    static let keyMenuAt = "gameMenuAt"

    static var state: InvaderGame.State? {
        get {
            guard let raw = BinuAppGroup.defaults?.string(forKey: keyGame),
                  let data = raw.data(using: .utf8)
            else { return nil }
            return try? JSONDecoder().decode(InvaderGame.State.self, from: data)
        }
        set {
            guard let value = newValue,
                  let data = try? JSONEncoder().encode(value),
                  let raw = String(data: data, encoding: .utf8)
            else {
                BinuAppGroup.defaults?.removeObject(forKey: keyGame)
                return
            }
            BinuAppGroup.defaults?.set(raw, forKey: keyGame)
        }
    }

    static var active: Bool {
        get { BinuAppGroup.defaults?.bool(forKey: keyActive) ?? false }
        set { BinuAppGroup.defaults?.set(newValue, forKey: keyActive) }
    }

    /// 마지막으로 누른 시각.
    static var lastAt: Date? {
        get {
            guard let ms = BinuAppGroup.defaults?.object(forKey: keyLastAt) as? NSNumber else { return nil }
            return Date(timeIntervalSince1970: ms.doubleValue / 1000)
        }
        set {
            guard let value = newValue else {
                BinuAppGroup.defaults?.removeObject(forKey: keyLastAt)
                return
            }
            BinuAppGroup.defaults?.set(Int64(value.timeIntervalSince1970 * 1000), forKey: keyLastAt)
        }
    }

    /// 방금 턴에 명중한 높이(걸음 · 반 줄 단위, 없으면 -1) — 폭발을 그릴 자리.
    static var hitRow: Int {
        get { (BinuAppGroup.defaults?.object(forKey: keyHitRow) as? NSNumber)?.intValue ?? -1 }
        set { BinuAppGroup.defaults?.set(newValue, forKey: keyHitRow) }
    }

    /// 게임 고르기 화면을 연 시각(2026-10-31 시안 — 마스티콘을 누르면 SELECT GAME). 고르거나 닫으면 지운다.
    static var menuAt: Date? {
        get {
            guard let ms = BinuAppGroup.defaults?.object(forKey: keyMenuAt) as? NSNumber else { return nil }
            return Date(timeIntervalSince1970: ms.doubleValue / 1000)
        }
        set {
            guard let value = newValue else {
                BinuAppGroup.defaults?.removeObject(forKey: keyMenuAt)
                return
            }
            BinuAppGroup.defaults?.set(Int64(value.timeIntervalSince1970 * 1000), forKey: keyMenuAt)
        }
    }

    /// 그 시각에 고르기 화면을 보여 줄까 — 게임과 같은 규칙: 연 지 1분 안이고, 그 뒤로 새 편지가 오지 않았다.
    static func menuUntil(at date: Date, snapshot: WidgetSnapshot) -> Date? {
        guard !active, let opened = menuAt else { return nil }
        let until = opened.addingTimeInterval(InvaderGame.idleSeconds)
        guard date < until else { return nil }
        if let letter = snapshot.latest, letter.arrivedAt > opened { return nil }
        return until
    }

    /// 그 시각에 게임 화면을 보여 줄까 — 들어와 있고, 1분 안에 한 번이라도 눌렀고, 그 뒤로 새 편지가
    /// 오지 않았다(편지가 오면 게임을 접고 편지를 먼저 보여 준다).
    static func screen(at date: Date, snapshot: WidgetSnapshot) -> GameScreen? {
        guard active, let stored = state, let last = lastAt else { return nil }
        let until = last.addingTimeInterval(InvaderGame.idleSeconds)
        guard date < until else { return nil }
        if let letter = snapshot.latest, letter.arrivedAt > last { return nil }
        let now = InvaderGame.fallen(stored, since: last, at: date)
        // 폭발 · 총알은 누른 그 순간의 장면이다 — 버그가 한 걸음이라도 내려오면 지운다.
        let shot = now.falls == 0 && hitRow >= 0 ? hitRow : nil
        return GameScreen(state: now.state, hitRow: shot, until: until)
    }

    /// 지금부터 판이 바뀌는 시각 — 버그가 반 줄씩 내려오는 순간들(끝나거나 `until` 까지).
    static func fallDates(after now: Date, until: Date) -> [Date] {
        guard active, let stored = state, let last = lastAt else { return [] }
        let interval = InvaderGame.fallInterval(stored.score)
        var out: [Date] = []
        var s = InvaderGame.fallen(stored, since: last, at: now).state
        var k = InvaderGame.beats(since: last, at: now, interval: interval) + 1
        while !s.over {
            let date = last.addingTimeInterval(Double(k) * interval)
            guard date < until else { break }
            out.append(date)
            s = InvaderGame.fall(s)
            k += 1
        }
        return out
    }

    /// 한 턴. `action` 은 `InvaderGame.Action` 값 또는 `enter` · `quit`.
    /// 안드로이드 `WidgetUpdater.gameAction` 과 같은 순서다.
    static func apply(_ action: String, now: Date) {
        let nowMs = Int64(now.timeIntervalSince1970 * 1000)
        var current = state ?? InvaderGame.newGame(seed: UInt32(truncatingIfNeeded: nowMs ^ 0x5DEECE66D))
        // 저장된 판은 마지막으로 누른 순간의 판이다. 그 뒤 화면에서 버그가 내려오는 것이 보였던 만큼(1분 뒤
        // 편지 화면으로 돌아가거나 편지가 와서 접힐 때까지) 먼저 내려 둔다 — 화면에서 죽은 판이 다시 들어올 때
        // 살아나지 않게. 화면 밖에 있던 시간은 치지 않는다(`InvaderGame.visibleUntil`).
        if let last = lastAt {
            let until = InvaderGame.visibleUntil(
                since: last,
                now: now,
                letterAt: WidgetStore.snapshot().latest?.arrivedAt
            )
            current = InvaderGame.fallen(current, since: last, at: until).state
        }
        switch action {
        case GameAction.menu:
            // 고르기 화면만 연다 — 판 · 누른 시각은 건드리지 않는다.
            menuAt = now
            active = false
            return
        case GameAction.closeMenu:
            menuAt = nil
            return
        case GameAction.quit:
            // 보이던 판 그대로 접어 둔다. 밖에 있는 동안은 시간이 흐르지 않으니 누른 시각도 지운다.
            state = current
            active = false
            lastAt = nil
            return
        case GameAction.enter:
            menuAt = nil
            // 죽은 판은 0점부터 새 판, 살아 있으면 보이던 자리에서 잇는다.
            state = InvaderGame.resumed(current)
            hitRow = -1
            active = true
        default:
            let next = InvaderGame.step(current, action, turnDescent: false)
            hitRow = next.event == InvaderGame.Event.hit ? current.enemyRow : -1
            state = next
            active = true
        }
        lastAt = now
    }
}

enum GameAction {
    /// 마스티콘을 눌러 게임 고르기 화면을 연다 · 닫는다.
    static let menu = "menu"
    static let closeMenu = "closeMenu"
    /// 고르기 화면의 BUG — "버그 막기" 에 들어간다.
    static let enter = "enter"
    static let quit = "quit"
}

/// 미니게임 버튼 하나 = 한 턴. 위젯 extension 안에서 돈다 — 앱은 열리지 않는다(iOS 17).
struct GameIntent: AppIntent {
    static var title: LocalizedStringResource = "버그 막기"
    static var isDiscoverable: Bool = false

    @Parameter(title: "action")
    var action: String

    init() {}

    init(action: String) {
        self.action = action
    }

    func perform() async throws -> some IntentResult {
        GameStore.apply(action, now: Date())
        WidgetCenter.shared.reloadTimelines(ofKind: MasticonWidget.kind)
        return .result()
    }
}
