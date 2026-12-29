package com.binu.widget

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.provider.Settings
import android.view.View
import android.widget.RemoteViews
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/** 지금 보여 줄 모션. 레이아웃의 ViewFlipper 하나와 짝이다. */
internal enum class Motion(val viewId: Int) {
    IDLE(R.id.widget_flip_idle),
    SLEEP(R.id.widget_flip_sleep),
    WAKE(R.id.widget_flip_wake),
    SINK(R.id.widget_flip_sink),
}

/** 스냅샷 + 지금 시각 → RemoteViews. 상태를 바꾸지 않는다(그건 [WidgetUpdater] 몫). */
internal object WidgetRenderer {

    fun motionFor(store: WidgetStore, snapshot: WidgetSnapshot, scene: Scene, now: Long): Motion {
        if (now < store.transientUntil) {
            when (store.transientKind) {
                Transient.WAKE -> return Motion.WAKE
                Transient.SINK -> return Motion.SINK
            }
        }
        // 편지가 와 있으면 밤이어도 깨어 있다 — 알려 주려고 일어난 것이다.
        if (snapshot.latest != null) return Motion.IDLE
        return if (scene == Scene.NIGHT) Motion.SLEEP else Motion.IDLE
    }

    /**
     * @param widthDp 이 위젯의 실제 폭(런처가 알려 준 최소 폭). 말풍선 글자를 이 폭에 맞춰
     *   24 → 18 → 12dp 로 줄이고, 그래도 넘치면 말줄임한다.
     */
    fun build(context: Context, store: WidgetStore, now: Long, widthDp: Int): RemoteViews {
        val snapshot = store.snapshot()
        val calendar = Calendar.getInstance().apply { timeInMillis = now }
        val ctx = LineContext(calendar, snapshot, WeatherSource.usable(store, now))
        val say = MasticonLines.load(context).pick(ctx)
        val motion = motionFor(store, snapshot, ctx.scene, now)
        val res = context.resources
        val density = res.displayMetrics.density
        val white = res.getColor(R.color.widget_white, null)
        val cyan = res.getColor(R.color.widget_cyan, null)
        val orange = res.getColor(R.color.widget_orange, null)
        val yellow = res.getColor(R.color.widget_yellow, null)

        val views = RemoteViews(context.packageName, R.layout.widget_masticon)
        // 윗줄(편지 수 · 날짜)은 폭을 반씩 나눠 쓴다.
        val hudPx = ((widthDp - 24) * density / 2).toInt().coerceAtLeast(1)
        val bubblePx = ((widthDp - BUBBLE_CHROME_DP) * density).toInt().coerceAtLeast(1)

        val count = snapshot.letters.coerceAtMost(99).toString().padStart(2, '0')
        views.setBitmapOrHide(
            R.id.widget_hud,
            PixelText.render(
                context,
                listOf(
                    PixelText.Span(res.getString(R.string.binu_widget_letters_label) + " ", orange, bold = true),
                    PixelText.Span(count, white, bold = true),
                ),
                listOf(12),
                hudPx,
            ),
        )
        // 오른쪽 위: 오늘 일정이 있으면 아케이드 시안처럼 "일정 15:00", 없으면 날짜.
        val todayEvent = ctx.event?.takeIf { ctx.eventIsToday }
        val hudRight = if (todayEvent != null) {
            listOf(
                PixelText.Span(res.getString(R.string.binu_widget_schedule_label) + " ", orange, bold = true),
                PixelText.Span(SimpleDateFormat("HH:mm", Locale.KOREAN).format(Date(todayEvent.startAt)), white, bold = true),
            )
        } else {
            listOf(PixelText.Span(SimpleDateFormat("M.d E", Locale.KOREAN).format(calendar.time), white))
        }
        views.setBitmapOrHide(R.id.widget_date, PixelText.render(context, hudRight, listOf(12), hudPx))
        views.setBitmapOrHide(
            R.id.widget_line1,
            PixelText.render(context, listOf(PixelText.Span(say.line1, white)), listOf(24, 18, 12), bubblePx),
        )
        views.setBitmapOrHide(
            R.id.widget_line2,
            PixelText.render(context, listOf(PixelText.Span(say.line2, cyan)), listOf(12), bubblePx),
        )
        views.setContentDescription(
            R.id.widget_bubble,
            listOf(say.line1, say.line2).filter { it.isNotEmpty() }.joinToString(" "),
        )
        views.setBitmapOrHide(
            R.id.widget_later_text,
            PixelText.render(context, listOf(PixelText.Span(res.getString(R.string.binu_widget_later), white)), listOf(12), bubblePx),
        )
        views.setBitmapOrHide(
            R.id.widget_open_text,
            PixelText.render(
                context,
                listOf(PixelText.Span(res.getString(R.string.binu_widget_open), yellow, bold = true)),
                listOf(12),
                bubblePx,
            ),
        )
        views.setContentDescription(R.id.widget_later, res.getString(R.string.binu_widget_later))
        views.setContentDescription(R.id.widget_open, res.getString(R.string.binu_widget_open))

        if (reduceMotion(context)) {
            Motion.entries.forEach { views.setViewVisibility(it.viewId, View.GONE) }
            views.setViewVisibility(R.id.widget_still, View.VISIBLE)
            views.setImageViewResource(
                R.id.widget_still,
                if (motion == Motion.SLEEP) R.drawable.masticon_sleep_0 else R.drawable.masticon_idle_r_0,
            )
        } else {
            views.setViewVisibility(R.id.widget_still, View.GONE)
            Motion.entries.forEach {
                views.setViewVisibility(it.viewId, if (it == motion) View.VISIBLE else View.GONE)
            }
        }

        val letter = snapshot.latest
        views.setViewVisibility(R.id.widget_buttons, if (letter != null) View.VISIBLE else View.GONE)
        // 말풍선 꼬리 끝이 마스티콘 몸통 윗부분을 가리키게 높이를 맞춘다. 엎드려 자면 몸이 낮고
        // (바닥에서 조금 띄운다), 서 있으면 높다. 편지가 있으면 버튼 줄이 그만큼을 받쳐 준다.
        val lying = motion == Motion.SLEEP || motion == Motion.SINK
        views.setViewPadding(R.id.widget_character_slot, 0, 0, 0, if (lying) (LYING_LIFT_DP * density).toInt() else 0)
        val tipDp = if (lying) LYING_LIFT_DP + LYING_UPPER_BODY_DP else STANDING_UPPER_BODY_DP
        val belowBubbleDp = if (letter != null) BUTTONS_BLOCK_DP else 0
        val speechPadDp = (tipDp - TAIL_TIP_DP - belowBubbleDp).coerceAtLeast(0)
        views.setViewPadding(R.id.widget_speech, 0, 0, 0, (speechPadDp * density).toInt())
        // 편지가 없고 일정이 한 시간 안이면 위젯을 눌렀을 때 내 일정으로.
        val eventSoon = ctx.eventInMinutes?.let { it <= 60 } ?: false
        val open = openIntent(context, letter, fallbackPath = if (eventSoon) "/schedule" else "/chats")
        views.setOnClickPendingIntent(R.id.widget_root, open)
        views.setOnClickPendingIntent(R.id.widget_bubble, open)
        views.setOnClickPendingIntent(R.id.widget_open, open)
        // 마스티콘을 누르면 미니게임 — 앱은 열리지 않는다.
        views.setOnClickPendingIntent(
            R.id.widget_character,
            PendingIntent.getBroadcast(
                context,
                REQUEST_GAME,
                Intent(context, MasticonWidgetProvider::class.java).setAction(MasticonWidgetProvider.ACTION_GAME_ENTER),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            ),
        )
        views.setOnClickPendingIntent(
            R.id.widget_later,
            PendingIntent.getBroadcast(
                context,
                REQUEST_LATER,
                Intent(context, MasticonWidgetProvider::class.java).setAction(MasticonWidgetProvider.ACTION_LATER),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            ),
        )
        return views
    }

    /**
     * 편지가 있으면 그 방, 없거나 방을 모르면 채팅 목록. 앱 딥링크(`binu://…`)를 우리 패키지로만
     * 보낸다 — 같은 스킴을 가로채는 다른 앱이 있어도 그쪽으로 가지 않는다.
     */
    private fun openIntent(context: Context, letter: Letter?, fallbackPath: String): PendingIntent {
        val path = letter?.openPath ?: if (letter != null) "/chats" else fallbackPath
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("binu://" + path.removePrefix("/")))
            .setPackage(context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(
            context,
            REQUEST_OPEN,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /** 개발자 옵션 · 접근성의 "애니메이션 끄기" — 그때는 캐릭터를 멈춰 둔다. */
    private fun reduceMotion(context: Context): Boolean = try {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    } catch (_: Exception) {
        false
    }

    private fun RemoteViews.setBitmapOrHide(viewId: Int, bitmap: Bitmap?) {
        if (bitmap == null) {
            setViewVisibility(viewId, View.GONE)
        } else {
            setViewVisibility(viewId, View.VISIBLE)
            setImageViewBitmap(viewId, bitmap)
        }
    }

    /**
     * 위젯 폭에서 말풍선 글자 폭을 뺀 나머지 — 레이아웃과 같은 값: 바깥 여백 24 · 마스티콘 68 ·
     * 사이 2 · 꼬리 자리 8(꼬리가 테두리에 2 겹친다) · 말풍선 안쪽 여백 32 · 테두리 4.
     */
    private const val BUBBLE_CHROME_DP = 24 + 68 + 2 + 8 + 32 + 4

    // ── 말풍선 높이 (마스티콘 그림 72dp 기준 · 바닥에서 잰 값) ──────────────────────────────
    // 프레임을 재 보면 서 있을 때 몸통 윗부분은 바닥에서 50–56dp, 엎드리면 약 19dp 다.

    /** 서 있을 때 꼬리 끝 높이 — 몸통 윗부분(눈높이). 버튼 줄 높이와 같아 편지가 와도 말풍선이 안 튄다. */
    private const val STANDING_UPPER_BODY_DP = 56

    /** 엎드렸을 때 몸통 윗부분 높이. */
    private const val LYING_UPPER_BODY_DP = 19

    /** 엎드려 잘 때 바닥에서 띄우는 높이. */
    private const val LYING_LIFT_DP = 4

    /** 꼬리 끝이 말풍선 아래 끝에서 올라와 있는 높이 — 레이아웃의 꼬리 marginBottom. */
    private const val TAIL_TIP_DP = 10

    /** 버튼 줄이 말풍선 아래에서 차지하는 높이 — 위 여백 16 + 버튼 약 30. */
    private const val BUTTONS_BLOCK_DP = 46

    private const val REQUEST_OPEN = 7101
    private const val REQUEST_LATER = 7102
    private const val REQUEST_GAME = 7103
}
