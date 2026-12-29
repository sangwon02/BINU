import SwiftUI

/// 위젯 색상 토큰 — 안드로이드 `binu_widget_colors.xml` 과 같은 값.
enum Palette {
    static let lime = Color(hex: 0xDDEB47)
    static let orange = Color(hex: 0xF2562B)
    static let cyan = Color(hex: 0x4FE3FF)
    static let yellow = Color(hex: 0xFFD84A)
    static let white = Color.white
    static let black = Color.black
    static let ground = Color(hex: 0xDDEB47).opacity(0.35)
    /// 2026-10-31 시안 — 말풍선 테두리 · 둘째 줄 · "BINU".
    static let bubbleLine = Color(hex: 0xC8C8C8)
    static let subtext = Color(hex: 0xB4B4B4)
    static let wordmark = Color(hex: 0xD9D9D9)
    /// 2026-11-03 시안 "상황별 위젯" — 말풍선 첫째 줄 · 둘째 줄.
    static let bubbleText = Color(hex: 0xF2F3EE)
    static let bubbleSub = Color(hex: 0xABACA6)
    /// 알림 "나중에" 버튼 바탕.
    static let laterFill = Color(hex: 0x3A3A3A)
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}

/// 마스티콘 한 프레임 — 사각형 목록을 뷰포트(68×72) 비율 그대로, 바닥 가운데 맞춰 그린다.
struct MasticonShape: Shape {
    var pose: MasticonFrame

    func path(in rect: CGRect) -> Path {
        let vp = MasticonFrame.viewport
        let scale = min(rect.width / vp.width, rect.height / vp.height)
        let dx = rect.minX + (rect.width - vp.width * scale) / 2
        let dy = rect.maxY - vp.height * scale
        var path = Path()
        for r in pose.rects {
            path.addRect(CGRect(x: dx + r.minX * scale, y: dy + r.minY * scale, width: r.width * scale, height: r.height * scale))
        }
        return path
    }
}

/// 픽셀 테두리 상자(모서리가 한 칸 깎인 2pt 선) — 안드로이드 `widget_px_box_*`.
struct PixelBox<Content: View>: View {
    var border: Color
    var line: CGFloat
    var content: Content

    init(border: Color = Palette.white, line: CGFloat = 2, @ViewBuilder content: () -> Content) {
        self.border = border
        self.line = line
        self.content = content()
    }

    var body: some View {
        content
            .background(
                ZStack {
                    border.padding(.horizontal, line)
                    border.padding(.vertical, line)
                    Palette.black.padding(line)
                }
            )
    }
}

/// 말풍선 꼬리 — 왼쪽 아래(마스티콘 머리 쪽)를 가리키는 계단. 안드로이드 `widget_px_tail_left`(5×6 칸).
/// 오른쪽 끝 열은 말풍선 왼쪽 테두리 위에 겹쳐 놓여 꼬리와 말풍선 안쪽이 이어져 보인다.
struct PixelTail: View {
    var unit: CGFloat = 2
    var line: Color = Palette.white

    var body: some View {
        ZStack(alignment: .topLeading) {
            CellsShape(cells: Self.white).fill(line)
            CellsShape(cells: Self.black).fill(Palette.black)
        }
        .frame(width: 5 * unit, height: 6 * unit)
    }

    private static let white: [CGRect] = [
        CGRect(x: 4, y: 0, width: 1, height: 1), CGRect(x: 3, y: 1, width: 1, height: 1),
        CGRect(x: 2, y: 2, width: 1, height: 1), CGRect(x: 1, y: 3, width: 1, height: 1),
        CGRect(x: 0, y: 4, width: 1, height: 1), CGRect(x: 0, y: 5, width: 4, height: 1),
        CGRect(x: 4, y: 4, width: 1, height: 1),
    ]
    private static let black: [CGRect] = [
        CGRect(x: 4, y: 1, width: 1, height: 3), CGRect(x: 3, y: 2, width: 1, height: 3),
        CGRect(x: 2, y: 3, width: 1, height: 2), CGRect(x: 1, y: 4, width: 1, height: 1),
    ]
}

/// 꼬리 달린 픽셀 말풍선 테두리 — 2026-10-31 시안을 칸 단위로 옮긴 것(59×17 칸).
///
/// 왼쪽 3칸이 "<" 꼬리, 나머지 56×17 칸이 말풍선이다. 테두리는 1칸 두께이고 네 모서리는 한 칸씩 깎였다.
/// 꼬리는 말풍선 위에서 9–12번째 줄(가운데보다 조금 아래)에 붙고, 그 자리 왼쪽 테두리는 비운다.
struct PixelSpeechBubble: Shape {
    static let columns: CGFloat = 59
    static let rows: CGFloat = 17
    /// 말풍선 상자가 시작하는 열(꼬리 3칸 뒤).
    static let boxColumn: CGFloat = 3

    private static let cells: [CGRect] = [
        CGRect(x: 4, y: 0, width: 54, height: 1), // 위
        CGRect(x: 4, y: 16, width: 54, height: 1), // 아래
        CGRect(x: 58, y: 1, width: 1, height: 15), // 오른쪽
        CGRect(x: 3, y: 1, width: 1, height: 8), // 왼쪽 — 꼬리 위
        CGRect(x: 3, y: 13, width: 1, height: 3), // 왼쪽 — 꼬리 아래
        CGRect(x: 2, y: 9, width: 1, height: 1), // 꼬리
        CGRect(x: 1, y: 10, width: 1, height: 1),
        CGRect(x: 0, y: 11, width: 1, height: 1),
        CGRect(x: 1, y: 12, width: 2, height: 1),
    ]

    func path(in rect: CGRect) -> Path {
        GridRects(cells: Self.cells, columns: Self.columns, rows: Self.rows).path(in: rect)
    }
}

/// columns×rows 칸 격자의 사각형들을 주어진 크기에 맞춰 그린다.
struct GridRects: Shape {
    var cells: [CGRect]
    var columns: CGFloat
    var rows: CGFloat

    func path(in rect: CGRect) -> Path {
        let ux = rect.width / columns
        let uy = rect.height / rows
        var path = Path()
        for c in cells {
            path.addRect(CGRect(x: rect.minX + c.minX * ux, y: rect.minY + c.minY * uy, width: c.width * ux, height: c.height * uy))
        }
        return path
    }
}

/// 5×6 칸 격자의 사각형들을 주어진 크기에 맞춰 그린다.
private struct CellsShape: Shape {
    var cells: [CGRect]

    func path(in rect: CGRect) -> Path {
        let ux = rect.width / 5
        let uy = rect.height / 6
        var path = Path()
        for c in cells {
            path.addRect(CGRect(x: rect.minX + c.minX * ux, y: rect.minY + c.minY * uy, width: c.width * ux, height: c.height * uy))
        }
        return path
    }
}

enum WidgetFormat {
    static func hhmm(_ date: Date) -> String { MasticonLines.format("HH:mm", date, locale: "ko_KR", calendar: .current) }
    static func dateLabel(_ date: Date) -> String { MasticonLines.format("M.d E", date, locale: "ko_KR", calendar: .current) }
}
