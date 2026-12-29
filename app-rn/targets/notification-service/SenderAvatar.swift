import Foundation
import Intents
import UserNotifications

/// 일반채팅 푸시를 보낸 사람 프사가 왼쪽에 붙는 알림(iOS Communication Notifications)으로 바꾼다.
///
/// 서버가 data 에 싣는 `senderImage`(프사 https 주소 · `push.py` `FcmSender.send`)와 `sender`(username)를
/// 쓴다. 제목 · 본문 · 소리 · 숫자 · data 는 그대로다. 사진이 없거나 못 받으면 호출부가 받은 그대로 띄운다.
enum SenderAvatar {
    /// 프사는 서버가 256×256 JPEG 로 줄여 둔다(`save_profile_image`). 이보다 크면 프사가 아니다.
    private static let maxBytes = 1_000_000
    /// extension 은 약 30초를 받지만 알림을 그만큼 늦출 수는 없다.
    private static let timeout: TimeInterval = 8

    static func imageURL(userInfo: [AnyHashable: Any]) -> URL? {
        guard let raw = userInfo["senderImage"] as? String, let url = URL(string: raw),
              url.scheme == "https" else { return nil }
        return url
    }

    static func senderId(userInfo: [AnyHashable: Any]) -> String? {
        guard let sender = userInfo["sender"] as? String, !sender.isEmpty else { return nil }
        return sender
    }

    static func fetch(_ url: URL, completion: @escaping (Data?) -> Void) {
        var request = URLRequest(url: url)
        request.timeoutInterval = timeout
        URLSession.shared.dataTask(with: request) { data, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            guard ok, let data, !data.isEmpty, data.count <= maxBytes else {
                completion(nil)
                return
            }
            completion(data)
        }.resume()
    }

    /// 실패하면 nil — 호출부가 원래 알림을 띄운다.
    static func decorate(
        _ content: UNNotificationContent,
        senderId: String,
        imageData: Data,
        completion: @escaping (UNNotificationContent?) -> Void
    ) {
        let image = INImage(imageData: imageData)
        let sender = INPerson(
            personHandle: INPersonHandle(value: senderId, type: .unknown),
            nameComponents: nil,
            displayName: content.title,
            image: image,
            contactIdentifier: nil,
            customIdentifier: senderId
        )
        let intent = INSendMessageIntent(
            recipients: nil,
            outgoingMessageType: .outgoingMessageText,
            content: content.body,
            speakableGroupName: nil,
            conversationIdentifier: senderId,
            serviceName: nil,
            sender: sender,
            attachments: nil
        )
        intent.setImage(image, forParameterNamed: \.sender)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate { _ in
            completion(try? content.updating(from: intent))
        }
    }
}
