package com.binu.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

/**
 * 앱(JS) → 위젯 브리지. JS 는 `src/features/widget/home-widget.ts` 에서 부른다.
 *
 * 인자는 JSON 문자열 하나다 — 같은 형식을 iOS 위젯 브리지도 받는다(README 의 계약).
 */
class BinuWidgetModule : Module() {

    private val context
        get() = requireNotNull(appContext.reactContext) { "BinuWidget: React context 없음" }

    override fun definition() = ModuleDefinition {
        Name("BinuWidget")

        /**
         * 앱이 아는 정확한 값으로 맞춘다: 로그인 여부 · 일반채팅 안읽음 수 · 안읽음이 남은 방 ·
         * 알림을 끈 방. 말풍선의 편지가 이미 읽은 방 것이면 내린다.
         *
         * `{ signedIn, letters, unreadKeys: string[], mutedKeys: string[], events: Event[] }`
         */
        Function("sync") { json: String ->
            val o = JSONObject(json)
            val unread = o.optJSONArray("unreadKeys").toStringSet()
            val muted = o.optJSONArray("mutedKeys").toStringSet()
            val letters = o.optInt("letters", 0).coerceAtLeast(0)
            WidgetStore(context).update { s ->
                val keep = s.latest?.takeIf { l ->
                    letters > 0 && (l.key == null || l.key in unread) && l.key !in muted
                }
                s.copy(
                    signedIn = o.optBoolean("signedIn", false),
                    letters = letters,
                    latest = keep,
                    mutedKeys = muted,
                    events = WidgetEvent.listFrom(o.optJSONArray("events")),
                )
            }
            WidgetUpdater.refresh(context)
        }

        /**
         * 새 편지(앱이 받고 복호화까지 끝낸 일반채팅). 이름 · 방만 받는다 — 본문은 넘기지 않는다.
         *
         * `{ name, key, openPath, at }`
         */
        Function("noteLetter") { json: String ->
            val o = JSONObject(json)
            val letter = Letter(
                name = o.optStringOrNull("name"),
                key = o.optStringOrNull("key"),
                openPath = o.optStringOrNull("openPath"),
                at = o.optLong("at", System.currentTimeMillis()),
            )
            val store = WidgetStore(context)
            val before = store.snapshot()
            if (!before.signedIn || letter.key in before.mutedKeys) return@Function
            if ((before.latest?.at ?: 0L) > letter.at) return@Function
            store.update { it.copy(latest = letter) }
            WidgetUpdater.letterArrived(context)
        }

        /** 로그아웃 · 계정 전환. */
        Function("clear") {
            WidgetStore(context).clear()
            WidgetUpdater.refresh(context)
        }

        /** 홈 화면에 위젯을 바로 놓아 달라고 런처에 부탁한다(API 26+ · 지원 런처만). */
        Function("requestPin") {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Function false
            val manager = AppWidgetManager.getInstance(context)
            if (!manager.isRequestPinAppWidgetSupported) return@Function false
            manager.requestPinAppWidget(ComponentName(context, MasticonWidgetProvider::class.java), null, null)
        }

        Function("isPinned") {
            WidgetUpdater.hasWidgets(context)
        }
    }
}

private fun JSONArray?.toStringSet(): Set<String> = buildSet {
    if (this@toStringSet == null) return@buildSet
    for (i in 0 until length()) optString(i).takeIf { it.isNotEmpty() }?.let { add(it) }
}
