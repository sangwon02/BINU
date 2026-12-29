package com.binu.widget

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

/**
 * 대사용 날씨 — Open-Meteo(키 없음 · 무료).
 *
 * 위치 권한은 쓰지 않는다. 스냅샷의 지점(기본 서울시청)으로만 묻는다 — 요청에 사용자에 관한
 * 값은 아무것도 실리지 않는다. 메시지 · 계정과 무관한 공개 정보라 위젯이 직접 가져온다.
 *
 * 한 시간에 한 번만 묻고, 세 시간이 지난 값은 버린다(오래된 "비 오네" 를 말하지 않게).
 */
internal object WeatherSource {
    private const val REFRESH_AFTER_MS = 60 * 60 * 1000L
    private const val TRUST_FOR_MS = 3 * 60 * 60 * 1000L
    private const val TIMEOUT_MS = 5_000

    fun usable(store: WidgetStore, now: Long): Weather? =
        store.weather?.takeIf { now - it.fetchedAt < TRUST_FOR_MS }

    fun isStale(store: WidgetStore, now: Long): Boolean {
        val w = store.weather ?: return true
        return now - w.fetchedAt >= REFRESH_AFTER_MS
    }

    /** 블로킹 — 메인 스레드에서 부르지 않는다. 실패하면 이전 값을 그대로 둔다. */
    fun fetch(store: WidgetStore, snapshot: WidgetSnapshot, now: Long) {
        try {
            val url = URL(
                String.format(
                    Locale.US,
                    "https://api.open-meteo.com/v1/forecast?latitude=%.3f&longitude=%.3f" +
                        "&current=temperature_2m,weather_code&timezone=auto",
                    snapshot.weatherLat,
                    snapshot.weatherLon,
                ),
            )
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
            }
            try {
                if (conn.responseCode != 200) return
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val current = JSONObject(body).getJSONObject("current")
                store.weather = Weather(
                    kind = kindOf(current.getInt("weather_code")),
                    tempC = Math.round(current.getDouble("temperature_2m")).toInt(),
                    fetchedAt = now,
                )
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            // 망이 없거나 형식이 바뀌었다 — 날씨 대사만 빠진다.
        }
    }

    /** WMO 날씨 코드 → 대사 조건 값. */
    fun kindOf(code: Int): String = when (code) {
        0, 1 -> "clear"
        2, 3 -> "cloudy"
        45, 48 -> "fog"
        in 51..67, in 80..82 -> "rain"
        in 71..77, 85, 86 -> "snow"
        in 95..99 -> "storm"
        else -> "cloudy"
    }
}
