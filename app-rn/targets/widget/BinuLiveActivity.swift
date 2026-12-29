import ActivityKit
import SwiftUI
import WidgetKit

/// Live Activity — 잠금화면 카드 · 다이내믹 아일랜드(접힘 · 펼침 · 최소).
///
/// 위젯처럼 프레임 애니메이션은 못 한다. 대신 카운트다운 숫자와 진행 막대는 시스템이 실시간으로
/// 그린다(`Text(timerInterval:)` · `ProgressView(timerInterval:)`) — 앱이 꺼져 있어도 줄어든다.
struct BinuLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: BinuActivityAttributes.self) { context in
            // 그릴 때마다 편지 숫자를 홈 위젯에도 올린다 — 앱이 꺼져 있어도(`LetterActivityWidgetNote`).
            let _ = LetterActivityWidgetNote.note(context)
            Group {
                if context.state.kind == "letter" {
                    LetterLockView(state: context.state, activityId: context.attributes.activityId)
                } else {
                    EventCardView(
                        state: context.state,
                        activityId: context.attributes.activityId,
                        isStale: context.isStale
                    )
                    .padding(.horizontal, 16)
                    .padding(.vertical, 16)
                }
            }
            .activityBackgroundTint(Palette.black)
            .activitySystemActionForegroundColor(Palette.white)
            .widgetURL(BinuAppGroup.url(for: context.state.openPath))
        } dynamicIsland: { context in
            LetterActivityWidgetNote.note(context)
            let state = context.state
            let isLetter = state.kind == "letter"
            let character = MasticonCharacter.current
            return DynamicIsland {
                // 편지는 GIF 모양 — 왼쪽 영역 하나에 마스티콘 · 글씨를 다 넣고 카메라 아래로 넓게 편다.
                DynamicIslandExpandedRegion(.leading) {
                    if isLetter {
                        LetterExpandedHeader(state: state)
                            .dynamicIsland(verticalPlacement: .belowIfTooWide)
                    } else {
                        // 2026-10-31 시안 "일정 확인 (다이내믹 아일랜드)" — 마스티콘 | BINU · "1시간 뒤 팀 회식".
                        EventIslandPill(state: state, character: character, isStale: context.isStale)
                            .dynamicIsland(verticalPlacement: .belowIfTooWide)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if isLetter {
                        LetterActions(state: state, activityId: context.attributes.activityId)
                    }
                }
            } compactLeading: {
                if isLetter {
                    LetterSprite()
                        .frame(width: 27, height: 18)
                } else {
                    CharacterView(character: character)
                        .frame(width: 20, height: 21)
                }
            } compactTrailing: {
                if isLetter {
                    LetterText.compact(state.count)
                } else if let target = LiveActivityTime.target(state), !context.isStale {
                    Text(timerInterval: LiveActivityTime.now(before: target)...target, countsDown: true)
                        .font(.pretendard(13, weight: .semibold))
                        .foregroundColor(character.color)
                        .monospacedDigit()
                        .multilineTextAlignment(.trailing)
                        .frame(width: 48)
                } else {
                    Text("지금!")
                        .font(.pretendard(13, weight: .semibold))
                        .foregroundColor(character.color)
                }
            } minimal: {
                if isLetter {
                    LetterSprite()
                        .frame(width: 21, height: 14)
                } else {
                    CharacterView(character: character)
                        .frame(width: 18, height: 19)
                }
            }
            .widgetURL(BinuAppGroup.url(for: state.openPath))
            .keylineTint(isLetter ? Palette.lime : character.color)
        }
    }
}

/// 편지 Live Activity 를 그릴 때 — 그 방 편지 수를 홈 위젯 스냅샷에도 올린다(`LetterActivityLetters`).
///
/// iOS 17.2+ 에서 서버가 편지를 Live Activity 로 알리면 alert 가 없어 알림 서비스 extension 이 돌지 않는다.
/// 띄우기 · 숫자 올리기 푸시가 올 때마다 시스템이 이 extension 으로 Live Activity 를 다시 그리므로, 그때 위젯도 맞춘다.
/// 같은 상태를 여러 화면(잠금화면 · 접힘 · 펼침 · 최소)으로 여러 번 그려도 한 번만 센다. 알림 · Live Activity 의
/// 모양은 바꾸지 않는다 — App Group 저장소만 고친다.
enum LetterActivityWidgetNote {
    private static let lock = NSLock()

    static func note(_ context: ActivityViewContext<BinuActivityAttributes>) {
        let state = context.state
        guard state.kind == "letter" else { return }
        lock.lock()
        let changed = LetterActivityLetters.note(
            activityId: context.activityID,
            kind: state.kind,
            roomKey: context.attributes.activityId,
            count: state.count,
            openPath: state.openPath,
            line: state.line1,
            at: Date(),
            defaults: BinuAppGroup.defaults
        )
        lock.unlock()
        if changed { WidgetCenter.shared.reloadAllTimelines() }
    }
}

/// 다이내믹 아일랜드 펼침 — 2026-10-31 시안의 알약 한 줄. 시안(803×142px)을 잰 비율 그대로다:
/// 마스티콘(그림 1픽셀 = 시안 폭의 1.17%) | 위 "BINU"(3%) · 아래 "1시간 뒤 팀 회식"(4.6%, 굵게).
///
/// 남은 시간은 시스템이 실시간으로 고쳐 그린다(iOS 18+ "1시간 후" · 17 은 `.relative` "59분 59초 뒤"). 시작 시각이
/// 지나면(stale) "지금 팀 회식". 제목이 없는 옛 상태(`title` nil)는 첫 줄을 그대로 쓴다.
struct EventIslandPill: View {
    let state: BinuActivityAttributes.ContentState
    let character: MasticonCharacter
    let isStale: Bool

    /// 펼친 다이내믹 아일랜드의 폭(pt) — 시안 803px 이 이 폭이다.
    private static let width: CGFloat = 371
    private var scale: CGFloat { Self.width / 803 }

    var body: some View {
        HStack(alignment: .center, spacing: 34 * scale) {
            CharacterView(character: character)
                .frame(width: character.viewport.width * 9.4 * scale, height: character.viewport.height * 9.4 * scale)
            VStack(alignment: .leading, spacing: 6 * scale) {
                BinuWordmark(size: 24 * scale)
                headline
                    .font(.pretendard(36.6 * scale, weight: .bold))
                    .foregroundColor(Palette.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 69 * scale - 18)
        .padding(.vertical, 6)
    }

    private var headline: Text {
        let title = state.title ?? state.line1
        guard !isStale, let target = LiveActivityTime.target(state), target > Date() else {
            return Text("지금 \(title)")
        }
        // iOS 18+: 큰 단위 하나만("1시간 후" · "59분 후") — 시안의 "1시간 뒤". 17 은 "59분 59초" 처럼 둘.
        if #available(iOS 18.0, *) {
            return Text(.currentDate, format: .reference(to: target, allowedFields: [.hour, .minute], maxFieldCount: 1))
                + Text(" \(title)")
        }
        return Text(target, style: .relative) + Text(" 뒤 \(title)")
    }
}

/// 일정 카드 — 2026-10-31 시안. 잠금화면 · 다이내믹 아일랜드 펼침이 같이 쓴다.
///
/// 머리: 마스티콘 + 캐릭터 이름(캐릭터 색) · 오른쪽 "BINU". 본문: 앱이 만든 두 줄. 아래: "나중에"(회색 · 앱을
/// 열지 않고 내린다) · "열기"(캐릭터 색 · 내 일정). 시작 시각이 지나면(stale) 첫 줄을 "지금 약속 시간이야!" 로.
struct EventCardView: View {
    let state: BinuActivityAttributes.ContentState
    let activityId: String
    let isStale: Bool

    private var character: MasticonCharacter { .current }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                CharacterView(character: character)
                    .frame(width: 22, height: 24)
                Text(character.displayName)
                    .font(.pretendard(16, weight: .semibold))
                    .foregroundColor(character.color)
                Spacer(minLength: 4)
                BinuWordmark(size: 13)
            }
            Text(message)
                .font(.pretendard(16, weight: .medium))
                .foregroundColor(Palette.white)
                .lineSpacing(3)
                .lineLimit(3)
                .minimumScaleFactor(0.8)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Button(intent: EventLaterIntent(activityId: activityId)) {
                    pill("나중에", fill: Palette.laterFill, text: Palette.white)
                }
                .buttonStyle(.plain)
                if let url = BinuAppGroup.url(for: state.openPath) {
                    Link(destination: url) {
                        pill("열기", fill: character.color, text: character.onColor)
                    }
                }
            }
        }
    }

    private var message: String {
        let first = isStale ? "지금 약속 시간이야!" : state.line1
        return state.line2.isEmpty ? first : "\(first)\n\(state.line2)"
    }

    private func pill(_ label: String, fill: Color, text: Color) -> some View {
        Text(label)
            .font(.pretendard(14, weight: .medium))
            .foregroundColor(text)
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .background(Capsule().fill(fill))
    }
}

/// 남은 시간 막대 — 시스템이 실시간으로 채운다.
struct LiveActivityBar: View {
    let range: ClosedRange<Date>

    var body: some View {
        ProgressView(
            timerInterval: range,
            countsDown: false,
            label: { EmptyView() },
            currentValueLabel: { EmptyView() }
        )
        .progressViewStyle(.linear)
        .tint(Palette.orange)
    }
}

/// content-state 의 epoch 초 → Date. 범위가 뒤집히면(시각이 이미 지남) 그리지 않는다.
enum LiveActivityTime {
    static func target(_ state: BinuActivityAttributes.ContentState) -> Date? {
        state.targetAt.map { Date(timeIntervalSince1970: $0) }
    }

    /// 카운트다운의 시작 — 지금, 단 목표보다 늦지 않게(ClosedRange 가 뒤집히면 크래시).
    static func now(before target: Date) -> Date {
        min(Date(), target)
    }

    static func progressRange(_ state: BinuActivityAttributes.ContentState) -> ClosedRange<Date>? {
        guard let target = target(state), let fromAt = state.fromAt else { return nil }
        let from = Date(timeIntervalSince1970: fromAt)
        return from < target ? from...target : nil
    }
}
