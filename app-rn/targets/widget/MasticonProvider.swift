import Foundation
import WidgetKit

/// 한 시각의 위젯 상태. 홈 화면 위젯 · 잠금화면 위젯이 같은 entry 를 쓴다.
struct MasticonEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
    let say: Say
    let scene: Scene
    let pose: MasticonFrame
    /// 가장 가까운, 아직 끝나지 않은 일정.
    let event: WidgetEvent?
    /// 일정까지 남은 분 — 이미 시작했으면 음수.
    let eventInMinutes: Int64?
    let eventIsToday: Bool
    /// 말풍선에 쓰는 이름(최대 글자 수 + "…").
    let shownName: String
    /// 미니게임 화면을 보여 줄 때만 — 홈 화면 위젯이 편지 화면 대신 판을 그린다.
    let game: GameScreen?
    /// 게임 고르기 화면(SELECT GAME)을 보여 줄 때만.
    let menu: Bool

    var letter: Letter? { snapshot.latest }

    /// 설정에서 고른 마스티콘.
    var character: MasticonCharacter { MasticonCharacter(id: snapshot.masticon) }

    /// 한 시간 안에 시작하는 일정 — 카운트다운을 보여 준다.
    var eventSoon: WidgetEvent? {
        guard let event, let minutes = eventInMinutes, minutes >= 0, minutes < 60, event.start > date else { return nil }
        return event
    }

    /// 위젯을 눌렀을 때 열 곳 — 편지가 있으면 그 방, 일정이 한 시간 안이면 내 일정, 아니면 채팅 목록.
    var openURL: URL? {
        if let letter { return BinuAppGroup.url(for: letter.openPath ?? "/chats") }
        if let minutes = eventInMinutes, minutes <= 60 { return BinuAppGroup.url(for: "/schedule") }
        return BinuAppGroup.url(for: "/chats")
    }

    static func make(
        at date: Date,
        snapshot: WidgetSnapshot,
        weather: Weather?,
        game: GameScreen? = nil,
        menu: Bool = false
    ) -> MasticonEntry {
        let ctx = LineContext(now: date, snapshot: snapshot, weather: weather)
        let lines = MasticonLines.shared
        return MasticonEntry(
            date: date,
            snapshot: snapshot,
            say: lines.pick(ctx),
            scene: ctx.scene,
            pose: pose(for: ctx, at: date),
            event: ctx.event,
            eventInMinutes: ctx.eventInMinutes,
            eventIsToday: ctx.eventIsToday,
            shownName: lines.fill("{name}", ctx),
            game: game,
            menu: game == nil && menu
        )
    }

    /// iOS 위젯은 프레임 애니메이션을 못 한다 — 상황마다 정지 포즈 한 장(README 계약 3).
    static func pose(for ctx: LineContext, at date: Date) -> MasticonFrame {
        if let letter = ctx.letter {
            // 막 도착한 편지 — 2분 동안 "!" 하고 놀란 얼굴.
            return date.timeIntervalSince(letter.arrivedAt) < alertSeconds ? .alert : .idleRight
        }
        if ctx.scene == .night { return .sleepZ }
        return ctx.hour % 2 == 0 ? .idleRight : .idleLeft
    }

    static let alertSeconds: TimeInterval = 120

    static var sample: MasticonEntry {
        var snapshot = WidgetSnapshot()
        snapshot.signedIn = true
        snapshot.letters = 3
        let date = Date()
        snapshot.latest = Letter(
            name: "민지",
            key: "sample",
            openPath: "/chats",
            at: Int64(date.timeIntervalSince1970 * 1000)
        )
        return make(at: date, snapshot: snapshot, weather: nil)
    }
}

/// 장면 · 대사가 바뀔 시각들을 미리 entry 로 만들어 둔다 — 앱이 꺼져 있어도 시간에 맞춰 바뀐다.
struct MasticonProvider: TimelineProvider {
    /// 이만큼 앞까지 entry 를 만든다. 끝나면 iOS 가 다시 부른다(.atEnd).
    static let horizon: TimeInterval = 12 * 60 * 60
    /// 대사 `letter.read`(`readWithinMin: 5`)가 끝나는 때 — 그 순간 기본 화면으로 다시 그린다.
    static let readCheerSeconds: TimeInterval = 6 * 60

    func placeholder(in context: Context) -> MasticonEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (MasticonEntry) -> Void) {
        if context.isPreview {
            completion(.sample)
            return
        }
        let now = Date()
        let snapshot = WidgetStore.snapshot()
        completion(.make(
            at: now,
            snapshot: snapshot,
            weather: WeatherSource.usable(at: now),
            game: GameStore.screen(at: now, snapshot: snapshot),
            menu: GameStore.menuUntil(at: now, snapshot: snapshot) != nil
        ))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<MasticonEntry>) -> Void) {
        Task {
            let now = Date()
            let snapshot = WidgetStore.snapshot()
            if WeatherSource.isStale(at: now) {
                await WeatherSource.fetch(point: snapshot.weather ?? .seoul)
            }
            // 게임 중이면 지금은 판을, 마지막으로 누르고 1분 뒤부터는 편지 화면을 그린다.
            let game = GameStore.screen(at: now, snapshot: snapshot)
            let menuUntil = GameStore.menuUntil(at: now, snapshot: snapshot)
            var later = Self.boundaries(after: now, snapshot: snapshot)
            if let menuUntil { later = Array(Set(later + [menuUntil])).sorted() }
            if let game {
                // 버그가 저절로 반 줄씩 내려오는 순간마다 판을 다시 그린다 — 위젯은 혼자 돌 수 없다.
                // 두 화면 사이는 `GameBoardView` 가 미끄러지듯 움직여 잇는다.
                later = Array(Set(later + [game.until] + GameStore.fallDates(after: now, until: game.until))).sorted()
            }
            let entries = ([now] + later).map { date in
                MasticonEntry.make(
                    at: date,
                    snapshot: snapshot,
                    weather: WeatherSource.usable(at: date),
                    game: game == nil ? nil : GameStore.screen(at: date, snapshot: snapshot),
                    menu: menuUntil.map { date < $0 } ?? false
                )
            }
            completion(Timeline(entries: entries, policy: .atEnd))
        }
    }

    /// 대사 · 포즈가 바뀔 수 있는 시각 — 매 정각(장면 경계 · 날짜 · 날씨), 편지 "!" 끝 · 기다린 지
    /// 30 · 60분, 일정 세 시간 · 한 시간 · 10분 전 · 시작 · "지금" 이 끝날 때. 안드로이드
    /// `WidgetUpdater.scheduleNextTick` 과 같은 후보다.
    static func boundaries(after now: Date, snapshot: WidgetSnapshot, calendar: Calendar = .current) -> [Date] {
        let end = now.addingTimeInterval(horizon)
        var out = Set<Date>()
        if var hour = calendar.dateInterval(of: .hour, for: now)?.end {
            while hour <= end {
                out.insert(hour)
                hour = hour.addingTimeInterval(3600)
            }
        }
        if let letter = snapshot.latest {
            for seconds: TimeInterval in [MasticonEntry.alertSeconds, 30 * 60, 60 * 60] {
                out.insert(letter.arrivedAt.addingTimeInterval(seconds))
            }
        }
        // "편지 다 읽었다!" 가 끝나는 순간.
        if let readAt = snapshot.readAt {
            out.insert(Date(timeIntervalSince1970: TimeInterval(readAt) / 1000 + readCheerSeconds))
        }
        for event in snapshot.events {
            for minutes in [-180, -60, -10, 0, Int(LineContext.eventNowMinutes)] {
                out.insert(event.start.addingTimeInterval(TimeInterval(minutes * 60)))
            }
            // 일정이 끝나 "다가오는 일정" 이 다음 것으로 넘어가는 순간.
            out.insert(max(event.end, event.start.addingTimeInterval(60)))
        }
        return out.filter { $0 > now && $0 <= end }.sorted()
    }
}
