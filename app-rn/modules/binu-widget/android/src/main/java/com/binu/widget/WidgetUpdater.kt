package com.binu.widget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import java.util.Calendar
import java.util.concurrent.atomic.AtomicInteger

/**
 * 위젯을 다시 그리는 단 하나의 입구. 앱 모듈 · 위젯 provider · 푸시 receiver 가 모두 여기로 온다.
 *
 * 한 번짜리 모션("!" 하고 깨기 · 잠들기)은 ViewFlipper 로는 끝을 낼 수 없다 — 플리퍼는 반복만
 * 한다. 그래서 그 모션으로 그린 뒤 길이만큼 지나 평소 모션으로 **다시 그린다**. receiver 에서
 * 부를 때는 `goAsync()` 결과를 받아 그동안 프로세스를 붙잡아 둔다(10초 한도 안). 그래도 프로세스가
 * 먼저 죽을 수 있어 같은 시각에 부정확 알람도 하나 걸어 둔다.
 */
internal object WidgetUpdater {
    private const val WAKE_MS = 4 * 1100L
    private const val SINK_MS = 12 * 550L

    private val main = Handler(Looper.getMainLooper())

    fun hasWidgets(context: Context): Boolean = widgetIds(context).isNotEmpty()

    /** 지금 상태대로 그리고, 다음 장면 · 날씨 갱신을 예약한다. */
    fun refresh(context: Context, async: BroadcastReceiver.PendingResult? = null) {
        val app = context.applicationContext
        val store = WidgetStore(app)
        val now = System.currentTimeMillis()
        val done = Completion(async)

        // 밤이 시작될 때 한 번 주저앉아 잠든다. 편지가 와 있으면 깨어 있으므로 건너뛴다.
        val scene = Scene.of(Calendar.getInstance().apply { timeInMillis = now }.get(Calendar.HOUR_OF_DAY))
        val previous = store.lastScene
        store.lastScene = scene.id
        if (scene == Scene.NIGHT && previous != null && previous != Scene.NIGHT.id &&
            store.snapshot().latest == null && now >= store.transientUntil
        ) {
            startTransient(app, store, Transient.SINK, SINK_MS, done)
        }

        render(app, store, now)
        scheduleNextTick(app, store, now)

        if (WeatherSource.isStale(store, now) && hasWidgets(app)) {
            done.add()
            Thread {
                WeatherSource.fetch(store, store.snapshot(), System.currentTimeMillis())
                main.post {
                    render(app, store, System.currentTimeMillis())
                    done.finish()
                }
            }.start()
        }
        done.release()
    }

    /** 새 편지 — "!" 하고 깨어난 뒤 말풍선. 게임 중이었어도 편지가 먼저다(알림이 게임에 묻히지 않게). */
    fun letterArrived(context: Context, async: BroadcastReceiver.PendingResult? = null) {
        val app = context.applicationContext
        val store = WidgetStore(app)
        store.gameActive = false
        val done = Completion(async)
        startTransient(app, store, Transient.WAKE, WAKE_MS, done)
        val now = System.currentTimeMillis()
        render(app, store, now)
        scheduleNextTick(app, store, now)
        done.release()
    }

    /**
     * 미니게임 한 턴. [action] 은 [InvaderGame.Action] 값 또는 [GAME_ENTER] · [GAME_QUIT].
     * 판은 저장해 두므로 나갔다 들어와도 이어서 한다. 끝난 판에 다시 들어오면 곧바로 0점 새 판이다(iOS 와 같다).
     */
    fun gameAction(context: Context, action: String, async: BroadcastReceiver.PendingResult? = null) {
        val app = context.applicationContext
        val store = WidgetStore(app)
        val now = System.currentTimeMillis()
        val current = store.game ?: InvaderGame.newGame(now xor 0x5DEECE66DL)
        when (action) {
            GAME_QUIT -> store.gameActive = false
            GAME_ENTER -> {
                // 끝난 판이면 "뚫렸어…" 를 다시 보여 주지 않고 0점 새 판, 살아 있으면 이어서 한다
                // (지난 턴의 총알 · 폭발은 지운다). 하는 도중에 끝나면 끝난 화면 → "다시" 는 그대로다.
                store.game = InvaderGame.resumed(current)
                store.gameHitRow = -1
                store.gameActive = true
            }
            else -> {
                val next = InvaderGame.step(current, action)
                store.gameHitRow = if (next.event == InvaderGame.Event.HIT) current.enemyRow else -1
                store.game = next
                store.gameActive = true
            }
        }
        store.gameLastAt = now
        render(app, store, now)
        scheduleNextTick(app, store, now)
        async?.finish()
    }

    /** 게임 화면을 보여 줄 때인가 — 들어왔고, [GAME_IDLE_MS] 안에 한 번이라도 눌렀다. */
    private fun gameShowing(store: WidgetStore, now: Long): Boolean =
        store.gameActive && store.game != null && now - store.gameLastAt < GAME_IDLE_MS

    private fun startTransient(
        app: Context,
        store: WidgetStore,
        kind: String,
        durationMs: Long,
        done: Completion,
    ) {
        val until = System.currentTimeMillis() + durationMs
        store.transientKind = kind
        store.transientUntil = until
        done.add()
        main.postDelayed({
            render(app, store, System.currentTimeMillis())
            done.finish()
        }, durationMs + 100)
        alarm(app, REQUEST_TRANSIENT_END, until + 1_000)
    }

    private fun render(app: Context, store: WidgetStore, now: Long) {
        val manager = AppWidgetManager.getInstance(app)
        // 위젯마다 폭이 달라 말풍선 글자를 따로 그린다 — 런처가 알려 준 최소 폭(세로 화면 기준).
        for (id in widgetIds(app)) {
            val widthDp = manager.getAppWidgetOptions(id)
                .getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
                .takeIf { it > 0 } ?: DEFAULT_WIDTH_DP
            val game = store.game
            val views = if (game != null && gameShowing(store, now)) {
                GameRenderer.build(app, game, store.gameHitRow.takeIf { it >= 0 })
            } else {
                WidgetRenderer.build(app, store, now, widthDp)
            }
            manager.updateAppWidget(id, views)
        }
    }

    /**
     * 다음으로 대사 · 모션이 바뀔 수 있는 가장 이른 시각. 장면 경계 · 다음 정각(날짜 · 날씨 대사) ·
     * 편지를 기다린 지 30분 · 60분. RTC(깨우지 않는 알람)라 화면이 꺼져 있으면 켜질 때 돈다 —
     * 보는 사람이 없을 때 배터리를 쓰지 않는다. 정확 알람 권한은 필요 없다.
     */
    private fun scheduleNextTick(app: Context, store: WidgetStore, now: Long) {
        if (!hasWidgets(app)) return
        val candidates = mutableListOf<Long>()
        val cal = Calendar.getInstance().apply { timeInMillis = now }
        Calendar.getInstance().apply {
            timeInMillis = now
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            add(Calendar.HOUR_OF_DAY, 1)
            candidates += timeInMillis
        }
        val hour = cal.get(Calendar.HOUR_OF_DAY)
        Scene.BOUNDARY_HOURS.firstOrNull { it > hour }?.let { boundary ->
            Calendar.getInstance().apply {
                timeInMillis = now
                set(Calendar.HOUR_OF_DAY, boundary)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
                candidates += timeInMillis
            }
        }
        // 게임을 그만 누르면 1분 뒤 편지 화면으로 돌아간다.
        if (gameShowing(store, now)) candidates += store.gameLastAt + GAME_IDLE_MS
        store.snapshot().latest?.let { letter ->
            listOf(30L, 60L).map { letter.at + it * 60_000L }.filter { it > now }.forEach { candidates += it }
        }
        // 일정 — 세 시간 · 한 시간 · 10분 전, 시작, "지금" 이 끝나는 때에 대사가 바뀐다.
        for (event in store.snapshot().events) {
            listOf(-180L, -60L, -10L, 0L, LineContext.EVENT_NOW_MINUTES)
                .map { event.startAt + it * 60_000L }
                .filter { it > now }
                .forEach { candidates += it }
        }
        alarm(app, REQUEST_TICK, candidates.min() + 1_000)
    }

    private fun alarm(app: Context, requestCode: Int, at: Long) {
        val manager = app.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pi = PendingIntent.getBroadcast(
            app,
            requestCode,
            Intent(app, MasticonWidgetProvider::class.java).setAction(MasticonWidgetProvider.ACTION_TICK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        manager.set(AlarmManager.RTC, at, pi)
    }

    fun cancelAlarms(context: Context) {
        val app = context.applicationContext
        val manager = app.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        for (code in listOf(REQUEST_TICK, REQUEST_TRANSIENT_END)) {
            val pi = PendingIntent.getBroadcast(
                app,
                code,
                Intent(app, MasticonWidgetProvider::class.java).setAction(MasticonWidgetProvider.ACTION_TICK),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE,
            ) ?: continue
            manager.cancel(pi)
        }
    }

    private fun widgetIds(context: Context): IntArray =
        AppWidgetManager.getInstance(context)
            .getAppWidgetIds(ComponentName(context, MasticonWidgetProvider::class.java))

    /** goAsync 결과를 모든 비동기 작업이 끝난 뒤 한 번만 닫는다. */
    private class Completion(private val async: BroadcastReceiver.PendingResult?) {
        private val pending = AtomicInteger(1)

        fun add() {
            pending.incrementAndGet()
        }

        fun finish() {
            if (pending.decrementAndGet() == 0) async?.finish()
        }

        /** 호출한 쪽의 몫 — 동기 작업이 끝났다. */
        fun release() = finish()
    }

    const val GAME_ENTER = "enter"
    const val GAME_QUIT = "quit"

    /** 이만큼 아무것도 안 누르면 게임을 접고 편지 화면으로 돌아간다. */
    private const val GAME_IDLE_MS = 60_000L

    /** 런처가 크기를 아직 안 알려 줬을 때 — 4×2 최소 폭. */
    private const val DEFAULT_WIDTH_DP = 250

    private const val REQUEST_TICK = 7201
    private const val REQUEST_TRANSIENT_END = 7202
}
