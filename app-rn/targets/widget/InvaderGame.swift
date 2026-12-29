import Foundation

/// 미니게임 "버그 막기" — `modules/binu-widget/shared/game/invader-game.ts`(기준 구현)를 옮긴 것.
///
/// 규칙은 그 파일의 주석이 정본이다. 이 파일은 Foundation 만 쓴다 — 맥에서 위젯 없이 골든 벡터를
/// 돌릴 수 있게(`modules/binu-widget/tools/check_ios_invader_vectors.swift`, README 계약 5).
enum InvaderGame {
    static let cols = 5
    static let rows = 4
    /// 버그가 한 줄을 몇 걸음에 내려오나 — 2 면 반 줄씩(`enemyRow` 는 걸음 단위).
    static let stepsPerRow = 2
    /// 버그가 마스티콘 줄에 닿는 높이(걸음) — 여기까지 내려오면 게임 끝.
    static let bottom = rows * stepsPerRow

    enum Action {
        static let left = "left"
        static let right = "right"
        static let fire = "fire"
        static let start = "start"
    }

    enum Event {
        static let start = "start"
        static let move = "move"
        static let miss = "miss"
        static let hit = "hit"
        static let over = "over"
        /// iOS 실시간 낙하 — 공용 규칙(invader-game.ts)에는 없다.
        static let fall = "fall"
    }

    /// 안드로이드 `InvaderGame.State` 와 같은 JSON 키.
    struct State: Codable, Equatable {
        /// 마스티콘이 있는 열(0 … cols-1).
        var player: Int
        var enemyCol: Int
        /// 버그의 높이 — 키 이름은 저장된 판과 맞추느라 그대로지만 **걸음(반 줄) 단위**다(0 … bottom).
        /// 줄로는 `enemyRow / stepsPerRow` 이고, 홀수면 두 줄 사이. bottom 이면 마스티콘 줄(게임 끝).
        var enemyRow: Int
        var score: Int
        var best: Int
        /// 이번 판에서 지난 턴 수 — 버그가 내려오는 박자.
        var turn: Int
        /// 다음 xorshift32 씨앗(부호 없는 32비트).
        var rng: UInt32
        var over: Bool
        /// 방금 턴에 일어난 일 — 화면이 폭발 · 총알 · 문구를 고른다.
        var event: String
    }

    /// xorshift32 한 걸음.
    static func xorshift32(_ x: UInt32) -> UInt32 {
        var v = x
        v ^= v << 13
        v ^= v >> 17
        v ^= v << 5
        return v
    }

    private static func spawn(_ rng: UInt32) -> (rng: UInt32, col: Int) {
        let next = xorshift32(rng)
        return (next, Int(next % UInt32(cols)))
    }

    /// 몇 점마다 한 단계 오르나.
    static let stagePoints = 5
    /// 0단계 빠르기 — `rateTurns` 턴에 이만큼 걸음(3 이면 4턴에 3걸음).
    static let baseN = 3
    /// 가장 빠를 때 — `rateTurns` 턴에 이만큼(8 이면 매 턴 두 걸음 = 한 줄).
    static let maxN = 8
    /// 빠르기 n 을 몇 턴 동안의 걸음 수로 세나.
    static let rateTurns = 4

    /// 단계 — 0, 1, 2 …(`stagePoints` 점마다).
    static func stageOf(_ score: Int) -> Int { score / stagePoints }

    /// 빠르기 n — `rateTurns` 턴 동안 내려오는 걸음 수. 단계마다 하나씩, `maxN` 까지.
    static func rateN(_ score: Int) -> Int { min(baseN + stageOf(score), maxN) }

    /// 이번 턴(`turn` ≥ 1, 이번 턴까지 센 값)에 버그가 내려오는 걸음(반 줄) 수 — 기준 구현의 박자표.
    /// 피연산자가 0 이상이라 정수 나눗셈이 TS 의 `Math.floor` 와 같다.
    static func halfStepsThisTurn(turn: Int, score: Int) -> Int {
        let n = rateN(score)
        return turn * n / rateTurns - (turn - 1) * n / rateTurns
    }

    /// 0단계 낙하 간격(초) · 가장 짧은 간격.
    static let baseFallInterval: TimeInterval = 1.0
    static let minFallInterval: TimeInterval = 0.5

    /// iOS 위젯의 실시간 낙하 간격(초) — 마지막으로 누른 뒤 이만큼마다 버그가 저절로 한 걸음(반 줄) 내려온다.
    /// 턴 빠르기와 같은 비율로 줄어든다: `max(0.5, 1 × baseN / n)` — 1 · 0.75 · 0.6 · 0.5초, 3단계부터 0.5초.
    /// 위젯은 혼자 돌 수 없어서 타임라인에 낙하 시각마다 화면을 미리 넣어 둔다(`fallen` · `GameStore.fallDates`).
    static func fallInterval(_ score: Int) -> TimeInterval {
        max(minFallInterval, baseFallInterval * Double(baseN) / Double(rateN(score)))
    }

    /// 시간이 흘러 버그가 한 걸음(반 줄) 내려온다. 끝난 판은 그대로.
    static func fall(_ state: State) -> State {
        guard !state.over else { return state }
        var s = state
        s.enemyRow += 1
        s.event = Event.fall
        if s.enemyRow >= bottom {
            s.enemyRow = bottom
            s.over = true
            s.event = Event.over
        }
        return s
    }

    // MARK: iOS 시간 낙하 — 위젯 저장소 없이 시각만으로 정한다(맥에서 check 도구가 확인한다).

    /// 이만큼 아무것도 안 누르면 게임을 접고 편지 화면으로 돌아간다(타임라인이 그 시각에 편지 entry 를 둔다).
    static let idleSeconds: TimeInterval = 60

    /// 낙하 박자를 셀 때 봐주는 틈. 2/3초처럼 이진수로 딱 떨어지지 않는 간격은 `last` 에 k 박자를 더한
    /// 시각에서 다시 `last` 를 빼면 k 보다 아주 조금 작아질 수 있다 — 그러면 그 시각의 entry 가 한 박자 늦은
    /// 판을 그리고 다음 entry 에서 두 걸음을 건너뛴다.
    static let beatSlack: TimeInterval = 0.001

    /// `last` 뒤 `date` 까지 지난 낙하 박자 수.
    static func beats(since last: Date, at date: Date, interval: TimeInterval) -> Int {
        Int((max(0, date.timeIntervalSince(last)) + beatSlack) / interval)
    }

    /// 마지막으로 누른 뒤 `date` 까지 시간이 흘러 내려온 판(`fallInterval` 마다 한 걸음 · 반 줄).
    static func fallen(_ stored: State, since last: Date, at date: Date) -> (state: State, falls: Int) {
        let ticks = beats(since: last, at: date, interval: fallInterval(stored.score))
        var s = stored
        var falls = 0
        while falls < ticks && !s.over {
            s = fall(s)
            falls += 1
        }
        return (s, falls)
    }

    /// 버그가 내려오는 것이 화면에 보이던 마지막 시각 — 누른 뒤 `idleSeconds`(편지 화면으로 돌아감), 그 사이
    /// 편지가 와서 게임을 접었다면 그 순간까지. 그 뒤 화면 밖에 있던 시간은 치지 않는다.
    static func visibleUntil(since last: Date, now: Date, letterAt: Date?) -> Date {
        var end = min(now, last.addingTimeInterval(idleSeconds))
        if let letterAt, letterAt > last { end = min(end, letterAt) }
        return max(end, last)
    }

    /// 다시 들어올 때(enter)의 판. 보이던 만큼 내려온 판(`shown`)이 이미 죽었으면 — 누르다 죽었든 보는 사이
    /// 시간이 흘러 죽었든 — 되살리지 않고 0점부터 새 판(최고 점수만 남는다). 살아 있으면 그 자리에서 잇는다.
    static func resumed(_ shown: State) -> State {
        if shown.over { return newGame(seed: shown.rng, best: shown.best) }
        var s = shown
        // 지난 턴(총알 · 폭발)을 다시 보여 주지 않는다. event 는 화면용이라 규칙은 읽지 않는다.
        s.event = Event.start
        return s
    }

    /// 0 은 영원히 0 이라 씨앗으로 쓰지 않는다(1 로 바꾼다).
    static func newGame(seed: UInt32, best: Int = 0) -> State {
        let first = spawn(seed == 0 ? 1 : seed)
        return State(
            player: cols / 2,
            enemyCol: first.col,
            enemyRow: 0,
            score: 0,
            best: best,
            turn: 0,
            rng: first.rng,
            over: false,
            event: Event.start
        )
    }

    /// 한 턴. `turnDescent` 가 false 면 턴 박자로는 내려오지 않는다 — iOS 는 시간으로 내려온다(`fall`).
    /// 기본값(true)이 공용 규칙이고 골든 벡터가 검사하는 쪽이다.
    static func step(_ state: State, _ action: String, turnDescent: Bool = true) -> State {
        if action == Action.start { return newGame(seed: state.rng, best: state.best) }
        if state.over {
            return action == Action.fire ? newGame(seed: state.rng, best: state.best) : state
        }

        var s = state
        s.turn += 1
        if action == Action.left {
            s.player = max(0, s.player - 1)
            s.event = Event.move
        } else if action == Action.right {
            s.player = min(cols - 1, s.player + 1)
            s.event = Event.move
        } else {
            if s.enemyCol == s.player {
                s.score += 1
                s.best = max(s.best, s.score)
                let next = spawn(s.rng)
                s.rng = next.rng
                s.enemyCol = next.col
                s.enemyRow = 0
                s.event = Event.hit
                return s
            }
            s.event = Event.miss
        }

        if turnDescent { s.enemyRow += halfStepsThisTurn(turn: s.turn, score: s.score) }
        if s.enemyRow >= bottom {
            s.enemyRow = bottom
            s.over = true
            s.event = Event.over
        }
        return s
    }
}
