import AppIntents
import SwiftUI
import WidgetKit

/// 8×8 게임 그림 하나를 주어진 칸에 맞춰 그린다.
struct SpriteShape: Shape {
    var sprite: GameSprite

    func path(in rect: CGRect) -> Path {
        let vp = GameSprite.viewport
        let scale = min(rect.width / vp.width, rect.height / vp.height)
        let dx = rect.minX + (rect.width - vp.width * scale) / 2
        let dy = rect.minY + (rect.height - vp.height * scale) / 2
        var path = Path()
        for r in sprite.rects {
            path.addRect(CGRect(x: dx + r.minX * scale, y: dy + r.minY * scale, width: r.width * scale, height: r.height * scale))
        }
        return path
    }
}

/// 미니게임 "버그 막기" 화면 — 안드로이드 `widget_game.xml` · `GameRenderer.kt` 와 같은 배치 · 크기.
///
/// 바깥 여백 12 · 왼쪽 판(남는 폭 전부, 5×5 칸, 칸 여백 2) · 오른쪽 패널(폭 112, 간격 8). 바탕에는
/// 안드로이드 `widget_bg_stars_4x2` 와 같은 별 점을 깐다. 명중 · 빗나감은 그 턴의 총알 줄기와 폭발을 한
/// 장면에 같이 그린다.
///
/// 버그 · 폭발은 칸이 아니라 높이(걸음 · 반 줄 단위)로 판 위에 띄운다 — 반 줄이면 두 줄 사이에 걸친다.
/// iOS 17 위젯은 두 화면 사이에 바뀐 자리를 움직여 보여 주므로, 버그는 한 칸씩 뛰지 않고 반 줄씩
/// 미끄러지듯 내려온다(안드로이드는 움직일 수 없어 반쪽 그림 두 장으로 같은 자리를 그린다).
struct GameBoardView: View {
    let game: GameScreen

    private static let bugColor = Color(hex: 0xFF6B5B)
    private static let panelWidth: CGFloat = 112
    /// 버그가 한 걸음(반 줄) 내려오는 움직임 — 0.35초, 낙하 간격의 70% 를 넘지 않아 다음 걸음과 겹치지 않는다.
    private var glide: Animation {
        .easeInOut(duration: min(0.35, InvaderGame.fallInterval(state.score) * 0.7))
    }

    private var state: InvaderGame.State { game.state }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            board
            panel
                .frame(width: Self.panelWidth)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(GameStars())
    }

    // MARK: 판

    private var board: some View {
        VStack(spacing: 0) {
            ForEach(0...InvaderGame.rows, id: \.self) { r in
                HStack(spacing: 0) {
                    ForEach(0..<InvaderGame.cols, id: \.self) { c in
                        cellView(content(r, c))
                            .padding(2)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay {
            GeometryReader { geo in
                movers(cell: CGSize(
                    width: geo.size.width / CGFloat(InvaderGame.cols),
                    height: geo.size.height / CGFloat(InvaderGame.rows + 1)
                ))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(message)
    }

    private enum Cell {
        case empty, shot, masticon(MasticonFrame)
    }

    /// 칸에 붙은 것 — 총알 줄기 · 마스티콘. 줄 0–3 은 버그 줄, 줄 4 는 마스티콘 줄. 버그 · 폭발은 `movers`.
    private func content(_ r: Int, _ c: Int) -> Cell {
        let inLine = c == state.player
        if r == InvaderGame.rows {
            return inLine ? .masticon(state.over ? .sleep : .idleRight) : .empty
        }
        guard inLine else { return .empty }
        if let boom = boomPosition {
            // 폭발 아래로 마스티콘까지 총알 줄기 — 폭발에 걸친 칸은 비운다(두 줄 사이면 반 칸 띄운다).
            return r * InvaderGame.stepsPerRow >= boom + InvaderGame.stepsPerRow ? .shot : .empty
        }
        // 빗나간 턴에는 마스티콘 열 끝까지 총알 줄기가 지나간다.
        return state.event == InvaderGame.Event.miss ? .shot : .empty
    }

    /// 안드로이드 ImageView `fitCenter` — 칸 안에서 비율을 지키며 가득.
    @ViewBuilder
    private func cellView(_ cell: Cell) -> some View {
        switch cell {
        case .empty: Color.clear
        case .shot: SpriteShape(sprite: .shot).fill(Palette.lime)
        case let .masticon(pose): MasticonShape(pose: pose).fill(Palette.lime)
        }
    }

    // MARK: 버그 · 폭발 — 높이(걸음)로 띄운다

    /// 버그 높이(걸음). 끝난 판은 마스티콘 줄 — 줄 단위로 저장된 옛 판이 끝나 있어도 바닥에 보인다.
    /// 명중한 화면에서 새 버그가 폭발과 겹치면(같은 열 맨 위) 그 화면에는 폭발만 그린다 — 안드로이드와 같다.
    private var bugPosition: Int? {
        if state.over { return InvaderGame.bottom }
        if let boom = boomPosition, state.enemyCol == state.player, boom < InvaderGame.stepsPerRow { return nil }
        return state.enemyRow
    }

    /// 폭발 높이(걸음) — 명중한 그 화면에만, 버그가 맞은 자리. 마스티콘 줄에 걸치면 아랫반쪽이 가려 반 토막이
    /// 되므로 마지막 버그 줄에 온전히 그린다(안드로이드 `GameBoard.boomAt` 과 같다).
    private var boomPosition: Int? {
        guard state.event == InvaderGame.Event.hit, let hit = game.hitRow else { return nil }
        return min(hit, InvaderGame.bottom - InvaderGame.stepsPerRow)
    }

    /// 판 위에 띄운 버그 · 폭발. 버그는 `.id(state.rng)` 로 한 마리 한 마리를 다른 뷰로 친다 — 씨앗은 새
    /// 버그가 나올 때(명중 · 새 판)만 바뀐다. 그래서 같은 버그가 내려올 때는 자리가 미끄러지고, 맞혀서 새
    /// 버그가 나오면 맞은 자리에서 맨 위로 거슬러 올라가지 않고 그 자리에서 사라지고 맨 위에 새로 나타난다.
    private func movers(cell: CGSize) -> some View {
        ZStack(alignment: .topLeading) {
            if let at = bugPosition {
                floating(SpriteShape(sprite: .bug).fill(Self.bugColor), at: at, col: state.enemyCol, cell: cell)
                    .id(state.rng)
                    .transition(.opacity)
            }
            if let at = boomPosition {
                floating(SpriteShape(sprite: .boom).fill(Palette.yellow), at: at, col: state.player, cell: cell)
                    .id(state.rng)
                    .transition(.opacity)
            }
        }
        .frame(
            width: cell.width * CGFloat(InvaderGame.cols),
            height: cell.height * CGFloat(InvaderGame.rows + 1),
            alignment: .topLeading
        )
        .animation(glide, value: state.enemyRow)
        .animation(glide, value: state.rng)
    }

    /// 칸 하나 크기의 그림을 `col` 열 · 높이 `at`(걸음)에 놓는다. 마스티콘 열에서는 마스티콘 줄 위에서
    /// 잘라 낸다 — 버그 아랫반쪽이 마스티콘 줄로 내려와도 마스티콘이 이긴다.
    private func floating(_ sprite: some View, at: Int, col: Int, cell: CGSize) -> some View {
        let lane = col == state.player ? InvaderGame.rows : InvaderGame.rows + 1
        return sprite
            .padding(2)
            .frame(width: cell.width, height: cell.height)
            .offset(y: CGFloat(at) * cell.height / CGFloat(InvaderGame.stepsPerRow))
            .frame(width: cell.width, height: CGFloat(lane) * cell.height, alignment: .top)
            .clipped()
            .offset(x: CGFloat(col) * cell.width)
    }

    // MARK: 오른쪽 — 점수 · 문구 · 버튼

    private var panel: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(String(format: "점수 %02d", state.score))
                .font(.pretendard(12, weight: .bold))
                .foregroundColor(Palette.orange)
            Text(String(format: "최고 %02d", state.best))
                .font(.pretendard(12))
                .foregroundColor(Palette.white)
                .padding(.top, 4)
            Text(message)
                .font(.pretendard(18))
                .foregroundColor(Palette.cyan)
                .lineLimit(1)
                .minimumScaleFactor(12.0 / 18.0)
                .padding(.top, 8)
            Spacer(minLength: 4)
            HStack(spacing: 6) {
                arrowButton(.arrowLeft, action: InvaderGame.Action.left, label: "왼쪽")
                arrowButton(.arrowRight, action: InvaderGame.Action.right, label: "오른쪽")
            }
            // 끝나면 방향 버튼은 쓸 일이 없다 — 자리는 두고 숨겨서 "다시" 로 눈이 가게 한다.
            .opacity(state.over ? 0 : 1)
            .disabled(state.over)
            HStack(spacing: 6) {
                Button(intent: GameIntent(action: GameAction.quit)) {
                    PixelBox {
                        Text("그만")
                            .font(.pretendard(12))
                            .foregroundColor(Palette.white)
                            .fixedSize()
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("그만")
                Button(intent: GameIntent(action: InvaderGame.Action.fire)) {
                    PixelBox(border: Palette.yellow) {
                        Text(state.over ? "다시" : "발사")
                            .font(.pretendard(12, weight: .bold))
                            .foregroundColor(Palette.yellow)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .frame(maxWidth: .infinity)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(state.over ? "다시" : "발사")
            }
            .padding(.top, 6)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    /// ◀ ▶ — 안드로이드처럼 두 칸이 폭을 반씩 나눈다(그림 16pt · 상자 안쪽 10×7).
    private func arrowButton(_ sprite: GameSprite, action: String, label: String) -> some View {
        Button(intent: GameIntent(action: action)) {
            PixelBox {
                SpriteShape(sprite: sprite)
                    .fill(Palette.white)
                    .frame(width: 16, height: 16)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .frame(maxWidth: .infinity)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var message: String {
        switch state.event {
        // 단계가 올라 낙하 간격이 실제로 짧아지는 명중(5 · 10 · 15점)에만 — 0.5초가 된 뒤로는 "명중!".
        case InvaderGame.Event.hit:
            return InvaderGame.fallInterval(state.score) < InvaderGame.fallInterval(state.score - 1) ? "빨라진다!" : "명중!"
        case InvaderGame.Event.miss: return "빗나갔어"
        case InvaderGame.Event.move: return "조준 중…"
        case InvaderGame.Event.over: return "뚫렸어…"
        default: return "버그를 막아!"
        }
    }
}


/// 별 점 바탕 — 안드로이드 `widget_bg_stars_4x2.xml`(320×150, 2×2 점, 55% 불투명)을 위젯 크기에 늘려 깐다.
struct GameStars: View {
    private static let viewport = CGSize(width: 320, height: 150)
    private static let stars: [(UInt32, [(CGFloat, CGFloat)])] = [
        (0xFF6B5B, [(164, 38), (18, 22), (46, 140), (294, 148)]),
        (0xE0EC63, [(24, 18), (48, 92), (214, 36)]),
        (0x4FE3FF, [(28, 128), (214, 16)]),
        (0xFFFFFF, [(30, 144), (114, 148), (24, 56), (286, 46)]),
        (0xFFD84A, [(284, 34), (60, 146)]),
        (0xB48CFF, [(296, 146)]),
    ]

    var body: some View {
        ZStack {
            ForEach(Self.stars.indices, id: \.self) { i in
                StarDots(points: Self.stars[i].1, viewport: Self.viewport)
                    .fill(Color(hex: Self.stars[i].0).opacity(0.55))
            }
        }
        .accessibilityHidden(true)
    }
}

private struct StarDots: Shape {
    var points: [(CGFloat, CGFloat)]
    var viewport: CGSize

    func path(in rect: CGRect) -> Path {
        let sx = rect.width / viewport.width
        let sy = rect.height / viewport.height
        var path = Path()
        for (x, y) in points {
            path.addRect(CGRect(x: rect.minX + x * sx, y: rect.minY + y * sy, width: 2 * sx, height: 2 * sy))
        }
        return path
    }
}

/// 게임 고르기 — 2026-10-31 시안 "SELECT GAME". 마스티콘을 누르면 편지 화면 대신 뜬다(이스터 에그).
///
/// 지금 놀 수 있는 것은 BUG("버그 막기") 하나다. RUN · SHIP 은 시안 자리만 잡아 두고 회색으로 잠가 둔다 —
/// 눌러도 아무 일이 없다. 시안은 RUN 이 골라진 모습이지만, 잠긴 칸을 밝히면 눌러도 안 되는 것이 눈에 띄므로
/// 놀 수 있는 BUG 를 캐릭터 색으로 밝힌다. ✕ 는 편지 화면으로 돌아간다. 1분 동안 아무것도 안 누르면 저절로 돌아간다.
///
/// 자리 · 크기는 시안을 잰 비율이다 — 가로는 라임 테두리 폭, 세로는 테두리 높이에 대한 비율.
struct GameMenuView: View {
    let character: MasticonCharacter

    /// 테두리 바깥 바탕 · 잠긴 칸 테두리 · ✕ 상자.
    static let backdrop = Color(hex: 0x232321)
    private static let dim = Color(hex: 0x4A4A45)
    private static let cross = Color(hex: 0x8D8E86)

    var body: some View {
        GeometryReader { geo in
            let inset = CGSize(width: geo.size.width * 0.04, height: geo.size.height * 0.05)
            let frame = CGSize(width: geo.size.width - inset.width * 2, height: geo.size.height - inset.height * 2)
            content(frame)
                .frame(width: frame.width, height: frame.height)
                .background(
                    RoundedRectangle(cornerRadius: frame.height * 0.12, style: .continuous)
                        .fill(Palette.black)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: frame.height * 0.12, style: .continuous)
                        .stroke(character.color, lineWidth: 2)
                )
                .position(x: geo.size.width / 2, y: geo.size.height / 2)
        }
    }

    private func content(_ f: CGSize) -> some View {
        let cardWidth = f.width * 0.268
        let cardHeight = f.height * 0.593
        return ZStack(alignment: .topLeading) {
            Text("SELECT GAME")
                .font(.pretendard(f.height * 0.195, weight: .bold))
                .foregroundColor(Self.dim)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .frame(width: f.width * 0.6)
                .position(x: f.width / 2, y: f.height * 0.168)
            Button(intent: GameIntent(action: GameAction.closeMenu)) {
                Text("✕")
                    .font(.pretendard(f.height * 0.07, weight: .bold))
                    .foregroundColor(Self.cross)
                    .frame(width: f.height * 0.133, height: f.height * 0.133)
                    .background(Self.backdrop)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("닫기")
            .position(x: f.width * 0.052 + f.height * 0.0665, y: f.height * 0.168)
            HStack(spacing: f.width * 0.034) {
                card(label: "RUN", playable: false, artBottom: 0.49, size: CGSize(width: cardWidth, height: cardHeight)) { run($0) }
                card(label: "SHIP", playable: false, artBottom: 0.49, size: CGSize(width: cardWidth, height: cardHeight)) { ship($0) }
                Button(intent: GameIntent(action: GameAction.enter)) {
                    card(label: "BUG", playable: true, artBottom: 0.69, size: CGSize(width: cardWidth, height: cardHeight)) { bugs($0) }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("버그 막기 시작")
            }
            .position(
                x: f.width * 0.065 + (cardWidth * 3 + f.width * 0.068) / 2,
                y: f.height * 0.298 + cardHeight / 2
            )
        }
    }

    /// 칸 하나 — 테두리(카드 높이의 3.6%) · 그림 · 아래 이름. `art` 는 그림 1픽셀 크기를 받는다.
    /// 그림은 바닥을 `artBottom`(카드 높이 비율)에 맞춘다 — 시안에서 RUN · SHIP 은 0.49, 키가 큰 BUG 는 0.69.
    /// 이름은 가운데가 0.83 에 온다(시안은 0.85 인데 아래 테두리에 닿아 조금 올렸다).
    private func card(
        label: String,
        playable: Bool,
        artBottom: CGFloat,
        size: CGSize,
        @ViewBuilder art: (CGFloat) -> some View
    ) -> some View {
        let tint = playable ? character.color : Self.dim
        let line = size.height * 0.036
        let px = size.height * 0.037
        return ZStack(alignment: .top) {
            art(px)
                .frame(width: size.width, height: size.height * artBottom, alignment: .bottom)
            // 시안 글자 높이(카드의 23%) — Pretendard 대문자 높이는 글자 크기의 0.707 라 0.33.
            Text(label)
                .font(.pretendard(size.height * 0.33, weight: .bold))
                .foregroundColor(tint)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .position(x: size.width / 2, y: size.height * 0.83)
        }
        .frame(width: size.width, height: size.height, alignment: .top)
        .overlay(Rectangle().strokeBorder(playable ? character.color : Self.backdrop, lineWidth: line))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(playable ? label : "\(label) — 준비 중")
    }

    private func pose(_ px: CGFloat) -> CGSize {
        CGSize(width: character.viewport.width * px, height: character.viewport.height * px)
    }

    /// RUN — 땅 위의 마스티콘과 오른쪽 장애물(2×3 픽셀).
    private func run(_ px: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .bottom, spacing: px * 2) {
                CharacterShape(character: character).fill(Self.dim)
                    .frame(width: pose(px).width, height: pose(px).height)
                Rectangle().fill(Self.dim).frame(width: px * 2, height: px * 3)
            }
            .padding(.leading, px * 4)
            Rectangle().fill(Self.dim).frame(width: px * 20, height: px)
        }
    }

    /// SHIP — 뒤로 속도선 두 줄, 앞에 총알 한 점(2×2 픽셀).
    private func ship(_ px: CGFloat) -> some View {
        HStack(alignment: .center, spacing: px * 2) {
            VStack(alignment: .leading, spacing: px * 3) {
                Rectangle().fill(Self.dim).frame(width: px * 3, height: px)
                Rectangle().fill(Self.dim).frame(width: px * 2, height: px)
            }
            CharacterShape(character: character).fill(Self.dim)
                .frame(width: pose(px).width, height: pose(px).height)
            Rectangle().fill(Self.dim).frame(width: px * 2, height: px * 2)
                .offset(y: -px * 3)
        }
    }

    /// BUG — 위에서 내려오는 버그와 아래의 마스티콘.
    private func bugs(_ px: CGFloat) -> some View {
        VStack(spacing: px) {
            SpriteShape(sprite: .bug).fill(character.color.opacity(0.4))
                .frame(width: px * 7, height: px * 7)
            CharacterShape(character: character).fill(character.color)
                .frame(width: pose(px).width, height: pose(px).height)
        }
    }
}
