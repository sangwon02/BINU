package com.binu.widget

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * 디버그 빌드 전용 — adb 로 위젯 장면을 만든다. 릴리스에는 들어가지 않는다(`src/debug`).
 *
 * ```
 * # 편지 도착 ("!" 하고 깨기 → 말풍선). minutesAgo 로 기다린 시간 대사를 본다.
 * adb shell am broadcast -a com.binu.widget.debug.LETTER -p com.klstudio.binu \
 *     --es name 민지 --ei letters 3 --ei minutesAgo 0
 * # 상태만 바꾸기: 로그인 여부 · 편지 수 · 편지 내리기 · 날씨 덮어쓰기
 * adb shell am broadcast -a com.binu.widget.debug.STATE -p com.klstudio.binu \
 *     --ez signedIn true --ei letters 0 --ez clearLetter true --es weather rain --ei tempC 3 \
 *     --es transient wake --ei transientMs 30000
 * # 일정 넣기 — eventInMin 분 뒤에 시작(음수면 이미 시작). eventClear 로 비운다.
 * adb shell am broadcast -a com.binu.widget.debug.EVENT -p com.klstudio.binu \
 *     --es title "김민지와의 약속" --ei eventInMin 45 --es place "강남역 4번 출구"
 * # 지금 시각으로 다시 그리기
 * adb shell am broadcast -a com.binu.widget.debug.REFRESH -p com.klstudio.binu
 * ```
 */
class DebugWidgetReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val store = WidgetStore(context)
        when (intent.action) {
            ACTION_LETTER -> {
                val minutesAgo = intent.getIntExtra("minutesAgo", 0)
                val name = intent.getStringExtra("name") ?: "민지"
                store.update {
                    it.copy(
                        signedIn = true,
                        letters = intent.getIntExtra("letters", it.letters + 1),
                        latest = Letter(
                            name = name,
                            key = intent.getStringExtra("key") ?: name,
                            openPath = intent.getStringExtra("openPath"),
                            at = System.currentTimeMillis() - minutesAgo * 60_000L,
                        ),
                    )
                }
                WidgetUpdater.letterArrived(context, goAsync())
            }
            ACTION_STATE -> {
                store.update {
                    it.copy(
                        signedIn = intent.getBooleanExtra("signedIn", it.signedIn),
                        letters = intent.getIntExtra("letters", it.letters),
                        latest = if (intent.getBooleanExtra("clearLetter", false)) null else it.latest,
                    )
                }
                // 한 번짜리 모션을 길게 붙잡아 눈으로 확인한다: --es transient wake --ei transientMs 30000
                intent.getStringExtra("transient")?.let { kind ->
                    store.transientKind = kind
                    store.transientUntil = System.currentTimeMillis() + intent.getIntExtra("transientMs", 30_000)
                }
                intent.getStringExtra("weather")?.let { kind ->
                    store.weather = Weather(kind, intent.getIntExtra("tempC", 15), System.currentTimeMillis())
                }
                WidgetUpdater.refresh(context, goAsync())
            }
            ACTION_EVENT -> {
                val clear = intent.getBooleanExtra("eventClear", false)
                val startAt = System.currentTimeMillis() + intent.getIntExtra("eventInMin", 60) * 60_000L
                store.update {
                    it.copy(
                        signedIn = true,
                        events = if (clear) {
                            emptyList()
                        } else {
                            listOf(
                                WidgetEvent(
                                    id = "debug",
                                    title = intent.getStringExtra("title") ?: "김민지와의 약속",
                                    startAt = startAt,
                                    endAt = startAt + 60 * 60_000L,
                                    place = intent.getStringExtra("place"),
                                ),
                            )
                        },
                    )
                }
                WidgetUpdater.refresh(context, goAsync())
            }
            ACTION_REFRESH -> WidgetUpdater.refresh(context, goAsync())
        }
    }

    private companion object {
        const val ACTION_LETTER = "com.binu.widget.debug.LETTER"
        const val ACTION_STATE = "com.binu.widget.debug.STATE"
        const val ACTION_REFRESH = "com.binu.widget.debug.REFRESH"
        const val ACTION_EVENT = "com.binu.widget.debug.EVENT"
    }
}
