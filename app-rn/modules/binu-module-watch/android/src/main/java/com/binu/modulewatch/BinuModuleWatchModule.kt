package com.binu.modulewatch

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * 앱이 뒤에 있는 동안만 포그라운드 서비스를 띄우고 JS 타이머를 살려 둔다. 무엇을 할지(모듈 확인 · 서버에
 * 알리기 · 소켓 쉬기)는 JS 가 한다 — `src/features/module/background-module-watch.ts`.
 *
 * 앱이 막 뒤로 갈 때(onPause)는 아직 화면에 있는 앱이라 서비스를 시작할 수 있다. 완전히 뒤로 간 뒤에는
 * 안드로이드 12+ 가 막는다.
 */
class BinuModuleWatchModule : Module() {
    @Volatile
    private var text: String? = null
    private val main = Handler(Looper.getMainLooper())

    /** 걸어 둔 headless 작업. 메인 스레드에서만 읽고 쓴다. */
    private var task: Pair<HeadlessJsTaskContext, Int>? = null

    // 타이머는 알림이 실제로 올라간 뒤에만 살리고, 서비스가 끝나면 놓는다 — 서비스 없이 작업만 남지 않게.
    private val whenShown: () -> Unit = { keepTimers() }
    private val whenGone: () -> Unit = { endTimers() }

    override fun definition() = ModuleDefinition {
        Name("BinuModuleWatch")

        OnCreate {
            ModuleWatchService.onShown = whenShown
            ModuleWatchService.onGone = whenGone
        }

        Function("setWatch") { next: String? ->
            text = next
            if (next == null) main.post { stop() }
        }

        OnActivityEntersBackground {
            val shown = text
            val context = appContext.reactContext
            if (shown != null && context != null) ModuleWatchService.start(context, shown)
        }

        OnActivityEntersForeground { stop() }

        OnDestroy {
            main.post {
                stop()
                // 끝난 모듈을 붙들고 있지 않게 한다. 새 모듈이 이미 바꿔 놓았으면 건드리지 않는다.
                if (ModuleWatchService.onShown === whenShown) {
                    ModuleWatchService.onShown = null
                    ModuleWatchService.onGone = null
                }
            }
        }
    }

    /** RN 은 앱이 뒤로 가면 JS 타이머를 멈춘다(BLE 재시도 · 시간 제한까지). headless 작업이 있으면 계속 돈다. */
    private fun keepTimers() {
        val react = appContext.reactContext as? ReactContext ?: return
        if (task != null) return
        val headless = HeadlessJsTaskContext.getInstance(react)
        val config = HeadlessJsTaskConfig("BinuModuleWatch", Arguments.createMap(), 0, true)
        task = headless to headless.startTask(config)
    }

    private fun endTimers() {
        task?.let { (headless, id) -> headless.finishTask(id) }
        task = null
    }

    private fun stop() {
        endTimers()
        appContext.reactContext?.let { ModuleWatchService.stop(it) }
    }
}
