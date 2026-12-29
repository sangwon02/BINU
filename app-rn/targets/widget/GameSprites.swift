// gen_ios_masticon_frames.py 가 만든 파일 — 손으로 고치지 않는다.
// 원본: modules/binu-widget/android/src/main/res/drawable/game_*.xml (뷰포트 8×8)

import CoreGraphics

enum GameSprite: String, CaseIterable {
    case bug
    case boom
    case shot
    case arrowLeft
    case arrowRight

    static let viewport = CGSize(width: 8, height: 8)

    var rects: [CGRect] {
        switch self {
        case .bug: return [CGRect(x: 1, y: 1, width: 1, height: 1), CGRect(x: 6, y: 1, width: 1, height: 1), CGRect(x: 2, y: 2, width: 4, height: 1), CGRect(x: 1, y: 3, width: 2, height: 1), CGRect(x: 5, y: 3, width: 2, height: 1), CGRect(x: 0, y: 4, width: 8, height: 1), CGRect(x: 0, y: 5, width: 1, height: 1), CGRect(x: 2, y: 5, width: 4, height: 1), CGRect(x: 7, y: 5, width: 1, height: 1), CGRect(x: 2, y: 6, width: 1, height: 1), CGRect(x: 5, y: 6, width: 1, height: 1), CGRect(x: 1, y: 7, width: 1, height: 1), CGRect(x: 6, y: 7, width: 1, height: 1)]
        case .boom: return [CGRect(x: 0, y: 0, width: 1, height: 1), CGRect(x: 4, y: 0, width: 1, height: 1), CGRect(x: 7, y: 0, width: 1, height: 1), CGRect(x: 1, y: 1, width: 1, height: 1), CGRect(x: 4, y: 1, width: 1, height: 1), CGRect(x: 6, y: 1, width: 1, height: 1), CGRect(x: 2, y: 2, width: 1, height: 1), CGRect(x: 6, y: 2, width: 1, height: 1), CGRect(x: 0, y: 3, width: 2, height: 1), CGRect(x: 3, y: 3, width: 2, height: 1), CGRect(x: 7, y: 3, width: 1, height: 1), CGRect(x: 3, y: 4, width: 2, height: 1), CGRect(x: 6, y: 4, width: 2, height: 1), CGRect(x: 1, y: 5, width: 1, height: 1), CGRect(x: 6, y: 5, width: 1, height: 1), CGRect(x: 0, y: 6, width: 1, height: 1), CGRect(x: 2, y: 6, width: 1, height: 1), CGRect(x: 5, y: 6, width: 1, height: 1), CGRect(x: 0, y: 7, width: 1, height: 1), CGRect(x: 4, y: 7, width: 1, height: 1), CGRect(x: 7, y: 7, width: 1, height: 1)]
        case .shot: return [CGRect(x: 3, y: 1, width: 2, height: 1), CGRect(x: 3, y: 2, width: 2, height: 1), CGRect(x: 3, y: 3, width: 2, height: 1), CGRect(x: 3, y: 4, width: 2, height: 1), CGRect(x: 3, y: 5, width: 2, height: 1), CGRect(x: 3, y: 6, width: 2, height: 1)]
        case .arrowLeft: return [CGRect(x: 4, y: 0, width: 1, height: 1), CGRect(x: 3, y: 1, width: 2, height: 1), CGRect(x: 2, y: 2, width: 3, height: 1), CGRect(x: 1, y: 3, width: 4, height: 1), CGRect(x: 2, y: 4, width: 3, height: 1), CGRect(x: 3, y: 5, width: 2, height: 1), CGRect(x: 4, y: 6, width: 1, height: 1)]
        case .arrowRight: return [CGRect(x: 3, y: 0, width: 1, height: 1), CGRect(x: 3, y: 1, width: 2, height: 1), CGRect(x: 3, y: 2, width: 3, height: 1), CGRect(x: 3, y: 3, width: 4, height: 1), CGRect(x: 3, y: 4, width: 3, height: 1), CGRect(x: 3, y: 5, width: 2, height: 1), CGRect(x: 3, y: 6, width: 1, height: 1)]
        }
    }
}
