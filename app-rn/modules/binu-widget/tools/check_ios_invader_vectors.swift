// iOS 위젯 미니게임(targets/widget/InvaderGame.swift)이 골든 벡터를 통과하는지 · 시간 낙하 뒤 다시 들어오기가
// 맞는지 — 맥에서:
//
//   cd app-rn
//   swiftc -o /tmp/binu-invader targets/widget/InvaderGame.swift \
//     modules/binu-widget/tools/check_ios_invader_vectors.swift && /tmp/binu-invader
//
// 벡터가 깨지면 다시 만들어 덮지 않는다 — 규칙을 일부러 바꾼 PR 에서만 고친다(README 계약 5).

import Foundation

struct VectorFile: Decodable {
    let cols: Int
    let rows: Int
    let stepsPerRow: Int
    let vectors: [Vector]
}

struct Vector: Decodable {
    let name: String
    let seed: UInt32
    let initial: InvaderGame.State
    let steps: [Step]
}

struct Step: Decodable {
    let action: String
    let state: InvaderGame.State
}

// 여러 파일을 한꺼번에 컴파일하면 main.swift 가 아닌 파일에는 맨 위 문장을 둘 수 없다 — @main 으로 연다.
@main
enum CheckInvaderVectors {
    static func main() throws {
        let path = CommandLine.arguments.count > 1
            ? CommandLine.arguments[1]
            : "modules/binu-widget/shared/game/invader_vectors.json"
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        let file = try JSONDecoder().decode(VectorFile.self, from: data)

        var failures = 0
        var turns = 0
        if file.cols != InvaderGame.cols || file.rows != InvaderGame.rows {
            print("✗ 판 크기가 다르다: 벡터 \(file.cols)×\(file.rows) · Swift \(InvaderGame.cols)×\(InvaderGame.rows)")
            failures += 1
        }
        if file.stepsPerRow != InvaderGame.stepsPerRow {
            print("✗ 한 줄의 걸음 수가 다르다: 벡터 \(file.stepsPerRow) · Swift \(InvaderGame.stepsPerRow)")
            failures += 1
        }
        for vector in file.vectors {
            var state = InvaderGame.newGame(seed: vector.seed)
            if state != vector.initial {
                print("✗ \(vector.name) · 시작 상태\n  기대 \(vector.initial)\n  실제 \(state)")
                failures += 1
                continue
            }
            for (i, step) in vector.steps.enumerated() {
                state = InvaderGame.step(state, step.action)
                turns += 1
                if state != step.state {
                    print("✗ \(vector.name) · \(i + 1)턴(\(step.action))\n  기대 \(step.state)\n  실제 \(state)")
                    failures += 1
                    break
                }
            }
        }
        if failures == 0 {
            print("✓ \(file.vectors.count)판 · \(turns)턴 모두 같다")
        }
        let resume = checkResume()
        if resume.failures == 0 { print("✓ iOS 시간 낙하 · 다시 들어오기 \(resume.checks)가지 모두 맞다") }
        if failures + resume.failures > 0 { exit(1) }
    }

    /// iOS 는 버그가 시간으로 내려온다 — 화면에서 죽은 판이 다시 들어올 때(enter) 살아나지 않는지, 산 판은
    /// 보이던 자리에서 잇는지. 시각은 고정값이다.
    static func checkResume() -> (checks: Int, failures: Int) {
        var checks = 0
        var failures = 0
        func expect(_ ok: Bool, _ what: String) {
            checks += 1
            if !ok {
                print("✗ \(what)")
                failures += 1
            }
        }
        typealias G = InvaderGame
        let t0 = Date(timeIntervalSince1970: 1_792_560_000)
        let away = t0.addingTimeInterval(600)
        var played = G.newGame(seed: 7)
        played.score = 3
        played.best = 9
        played.turn = 21
        played.enemyRow = 2
        played.event = G.Event.move
        let interval = G.fallInterval(played.score)

        // 1. 누르지 않고 두었더니 화면에서 바닥까지 내려와 끝났다 → 1분 뒤 편지 화면 → 한참 뒤 다시 들어온다.
        let idleEnd = G.visibleUntil(since: t0, now: away, letterAt: nil)
        expect(idleEnd == t0.addingTimeInterval(G.idleSeconds), "보이던 끝 = 누른 뒤 1분")
        let died = G.fallen(played, since: t0, at: idleEnd).state
        expect(died.over && died.enemyRow == G.bottom, "1분 안에 바닥까지 내려와 끝난다")
        let fresh = G.resumed(died)
        expect(
            fresh.score == 0 && fresh.turn == 0 && fresh.enemyRow == 0 && !fresh.over
                && fresh.best == 9 && fresh.event == G.Event.start,
            "죽은 판에 다시 들어오면 0점 · 0턴 · 맨 위에서 새 판(최고 점수만 남는다): \(fresh)"
        )

        // 2. 세 박자 내려온 뒤 편지가 와서 접혔다 → 다시 들어오면 보이던 자리에서 같은 점수로 잇는다.
        let letterAt = t0.addingTimeInterval(interval * 3.5)
        let folded = G.visibleUntil(since: t0, now: away, letterAt: letterAt)
        expect(folded == letterAt, "편지가 와서 접힌 순간까지만 보였다")
        let kept = G.resumed(G.fallen(played, since: t0, at: folded).state)
        expect(
            kept.enemyRow == played.enemyRow + 3 && kept.score == 3 && kept.turn == 21 && !kept.over
                && kept.event == G.Event.start,
            "산 판은 보이던 자리(2 + 3걸음)에서 잇는다: \(kept)"
        )

        // 3. 1분 안에 다시 들어오면(아직 보이는 중) 지금까지 내려온 만큼만.
        let soon = t0.addingTimeInterval(interval * 2)
        let now2 = G.fallen(played, since: t0, at: G.visibleUntil(since: t0, now: soon, letterAt: nil)).state
        expect(now2.enemyRow == played.enemyRow + 2, "보이는 중이면 지금까지 내려온 만큼")

        // 4. 끝난 판에서 발사(다시) · 새 게임 — 0점 · 0턴 · 맨 위, 최고 점수는 남는다.
        var over = played
        over.over = true
        over.enemyRow = G.bottom
        over.event = G.Event.over
        for action in [G.Action.fire, G.Action.start] {
            let next = G.step(over, action)
            expect(
                next.score == 0 && next.turn == 0 && next.enemyRow == 0 && !next.over && next.best == 9,
                "끝난 판 + \(action) → 0점부터: \(next)"
            )
        }

        // 5. 단계마다 낙하 간격 — 1 · 0.75 · 0.6 · 0.5초, 3단계부터 0.5초. 맨 위에서 바닥(8걸음)까지 그만큼.
        let intervals: [TimeInterval] = [1.0, 0.75, 0.6, 0.5, 0.5, 0.5, 0.5]
        var table: [String] = []
        for (stage, want) in intervals.enumerated() {
            let score = stage * G.stagePoints
            expect(abs(G.fallInterval(score) - want) < 1e-9, "\(stage)단계 간격 \(want)초: \(G.fallInterval(score))")
            var top = G.newGame(seed: 3)
            top.score = score
            // 바닥에 닿는 시각을 0.01초 단위로 재 본다(고정 시각 t0 부터).
            var tick = 0
            while !G.fallen(top, since: t0, at: t0.addingTimeInterval(Double(tick) / 100)).state.over { tick += 1 }
            let seconds = Double(tick) / 100
            expect(abs(seconds - Double(G.bottom) * want) < 0.011, "\(stage)단계 바닥까지 \(Double(G.bottom) * want)초: \(seconds)")
            table.append("\(stage)단계 \(want)초 → \(seconds)초")
        }
        if CommandLine.arguments.contains("--table") { print(table.joined(separator: " · ")) }
        return (checks, failures)
    }
}
