package com.binu.widget

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * 가장 최근 편지 하나. **본문은 담지 않는다** — 위젯 저장소는 SQLCipher 밖의 평문
 * SharedPreferences 이고, 홈 화면은 누구나 본다. 누가 · 언제 보냈는지만 둔다.
 *
 * @property key 이 편지가 속한 방을 가리키는 값. 앱이 알려 주면 conversationId, 앱이 꺼져 있어
 *   푸시로만 알았으면 보낸 사람 username(일반 1:1 은 둘이 같다). 앱이 "이 방은 다 읽었다" 를
 *   알려 줄 때 이 값으로 편지를 내린다.
 * @property openPath "열기" 가 여는 앱 경로(`/chat/…`). 모르면 null — 그때는 채팅 목록을 연다.
 */
internal data class Letter(
    val name: String?,
    val key: String?,
    val openPath: String?,
    val at: Long,
)

/**
 * 내 일정 하나 — 앱에서 대화 속 약속을 "Add to Schedule" 한 것. 사용자가 확인한 제목 · 시각 ·
 * 장소뿐이다(메시지 원문이 아니다). 위젯은 이걸로 시간에 맞춰 마스티콘 대사를 바꾼다.
 */
internal data class WidgetEvent(
    val id: String,
    val title: String,
    val startAt: Long,
    val endAt: Long,
    val place: String?,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("startAt", startAt)
        .put("endAt", endAt)
        .put("place", place ?: JSONObject.NULL)

    companion object {
        fun fromJson(o: JSONObject): WidgetEvent? {
            val id = o.optStringOrNull("id") ?: return null
            val title = o.optStringOrNull("title") ?: return null
            val startAt = o.optLong("startAt", 0L).takeIf { it > 0 } ?: return null
            return WidgetEvent(id, title, startAt, o.optLong("endAt", startAt), o.optStringOrNull("place"))
        }

        fun listFrom(arr: JSONArray?): List<WidgetEvent> =
            if (arr == null) emptyList() else (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::fromJson) }
    }
}

/**
 * 위젯이 그리는 데 필요한 전부. JSON 형식은 iOS 위젯과 같은 계약이다 (`README.md`).
 *
 * 쓰는 쪽은 둘이다 — 앱(JS, 정확한 값)과 [LetterPushReceiver](앱이 꺼져 있을 때 임시 값).
 * 앱이 다시 돌면 `sync` 가 숫자를 정확한 값으로 덮는다.
 */
internal data class WidgetSnapshot(
    val signedIn: Boolean = false,
    val letters: Int = 0,
    val latest: Letter? = null,
    val mutedKeys: Set<String> = emptySet(),
    val events: List<WidgetEvent> = emptyList(),
    val weatherLat: Double = SEOUL_LAT,
    val weatherLon: Double = SEOUL_LON,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("version", 1)
        put("signedIn", signedIn)
        put("letters", letters)
        put("latest", latest?.let {
            JSONObject().apply {
                put("name", it.name ?: JSONObject.NULL)
                put("key", it.key ?: JSONObject.NULL)
                put("openPath", it.openPath ?: JSONObject.NULL)
                put("at", it.at)
            }
        } ?: JSONObject.NULL)
        put("mutedKeys", JSONArray(mutedKeys.toList()))
        put("events", JSONArray(events.map { it.toJson() }))
        put("weather", JSONObject().apply {
            put("lat", weatherLat)
            put("lon", weatherLon)
        })
    }

    companion object {
        // 위치 권한 없이 쓰는 기본 날씨 지점 — 서울시청.
        const val SEOUL_LAT = 37.5665
        const val SEOUL_LON = 126.978

        fun fromJson(json: JSONObject): WidgetSnapshot {
            val latest = json.optJSONObject("latest")?.let {
                Letter(
                    name = it.optStringOrNull("name"),
                    key = it.optStringOrNull("key"),
                    openPath = it.optStringOrNull("openPath"),
                    at = it.optLong("at", 0L),
                )
            }
            val muted = json.optJSONArray("mutedKeys")
            val weather = json.optJSONObject("weather")
            return WidgetSnapshot(
                signedIn = json.optBoolean("signedIn", false),
                letters = json.optInt("letters", 0).coerceAtLeast(0),
                latest = latest,
                mutedKeys = buildSet {
                    if (muted != null) for (i in 0 until muted.length()) add(muted.optString(i))
                },
                events = WidgetEvent.listFrom(json.optJSONArray("events")),
                weatherLat = weather?.optDouble("lat", SEOUL_LAT) ?: SEOUL_LAT,
                weatherLon = weather?.optDouble("lon", SEOUL_LON) ?: SEOUL_LON,
            )
        }
    }
}

/** 지금 재생 중인 한 번짜리 모션 — 끝나면 평소 모션으로 돌아간다. */
internal object Transient {
    const val WAKE = "wake"
    const val SINK = "sink"
}

/** 마지막으로 받아 둔 날씨. [WeatherSource] 가 쓴다. */
internal data class Weather(val kind: String, val tempC: Int, val fetchedAt: Long)

/**
 * SharedPreferences "binu_widget". 위젯 · 푸시 receiver · 앱 모듈이 모두 같은 프로세스의
 * 메인 스레드에서 읽고 쓴다 — 동시성은 [Synchronized] 하나로 충분하다.
 */
internal class WidgetStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun snapshot(): WidgetSnapshot = try {
        prefs.getString(KEY_SNAPSHOT, null)?.let { WidgetSnapshot.fromJson(JSONObject(it)) }
            ?: WidgetSnapshot()
    } catch (_: Exception) {
        WidgetSnapshot()
    }

    @Synchronized
    fun update(change: (WidgetSnapshot) -> WidgetSnapshot): WidgetSnapshot {
        val next = change(snapshot())
        prefs.edit().putString(KEY_SNAPSHOT, next.toJson().toString()).apply()
        return next
    }

    var transientKind: String?
        get() = prefs.getString(KEY_TRANSIENT, null)
        set(value) = prefs.edit().putString(KEY_TRANSIENT, value).apply()

    var transientUntil: Long
        get() = prefs.getLong(KEY_TRANSIENT_UNTIL, 0L)
        set(value) = prefs.edit().putLong(KEY_TRANSIENT_UNTIL, value).apply()

    var lastScene: String?
        get() = prefs.getString(KEY_LAST_SCENE, null)
        set(value) = prefs.edit().putString(KEY_LAST_SCENE, value).apply()

    var weather: Weather?
        get() = try {
            prefs.getString(KEY_WEATHER, null)?.let {
                val o = JSONObject(it)
                Weather(o.getString("kind"), o.getInt("tempC"), o.getLong("fetchedAt"))
            }
        } catch (_: Exception) {
            null
        }
        set(value) {
            val raw = value?.let {
                JSONObject().put("kind", it.kind).put("tempC", it.tempC).put("fetchedAt", it.fetchedAt)
                    .toString()
            }
            prefs.edit().putString(KEY_WEATHER, raw).apply()
        }

    /** 미니게임 판 — 위젯을 다시 그려도 이어서 한다. 최고 점수도 여기 들어 있다. */
    var game: InvaderGame.State?
        get() = try {
            prefs.getString(KEY_GAME, null)?.let { InvaderGame.State.fromJson(JSONObject(it)) }
        } catch (_: Exception) {
            null
        }
        set(value) = prefs.edit().putString(KEY_GAME, value?.toJson()?.toString()).apply()

    /** 미니게임 화면을 보여 주는 중인지 · 마지막으로 누른 시각(오래 안 누르면 편지 화면으로 돌아간다). */
    var gameActive: Boolean
        get() = prefs.getBoolean(KEY_GAME_ACTIVE, false)
        set(value) = prefs.edit().putBoolean(KEY_GAME_ACTIVE, value).apply()

    /** 방금 턴에 명중한 높이(걸음 · 반 줄 단위, 없으면 -1) — 폭발을 그릴 자리 ([GameRenderer.build] 의 hitRow). */
    var gameHitRow: Int
        get() = prefs.getInt(KEY_GAME_HIT_ROW, -1)
        set(value) = prefs.edit().putInt(KEY_GAME_HIT_ROW, value).apply()

    var gameLastAt: Long
        get() = prefs.getLong(KEY_GAME_LAST_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_GAME_LAST_AT, value).apply()

    /** 로그아웃 · 계정 전환 — 이전 계정의 이름 · 숫자가 홈 화면에 남지 않게 전부 지운다. */
    @Synchronized
    fun clear() {
        prefs.edit().clear().apply()
    }

    private companion object {
        const val PREFS = "binu_widget"
        const val KEY_SNAPSHOT = "snapshot"
        const val KEY_TRANSIENT = "transient"
        const val KEY_TRANSIENT_UNTIL = "transientUntil"
        const val KEY_LAST_SCENE = "lastScene"
        const val KEY_WEATHER = "weather"
        const val KEY_GAME = "game"
        const val KEY_GAME_ACTIVE = "gameActive"
        const val KEY_GAME_LAST_AT = "gameLastAt"
        const val KEY_GAME_HIT_ROW = "gameHitRow"
    }
}

internal fun JSONObject.optStringOrNull(name: String): String? =
    if (isNull(name)) null else optString(name).takeIf { it.isNotEmpty() }
