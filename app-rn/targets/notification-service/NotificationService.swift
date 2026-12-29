import Foundation
import UserNotifications

/// 푸시에 보낸 사람 프사 주소가 있으면 프사가 붙는 알림으로 바꾼다(`SenderAvatar.swift`). 제목 · 본문은 그대로다.
/// 무엇이 실패해도(사진을 못 받았다 · 시간이 다 됐다) 알림은 원래대로 뜬다.
///
/// 2026-11-09: 예전엔 여기서 홈 위젯 편지 +1 도 했다(`LetterPush.swift`) — 메시지 알림은 앱 안 배너와 OS
/// 알림뿐이라 뺐다. 서버가 alert 푸시에 `mutable-content: 1` 을 실어야 돈다(`FcmSender.send`).
final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttemptContent: UNNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        lock.lock()
        self.contentHandler = contentHandler
        bestAttemptContent = request.content
        lock.unlock()

        // 메시지 알림은 OS 알림(배너)뿐이다 (2026-11-09) — 예전엔 여기서 홈 화면 위젯에 편지 +1 을
        // 적었다(`LetterPush.swift`). 위젯 편지를 지웠으니 프사만 붙인다.
        guard let url = SenderAvatar.imageURL(userInfo: request.content.userInfo),
              let senderId = SenderAvatar.senderId(userInfo: request.content.userInfo) else {
            deliver(request.content)
            return
        }
        SenderAvatar.fetch(url) { [weak self] data in
            guard let data else {
                self?.deliver(request.content)
                return
            }
            SenderAvatar.decorate(request.content, senderId: senderId, imageData: data) { decorated in
                self?.deliver(decorated ?? request.content)
            }
        }
    }

    /// 시스템이 주는 시간(약 30초)이 다 됐다 — 받은 그대로 띄운다.
    override func serviceExtensionTimeWillExpire() {
        lock.lock()
        let content = bestAttemptContent
        lock.unlock()
        if let content { deliver(content) }
    }

    /// 한 번만 넘긴다 — 시간 만료와 겹쳐도 두 번 부르지 않는다.
    private func deliver(_ content: UNNotificationContent) {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        handler?(content)
    }
}
