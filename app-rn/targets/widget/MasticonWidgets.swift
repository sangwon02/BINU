import AppIntents
import SwiftUI
import WidgetKit

// MARK: - 홈 화면 · 중간 크기 "BINU 편지"

struct MasticonWidget: Widget {
    static let kind = "BinuMasticon"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: MasticonProvider()) { entry in
            MasticonHomeView(entry: entry)
        }
        .configurationDisplayName("BINU 편지")
        .description("마스티콘이 편지가 오면 알려줘요")
        .supportedFamilies([.systemMedium])
        .contentMarginsDisabled()
    }
}

struct MasticonHomeView: View {
    let entry: MasticonEntry

    var body: some View {
        if let game = entry.game {
            // 미니게임 중 — 판을 그린다. 버튼은 앱을 열지 않고 한 턴씩 넘긴다.
            GameBoardView(game: game)
                .containerBackground(for: .widget) { Palette.black }
        } else if entry.menu {
            GameMenuView(character: entry.character)
                .containerBackground(for: .widget) { GameMenuView.backdrop }
        } else {
            letterScreen
        }
    }

    /// 2026-10-31 시안 "디폴트" — 오른쪽 위 BINU, 왼쪽 아래 마스티콘이 픽셀 말풍선으로 말한다.
    /// 위젯 전체를 누르면 편지 방(없으면 채팅 목록)이 열리고, 마스티콘만 누르면 게임 고르기 화면이 뜬다.
    ///
    /// 2026-11-03 시안 "상황별 위젯" — 기본 · 새 편지 · 안 읽은 편지 · 일정 · 출발 임박 · 새벽 · 다 읽음이 모두
    /// 이 한 화면이다. 상황은 대사 줄이 정하고(`masticon_lines.json` 의 `pose` · `cue`), 캐릭터가 그 자세로
    /// 서서 머리 위에 표시를 띄운다. 일정도 1시간 전부터 이 말풍선으로 알린다(따로 일정 화면으로 바꾸지 않는다).
    ///
    /// 자리 · 크기는 시안을 칸 단위로 잰 값이다(`LetterLayout`). 위젯 폭을 시안 폭의 칸 수로 나눠 한 칸으로
    /// 삼고, 세로 자리는 위젯 높이의 비율로 둔다 — 기기마다 위젯 비율이 조금씩 달라도 시안 배치가 유지된다.
    private var letterScreen: some View {
        GeometryReader { geo in
            let l = LetterLayout(size: geo.size)
            let character = entry.character
            let pose = CGSize(width: character.viewport.width * l.pixel, height: character.viewport.height * l.pixel)
            ZStack(alignment: .topLeading) {
                BinuWordmark(size: l.u * 3.2)
                    .frame(width: geo.size.width - l.u * 5.8, alignment: .trailing)
                    .position(x: (geo.size.width - l.u * 5.8) / 2, y: geo.size.height * 0.157)
                bubble(l)
                    .frame(width: l.bubble.width, height: l.bubble.height)
                    .position(x: l.u * 16.5 + l.bubble.width / 2, y: geo.size.height * 0.556)
                let left = l.u * 5.1
                let top = geo.size.height * 0.88 - pose.height
                Button(intent: GameIntent(action: GameAction.menu)) {
                    CharacterView(character: character, closedEyes: entry.say.pose == .sleep)
                        .frame(width: pose.width, height: pose.height)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(character.displayName) — 누르면 미니게임")
                .position(x: left + pose.width / 2, y: top + pose.height * (0.5 + entry.say.pose.drop))
                if let cue = entry.say.cue {
                    cueMark(cue, color: character.color, left: left, top: top, pose: pose, width: geo.size.width)
                }
            }
        }
        .containerBackground(for: .widget) { Palette.black }
        .widgetURL(entry.openURL)
    }

    /// 머리 위 표시 — 시안의 칸 크기(위젯 폭의 0.9%) · 자리(캐릭터 상자 기준, 폭의 % 단위)를 그대로.
    /// 고개만 내밀 때는 표시도 함께 내려간다(시안은 캐릭터 상자째 내린다). 졸기 · 폴짝은 몸만 움직인다.
    private func cueMark(_ cue: MascotCue, color: Color, left: CGFloat, top: CGFloat, pose: CGSize, width w: CGFloat) -> some View {
        let c = w / 100
        let size = CGSize(width: CGFloat(cue.columns) * 0.9 * c, height: CGFloat(cue.height) * 0.9 * c)
        let shift = entry.say.pose == .peek ? pose.height * MascotPose.peek.drop : 0
        let x: CGFloat
        let bottom: CGFloat
        switch cue {
        case .zz:
            x = left + 2 * c + size.width / 2
            bottom = top - 0.8 * c
        case .spark:
            x = left + pose.width + 2.6 * c - size.width / 2
            bottom = top - 0.6 * c
        case .excl, .clock:
            x = left + pose.width + 2.4 * c - size.width / 2
            bottom = top - 1 * c
        }
        return CueShape(cue: cue)
            .fill(color)
            .frame(width: size.width, height: size.height)
            .position(x: x, y: bottom - size.height / 2 + shift)
            .accessibilityHidden(true)
    }

    private func bubble(_ l: LetterLayout) -> some View {
        ZStack(alignment: .leading) {
            PixelSpeechBubble().fill(Palette.bubbleLine)
            VStack(alignment: .leading, spacing: l.u * 0.7) {
                Text(entry.say.line1)
                    .font(.pretendard(l.u * 3.85, weight: .bold))
                    .foregroundColor(Palette.bubbleText)
                if !entry.say.line2.isEmpty {
                    // 2026-11-03 시안 — 둘째 줄은 폭의 3.8% · SemiBold · #ABACA6.
                    Text(entry.say.line2)
                        .font(.pretendard(l.u * 3.07, weight: .semibold))
                        .foregroundColor(Palette.bubbleSub)
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            // 상자 왼쪽 테두리 바깥에서 4.1칸, 오른쪽 테두리 안쪽까지.
            .padding(.leading, l.u * (PixelSpeechBubble.boxColumn + 4.1))
            .padding(.trailing, l.u * 2.5)
        }
        .accessibilityElement(children: .combine)
    }
}

/// 디폴트 위젯의 칸 — 시안(위젯 폭 630px)에서 한 칸이 7.8px 이라 폭이 80.8칸이다.
struct LetterLayout {
    let u: CGFloat
    /// 마스티콘의 그림 1픽셀 = 1.12칸(시안 라임 69×80px · 8×9 그림).
    var pixel: CGFloat { u * 1.12 }
    var bubble: CGSize { CGSize(width: u * PixelSpeechBubble.columns, height: u * PixelSpeechBubble.rows) }

    init(size: CGSize) {
        u = size.width / 80.8
    }
}

// MARK: - 홈 화면 · 중간 크기 "BINU 일정"

/// 2026-10-31 시안 "일정 확인 (위젯)" — 다음 일정의 제목 · 시각(캐릭터 색) · 함께하는 사람과 장소.
struct ScheduleWidget: Widget {
    static let kind = "BinuSchedule"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: MasticonProvider()) { entry in
            ScheduleHomeView(entry: entry)
        }
        .configurationDisplayName("BINU 일정")
        .description("다음 약속을 마스티콘이 알려줘요")
        .supportedFamilies([.systemMedium])
        .contentMarginsDisabled()
    }
}

struct ScheduleHomeView: View {
    let entry: MasticonEntry

    /// 시안(위젯 1505×638px)을 잰 비율 — 가로 크기 · 글자는 위젯 폭, 세로 자리는 위젯 높이에 대한 비율.
    /// 마스티콘 그림 1픽셀 = 폭의 2.15% · 세로 가운데. 글자 왼쪽 선 = 폭의 31.1%. 줄 가운데: 제목 0.291 ·
    /// 시각 0.506 · 장소 0.72 (높이 비율). 글자 크기: 제목 4.2% · 시각 8.5% · 장소 3.85% · BINU 4.4% (폭 비율).
    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height
            let character = entry.character
            let pixel = w * 0.0215
            ZStack(alignment: .topLeading) {
                BinuWordmark(size: w * 0.044)
                    .frame(width: w - w * 0.072, alignment: .trailing)
                    .position(x: (w - w * 0.072) / 2, y: h * 0.158)
                CharacterView(character: character)
                    .frame(width: character.viewport.width * pixel, height: character.viewport.height * pixel)
                    .position(x: w * 0.0824 + character.viewport.width * pixel / 2, y: h * 0.5)
                details(width: w, height: h)
            }
        }
        .containerBackground(for: .widget) { Palette.black }
        .widgetURL(BinuAppGroup.url(for: "/schedule"))
    }

    @ViewBuilder
    private func details(width w: CGFloat, height h: CGFloat) -> some View {
        let left = w * 0.311
        let column = w - left - w * 0.05
        if let event = entry.event {
            line(entry.eventIsToday ? event.title : "\(WidgetFormat.dateLabel(event.start)) · \(event.title)",
                 font: .pretendard(w * 0.042, weight: .semibold), color: Palette.white,
                 left: left, column: column, y: h * 0.291)
            line(timeRange(event), font: .pretendard(w * 0.085, weight: .semibold), color: entry.character.color,
                 left: left, column: column, y: h * 0.506)
                .monospacedDigit()
            if let detail = detail(event) {
                line(detail, font: .pretendard(w * 0.0385, weight: .medium), color: Palette.bubbleLine,
                     left: left, column: column, y: h * 0.72)
            }
        } else {
            line("다가오는 일정이 없어요", font: .pretendard(w * 0.042, weight: .semibold), color: Palette.white,
                 left: left, column: column, y: h * 0.44)
            line("대화에서 약속을 잡으면 여기에 떠요", font: .pretendard(w * 0.034), color: Palette.bubbleLine,
                 left: left, column: column, y: h * 0.58)
        }
    }

    /// 왼쪽 선 `left` 에서 시작하는 한 줄을 세로 가운데 `y` 에 놓는다.
    private func line(_ text: String, font: Font, color: Color, left: CGFloat, column: CGFloat, y: CGFloat) -> some View {
        Text(text)
            .font(font)
            .foregroundColor(color)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .frame(width: column, alignment: .leading)
            .position(x: left + column / 2, y: y)
    }

    /// "14:00-15:30" — 끝이 시작과 같으면(시작만 아는 일정) 시작만.
    private func timeRange(_ event: WidgetEvent) -> String {
        let start = WidgetFormat.hhmm(event.start)
        return event.end > event.start ? "\(start)-\(WidgetFormat.hhmm(event.end))" : start
    }

    /// "김민지, 을지로3가역 5번 출구" — 둘 중 있는 것만.
    private func detail(_ event: WidgetEvent) -> String? {
        let parts = [event.with, event.place].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }
}

// MARK: - 잠금화면

/// 잠금화면 사각형 — "민지 편지! ▶읽어볼래". 이름은 잠긴 동안 가린다(`privacySensitive`).
struct LockLetterWidget: Widget {
    let kind = "BinuLockLetter"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: MasticonProvider()) { entry in
            LockLetterView(entry: entry)
        }
        .configurationDisplayName("BINU 편지")
        .description("편지가 오면 잠금화면에서 알려줘요")
        .supportedFamilies([.accessoryRectangular])
    }
}

struct LockLetterView: View {
    let entry: MasticonEntry

    var body: some View {
        HStack(spacing: 6) {
            MasticonShape(pose: entry.letter != nil ? .awake : entry.pose)
                .fill(.primary)
                .frame(width: 26, height: 28)
                .widgetAccentable()
            VStack(alignment: .leading, spacing: 2) {
                if entry.letter != nil {
                    Text("\(entry.shownName) 편지!")
                        .font(.pretendard(14, weight: .bold))
                        .privacySensitive()
                    Text("▶ 읽어볼래")
                        .font(.pretendard(12))
                } else {
                    Text(entry.say.line1)
                        .font(.pretendard(13, weight: .bold))
                    Text(entry.say.line2)
                        .font(.pretendard(11))
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            Spacer(minLength: 0)
        }
        .containerBackground(for: .widget) { Color.clear }
        .widgetURL(entry.openURL)
    }
}

/// 잠금화면 원 — 마스티콘 + 안읽은 편지 수.
struct LockCountWidget: Widget {
    let kind = "BinuLockCount"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: MasticonProvider()) { entry in
            LockCountView(entry: entry)
        }
        .configurationDisplayName("편지 수")
        .description("안 읽은 편지가 몇 통인지 보여줘요")
        .supportedFamilies([.accessoryCircular])
    }
}

struct LockCountView: View {
    let entry: MasticonEntry

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 2) {
                MasticonShape(pose: .idleRight)
                    .fill(.primary)
                    .frame(width: 18, height: 19)
                    .widgetAccentable()
                Text("\(min(entry.snapshot.letters, 99))")
                    .font(.pretendard(14, weight: .bold))
            }
        }
        .containerBackground(for: .widget) { Color.clear }
        .widgetURL(BinuAppGroup.url(for: "/chats"))
    }
}

/// 잠금화면 원 — 다음 일정. 한 시간 안이면 카운트다운 + 게이지가 실시간으로 줄어든다.
struct LockEventWidget: Widget {
    let kind = "BinuLockEvent"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: MasticonProvider()) { entry in
            LockEventView(entry: entry)
        }
        .configurationDisplayName("다음 일정")
        .description("약속까지 남은 시간을 보여줘요")
        .supportedFamilies([.accessoryCircular])
    }
}

struct LockEventView: View {
    let entry: MasticonEntry

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            content
        }
        .containerBackground(for: .widget) { Color.clear }
        .widgetURL(BinuAppGroup.url(for: "/schedule"))
    }

    @ViewBuilder
    private var content: some View {
        if let soon = entry.eventSoon {
            let from = max(entry.date, soon.start.addingTimeInterval(-3600))
            VStack(spacing: 3) {
                Text(timerInterval: entry.date...soon.start, countsDown: true)
                    .font(.pretendard(12, weight: .bold))
                    .monospacedDigit()
                    .multilineTextAlignment(.center)
                    .frame(width: 44)
                ProgressView(
                    timerInterval: from...soon.start,
                    countsDown: true,
                    label: { EmptyView() },
                    currentValueLabel: { EmptyView() }
                )
                .progressViewStyle(.linear)
                .frame(width: 34)
                .widgetAccentable()
            }
        } else if let event = entry.event, entry.eventIsToday {
            VStack(spacing: 1) {
                Text("일정").font(.pretendard(10))
                Text(WidgetFormat.hhmm(event.start)).font(.pretendard(13, weight: .bold))
            }
        } else {
            VStack(spacing: 1) {
                Text("일정").font(.pretendard(10))
                Text("없음").font(.pretendard(12, weight: .bold))
            }
        }
    }
}
