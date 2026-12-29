// gen_ios_masticon_frames.py 가 만든 파일 — 손으로 고치지 않는다.
// 원본: modules/binu-widget/android/src/main/res/drawable/masticon_*.xml (뷰포트 68×72)

import CoreGraphics

enum MasticonFrame: String, CaseIterable {
    case idleRight
    case idleLeft
    case sleep
    case sleepZ
    case alert
    case awake

    static let viewport = CGSize(width: 68, height: 72)

    var rects: [CGRect] {
        switch self {
        case .idleRight: return [CGRect(x: 8, y: 0, width: 8, height: 8), CGRect(x: 24, y: 0, width: 16, height: 8), CGRect(x: 48, y: 0, width: 8, height: 8), CGRect(x: 16, y: 8, width: 32, height: 8), CGRect(x: 8, y: 16, width: 48, height: 8), CGRect(x: 0, y: 24, width: 24, height: 8), CGRect(x: 32, y: 24, width: 16, height: 8), CGRect(x: 56, y: 24, width: 8, height: 8), CGRect(x: 0, y: 32, width: 64, height: 8), CGRect(x: 8, y: 40, width: 48, height: 4), CGRect(x: 0, y: 44, width: 64, height: 4), CGRect(x: 0, y: 48, width: 8, height: 4), CGRect(x: 16, y: 48, width: 8, height: 16), CGRect(x: 40, y: 48, width: 8, height: 16), CGRect(x: 56, y: 48, width: 8, height: 4), CGRect(x: 8, y: 64, width: 8, height: 8), CGRect(x: 48, y: 64, width: 8, height: 8)]
        case .idleLeft: return [CGRect(x: 8, y: 0, width: 8, height: 8), CGRect(x: 24, y: 0, width: 16, height: 8), CGRect(x: 48, y: 0, width: 8, height: 8), CGRect(x: 16, y: 8, width: 32, height: 8), CGRect(x: 8, y: 16, width: 48, height: 8), CGRect(x: 0, y: 24, width: 8, height: 8), CGRect(x: 16, y: 24, width: 16, height: 8), CGRect(x: 40, y: 24, width: 24, height: 8), CGRect(x: 0, y: 32, width: 64, height: 8), CGRect(x: 8, y: 40, width: 48, height: 4), CGRect(x: 0, y: 44, width: 64, height: 4), CGRect(x: 0, y: 48, width: 8, height: 4), CGRect(x: 16, y: 48, width: 8, height: 16), CGRect(x: 40, y: 48, width: 8, height: 16), CGRect(x: 56, y: 48, width: 8, height: 4), CGRect(x: 8, y: 64, width: 8, height: 8), CGRect(x: 48, y: 64, width: 8, height: 8)]
        case .sleep: return [CGRect(x: 8, y: 32, width: 8, height: 8), CGRect(x: 24, y: 32, width: 16, height: 8), CGRect(x: 48, y: 32, width: 8, height: 8), CGRect(x: 16, y: 40, width: 32, height: 8), CGRect(x: 8, y: 48, width: 48, height: 8), CGRect(x: 0, y: 56, width: 64, height: 6), CGRect(x: 0, y: 62, width: 16, height: 2), CGRect(x: 24, y: 62, width: 16, height: 2), CGRect(x: 48, y: 62, width: 16, height: 2), CGRect(x: 0, y: 64, width: 64, height: 8)]
        case .sleepZ: return [CGRect(x: 48, y: 18, width: 5, height: 1), CGRect(x: 52, y: 19, width: 1, height: 1), CGRect(x: 51, y: 20, width: 2, height: 1), CGRect(x: 51, y: 21, width: 1, height: 1), CGRect(x: 49, y: 22, width: 2, height: 1), CGRect(x: 48, y: 23, width: 2, height: 2), CGRect(x: 48, y: 25, width: 5, height: 1), CGRect(x: 49, y: 26, width: 4, height: 1), CGRect(x: 8, y: 32, width: 8, height: 8), CGRect(x: 24, y: 32, width: 16, height: 8), CGRect(x: 48, y: 32, width: 8, height: 8), CGRect(x: 16, y: 40, width: 32, height: 8), CGRect(x: 8, y: 48, width: 48, height: 8), CGRect(x: 0, y: 56, width: 64, height: 6), CGRect(x: 0, y: 62, width: 16, height: 2), CGRect(x: 24, y: 62, width: 16, height: 2), CGRect(x: 48, y: 62, width: 16, height: 2), CGRect(x: 0, y: 64, width: 64, height: 8)]
        case .alert: return [CGRect(x: 51, y: 10, width: 2, height: 1), CGRect(x: 50, y: 11, width: 4, height: 8), CGRect(x: 51, y: 22, width: 2, height: 1), CGRect(x: 50, y: 23, width: 4, height: 3), CGRect(x: 8, y: 32, width: 8, height: 8), CGRect(x: 24, y: 32, width: 16, height: 8), CGRect(x: 48, y: 32, width: 8, height: 8), CGRect(x: 16, y: 40, width: 32, height: 8), CGRect(x: 8, y: 48, width: 48, height: 8), CGRect(x: 0, y: 56, width: 16, height: 8), CGRect(x: 24, y: 56, width: 16, height: 8), CGRect(x: 48, y: 56, width: 16, height: 8), CGRect(x: 0, y: 64, width: 64, height: 8)]
        case .awake: return [CGRect(x: 8, y: 0, width: 8, height: 8), CGRect(x: 24, y: 0, width: 16, height: 8), CGRect(x: 48, y: 0, width: 8, height: 8), CGRect(x: 16, y: 8, width: 32, height: 8), CGRect(x: 8, y: 16, width: 48, height: 8), CGRect(x: 0, y: 24, width: 16, height: 8), CGRect(x: 24, y: 24, width: 16, height: 8), CGRect(x: 48, y: 24, width: 16, height: 8), CGRect(x: 0, y: 32, width: 64, height: 8), CGRect(x: 8, y: 40, width: 48, height: 8), CGRect(x: 0, y: 48, width: 8, height: 8), CGRect(x: 16, y: 48, width: 8, height: 16), CGRect(x: 40, y: 48, width: 8, height: 16), CGRect(x: 56, y: 48, width: 8, height: 8), CGRect(x: 8, y: 64, width: 8, height: 8), CGRect(x: 48, y: 64, width: 8, height: 8)]
        }
    }
}
