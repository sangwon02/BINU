package com.binu.widget

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * 앱이 꺼져 있을 때 편지 도착을 위젯에 알린다.
 *
 * 서버의 일반채팅 FCM 은 content-free 다(`server/binu_server/services/push.py`) — 제목 = 보낸
 * 사람 닉네임, 본문 = "새 메시지" 고정, data = `{sender}` (레거시 그룹 경로는 `conversationId`
 * 도). 비밀채팅은 아예 푸시하지 않는다. 그래서 여기 오는 것은 "누가 보냈다" 뿐이고, 위젯도
 * 그것만 쓴다 — 본문(고정 문구)은 읽지 않는다.
 *
 * 숫자는 +1 만 한다. 앱이 다시 돌면 `sync` 가 정확한 안읽음 수로 덮는다. 이 broadcast 는
 * 알림 표시와 무관하다 — 표시는 그대로 시스템 · RNFirebase 가 한다.
 */
class LetterPushReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val extras = intent.extras ?: return
        val sender = extras.getString("sender")?.takeIf { it.isNotEmpty() } ?: return
        val conversationId = extras.getString("conversationId")?.takeIf { it.isNotEmpty() }
        // 비밀방 id 가 실려 오는 일은 없지만(서버가 비밀은 안 보낸다), 혹시 와도 위젯엔 올리지 않는다.
        if (conversationId != null && (conversationId.startsWith("sd_") || conversationId.startsWith("sg_"))) return
        val title = extras.getString("gcm.n.title") ?: extras.getString("gcm.notification.title")

        val store = WidgetStore(context)
        val before = store.snapshot()
        if (!before.signedIn) return
        val key = conversationId ?: sender
        if (key in before.mutedKeys || sender in before.mutedKeys) return

        store.update {
            it.copy(
                letters = it.letters + 1,
                latest = Letter(
                    name = title?.takeIf { t -> t.isNotBlank() },
                    key = key,
                    // 1:1 인지 단톡인지 푸시만으로는 모른다(content-free 는 sender 뿐) — 방을
                    // 잘못 열지 않도록 방 id 를 알 때만 바로 열고, 아니면 채팅 목록을 연다.
                    openPath = conversationId?.let { id -> "/chat/$id" },
                    at = System.currentTimeMillis(),
                ),
            )
        }
        if (!WidgetUpdater.hasWidgets(context)) return
        WidgetUpdater.letterArrived(context, goAsync())
    }
}
