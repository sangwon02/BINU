# binu-widget — 마스티콘 홈 화면 위젯

홈 화면에서 마스티콘(라임색 픽셀 캐릭터)이 **누구한테 편지(새 메시지)가 왔는지** 말풍선으로
알려 주는 위젯이다. 내용은 위젯에 나오지 않는다 — 보려면 앱에 들어간다.

- 안드로이드: 이 모듈 (`android/`, Kotlin · RemoteViews).
- iOS: 이 모듈의 `ios/`(앱 쪽 브리지) + 위젯 extension `app-rn/targets/widget/`(SwiftUI · WidgetKit ·
  ActivityKit) + 알림 서비스 extension `app-rn/targets/notification-service/`(앱이 꺼져 있을 때 편지 +1).
  아래 **계약**과 **대사 은행**을 그대로 써서 두 플랫폼이 같은 말을 한다. → **iOS** 절.

## 지키는 것 (두 플랫폼 공통)

1. **본문은 절대 위젯에 넣지 않는다.** 위젯 저장소(Android SharedPreferences · iOS App Group
   UserDefaults)는 SQLCipher 밖의 평문이고, 홈 화면은 잠금을 푼 누구나 본다. 이름 · 시각 · 개수만.
2. **비밀채팅(1:1 `sd_` · 단톡 `sg_`)은 위젯에 나오지 않는다.** 앱 아이콘 숫자와 같은 규칙.
   JS(`homeWidgetLetter`)와 푸시 receiver 양쪽에서 방 id 접두로 막는다.
3. **로그아웃 · 계정 전환 때 지운다** (`sign-out-cleanup.ts` → `clearHomeWidget`).
4. 알림을 끈 방의 편지는 말풍선에 올리지 않는다.

## 구조

```
앱(JS) ──sync / noteLetter / clear──▶ 위젯 저장소 ──▶ 위젯 렌더러 (장면 · 모션 · 대사)
                                          ▲
FCM(content-free: 제목=닉네임, data={sender}) ──▶ LetterPushReceiver  (앱이 꺼져 있을 때 +1)
                                              └▶ iOS 알림 서비스 extension (같은 규칙 · iOS 절)
APNs 편지 Live Activity (iOS 17.2+) ──▶ 위젯 extension 이 그릴 때 · 앱이 깨어날 때 (LetterActivityLetters)
시간 경계 알람 · 30분 주기 · 재부팅 ─────────────▶ MasticonWidgetProvider
```

| 파일 | 역할 |
|---|---|
| `src/features/widget/home-widget.ts` | JS 브리지 · `sync` / `noteLetter` 인자 만들기 |
| `src/features/widget/use-home-widget-sync.ts` | `(app)/_layout.tsx` 에 마운트 · 안읽음 수가 바뀔 때마다 `sync` |
| `chat-notifications.ts` (일반채팅 수신 경로) | 새 일반 메시지 → `noteLetter` |
| `android/…/WidgetStore.kt` | 스냅샷 저장(JSON) |
| `android/…/MasticonLines.kt` | 대사 은행 해석 · 조건 매칭 · 조사 처리 |
| `android/…/WidgetRenderer.kt` · `WidgetUpdater.kt` | 그리기 · 한 번짜리 모션 · 다음 갱신 예약 |
| `android/…/LetterPushReceiver.kt` | 앱이 꺼져 있을 때 FCM 으로 편지 +1 |
| `android/…/WeatherSource.kt` | Open-Meteo 날씨(위치 권한 없음 · 서울 고정) |
| `android/…/PixelText.kt` | Galmuri 글자를 비트맵으로 그린다(런처가 커스텀 폰트를 무시해서) |
| `android/…/InvaderGame.kt` · `GameBoard.kt` · `GameRenderer.kt` | 미니게임 규칙(기준 구현을 옮긴 것) · 칸마다 그릴 것 · 게임 화면 |
| `android/src/debug/…/DebugWidgetReceiver.kt` | **디버그 빌드 전용** — adb 로 장면 만들기 |
| `shared/res/raw/masticon_lines.json` | **대사 은행** — 두 플랫폼 공통 |
| `shared/game/invader-game.ts` · `invader_vectors.json` | **미니게임 규칙 기준 구현 · 골든 벡터** — 세 플랫폼 공통 |
| `tools/masticon_to_vector.py` | 마스티콘 GIF → 벡터 프레임 변환기 |
| `tools/gen_widget_layout.py` · `widget_masticon.template.xml` | 편지 화면 레이아웃 생성기 · 템플릿 (모션 프레임을 끼워 넣는다) |
| `tools/gen_game_layout.py` · `gen-invader-vectors.mjs` | 게임 화면 레이아웃 · 골든 벡터 생성기 |
| `tools/gen_ios_masticon_frames.py` | iOS 위젯용 마스티콘 프레임(Swift) 생성기 |

## 계약 1 · 브리지 (JS → 네이티브)

인자는 JSON 문자열 하나다. iOS 브리지도 같은 이름 · 같은 형식으로 받는다.

```ts
sync(json)        // { signedIn: boolean, letters: number, unreadKeys: string[], mutedKeys: string[], events, masticon? }
noteLetter(json)  // { name: string, key: string, openPath: string, at: number }
clear()
requestPin(): boolean   // 안드로이드만 — 런처에 "홈 화면에 추가" 요청
syncLiveActivity(json)  // iOS 만 — { event: { id, title, startAt, endAt, place? } | null } · Live Activity 카운트다운
```

- `letters`: 일반채팅 안읽음 합. 채팅 목록 General 탭 · 아이폰 아이콘 숫자와 같은 값.
- `unreadKeys`: 안읽음이 남은 일반 방 id. 말풍선의 편지가 이 목록에 없는 방 것이면 내린다
  (그 방을 읽었다는 뜻). `letters` 가 0 이면 무조건 내린다.
- `noteLetter.key`: 방 id(일반 1:1 = 상대 username, 단톡 = `g_…`). `openPath`: `/chat/<id>`.
- 더 오래된 `at` 의 `noteLetter` 는 무시한다.
- `masticon`(iOS 만 읽는다 · 2026-10-31): 설정에서 고른 마스티콘 id(가림 무늬 9종). iOS 위젯 · 다이내믹
  아일랜드가 이 캐릭터를 그 색으로 그린다(`targets/widget/MasticonCharacters.swift` — 앱 그림에서
  `tools/gen_ios_masticon_characters.py` 로 뽑는다). 없으면 라임.
- `events[].with`: 일정을 등록한 대화의 이름(1:1 상대 · 단톡 이름) — iOS 일정 위젯의 "함께하는 사람".

## 계약 2 · 저장 스냅샷

```json
{
  "version": 1,
  "signedIn": true,
  "letters": 3,
  "latest": { "name": "민지", "key": "u_abc", "openPath": "/chat/u_abc", "at": 1792560000000 },
  "mutedKeys": ["u_xyz"],
  "weather": { "lat": 37.5665, "lon": 126.978 }
}
```

`latest` 가 null 이면 편지가 없는 평소 장면이다. "열기" 는 `binu://<openPath>` 딥링크를 우리 앱으로만
연다. `openPath` 가 null 이면(푸시만으로 알아서 1:1 인지 단톡인지 모를 때) `binu://chats`.

iOS 는 여기에 `letterActivities`(`{ <Live Activity id>: { count, at } }` — 편지 Live Activity 를 이미 센 숫자)를 더 둔다
(iOS **앱이 꺼져 있을 때** 절). 스냅샷을 고쳐 쓰는 쪽은 모두 모르는 키를 지우지 않는다 — 앱 `sync` · 알림 서비스
extension · 위젯 `WidgetStore.save`. 안드로이드 · JS 는 이 키를 모른다.

## 계약 3 · 장면 · 모션

| 시각 | 장면 | 편지 없을 때 모션 |
|---|---|---|
| 05–11 | morning | 둠칫 (눈 왼쪽 · 오른쪽 번갈아) |
| 11–14 | lunch | 둠칫 |
| 14–18 | afternoon | 둠칫 |
| 18–23 | evening | 둠칫 |
| 23–05 | night | 쿨쿨 (Zzz) · 밤에 들어설 때 한 번 주저앉기 |

- 편지가 오면 "!" 하고 깨어나는 4프레임을 **한 번** 재생한 뒤 둠칫 + 말풍선. 밤이어도 깨어 있다.
- 시스템 "애니메이션 끄기" 면 멈춘 한 장.
- 프레임: `android/src/main/res/drawable/masticon_{idle_l,idle_r,sleep,wake,sink}_N.xml`
  (뷰포트 68×72 공통 — 모션을 바꿔 끼워도 캐릭터가 튀지 않는다). 프레임 간격: idle 850ms ·
  sleep 1100ms · wake 1100ms · sink 550ms. iOS 는 위젯 애니메이션이 제한되므로 정지 프레임
  (`idle_r_0` · `sleep_0`)으로 시작하면 된다.

## 계약 4 · 대사 은행 (`shared/res/raw/masticon_lines.json`)

```json
{ "id": "letter.unread", "priority": 61,
  "when": { "letter": true, "waitedMin": 30 },
  "say": ["안 읽은 편지 {count}통", "천천히 봐도 돼"],
  "pose": "sleep", "cue": "zz" }
```

고르는 규칙:
1. `when` 의 조건을 **모두** 만족하는 줄만 후보. 모르는 값이 필요한 조건(날씨를 아직 못 받음)과
   모르는 조건 이름은 만족하지 않은 것으로 본다.
2. 후보 중 `priority` 가 가장 높은 줄들만 남긴다.
3. 씨앗 `"yyyyMMddHH|<latest.at 또는 0>"` 의 Java `String.hashCode()` 를 줄 수로 나눈 나머지
   (`floorMod`)로 하나를 고른다 — 같은 시간 안에는 다시 그려도 같은 말을 한다.

조건: `signedIn` · `letter`(bool) · `scene`[] · `hours`[from, to) · `weekday`[] (1=월…7=일) ·
`weekend` · `date`["MM-dd"] · `days`[] · `months`[] · `weather`[clear|cloudy|rain|snow|storm|fog] ·
`tempMin` · `tempMax` · `lettersMin` · `waitedMin`(분) · `eventWithinMin`(분) · `eventNow` · `eventToday` ·
`eventPlace`(가까운 일정에 장소가 있나) · `readWithinMin`(분 — 앱에서 편지를 다 읽은 지. iOS sync 가 안읽음이
0 이 되는 순간을 스냅샷 `readAt` 에 적는다. 안드로이드는 아직 적지 않아 늘 불만족).

`pose`(stand|peek|sleep|hop) · `cue`(excl|zz|clock|spark)는 iOS 홈 위젯이 캐릭터 자세와 머리 위 픽셀
표시를 고르는 데 쓴다(2026-11-03 시안 "상황별 위젯"). 없으면 stand · 표시 없음. 안드로이드는 읽지 않는다.

자리표시: `{name}`(최대 `nameMaxChars` 자 + "…") · `{count}` · `{arrived}`("오후 3:21") ·
`{waited}`("1시간 20분") · `{temp}` · `{weekday}`("수요일") · `{event}`(10자 + "…") · `{eventIn}` ·
`{eventAt}` · `{eventPlace}`. 조사는 `{name이/가}` 처럼 붙이면
원래 이름의 받침으로 고른다(`은/는` · `을/를` · `아/야` · `과/와` 도 같다).

문구를 고치면 `npx jest __tests__/features/widget` 이 형식 · 말풍선 길이 · 요일마다 기본 대사가
있는지를 검사한다.

## 계약 5 · 미니게임 "버그 막기"

마스티콘을 누르면 들어간다. 탭 한 번 = 한 턴(◀ · ▶ · 발사)이라 실시간 애니메이션이 필요 없다 —
iOS 17 인터랙티브 위젯(`Button(intent:)`)으로도 똑같이 만들 수 있다.

- 규칙의 정본은 `shared/game/invader-game.ts` 의 주석과 코드다. 5열 × 4줄, 버그는 **반 줄**(한 걸음,
  `STEPS_PER_ROW` = 2) 단위로 내려오고, 같은 열에서 쏘면 높이와 상관없이 명중(그 턴엔 안 내려온다).
  새 버그의 열은 xorshift32. **단계가 오를수록 빨라진다** — 단계 = floor(점수 / `STAGE_POINTS`(5)), 빠르기
  n = min(`BASE_N`(3) + 단계, `MAX_N`(8)) 은 "`RATE_TURNS`(4)턴에 n 걸음". 턴마다는
  `halfStepsThisTurn(turn, score)` = floor(turn·n/4) − floor((turn−1)·n/4) — n/4 의 내림 · 올림이라 고르게
  나뉘고 단계가 바뀌어도 튀지 않는다. 저장하는 것 없이 턴 번호(이번 턴까지 센 값)만으로 정한다:

  | 단계 | 점수 | n | 턴 1 · 2 · 3 · 4 | 걸음/턴 | 맨 위 → 바닥(안드로이드) | iOS 간격 | iOS 맨 위 → 바닥 |
  |---|---|---|---|---|---|---|---|
  | 0 | 0–4 | 3 | 0 · 1 · 1 · 1 | 0.75 | 10–11턴 | 1초 | 8초 |
  | 1 | 5–9 | 4 | 1 · 1 · 1 · 1 | 1 | 8턴 | 0.75초 | 6초 |
  | 2 | 10–14 | 5 | 1 · 1 · 1 · 2 | 1.25 | 6–7턴 | 0.6초 | 4.8초 |
  | 3 | 15–19 | 6 | 1 · 2 · 1 · 2 | 1.5 | 5–6턴 | 0.5초 | 4초 |
  | 4 | 20–24 | 7 | 1 · 2 · 2 · 2 | 1.75 | 5턴 | 0.5초 | 4초 |
  | 5~ | 25~ | 8 | 2 · 2 · 2 · 2 | 2 | 4턴 | 0.5초 | 4초 |

  한 턴에 많아야 두 걸음(한 줄). iOS 간격은 `max(0.5, 1 × 3 / n)` 초(`InvaderGame.fallInterval`). "빨라진다!" 는
  단계가 올라 그 플랫폼에서 실제로 빨라지는 명중에만 나온다 — 안드로이드 5 · 10 · 15 · 20 · 25점, iOS 5 · 10 ·
  15점(그 뒤로는 간격이 0.5초에 머문다).
- 저장된 판의 `enemyRow` · `gameHitRow` 는 키 이름은 그대로고 값이 **걸음(반 줄) 단위**다(0 … 8, 8 =
  마스티콘 줄). 반 줄 규칙 전에 저장된 판은 줄 값을 걸음으로 읽어 버그가 조금 위로 올라간 채 이어진다.
- 두 줄 사이(홀수 높이) 그리기 — 안드로이드는 위 칸 아래쪽에 윗반쪽 · 아래 칸 위쪽에 아랫반쪽을 맞붙인다
  (`game_bug_upper` · `_lower`, 레이아웃의 `_upper` · `_lower` 칸). iOS 는 높이만큼 띄워(offset) 그리고
  화면이 바뀔 때 미끄러지듯 움직인다. 마스티콘 열에서 아랫반쪽이 마스티콘 줄로 내려오면 마스티콘이 이긴다.
  폭발은 버그가 맞은 자리에 그리되, 마스티콘 줄에 걸치면 마지막 버그 줄에 온전히 그린다.
- 구현이 같은지는 `invader_vectors.json`(10판 · 363턴 — 가장 빠른 5단계까지 가는 판 포함)으로 확인한다:
  JS `npx jest __tests__/features/widget/invader-game.test.ts` ·
  Android `cd app-rn/android && ./gradlew :binu-widget:testDebugUnitTest` ·
  iOS(맥) `cd app-rn && swiftc -o /tmp/binu-invader targets/widget/InvaderGame.swift modules/binu-widget/tools/check_ios_invader_vectors.swift && /tmp/binu-invader`.
  안드로이드 칸 그림은 `GameBoardTest`(같은 Gradle 명령)가 본다.
- 벡터가 깨지면 다시 만들어 덮지 않는다 — 규칙을 일부러 바꾼 PR 에서만 `gen-invader-vectors.mjs` 로
  다시 만들고 세 구현을 함께 고친다.
- 화면 규칙(플랫폼 몫): 편지가 오면 게임을 접고 편지를 먼저 보여 준다 · 1분 동안 안 누르면 편지
  화면으로 돌아간다 · 판은 저장해 두고 다시 들어오면 이어서 한다 · **죽은 판은 잇지 않는다 — 다음 판은
  언제나 0점 · 0턴 · 맨 위에서**(최고 점수만 남는다) · 로그아웃하면 점수도 지운다.
- 끝난 판에 다시 들어오면(마스티콘 탭 · `enter`) **두 플랫폼 모두** 끝난 화면("뚫렸어…")을 다시 보여 주지
  않고 곧바로 새 판이다 — 0점 · 0턴 · 버그 맨 위 · 최고 점수 유지 · 시작 문구("버그를 막아!"). "다시" 를 누른
  것과 같은 판이다(`newGame(rng, best)`). 살아 있는 판은 그 자리에서 잇고 지난 턴의 총알 · 폭발만 지운다.
  둘 다 `InvaderGame.resumed` 한 함수로 정한다: 안드로이드 `WidgetUpdater.gameAction` · iOS `GameStore.apply`
  (iOS 는 그 전에 화면에서 보였던 만큼 시간 낙하를 먼저 친다 — iOS 절). 하는 도중에 끝나면 그 자리에서 끝난
  화면을 보여 주고 "다시"(fire)가 새 판이다(규칙 `step` 그대로). 저장 키는 그대로다.
  안드로이드 `InvaderGameTest` · iOS 위 맥 명령이 이 경우를 본다.

## 디버그로 장면 보기 (디버그 빌드만)

```
adb shell am broadcast -a com.binu.widget.debug.LETTER -p com.klstudio.binu --es name 민지 --ei letters 3
adb shell am broadcast -a com.binu.widget.debug.STATE  -p com.klstudio.binu --ez clearLetter true --es weather rain
adb shell am broadcast -a com.binu.widget.debug.STATE  -p com.klstudio.binu --es transient wake --ei transientMs 30000
```

`am broadcast` 는 receiver 가 끝날 때까지 기다린다 — "!" 하고 깨는 4.4초짜리 모션은 그동안 재생되므로,
화면을 보려면 명령을 백그라운드로 돌린다. 날짜 · 시간대 대사는 에뮬레이터 시간대를 바꿔 본다
(`adb shell service call alarm 3 s16 Asia/Seoul`).

## 날씨

Open-Meteo(키 없음)에서 한 시간에 한 번, 스냅샷의 지점(기본 서울시청)으로 묻는다. 위치 권한은
쓰지 않고 요청에 사용자 정보는 실리지 않는다. 세 시간이 지난 값은 쓰지 않는다. 내 위치 날씨로
바꾸려면 위치 권한 · 외부 전송 정책을 먼저 정해야 한다(사람이 결정할 일).

## iOS

### 구성

| 파일 | 역할 |
|---|---|
| `ios/BinuWidgetModule.swift` | JS 브리지 — `sync` · `noteLetter` · `clear` · `syncLiveActivity`. App Group 에 스냅샷을 쓰고 `WidgetCenter.reloadAllTimelines()` |
| `ios/BinuActivityAttributes.swift` | Live Activity 모양 — **`targets/widget/_shared/` 의 같은 파일과 글자까지 같아야 한다**(jest 가 검사) |
| `targets/widget/expo-target.config.js` | `@bacons/apple-targets` 가 prebuild 때 위젯 타깃을 만든다(번들 `<앱>.widget` · iOS 17) |
| `targets/widget/WidgetStore.swift` | App Group 저장소 읽기(계약 2) · 딥링크 스킴 |
| `targets/widget/MasticonLines.swift` | 대사 은행 해석(계약 4) — 안드로이드 `MasticonLines.kt` 를 옮긴 것. 씨앗 · 조사 규칙까지 같다 |
| `targets/widget/MasticonProvider.swift` | 타임라인 — 다음 12시간의 경계 시각(매 정각 · 편지 30/60분 · 일정 −180/−60/−10/0/+30분)마다 entry |
| `targets/widget/MasticonWidgets.swift` | 홈 "BINU 편지"(중간) · 잠금화면 편지(사각) · 편지 수(원) · 다음 일정(원) |
| `targets/widget/BinuLiveActivity.swift` | Live Activity — 잠금화면 카드 · 다이내믹 아일랜드 |
| `targets/widget/LaterIntent.swift` | 홈 위젯 "나중에"(앱을 열지 않고 말풍선을 내린다 · iOS 17) |
| `targets/widget/MasticonFrames.swift` · `GameSprites.swift` | 마스티콘 정지 프레임 · 게임 그림 — `tools/gen_ios_masticon_frames.py` 가 drawable 에서 만든다 |
| `targets/widget/InvaderGame.swift` | 미니게임 규칙(계약 5) — 기준 구현을 옮긴 것. Foundation 만 써서 맥에서 골든 벡터를 바로 돌린다 |
| `targets/widget/GameStore.swift` | 판 저장(`game` · `gameActive` · `gameLastAt` · `gameHitRow`) · 한 턴(`GameIntent`) |
| `targets/widget/GameViews.swift` | 게임 화면 — 5×5 칸 · 점수 · 문구 · ◀ ▶ 발사 · 그만. 버그 · 폭발은 높이만큼 띄워 그린다 |
| `targets/widget/Resources/` | `masticon_lines.json` · Galmuri 글꼴 — 원본의 **복사본**(jest 가 같은지 검사) |
| `targets/notification-service/expo-target.config.js` | 알림 서비스 extension 타깃(번들 `<앱>.notification-service` · iOS 16.4 · 위젯과 같은 App Group) |
| `targets/notification-service/NotificationService.swift` | 알림을 받은 그대로 돌려주고, 일반채팅이면 위젯 편지 +1 → `WidgetCenter.reloadAllTimelines()` |
| `targets/notification-service/LetterPush.swift` | 어떤 푸시가 편지인가 · 스냅샷 고쳐 쓰기(아래 **앱이 꺼져 있을 때**). Foundation 만 쓴다 |
| `targets/widget/LetterActivityLetters.swift` · `ios/LetterActivityLetters.swift` | 편지 Live Activity(iOS 17.2+) → 위젯 편지 수. **두 파일이 글자까지 같아야 한다**(jest 가 검사). Foundation 만 쓴다 |
| `tools/check_ios_letter_push.swift` | 위 두 규칙을 맥에서 돌려 보고, 쓴 스냅샷을 위젯 `WidgetStore.swift` 로 다시 읽어 본다 |

App Group 은 `group.<앱 번들 ID>`(운영 `group.com.klstudio.binu` · dev `group.com.klstudio.binu.dev`) —
`app.config.ts` 와 두 `expo-target.config.js`(위젯 · 알림 서비스)가 같은 규칙으로 만든다. **Apple Developer 에 두 그룹과
위젯 번들 ID(`…binu.widget` · `…binu.dev.widget`) · 알림 서비스 번들 ID(`…binu.notification-service` ·
`…binu.dev.notification-service`, 둘 다 App Groups 켜고 같은 그룹)를 등록해야 서명된다.** EAS 는 prebuild 설정의
`appExtensions` 로 두 extension 을 알고 있다 — 새 번들 ID 는 처음 한 번 대화형 `eas build`(또는 `eas credentials`)로
프로비저닝을 만든다.

### 안드로이드와 다른 점

- **모션이 없다.** WidgetKit 은 프레임 애니메이션을 못 한다 — 상황마다 정지 포즈 한 장(편지가 막 오면
  2분 동안 "!" · 밤에는 Zzz). 대신 카운트다운 숫자와 진행 막대는 시스템이 1초마다 다시 그린다
  (`Text(timerInterval:)` · `ProgressView(timerInterval:)`) — 위젯 갱신 없이 줄어든다.
- 장면 · 대사는 앱이 꺼져 있어도 바뀐다 — 타임라인 entry 를 경계 시각마다 미리 만들어 둔다.
- 날씨는 타임라인을 만들 때 한 시간에 한 번 묻는다(규칙은 같다).
- 미니게임은 iOS 17 인터랙티브 위젯이다 — 마스티콘을 누르면 판이 열리고, 버튼 하나(`GameIntent`)가
  위젯 extension 안에서 한 턴을 넘긴다(앱은 열리지 않는다). 탭에서 화면이 바뀌기까지 시스템이 위젯을
  다시 그리는 시간(체감 0.3–1초)이 든다. 1분 동안 안 누르면 그 시각의 타임라인 entry 가 편지 화면으로
  되돌린다. 편지가 오면(`noteLetter`) 게임을 접고, 로그아웃(`clear`)하면 최고 점수까지 지운다.
- 미니게임 버그는 턴이 아니라 시간으로 내려온다 — 마지막으로 누른 뒤 단계마다 1 · 0.75 · 0.6 · 0.5초마다 반 줄
  (`InvaderGame.fallInterval` · 타임라인 entry). 두 entry 사이는 `.easeInOut(min(0.35, 간격 × 0.7))` 로
  미끄러지듯 잇고, 새 버그는 `.id(rng)` 로 다른 뷰로 쳐서 맞은 자리에서 맨 위로 거슬러 올라가지 않는다.
- 그래서 누르지 않아도 화면에서 판이 끝날 수 있다. 다시 들어오면(`enter`) 화면에서 보였던 만큼(누른 뒤 1분,
  그 사이 편지가 와서 접혔다면 그때까지) 먼저 내려 두고, 그 판이 죽었으면 0점부터 새 판, 살아 있으면 보이던
  자리에서 잇는다(`InvaderGame.visibleUntil` · `resumed`). 화면 밖에 있던 시간과 "그만" 뒤는 치지 않는다.
  맥에서 확인: 위 iOS 명령이 골든 벡터와 함께 이 경우들도 고정 시각으로 돌린다.
- 앱이 꺼져 있을 때 온 편지는 broadcast receiver 대신 알림 서비스 extension 이 위젯에 올린다(아래 절).
  확장은 alert 알림에만 돈다 — 편지를 Live Activity 로 알린 경우(iOS 17.2+)에는 Live Activity 를 그릴 때 센다.

### 앱이 꺼져 있을 때 — 알림 서비스 extension

안드로이드 `LetterPushReceiver` 의 iOS 짝이다. 서버가 alert 푸시(`FcmSender.send`)의 APNs `aps` 에
`"mutable-content": 1` 을 실으면, 앱이 꺼져 있어도 · 백그라운드여도 iOS 가 알림을 띄우기 전에
`targets/notification-service` 를 깨운다. 확장은 위젯 저장소만 고치고 **알림은 받은 그대로**
`contentHandler` 에 돌려준다(제목 · 본문 · 소리 · 숫자를 바꾸지 않는다). 시간이 다 돼도
(`serviceExtensionTimeWillExpire`) 받은 그대로 띄운다. 확장이 없는 이전 앱은 이 값을 무시한다.

| | |
|---|---|
| 읽는 것 | 알림 제목(= 보낸 사람 닉네임) · data `sender` · `conversationId`(레거시 단톡 경로만) · `type`. 본문은 읽지 않는다(content-free 고정 문구) |
| 편지로 치는 푸시 | `sender` 가 있고 `type` 이 없다 — 친구 요청(`type=friend_request`) 등은 아니다. 방 id 가 비밀(`sd_` · `sg_`)이면 제외(서버가 애초에 안 보낸다) |
| 저장소 | App Group `group.<앱 번들 ID>` — 확장 번들 ID `<앱>.notification-service` 에서 접미를 떼어 찾는다. 접미가 다르면 아무것도 쓰지 않는다 |
| 건너뛰는 경우 | `snapshot` 이 없다(앱을 아직 안 열었다 · 로그아웃 `clear`) · `signedIn` 이 false · 방(`conversationId ?? sender`)이나 `sender` 가 `mutedKeys` 에 있다 · JSON 이 깨졌다 |
| 고치는 값 | `snapshot`(계약 2 JSON): `letters` += 1 · `latest` = `{ name: 제목 또는 null, key: conversationId ?? sender, openPath: "/chat/<id>" 또는 null, at: 지금(epoch ms) }`. 그리고 `gameActive` = false(게임을 접는다 · 판은 그대로) |
| 그대로 두는 값 | `version` · `signedIn` · `mutedKeys` · `events` · `weather` · 모르는 키 · 게임 판(`game` · `gameLastAt` · `gameHitRow`) — 사전으로 읽고 고쳐 쓴다 |
| 그 뒤 | 바꿨으면 `WidgetCenter.shared.reloadAllTimelines()` → 알림 그대로 |

키 이름의 정본은 앱 모듈 `SharedWidgetStore`(쓰기) · 위젯 `WidgetStore` · `GameStore`(읽기)다. apple-targets 의
`_shared` 는 extension ↔ 앱 공유라 extension 끼리 코드를 나눌 수 없어서 `LetterPush.swift` 에 꼭 필요한 키만 옮겨
뒀다 — jest(`ios-widget.test.ts`)가 키 · App Group · 번들 접미 · 타깃 종류가 맞는지 본다.

**숫자 맞추기 — 정본은 앱이다.**

- 확장은 +1 만 한다. 앱은 `sync` 로 일반채팅 안읽음 합을 **절대값으로** 덮는다(`use-home-widget-sync.ts` — 첫 목록을
  받은 뒤 · 값이 바뀔 때마다 · 백그라운드로 갈 때마다). 확장이 올린 숫자는 다음 `sync` 까지의 임시 값이라 쌓여서
  틀어지지 않는다. 앱이 다시 켜지면 큐에 쌓인 메시지를 받아 안읽음이 바뀌고, 그때 `sync` 가 정확한 값을 쓴다.
- 서버는 수신자 앱이 봉투를 ack 하지 못했을 때만 푸시한다(`messages.py::_push_fcm_best_effort` — 소켓이 없으면 바로,
  있으면 5초 기다려 아직 큐에 있을 때만). 앱이 받아서 센 메시지에는 푸시가 없으니 확장이 다시 세지 않는다.
- 하나 많게 보일 수 있는 경우: 앱이 메시지를 받아 `sync` 까지 했는데 ack 가 5초 안에 서버에 닿지 못했다 — 푸시가 나가
  확장이 +1 한다. 다음 `sync`(안읽음이 바뀌거나 앱을 나갈 때)에 바로잡힌다. 안드로이드 receiver 도 같다.
- 앱 · 확장은 다른 프로세스라 같은 순간에 고쳐 쓰면 나중 쪽이 이긴다. 어느 쪽이 이겨도 다음 `sync` 에서 맞는다.
- 푸시만으로는 단톡인지 모른다(content-free 경로 data 는 `sender` 뿐) — 단톡 편지는 보낸 사람 키로 올라가고, 앱이
  돌면 `unreadKeys`(`g_…`)에 없어 말풍선이 내려간다(숫자는 맞다). 안드로이드와 같다.
- 같은 까닭으로 단톡 알림 끄기(`mutedKeys` 의 `g_…`)는 확장에서 걸리지 않는다 — 꺼 둔 단톡의 편지도 +1 · 말풍선 ·
  게임 접기가 된다. 반대로 그 사람과의 1:1 을 꺼 두면 꺼지지 않은 단톡의 그 사람 편지도 오르지 않는다. 안드로이드
  receiver 도 같고(서버가 알림 끄기를 몰라 배너는 원래 뜬다), 다음 `sync` 에서 숫자 · 말풍선이 맞춰진다. 고치려면 서버
  content-free 경로가 단톡일 때 data 에 `conversationId` 를 실어야 한다(레거시 단톡 경로와 같은 키) — 푸시 문구 작업
  (`feat/push-language`)이 같은 줄을 고치고 있어 그 뒤 후속으로 한다. 맥 검사가 지금 동작을 못박아 둔다.
- 확장에서 부르는 위젯 갱신은 WidgetKit 하루 예산을 쓴다. 예산이 바닥나도 스냅샷은 이미 바뀌어 있어 다음 타임라인에
  나온다.

**Live Activity 로 알린 편지(iOS 17.2+) — 확장 대신 Live Activity 로 센다.** push-to-start 토큰이 올라와 있으면 서버는
편지를 alert 대신 Live Activity(`send_live_activity`) + 숫자만 바꾸는 조용한 푸시(`send_badge_only`)로 보낸다(#172
`_push_letter_activity`). 둘 다 alert 가 아니라 알림 서비스 extension 은 돌지 않는다. 대신 Live Activity 의 content-state
(`attributes.activityId` = 방 · `count` = 그 방 편지 수 · `line1` · `openPath`)로 같은 스냅샷을 올린다
(`LetterActivityLetters.note`). 서버 · 알림 · Live Activity 모양은 그대로다(#172 디자인 · 배너 없음).

| | |
|---|---|
| 언제 | ① 위젯 extension 이 편지 Live Activity 를 그릴 때(`BinuLiveActivity.swift` `LetterActivityWidgetNote` — 잠금화면 · 다이내믹 아일랜드). 띄우기 · 숫자 올리기 푸시가 오면 시스템이 이 extension 으로 다시 그린다. ② 앱이 편지 Live Activity 를 볼 때(`LetterActivityTokens.observe` · `contentUpdates`) — push-to-start 로 뜨면 시스템이 update 토큰을 받으라고 앱을 백그라운드로 깨운다. ①이 못 쓴 경우의 받침 |
| 한 번만 센다 | Activity id 마다 이미 센 `count` 를 스냅샷 안 `letterActivities` 에 적고, 그보다 늘어난 만큼만 `letters` 에 더한다. 같은 상태를 여러 화면 · 여러 번 그려도, 앱과 위젯이 같은 순간에 써도(같은 기준에서 같은 값) 두 번 더하지 않는다. 같은 방을 새로 띄우면 새 id 라 1부터 센다. 하루 지난 기록은 지운다 |
| 고치는 값 | `letters` += 늘어난 만큼 · `latest` = `{ name: line1 의 이름(모르는 모양이면 null), key: 방, openPath: content-state 의 경로, at: 지금 }` · `gameActive` = false |
| 건너뛰는 경우 | 확장과 같다(스냅샷 없음 · 로그아웃 · 알림 끈 방) + 비밀방(`sd_` · `sg_`) · `kind` 가 `letter` 가 아니다 · 숫자가 늘지 않았다. Live Activity 는 방 id 를 알아 단톡 알림 끄기도 걸린다 |
| 숫자 맞추기 | 확장과 같다 — 앱이 다시 돌면 `sync` 가 정확한 값으로 덮는다. 서버가 update 토큰을 기다리며(최대 120초) 푸시 없이 센 편지는 다음 숫자 올리기 때 함께 오른다 |

남는 빈틈(기기 확인 필요): ①은 시스템이 푸시마다 extension 으로 다시 그린다는 동작에 기대고 있다 — 문서로 보장된
것은 아니다. ①이 안 되는 기기에서는 ②만 남아 방마다 첫 편지만 오르고, 그 방의 두 번째 편지부터는 앱이 다시 돌 때까지
숫자가 그대로다(update 푸시는 앱을 깨우지 않는다). 사용자가 Live Activity 를 꺼 뒀거나 잠금화면에서 치운 뒤 온 편지는
그려지지 않으니 세지 않는다(이때는 배너도 없다 — #172 의 갈림길). 모든 편지에서 확실히 올리려면 서버가 Live Activity 와
함께 평소 alert(mutable-content)를 보내야 하는데, 그러면 배너가 함께 떠서 #172 디자인이 바뀐다 — 사용자 결정이 필요하다.

맥에서 규칙 확인:

```
cd app-rn
swiftc -o /tmp/binu-letter-push targets/notification-service/LetterPush.swift \
  targets/widget/WidgetStore.swift targets/widget/LetterActivityLetters.swift \
  modules/binu-widget/tools/check_ios_letter_push.swift && /tmp/binu-letter-push
```

### Live Activity

`BinuActivityAttributes` 한 종류에 `kind` 로 둘을 나눈다. 시각은 epoch **초**(Double).

- `event` — 내 일정 **한 시간 전 ~ 시작 30분 뒤**. JS(`liveActivityEvent`)가 창 안의 일정을 고르고,
  앱이 앞에 있을 때 `syncLiveActivity` 로 시작 · 갱신 · 종료한다. 시작 시각이 지나면 stale 이 되어
  "지금 약속 시간이야!" 로 바뀐다. 앱이 그 창에 한 번도 열리지 않으면 뜨지 않는다 → 서버 push-to-start.
- `letter` — 편지 도착. 앱이 꺼져 있을 때 오므로 **서버의 APNs push-to-start 로만** 시작한다
  (iOS 17.2+ · 서버 `_push_letter_activity`). 이렇게 알린 편지는 알림 서비스 extension 이 돌지 않아, 위젯 숫자는
  Live Activity 를 그릴 때 `LetterActivityLetters` 가 올린다(위 절). 페이로드 예:

```json
{
  "aps": {
    "timestamp": 1792560000,
    "event": "start",
    "attributes-type": "BinuActivityAttributes",
    "attributes": { "activityId": "u_abc" },
    "content-state": {
      "kind": "letter", "line1": "민지한테 편지 왔어!", "line2": "오후 3:21에 왔어",
      "openPath": "/chat/u_abc", "count": 3
    },
    "alert": { "title": "BINU", "body": "편지가 왔어요" }
  }
}
```

본문은 여기에도 넣지 않는다 — 잠금화면에 그대로 보인다. 비밀채팅은 보내지 않는다(위젯과 같은 규칙).
push-to-start 토큰(`Activity<BinuActivityAttributes>.pushToStartTokenUpdates`)을 서버에 올리는 일도
그때 함께 한다.

### 디버그

`npx expo prebuild -p ios --clean` → Xcode 에서 `BinuWidgetExtension` 스킴으로 실행하면 위젯 갤러리가 뜬다.
`expo:targets/widget` 폴더에서 고친 Swift 는 `targets/widget/` 에 저장된다(`ios/` 는 CNG 산출물).

알림 서비스 extension 은 실제 기기에서 본다 — Xcode 에서 `BinuNotificationService` 스킴을 실행해 앱(BINU · BINU Dev)을
고르고, 앱을 끈 채 다른 계정에서 일반 메시지를 보낸다. 배너는 그대로 뜨고 위젯 편지 수 · 보낸 사람이 바로 바뀌면 된다
(push-to-start 토큰이 있는 iOS 17.2+ 기기는 Live Activity 로 가므로 돌지 않는다 — 위 절).

iOS 17.2+ 기기는 Live Activity 경로를 본다 — 앱을 한 번 열어 토큰을 올린 뒤 끄고, 같은 사람이 두 번 보낸다. 다이내믹
아일랜드 · 잠금화면 카드가 "편지 1" → "편지 2" 가 될 때 홈 위젯 편지 수도 +1 · +1 되고 말풍선이 그 사람이면 된다. 같은
상태를 오래 띄워 둬도 숫자가 더 오르지 않아야 한다. 두 번째 편지에서 위젯이 그대로면 ①(extension 다시 그리기)이 그 기기에서
돌지 않는 것이다 — Xcode 에서 `BinuWidgetExtension` 프로세스에 붙여 `LetterActivityWidgetNote.note` 가 불리는지 본다.

## 폰트

Galmuri11(축소판) — SIL OFL 1.1, 고지 문서는 `GALMURI-OFL.md`.

런처는 RemoteViews 레이아웃의 `android:fontFamily="@font/…"` 를 무시하고 기본 글꼴로 그린다(Pixel
런처 · API 33 실측). 그래서 위젯의 글자는 전부 `PixelText` 가 Galmuri 로 그린 비트맵이다 — 크기는 dp
고정이라 시스템 글자 크기에 따라 커지지 않고, 말풍선 폭을 넘으면 24 → 18 → 12dp 로 줄인 뒤 말줄임한다.
