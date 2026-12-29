package com.binu.widget

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/** 하루를 나눈 장면. 경계 시각은 [Scene.of] 에 있다. */
internal enum class Scene(val id: String) {
    MORNING("morning"),
    LUNCH("lunch"),
    AFTERNOON("afternoon"),
    EVENING("evening"),
    NIGHT("night");

    companion object {
        /** 05–11 아침 · 11–14 점심 · 14–18 오후 · 18–23 저녁 · 23–05 밤. */
        val BOUNDARY_HOURS = intArrayOf(5, 11, 14, 18, 23)

        fun of(hour: Int): Scene = when (hour) {
            in 5 until 11 -> MORNING
            in 11 until 14 -> LUNCH
            in 14 until 18 -> AFTERNOON
            in 18 until 23 -> EVENING
            else -> NIGHT
        }
    }
}

/** 대사를 고를 때 보는 지금 상황. */
internal data class LineContext(
    val now: Calendar,
    val snapshot: WidgetSnapshot,
    val weather: Weather?,
) {
    val hour: Int = now.get(Calendar.HOUR_OF_DAY)
    val scene: Scene = Scene.of(hour)

    /** ISO 요일 — 1 = 월 … 7 = 일. */
    val weekday: Int = (now.get(Calendar.DAY_OF_WEEK) + 5) % 7 + 1
    val letter: Letter? = snapshot.latest
    val waitedMinutes: Long =
        letter?.let { ((now.timeInMillis - it.at) / 60_000L).coerceAtLeast(0L) } ?: 0L

    /** 가장 가까운, 아직 끝나지 않은 일정(시작 뒤 [EVENT_NOW_MINUTES] 까지는 "지금"). */
    val event: WidgetEvent? = snapshot.events
        .filter { now.timeInMillis < maxOf(it.endAt, it.startAt + EVENT_NOW_MINUTES * 60_000L) }
        .minByOrNull { it.startAt }

    /** 일정까지 남은 분 — 이미 시작했으면 음수. */
    val eventInMinutes: Long? = event?.let { Math.floorDiv(it.startAt - now.timeInMillis, 60_000L) }

    val eventIsToday: Boolean = event?.let {
        val c = Calendar.getInstance().apply { timeInMillis = it.startAt }
        c.get(Calendar.YEAR) == now.get(Calendar.YEAR) && c.get(Calendar.DAY_OF_YEAR) == now.get(Calendar.DAY_OF_YEAR)
    } ?: false

    companion object {
        /** 약속 시각부터 이만큼은 "지금 ○○ 시간이야" 로 본다. */
        const val EVENT_NOW_MINUTES = 30L
    }
}

internal data class Say(val line1: String, val line2: String)

/**
 * 마스티콘 대사 은행 — `shared/res/raw/masticon_lines.json`.
 *
 * 규칙(iOS 위젯도 같다 · README):
 *  1. `when` 의 조건을 **모두** 만족하는 줄만 후보다. 모르는 값(날씨를 아직 못 받음)이 필요한
 *     조건은 만족하지 않은 것으로 본다.
 *  2. 후보 중 `priority` 가 가장 높은 줄들만 남긴다.
 *  3. 그중 하나를 "시각(시 단위) + 편지 도착 시각" 으로 만든 씨앗으로 고른다 — 같은 시간대에
 *     다시 그려도 대사가 바뀌지 않아 깜빡이지 않고, 시간이 지나거나 새 편지가 오면 바뀐다.
 */
internal class MasticonLines(private val lines: List<Line>, private val nameMaxChars: Int) {

    internal data class Line(val id: String, val priority: Int, val whenJson: JSONObject, val say: List<String>)

    fun pick(ctx: LineContext): Say {
        val matching = lines.filter { matches(it.whenJson, ctx) }
        if (matching.isEmpty()) return Say("", "")
        val top = matching.maxOf { it.priority }
        val tier = matching.filter { it.priority == top }
        val seed = SimpleDateFormat("yyyyMMddHH", Locale.US).format(ctx.now.time) +
            "|" + (ctx.letter?.at ?: 0L)
        val chosen = tier[Math.floorMod(seed.hashCode(), tier.size)]
        return Say(fill(chosen.say.getOrElse(0) { "" }, ctx), fill(chosen.say.getOrElse(1) { "" }, ctx))
    }

    private fun matches(w: JSONObject, ctx: LineContext): Boolean {
        val keys = w.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val ok = when (key) {
                "signedIn" -> w.getBoolean(key) == ctx.snapshot.signedIn
                "letter" -> w.getBoolean(key) == (ctx.letter != null)
                "scene" -> w.getJSONArray(key).containsString(ctx.scene.id)
                "hours" -> w.getJSONArray(key).let { ctx.hour >= it.getInt(0) && ctx.hour < it.getInt(1) }
                "weekday" -> w.getJSONArray(key).containsInt(ctx.weekday)
                "weekend" -> w.getBoolean(key) == (ctx.weekday >= 6)
                "date" -> w.getJSONArray(key).containsString(
                    SimpleDateFormat("MM-dd", Locale.US).format(ctx.now.time),
                )
                "days" -> w.getJSONArray(key).containsInt(ctx.now.get(Calendar.DAY_OF_MONTH))
                "months" -> w.getJSONArray(key).containsInt(ctx.now.get(Calendar.MONTH) + 1)
                "weather" -> ctx.weather != null && w.getJSONArray(key).containsString(ctx.weather.kind)
                "tempMin" -> ctx.weather != null && ctx.weather.tempC >= w.getInt(key)
                "tempMax" -> ctx.weather != null && ctx.weather.tempC <= w.getInt(key)
                "lettersMin" -> ctx.snapshot.letters >= w.getInt(key)
                "waitedMin" -> ctx.letter != null && ctx.waitedMinutes >= w.getLong(key)
                // 일정: 곧 시작(0 ≤ 남은 분 ≤ N) · 지금(시작 ~ 30분 뒤) · 오늘 안.
                "eventWithinMin" -> ctx.eventInMinutes?.let { it in 0..w.getLong(key) } ?: false
                "eventNow" -> w.getBoolean(key) == (ctx.eventInMinutes?.let { it < 0 } ?: false)
                "eventToday" -> w.getBoolean(key) == ctx.eventIsToday
                "eventPlace" -> w.getBoolean(key) == !ctx.event?.place.isNullOrBlank()
                // 앱에서 편지를 다 읽은 지 N분 — iOS sync 만 `readAt` 을 적는다. 안드로이드는 아직 몰라 불만족.
                "readWithinMin" -> false
                // 모르는 조건은 이 앱 버전이 아직 못 알아듣는 것 — 그 줄은 쓰지 않는다.
                else -> false
            }
            if (!ok) return false
        }
        return true
    }

    private fun fill(template: String, ctx: LineContext): String =
        PLACEHOLDER.replace(template) { m ->
            val token = m.groupValues[1]
            val josa = m.groupValues[2]
            when (token) {
                "name" -> {
                    val full = ctx.letter?.name?.trim().orEmpty().ifEmpty { "누군가" }
                    val shown = if (full.length > nameMaxChars) full.take(nameMaxChars) + "…" else full
                    shown + josaFor(full, josa)
                }
                "count" -> ctx.snapshot.letters.toString()
                "arrived" -> ctx.letter?.let {
                    SimpleDateFormat("a h:mm", Locale.KOREAN).format(Date(it.at))
                }.orEmpty()
                "waited" -> waitedLabel(ctx.waitedMinutes)
                "temp" -> ctx.weather?.tempC?.toString().orEmpty()
                "weekday" -> WEEKDAY_NAMES[ctx.weekday - 1]
                "event" -> ctx.event?.title?.let { if (it.length > EVENT_MAX_CHARS) it.take(EVENT_MAX_CHARS) + "…" else it }.orEmpty()
                "eventIn" -> ctx.eventInMinutes?.let { waitedLabel(maxOf(it, 0L)) }.orEmpty()
                "eventAt" -> ctx.event?.let { SimpleDateFormat("a h:mm", Locale.KOREAN).format(Date(it.startAt)) }.orEmpty()
                "eventPlace" -> ctx.event?.place.orEmpty()
                else -> m.value
            }
        }

    companion object {
        private val PLACEHOLDER =
            Regex("""\{(name|count|arrived|waited|temp|weekday|event|eventIn|eventAt|eventPlace)(이/가|은/는|을/를|아/야|과/와)?\}""")
        private const val EVENT_MAX_CHARS = 10
        private val WEEKDAY_NAMES = listOf("월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일")

        @Volatile
        private var cached: MasticonLines? = null

        fun load(context: Context): MasticonLines = cached ?: synchronized(this) {
            cached ?: parse(
                context.resources.openRawResource(R.raw.masticon_lines).bufferedReader(Charsets.UTF_8)
                    .use { it.readText() },
            ).also { cached = it }
        }

        fun parse(raw: String): MasticonLines {
            val root = JSONObject(raw)
            val arr = root.getJSONArray("lines")
            val lines = (0 until arr.length()).map { i ->
                val o = arr.getJSONObject(i)
                val say = o.getJSONArray("say")
                Line(
                    id = o.getString("id"),
                    priority = o.getInt("priority"),
                    whenJson = o.optJSONObject("when") ?: JSONObject(),
                    say = (0 until say.length()).map { say.getString(it) },
                )
            }
            return MasticonLines(lines, root.optInt("nameMaxChars", 5))
        }

        /**
         * 받침에 맞는 조사. `이/가` 처럼 앞이 받침 있을 때 · 뒤가 없을 때다. 한글이 아닌 글자로
         * 끝나면(영문 이름 등) 받침 없는 쪽을 쓴다.
         */
        fun josaFor(word: String, pair: String): String {
            if (pair.isEmpty()) return ""
            val (withBatchim, withoutBatchim) = pair.split("/").let { it[0] to it[1] }
            val last = word.lastOrNull() ?: return withoutBatchim
            if (last !in '가'..'힣') return withoutBatchim
            return if ((last - '가') % 28 != 0) withBatchim else withoutBatchim
        }

        fun waitedLabel(minutes: Long): String {
            val h = minutes / 60
            val m = minutes % 60
            return when {
                h == 0L -> "${m}분"
                m == 0L -> "${h}시간"
                else -> "${h}시간 ${m}분"
            }
        }
    }
}

private fun JSONArray.containsString(value: String): Boolean =
    (0 until length()).any { optString(it) == value }

private fun JSONArray.containsInt(value: Int): Boolean =
    (0 until length()).any { optInt(it, Int.MIN_VALUE) == value }
