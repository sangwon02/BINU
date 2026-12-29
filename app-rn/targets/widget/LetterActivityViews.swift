import AppIntents
import SwiftUI
import WidgetKit

/// 편지 Live Activity 화면 — 2026-10-23 디자인 GIF 그대로.
///
/// - 접힘: 왼쪽 마스티콘 + 편지봉투, 오른쪽 "편지 1"(편지=주황 · 숫자=흰색)
/// - 펼침: 마스티콘 + 봉투 | "편지 01" · "민지한테 편지 왔어!" / 아래 "▶ 읽어볼래" · "나중에"(회색)
/// - 최소: 마스티콘 + 봉투
///
/// GIF 의 한 글자씩 써지는 말풍선 · 마스티콘 들썩임은 Live Activity 가 그릴 수 없다(시스템이 정지 화면만
/// 받는다) — 펼쳐질 때 한 번에 나온다.

/// 마스티콘 옆에 흰 편지봉투 — 12×8 칸. GIF 에서 칸을 그대로 옮겼다.
struct LetterSprite: View {
    var body: some View {
        ZStack {
            GridCells(cells: Self.lime, columns: 12, rows: 8).fill(Palette.lime)
            GridCells(cells: Self.envelope, columns: 12, rows: 8).fill(Palette.white)
        }
        .aspectRatio(12.0 / 8.0, contentMode: .fit)
        .accessibilityLabel("편지 온 마스티콘")
    }

    private static let lime: [(Int, Int)] = [
        (1, 0), (3, 0), (4, 0), (6, 0),
        (2, 1), (3, 1), (4, 1), (5, 1),
        (1, 2), (2, 2), (3, 2), (4, 2), (5, 2), (6, 2),
        (0, 3), (1, 3), (2, 3), (4, 3), (5, 3),
        (0, 4), (1, 4), (2, 4), (3, 4), (4, 4), (5, 4), (6, 4),
        (0, 5), (1, 5), (2, 5), (3, 5), (4, 5), (5, 5), (6, 5),
        (2, 6), (5, 6),
        (1, 7), (6, 7),
    ]

    private static let envelope: [(Int, Int)] = [
        (7, 3), (8, 3), (9, 3), (10, 3), (11, 3),
        (7, 4), (9, 4), (11, 4),
        (7, 5), (8, 5), (10, 5), (11, 5),
        (7, 6), (8, 6), (9, 6), (10, 6), (11, 6),
    ]
}

/// 격자 칸 목록을 주어진 크기에 맞춰 그린다.
private struct GridCells: Shape {
    var cells: [(Int, Int)]
    var columns: Int
    var rows: Int

    func path(in rect: CGRect) -> Path {
        let w = rect.width / CGFloat(columns)
        let h = rect.height / CGFloat(rows)
        var path = Path()
        for (x, y) in cells {
            path.addRect(CGRect(x: rect.minX + CGFloat(x) * w, y: rect.minY + CGFloat(y) * h, width: w, height: h))
        }
        return path
    }
}

enum LetterText {
    static let laterGray = Color(hex: 0x8C8C8C)

    /// "편지 01" — 펼침 · 잠금화면은 두 자리.
    static func label(_ count: Int, size: CGFloat) -> Text {
        (Text("편지 ").foregroundColor(Palette.orange) +
            Text(String(format: "%02d", min(max(count, 1), 99))).foregroundColor(Palette.white))
            .font(.pretendard(size, weight: .bold))
    }

    /// "편지 1" — 접힘은 한 자리 그대로.
    static func compact(_ count: Int) -> Text {
        (Text("편지 ").foregroundColor(Palette.orange) +
            Text("\(min(max(count, 1), 99))").foregroundColor(Palette.white))
            .font(.pretendard(13, weight: .bold))
    }
}

/// 펼침 윗부분 — 마스티콘 + 봉투 | "편지 01" · 큰 글씨.
struct LetterExpandedHeader: View {
    let state: BinuActivityAttributes.ContentState

    var body: some View {
        HStack(alignment: .center, spacing: 20) {
            LetterSprite()
                .frame(width: 48, height: 32)
            VStack(alignment: .leading, spacing: 2) {
                LetterText.label(state.count, size: 12)
                Text(state.line1)
                    .font(.pretendard(20))
                    .foregroundColor(Palette.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .privacySensitive()
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 6)
        .padding(.top, 6)
    }
}

/// 펼침 아랫줄 — "▶ 읽어볼래"(앱의 그 방) · "나중에"(앱을 열지 않고 내린다).
struct LetterActions: View {
    let state: BinuActivityAttributes.ContentState
    let activityId: String

    var body: some View {
        HStack(alignment: .center, spacing: 34) {
            if let url = BinuAppGroup.url(for: state.openPath) {
                Link(destination: url) {
                    Text("▶ 읽어볼래")
                        .font(.pretendard(20))
                        .foregroundColor(Palette.white)
                }
            }
            Button(intent: LetterLaterIntent(activityId: activityId)) {
                Text("나중에")
                    .font(.pretendard(20))
                    .foregroundColor(LetterText.laterGray)
            }
            .buttonStyle(.plain)
            Spacer(minLength: 0)
        }
        .padding(.leading, 6)
        .padding(.bottom, 4)
    }
}

/// 잠금화면 카드 — 펼침과 같은 모양.
struct LetterLockView: View {
    let state: BinuActivityAttributes.ContentState
    let activityId: String

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            LetterExpandedHeader(state: state)
            LetterActions(state: state, activityId: activityId)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }
}
