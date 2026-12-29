import Foundation

/// 대사용 날씨 — Open-Meteo(키 없음). 안드로이드 `WeatherSource.kt` 와 같은 규칙.
///
/// 위치 권한은 쓰지 않는다 — 스냅샷의 지점(기본 서울시청)으로만 묻고, 요청에 사용자에 관한 값은
/// 실리지 않는다. 한 시간에 한 번만 묻고, 세 시간이 지난 값은 버린다.
enum WeatherSource {
    static let refreshAfter: TimeInterval = 60 * 60
    static let trustFor: TimeInterval = 3 * 60 * 60

    static func usable(at date: Date) -> Weather? {
        guard let w = WidgetStore.weather else { return nil }
        let fetched = Date(timeIntervalSince1970: TimeInterval(w.fetchedAt) / 1000)
        return date.timeIntervalSince(fetched) < trustFor ? w : nil
    }

    static func isStale(at date: Date) -> Bool {
        guard let w = WidgetStore.weather else { return true }
        let fetched = Date(timeIntervalSince1970: TimeInterval(w.fetchedAt) / 1000)
        return date.timeIntervalSince(fetched) >= refreshAfter
    }

    /// 실패하면 이전 값을 그대로 둔다 — 날씨 대사만 빠진다.
    static func fetch(point: WeatherPoint) async {
        let raw = String(
            format: "https://api.open-meteo.com/v1/forecast?latitude=%.3f&longitude=%.3f&current=temperature_2m,weather_code&timezone=auto",
            locale: Locale(identifier: "en_US_POSIX"),
            point.lat,
            point.lon
        )
        guard let url = URL(string: raw) else { return }
        var request = URLRequest(url: url)
        request.timeoutInterval = 5
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let current = root["current"] as? [String: Any],
                  let code = (current["weather_code"] as? NSNumber)?.intValue,
                  let temp = (current["temperature_2m"] as? NSNumber)?.doubleValue
            else { return }
            WidgetStore.weather = Weather(
                kind: kind(of: code),
                tempC: Int(temp.rounded()),
                fetchedAt: Int64(Date().timeIntervalSince1970 * 1000)
            )
        } catch {
            // 망이 없거나 형식이 바뀌었다.
        }
    }

    /// WMO 날씨 코드 → 대사 조건 값.
    static func kind(of code: Int) -> String {
        switch code {
        case 0, 1: return "clear"
        case 2, 3: return "cloudy"
        case 45, 48: return "fog"
        case 51...67, 80...82: return "rain"
        case 71...77, 85, 86: return "snow"
        case 95...99: return "storm"
        default: return "cloudy"
        }
    }
}
