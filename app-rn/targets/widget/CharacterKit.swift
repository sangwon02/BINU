import SwiftUI

/// 2026-10-31 위젯 시안 — 위젯 · 다이내믹 아일랜드가 **사용자가 설정에서 고른 마스티콘**(가림 무늬 9종)을
/// 그 캐릭터 색으로 그린다. 앱이 `sync` 때 고른 id 를 스냅샷 `masticon` 에 적는다(README 계약 2).
extension MasticonCharacter {
    /// 스냅샷의 id → 캐릭터. 모르는 값 · 없음(옛 앱 · 안드로이드)은 앱 기본값과 같은 라임.
    init(id: String?) {
        self = id.flatMap(MasticonCharacter.init(rawValue:)) ?? .lime
    }

    /// 지금 고른 캐릭터 — Live Activity 처럼 entry 가 없는 곳은 App Group 에서 바로 읽는다.
    static var current: MasticonCharacter { MasticonCharacter(id: WidgetStore.snapshot().masticon) }

    var color: Color { Color(hex: hex) }

    /// 이 색 위에 얹는 글자색 — 파랑(문어)만 흰 글자, 나머지는 검정(앱 말풍선과 같은 규칙).
    var onColor: Color { self == .octopus ? Palette.white : Palette.black }

    /// 알림 머리에 쓰는 이름. 라임 · 핑크는 시안 이름(라임이 · 두비), 나머지는 앱 설정의 한국어 이름.
    var displayName: String {
        switch self {
        case .lime: return "라임이"
        case .pink: return "두비"
        case .octopus: return "문어"
        case .red: return "레드"
        case .cream: return "크림"
        case .purple: return "퍼플"
        case .orange: return "오렌지"
        case .teal: return "민트"
        case .yellow: return "옐로"
        }
    }
}

/// 캐릭터 한 장 — 잘라 낸 그림을 비율 그대로, 가운데 맞춰 그린다.
struct CharacterShape: Shape {
    var character: MasticonCharacter
    /// 눈 감은 얼굴 — 몸에 둘러싸인 빈칸(눈)을 몸 색으로 메운다(2026-11-03 시안 "졸린 얼굴").
    var closedEyes = false

    func path(in rect: CGRect) -> Path {
        let vp = character.viewport
        let scale = min(rect.width / vp.width, rect.height / vp.height)
        let dx = rect.minX + (rect.width - vp.width * scale) / 2
        let dy = rect.minY + (rect.height - vp.height * scale) / 2
        var path = Path()
        for r in character.rects + (closedEyes ? character.eyeHoles : []) {
            path.addRect(CGRect(x: dx + r.minX * scale, y: dy + r.minY * scale, width: r.width * scale, height: r.height * scale))
        }
        return path
    }
}

extension MasticonCharacter {
    /// 몸에 둘러싸인 빈칸 — 9종 모두 눈이다. 바깥에서 닿는 빈칸을 지우고 남은 칸.
    var eyeHoles: [CGRect] {
        let w = Int(viewport.width)
        let h = Int(viewport.height)
        var body = Array(repeating: Array(repeating: false, count: w), count: h)
        for r in rects {
            for y in max(0, Int(r.minY))..<min(h, Int(r.maxY.rounded(.up))) {
                for x in max(0, Int(r.minX))..<min(w, Int(r.maxX.rounded(.up))) { body[y][x] = true }
            }
        }
        var outside = Array(repeating: Array(repeating: false, count: w), count: h)
        var stack: [(Int, Int)] = []
        for x in 0..<w { stack += [(x, 0), (x, h - 1)] }
        for y in 0..<h { stack += [(0, y), (w - 1, y)] }
        while let (x, y) = stack.popLast() {
            guard x >= 0, y >= 0, x < w, y < h, !body[y][x], !outside[y][x] else { continue }
            outside[y][x] = true
            stack += [(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)]
        }
        var holes: [CGRect] = []
        for y in 0..<h {
            for x in 0..<w where !body[y][x] && !outside[y][x] {
                holes.append(CGRect(x: x, y: y, width: 1, height: 1))
            }
        }
        return holes
    }
}

/// 캐릭터를 자기 색으로.
struct CharacterView: View {
    var character: MasticonCharacter
    var closedEyes = false

    var body: some View {
        CharacterShape(character: character, closedEyes: closedEyes)
            .fill(character.color)
            .accessibilityLabel(character.displayName)
    }
}

// MARK: - 2026-11-03 시안 "상황별 위젯"

/// 홈 위젯 캐릭터 자세 — 대사 줄의 `pose`. 위젯은 움직일 수 없어서 시안 움직임의 한 장면으로 그린다.
enum MascotPose: String {
    /// 그냥 서 있기.
    case stand
    /// 아래에서 고개만 내밀기(새 편지 · 출발 임박) — 몸의 78% 만큼 내려가 아래가 잘린다.
    case peek
    /// 졸기(안 읽은 편지 · 새벽) — 눈을 감고 조금 가라앉는다.
    case sleep
    /// 폴짝(다 읽음) — 뛰어오른 순간.
    case hop

    /// 서 있는 자리에서 몸 높이의 몇 배만큼 내려 그리나(음수 = 위로).
    var drop: CGFloat {
        switch self {
        case .stand: return 0
        case .peek: return 0.78
        case .sleep: return 0.04
        case .hop: return -0.22
        }
    }
}

/// 캐릭터 머리 위 픽셀 표시 — 대사 줄의 `cue`. 캐릭터 색으로 그린다.
enum MascotCue: String {
    case excl, zz, clock, spark

    var rows: [String] {
        switch self {
        case .excl: return ["1", "1", "1", ".", "1"]
        case .zz: return ["......111", "11111..1.", "...1..111", "..1......", ".1.......", "11111...."]
        case .clock: return [".111.", "1.1.1", "1.111", "1...1", ".111."]
        case .spark: return ["1...1", ".....", "..1..", ".....", "1...1"]
        }
    }

    var columns: Int { rows.first?.count ?? 1 }
    var height: Int { rows.count }
}

struct CueShape: Shape {
    var cue: MascotCue

    func path(in rect: CGRect) -> Path {
        let cell = min(rect.width / CGFloat(cue.columns), rect.height / CGFloat(cue.height))
        var path = Path()
        for (y, row) in cue.rows.enumerated() {
            for (x, c) in row.enumerated() where c == "1" {
                path.addRect(CGRect(x: rect.minX + CGFloat(x) * cell, y: rect.minY + CGFloat(y) * cell, width: cell, height: cell))
            }
        }
        return path
    }
}

/// 오른쪽 위 "BINU" 워드마크 — 앱과 같은 Michroma.
struct BinuWordmark: View {
    var size: CGFloat = 14

    var body: some View {
        Text("BINU")
            .font(.custom("Michroma-Regular", fixedSize: size))
            .foregroundColor(Palette.wordmark)
            .accessibilityHidden(true)
    }
}

extension Font {
    /// 시안 본문 글꼴 — 앱과 같은 Pretendard. 시스템 글자 크기와 상관없이 크기를 지킨다.
    static func pretendard(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        let name: String
        switch weight {
        case .bold, .heavy, .black: name = "Pretendard-Bold"
        case .semibold: name = "Pretendard-SemiBold"
        case .medium: name = "Pretendard-Medium"
        default: name = "Pretendard-Regular"
        }
        return .custom(name, fixedSize: size)
    }
}
