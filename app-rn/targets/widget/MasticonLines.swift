import Foundation

/// 하루를 나눈 장면 — 05–11 아침 · 11–14 점심 · 14–18 오후 · 18–23 저녁 · 23–05 밤.
enum Scene: String {
    case morning, lunch, afternoon, evening, night

    static let boundaryHours = [5, 11, 14, 18, 23]

    static func of(hour: Int) -> Scene {
        switch hour {
        case 5..<11: return .morning
        case 11..<14: return .lunch
        case 14..<18: return .afternoon
        case 18..<23: return .evening
        default: return .night
        }
    }
}

struct Say: Equatable {
    var line1: String
    var line2: String
    /// 홈 위젯 캐릭터 자세 · 머리 위 표시 — 대사 줄의 `pose` · `cue`(2026-11-03 시안 "상황별 위젯").
    var pose: MascotPose = .stand
    var cue: MascotCue?
}

/// 대사를 고를 때 보는 "그 시각의" 상황. 안드로이드 `LineContext` 와 같은 규칙이다.
struct LineContext {
    /// 약속 시각부터 이만큼은 "지금 ○○ 시간이야" 로 본다.
    static let eventNowMinutes: Int64 = 30

    let now: Date
    let snapshot: WidgetSnapshot
    let weather: Weather?
    let calendar: Calendar

    let hour: Int
    let scene: Scene
    /// ISO 요일 — 1 = 월 … 7 = 일.
    let weekday: Int
    let letter: Letter?
    let waitedMinutes: Int64
    let event: WidgetEvent?
    /// 일정까지 남은 분 — 이미 시작했으면 음수.
    let eventInMinutes: Int64?
    let eventIsToday: Bool
    /// 앱에서 편지를 다 읽은 지 몇 분 — 스냅샷 `readAt` 이 없으면 nil.
    let readMinutes: Int64?

    init(now: Date, snapshot: WidgetSnapshot, weather: Weather?, calendar: Calendar = .current) {
        self.now = now
        self.snapshot = snapshot
        self.weather = weather
        self.calendar = calendar
        hour = calendar.component(.hour, from: now)
        scene = Scene.of(hour: hour)
        // Calendar.weekday: 1 = 일 … 7 = 토 → ISO
        let w = calendar.component(.weekday, from: now)
        weekday = (w + 5) % 7 + 1
        letter = snapshot.latest
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        waitedMinutes = letter.map { max(0, (nowMs - $0.at) / 60_000) } ?? 0
        let upcoming = snapshot.events.filter {
            nowMs < max($0.endAt, $0.startAt + LineContext.eventNowMinutes * 60_000)
        }
        event = upcoming.min(by: { $0.startAt < $1.startAt })
        eventInMinutes = event.map { floorDiv($0.startAt - nowMs, 60_000) }
        eventIsToday = event.map { calendar.isDate($0.start, inSameDayAs: now) } ?? false
        readMinutes = snapshot.readAt.flatMap { nowMs >= $0 ? (nowMs - $0) / 60_000 : nil }
    }
}

/// 마스티콘 대사 은행 — `Resources/masticon_lines.json` (원본: modules/binu-widget/shared/res/raw).
///
/// 1. `when` 을 **모두** 만족하는 줄만 후보(모르는 값 · 모르는 조건은 불만족).
/// 2. 후보 중 가장 높은 `priority` 만 남긴다.
/// 3. 씨앗 `"yyyyMMddHH|<latest.at 또는 0>"` 의 Java `String.hashCode()` 를 `floorMod` 해 고른다 —
///    안드로이드와 같은 시각에 같은 말을 한다.
final class MasticonLines {
    struct Line {
        let id: String
        let priority: Int
        let when: [String: Any]
        let say: [String]
        var pose: MascotPose = .stand
        var cue: MascotCue?
    }

    let lines: [Line]
    let nameMaxChars: Int

    init(lines: [Line], nameMaxChars: Int) {
        self.lines = lines
        self.nameMaxChars = nameMaxChars
    }

    static let shared: MasticonLines = {
        guard let url = Bundle.main.url(forResource: "masticon_lines", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let parsed = MasticonLines.parse(data)
        else { return MasticonLines(lines: [], nameMaxChars: 4) }
        return parsed
    }()

    static func parse(_ data: Data) -> MasticonLines? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = root["lines"] as? [[String: Any]]
        else { return nil }
        let lines: [Line] = arr.compactMap { o in
            guard let id = o["id"] as? String,
                  let priority = (o["priority"] as? NSNumber)?.intValue,
                  let say = o["say"] as? [String]
            else { return nil }
            return Line(
                id: id,
                priority: priority,
                when: o["when"] as? [String: Any] ?? [:],
                say: say,
                pose: (o["pose"] as? String).flatMap(MascotPose.init(rawValue:)) ?? .stand,
                cue: (o["cue"] as? String).flatMap(MascotCue.init(rawValue:))
            )
        }
        return MasticonLines(lines: lines, nameMaxChars: (root["nameMaxChars"] as? NSNumber)?.intValue ?? 5)
    }

    func pick(_ ctx: LineContext) -> Say {
        let matching = lines.filter { matches($0.when, ctx) }
        guard let top = matching.map(\.priority).max() else { return Say(line1: "", line2: "") }
        let tier = matching.filter { $0.priority == top }
        let seed = Self.format("yyyyMMddHH", ctx.now, locale: "en_US_POSIX", calendar: ctx.calendar) +
            "|" + String(ctx.letter?.at ?? 0)
        let chosen = tier[Int(floorMod(Int64(javaHashCode(seed)), Int64(tier.count)))]
        let first = chosen.say.count > 0 ? chosen.say[0] : ""
        let second = chosen.say.count > 1 ? chosen.say[1] : ""
        return Say(line1: fill(first, ctx), line2: fill(second, ctx), pose: chosen.pose, cue: chosen.cue)
    }

    private func matches(_ w: [String: Any], _ ctx: LineContext) -> Bool {
        for (key, value) in w {
            let ok: Bool
            switch key {
            case "signedIn": ok = bool(value) == ctx.snapshot.signedIn
            case "letter": ok = bool(value) == (ctx.letter != nil)
            case "scene": ok = strings(value).contains(ctx.scene.rawValue)
            case "hours":
                let h = ints(value)
                ok = h.count == 2 && ctx.hour >= h[0] && ctx.hour < h[1]
            case "weekday": ok = ints(value).contains(ctx.weekday)
            case "weekend": ok = bool(value) == (ctx.weekday >= 6)
            case "date":
                ok = strings(value).contains(Self.format("MM-dd", ctx.now, locale: "en_US_POSIX", calendar: ctx.calendar))
            case "days": ok = ints(value).contains(ctx.calendar.component(.day, from: ctx.now))
            case "months": ok = ints(value).contains(ctx.calendar.component(.month, from: ctx.now))
            case "weather": ok = ctx.weather.map { strings(value).contains($0.kind) } ?? false
            case "tempMin": ok = ctx.weather.map { $0.tempC >= int(value) } ?? false
            case "tempMax": ok = ctx.weather.map { $0.tempC <= int(value) } ?? false
            case "lettersMin": ok = ctx.snapshot.letters >= int(value)
            case "waitedMin": ok = ctx.letter != nil && ctx.waitedMinutes >= Int64(int(value))
            case "eventWithinMin":
                ok = ctx.eventInMinutes.map { $0 >= 0 && $0 <= Int64(int(value)) } ?? false
            case "eventNow": ok = bool(value) == ((ctx.eventInMinutes ?? 0) < 0)
            case "eventToday": ok = bool(value) == ctx.eventIsToday
            case "eventPlace":
                ok = bool(value) == !(ctx.event?.place ?? "").trimmingCharacters(in: .whitespaces).isEmpty
            case "readWithinMin": ok = ctx.readMinutes.map { $0 <= Int64(int(value)) } ?? false
            // 모르는 조건은 이 버전이 아직 못 알아듣는 것 — 그 줄은 쓰지 않는다.
            default: ok = false
            }
            if !ok { return false }
        }
        return true
    }

    private static let placeholder = try! NSRegularExpression(
        pattern: "\\{(name|count|arrived|waited|temp|weekday|event|eventIn|eventAt|eventPlace)(이/가|은/는|을/를|아/야|과/와)?\\}"
    )
    private static let eventMaxChars = 10
    private static let weekdayNames = ["월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일"]

    func fill(_ template: String, _ ctx: LineContext) -> String {
        let ns = template as NSString
        var out = ""
        var cursor = 0
        for m in Self.placeholder.matches(in: template, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))
            let token = ns.substring(with: m.range(at: 1))
            let josa = m.range(at: 2).location == NSNotFound ? "" : ns.substring(with: m.range(at: 2))
            out += value(token, josa: josa, ctx) ?? ns.substring(with: m.range)
            cursor = m.range.location + m.range.length
        }
        out += ns.substring(from: cursor)
        return out
    }

    private func value(_ token: String, josa: String, _ ctx: LineContext) -> String? {
        switch token {
        case "name":
            let trimmed = (ctx.letter?.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let full = trimmed.isEmpty ? "누군가" : trimmed
            let shown = full.count > nameMaxChars ? String(full.prefix(nameMaxChars)) + "…" : full
            return shown + Self.josa(for: full, pair: josa)
        case "count": return String(ctx.snapshot.letters)
        case "arrived":
            return ctx.letter.map { Self.format("a h:mm", $0.arrivedAt, locale: "ko_KR", calendar: ctx.calendar) } ?? ""
        case "waited": return Self.waitedLabel(ctx.waitedMinutes)
        case "temp": return ctx.weather.map { String($0.tempC) } ?? ""
        case "weekday": return Self.weekdayNames[ctx.weekday - 1]
        case "event":
            guard let title = ctx.event?.title else { return "" }
            let shown = title.count > Self.eventMaxChars ? String(title.prefix(Self.eventMaxChars)) + "…" : title
            // 안드로이드와 같게 — 일정 제목에는 조사를 붙이지 않는다.
            return shown
        case "eventIn": return ctx.eventInMinutes.map { Self.waitedLabel(max($0, 0)) } ?? ""
        case "eventAt":
            return ctx.event.map { Self.format("a h:mm", $0.start, locale: "ko_KR", calendar: ctx.calendar) } ?? ""
        case "eventPlace": return ctx.event?.place ?? ""
        default: return nil
        }
    }

    /// 받침에 맞는 조사. 한글이 아닌 글자로 끝나면 받침 없는 쪽.
    static func josa(for word: String, pair: String) -> String {
        guard !pair.isEmpty else { return "" }
        let parts = pair.split(separator: "/").map(String.init)
        guard parts.count == 2 else { return "" }
        guard let last = word.unicodeScalars.last, (0xAC00...0xD7A3).contains(last.value) else { return parts[1] }
        return (last.value - 0xAC00) % 28 != 0 ? parts[0] : parts[1]
    }

    static func waitedLabel(_ minutes: Int64) -> String {
        let h = minutes / 60
        let m = minutes % 60
        if h == 0 { return "\(m)분" }
        if m == 0 { return "\(h)시간" }
        return "\(h)시간 \(m)분"
    }

    static func format(_ pattern: String, _ date: Date, locale: String, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: locale)
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = calendar.timeZone
        f.dateFormat = pattern
        return f.string(from: date)
    }

    private func bool(_ v: Any) -> Bool { (v as? NSNumber)?.boolValue ?? false }
    private func int(_ v: Any) -> Int { (v as? NSNumber)?.intValue ?? 0 }
    private func ints(_ v: Any) -> [Int] { (v as? [Any])?.compactMap { ($0 as? NSNumber)?.intValue } ?? [] }
    private func strings(_ v: Any) -> [String] { (v as? [Any])?.compactMap { $0 as? String } ?? [] }
}

/// Java `String.hashCode()` — UTF-16 단위 · 32비트 오버플로.
func javaHashCode(_ s: String) -> Int32 {
    var h: Int32 = 0
    for unit in s.utf16 { h = h &* 31 &+ Int32(unit) }
    return h
}

func floorDiv(_ a: Int64, _ b: Int64) -> Int64 {
    let q = a / b
    return (a % b != 0 && (a < 0) != (b < 0)) ? q - 1 : q
}

func floorMod(_ a: Int64, _ b: Int64) -> Int64 {
    let r = a % b
    return r != 0 && (r < 0) != (b < 0) ? r + b : r
}
