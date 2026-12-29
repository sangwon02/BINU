import UIKit

/// 사진 앱 공유 시트의 BINU. 사진을 앱이 읽을 수 있는 저장소에 넣고 앱을 연다.
///
/// 순서가 중요하다. **묶음을 먼저 공개하고** 그다음 앱을 연다 — 앱을 여는 것은 Apple 이 보장하지 않으므로
/// 실패해도 사진은 남아 있어야 한다. 실패하면 알림으로 안내하고, 사용자가 앱을 열 때 고르는 화면이 뜬다.
final class ShareViewController: UIViewController {
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var didStart = false
    private var cancelled = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGroupedBackground

        let title = UILabel()
        title.text = ShareCopy.preparing
        title.font = .preferredFont(forTextStyle: .body)
        title.textAlignment = .center
        title.numberOfLines = 0

        let cancel = UIButton(type: .system)
        cancel.setTitle(ShareCopy.cancel, for: .normal)
        cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)

        spinner.startAnimating()

        let stack = UIStackView(arrangedSubviews: [spinner, title, cancel])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false

        let card = UIView()
        card.backgroundColor = .secondarySystemGroupedBackground
        card.layer.cornerRadius = 16
        card.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        view.addSubview(card)

        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.widthAnchor.constraint(equalToConstant: 260),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didStart else { return }
        didStart = true
        importPhotos()
    }

    private func importPhotos() {
        guard let inbox = ShareInbox(extensionBundleId: Bundle.main.bundleIdentifier) else {
            showAlertThenComplete(ShareCopy.storageFailed)
            return
        }
        let providers = (extensionContext?.inputItems ?? [])
            .compactMap { $0 as? NSExtensionItem }
            .flatMap { $0.attachments ?? [] }
        ShareBatchImporter(inbox: inbox, providers: providers).run { outcome in
            DispatchQueue.main.async { self.handle(outcome, inbox: inbox) }
        }
    }

    private func handle(_ outcome: ShareBatchImporter.Outcome, inbox: ShareInbox) {
        // 취소 뒤에 끝난 작업은 공개하지 않는다. 남은 폴더는 앱이 1시간 뒤 지운다.
        guard !cancelled else { return }
        switch outcome {
        case .nothingUsable:
            showAlertThenComplete(ShareCopy.nothingUsable)
        case .storageFailed:
            showAlertThenComplete(ShareCopy.storageFailed)
        case let .ready(directory, photos, skipped):
            guard (try? inbox.publish(directory: directory, photos: photos, skipped: skipped)) != nil else {
                showAlertThenComplete(ShareCopy.storageFailed)
                return
            }
            openContainingApp { [weak self] opened in
                DispatchQueue.main.async {
                    if opened {
                        self?.complete()
                    } else {
                        self?.showAlertThenComplete(ShareCopy.saved)
                    }
                }
            }
        }
    }

    /// `UIApplication.shared` 는 extension 에서 쓸 수 없어서 responder chain 으로 찾는다.
    private func openContainingApp(completion: @escaping (Bool) -> Void) {
        guard let url = ShareAppLink.url(extensionBundleId: Bundle.main.bundleIdentifier) else {
            completion(false)
            return
        }
        var candidate: UIResponder? = self
        while let responder = candidate {
            if let application = responder as? UIApplication {
                application.open(url, options: [:], completionHandler: completion)
                return
            }
            candidate = responder.next
        }
        completion(false)
    }

    private func showAlertThenComplete(_ message: String) {
        spinner.stopAnimating()
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: ShareCopy.confirm, style: .default) { [weak self] _ in
            self?.complete()
        })
        present(alert, animated: true)
    }

    private func complete() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    @objc private func cancelTapped() {
        cancelled = true
        let error = NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError)
        extensionContext?.cancelRequest(withError: error)
    }
}

/// 기기 언어가 한국어가 아니면 영어로 보여 준다.
private enum ShareCopy {
    private static let isKorean = Locale.preferredLanguages.first?.hasPrefix("ko") ?? true

    static let preparing = isKorean ? "사진을 준비하고 있어요" : "Preparing your photos"
    static let cancel = isKorean ? "취소" : "Cancel"
    static let confirm = isKorean ? "확인" : "OK"
    static let saved = isKorean
        ? "사진을 저장했어요. 비누를 열면 보낼 방을 고를 수 있어요."
        : "Photos saved. Open BINU to choose a room."
    static let nothingUsable = isKorean ? "보낼 수 있는 사진이 없어요." : "There are no photos to send."
    static let storageFailed = isKorean
        ? "사진을 저장하지 못했어요. 다시 시도해 주세요."
        : "Couldn't save the photos. Please try again."
}
