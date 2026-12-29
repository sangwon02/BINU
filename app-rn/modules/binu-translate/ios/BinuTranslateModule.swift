import ExpoModulesCore
import SwiftUI
import Translation
import UIKit

/// 채팅 번역(한국어 · 영어 · 일본어 · 중국어 · 아랍어) — Apple Translation 프레임워크(기기 안). JS 는 `modules/binu-translate/index.ts` 로 부른다.
///
/// 어느 글을 어느 쪽으로 옮길지는 JS 가 정한다(`src/features/translate`). 코드로 번역하려면 iOS 18+ 가 필요하고,
/// 그 아래에서는 `isSupported` 가 false 라 JS 가 버튼을 그리지 않는다. 언어팩은 OS 가 관리한다(앱 용량 그대로).
public final class BinuTranslateModule: Module {
    public func definition() -> ModuleDefinition {
        Name("BinuTranslate")

        Function("isSupported") { () -> Bool in
            if #available(iOS 18.0, *) { return true }
            return false
        }

        /// iOS 는 언어팩을 OS 가 관리하고, 처음 쓰는 언어 쌍이면 번역할 때 **iOS 가 직접** 받을지 묻는다(시스템 시트).
        /// 그래서 앱이 따로 묻거나 받을 게 없다 — 안드로이드와 JS 흐름을 맞추려고 이름만 둔다.
        AsyncFunction("isReady") { (_: [String]) -> Bool in
            true
        }

        AsyncFunction("prepare") { (_: [String]) in
        }

        /// 글마다 옮긴다. 하나가 실패해도 나머지는 돌려준다 — 실패한 자리는 빈 문자열(JS 가 원문을 보여 준다).
        AsyncFunction("translate") { (texts: [String], source: String, target: String) async throws -> [String] in
            guard #available(iOS 18.0, *) else { throw TranslationUnavailableException() }
            return try await TranslationHost.run(source: appleLanguage(source), target: appleLanguage(target)) { session in
                var out: [String] = []
                for text in texts {
                    do {
                        out.append(try await session.translate(text).targetText)
                    } catch {
                        out.append("")
                    }
                }
                return out
            }
        }
    }
}

/// 앱의 언어 코드 → Apple 언어 식별자. 중국어는 간체(zh-Hans)로 옮긴다(ML Kit 의 "zh" 와 같은 뜻).
private func appleLanguage(_ code: String) -> String {
    code == "zh" ? "zh-Hans" : code
}

final class TranslationUnavailableException: Exception {
    override var reason: String { "Translation needs iOS 18 or later" }
}

final class TranslationHostMissingException: Exception {
    override var reason: String { "No window to host the translation session" }
}

// MARK: - 세션 받기
//
// iOS 18 의 `TranslationSession` 은 SwiftUI `.translationTask` 의 클로저 안에서만 받을 수 있고, 그 밖으로 꺼내 두면
// 안 된다. 그래서 화면에 보이지 않는 1×1 SwiftUI 뷰를 루트 화면에 붙여 두고, 할 일(job)을 줄 세워 그 클로저 안에서
// 차례로 처리한다. 설정(언어 쌍)을 바꾸거나 `invalidate()` 하면 클로저가 다시 돈다.

@available(iOS 18.0, *)
@MainActor
enum TranslationHost {
    private static let runner = TranslationRunner()
    private static var controller: UIHostingController<TranslationHostView>?

    static func run<T: Sendable>(
        source: String,
        target: String,
        _ work: @escaping @MainActor (TranslationSession) async throws -> T
    ) async throws -> T {
        try attachIfNeeded()
        return try await withCheckedThrowingContinuation { continuation in
            runner.enqueue(
                TranslationJob(
                    source: Locale.Language(identifier: source),
                    target: Locale.Language(identifier: target)
                ) { session in
                    do {
                        continuation.resume(returning: try await work(session))
                    } catch {
                        continuation.resume(throwing: error)
                    }
                }
            )
        }
    }

    private static func attachIfNeeded() throws {
        if controller != nil { return }
        let root = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow }?
            .rootViewController
        guard let root else { throw TranslationHostMissingException() }
        let host = UIHostingController(rootView: TranslationHostView(runner: runner))
        host.view.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
        host.view.backgroundColor = .clear
        host.view.isUserInteractionEnabled = false
        root.addChild(host)
        root.view.addSubview(host.view)
        host.didMove(toParent: root)
        controller = host
    }
}

@available(iOS 18.0, *)
struct TranslationJob {
    let source: Locale.Language
    let target: Locale.Language
    let work: @MainActor (TranslationSession) async -> Void
}

@available(iOS 18.0, *)
@MainActor
final class TranslationRunner: ObservableObject {
    @Published var configuration: TranslationSession.Configuration?
    private var jobs: [TranslationJob] = []
    private var busy = false

    func enqueue(_ job: TranslationJob) {
        jobs.append(job)
        startNext()
    }

    /// 맨 앞 job 의 언어 쌍으로 클로저를 (다시) 돌린다. 같은 쌍이면 `invalidate()` 로 다시 돌게 한다.
    private func startNext() {
        guard !busy, let next = jobs.first else { return }
        busy = true
        if configuration?.source == next.source, configuration?.target == next.target {
            configuration?.invalidate()
        } else {
            configuration = TranslationSession.Configuration(source: next.source, target: next.target)
        }
    }

    /// `.translationTask` 클로저 안 — 지금 세션과 언어 쌍이 같은 job 을 모두 처리하고, 남은 게 있으면 다음 쌍으로 넘긴다.
    func drain(_ session: TranslationSession) async {
        if let config = configuration {
            while let next = jobs.first, next.source == config.source, next.target == config.target {
                jobs.removeFirst()
                await next.work(session)
            }
        }
        busy = false
        startNext()
    }
}

@available(iOS 18.0, *)
struct TranslationHostView: View {
    @ObservedObject var runner: TranslationRunner

    var body: some View {
        Color.clear
            .translationTask(runner.configuration) { session in
                await runner.drain(session)
            }
    }
}
