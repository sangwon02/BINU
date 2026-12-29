/**
 * 메시지 단위 타이머(TTL) sentinel 코덱 — "3초펑".
 *
 * ## WHY 봉투(proto)를 안 건드리는가
 *
 * "이 메시지는 N초 뒤 사라진다" 는 **메타데이터고 서버가 보면 안 된다.** 누가
 * 언제 사라지는 메시지를 보냈는지는 그 자체로 정보다. Signal 봉투에 필드를
 * 넣으면 `ciphertext` 바깥이라 평문 노출이고, proto·코덱·골든 벡터·서버까지
 * 전부 흔들린다.
 *
 * 미디어(`\x1EMEDIA\x1E`)·답장(`\x1EREPLY\x1E`) 이 이미 쓰는 규약을 그대로
 * 따른다 — 평문 안에 실으면 기존 파이프라인이 그대로 암호화해 준다.
 *
 * ## WHY 감싸는 형태인가
 *
 * TTL 은 다른 sentinel 과 **배타가 아니다.** 사진에도, 답장에도 타이머를 걸 수
 * 있어야 한다. 그래서 형제로 두지 않고 **바깥에서 감싼다**:
 *
 *   plain  : `\x1ETTL\x1E{"sec":3}\x1E` || "안녕"
 *   media  : `\x1ETTL\x1E{"sec":3}\x1E` || `\x1EMEDIA\x1E` || JSON
 *   reply  : `\x1ETTL\x1E{"sec":3}\x1E` || `\x1EREPLY\x1E` || JSON
 *
 * 벗겨낸 나머지는 **기존 코덱이 아는 그대로**라, 미디어/답장 코덱은 한 줄도
 * 바뀌지 않는다. 새 body 종류가 생겨도 자동으로 조합된다.
 *
 * ⚠️ Sentinel 은 U+001E 를 쓴다 — U+0000 은 SQLite TEXT 저장 시 문자열 종료로
 * 인식돼 bodyText 가 통째로 truncate 된다 (미디어 코덱의 2026-07-21 실기기 검증
 * 결과를 그대로 따른다).
 *
 * ## 이 코덱이 보장하지 않는 것 (정직하게)
 *
 * TTL 은 **정직한 클라이언트에 대한 약속**이다. 상대가 앱을 개조하면 타이머를
 * 무시할 수 있고, 화면을 찍으면 그것도 남는다. 비밀채팅의 진짜 보장은 K_author
 * 쪽에 있다 — 작성자가 모듈을 떼면 상대는 그 시점부터 못 읽는다. TTL 은 그 위에
 * 얹는 편의 층이지, 대체물이 아니다.
 */

const TTL_SENTINEL = '\x1ETTL\x1E';

/**
 * 고를 수 있는 타이머 값(초). 0 은 "끄기".
 *
 * 3초를 맨 앞에 둔 것은 사용자가 부른 이름("3초펑")이 그것이라서다. 위쪽 값들은
 * 사진 한 장을 보기에 3초가 너무 짧을 때를 위한 것이다.
 */
export const TTL_PRESETS_SEC = [0, 3, 5, 10, 30, 60] as const;
export type TtlPresetSec = (typeof TTL_PRESETS_SEC)[number];

/** 방어적 상한 — 봉투에서 들어온 값을 그대로 타이머에 넣지 않는다. */
const TTL_MAX_SEC = 24 * 60 * 60;

interface TtlSentinelJson {
  /** 초. 1 이상 정수만 실린다 (0 이면 애초에 감싸지 않는다). */
  sec: number;
}

/**
 * 본문에 타이머를 씌운다. `sec <= 0` 이면 **감싸지 않고 그대로** 돌려준다 —
 * 타이머 없는 메시지에 빈 헤더를 붙이면 그 자체가 신호가 된다.
 */
export function encodeTtlBodyText(sec: number, innerBody: string): string {
  if (!Number.isFinite(sec) || sec <= 0) return innerBody;
  const json: TtlSentinelJson = { sec: Math.min(Math.floor(sec), TTL_MAX_SEC) };
  return `${TTL_SENTINEL}${JSON.stringify(json)}\x1E${innerBody}`;
}

/** 타이머 봉투인지 판정 (O(1) prefix 비교). */
export function isTtlBodyText(text: string): boolean {
  return text.startsWith(TTL_SENTINEL);
}

export interface DecodedTtlBodyText {
  /** 초 · 1 이상. */
  sec: number;
  /** 껍질을 벗긴 본문 — 평문일 수도, 다른 sentinel 봉투일 수도 있다. */
  body: string;
}

/**
 * 타이머 껍질을 벗긴다. 타이머가 없거나 형식이 깨졌으면 `null`.
 *
 * **깨진 헤더는 조용히 삼키지 않고 null 을 준다** — 호출부는 그때 본문을 원문
 * 그대로 쓴다. 여기서 예외를 던지면 메시지 하나가 통째로 안 보이게 되는데,
 * 타이머 하나 못 읽었다고 대화를 잃는 건 과하다.
 */
export function decodeTtlBodyText(text: string): DecodedTtlBodyText | null {
  if (!isTtlBodyText(text)) return null;
  const rest = text.slice(TTL_SENTINEL.length);
  const end = rest.indexOf('\x1E');
  if (end < 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rest.slice(0, end));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const sec = (parsed as TtlSentinelJson).sec;
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return null;
  return { sec: Math.min(Math.floor(sec), TTL_MAX_SEC), body: rest.slice(end + 1) };
}

/**
 * 저장·표시용 편의 — 껍질이 있으면 벗기고, 없으면 그대로.
 *
 * 화면과 DAO 는 타이머를 몰라도 되게 이 함수를 통과시킨다. 타이머 값이 필요한
 * 곳(스케줄러)만 `decodeTtlBodyText` 를 직접 쓴다.
 */
export function stripTtlBodyText(text: string): string {
  return decodeTtlBodyText(text)?.body ?? text;
}
