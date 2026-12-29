import SwiftUI
import WidgetKit

/// BINU 위젯 extension 의 입구. 계약 · 규칙은 modules/binu-widget/README.md.
@main
struct BinuWidgetBundle: WidgetBundle {
    var body: some Widget {
        MasticonWidget()
        ScheduleWidget()
        LockLetterWidget()
        LockCountWidget()
        LockEventWidget()
        BinuLiveActivityWidget()
    }
}
