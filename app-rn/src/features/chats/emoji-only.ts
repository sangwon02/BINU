/**
 * 키보드 이모지만 보낸 글 (2026-11-09 사용자 요청) — 말풍선 없이 이모지만 크게 선다(카톡 · 아이메시지처럼).
 * 앱 이모티콘(`[[BINU_STICKER]]`)은 이미 상자 없이 그림만 선다. 이건 그 옆의 **글** 메시지 쪽이다.
 *
 * 이모지만이면 개수와 상관없이 **무조건** 말풍선 없이 선다(2026-11-09 사용자 결정). 글자 · 숫자가 하나라도
 * 섞이면 평소 말풍선이다. 공백은 무시한다("👍 👍").
 */

/** 하나만 보냈을 때 — 크게(2026-11-09 사용자 요청). */
const SINGLE_EMOJI_FONT_SIZE = 72;
/** 여러 개는 개수와 상관없이 한 크기로 고정. */
const MULTI_EMOJI_FONT_SIZE = 32;

/**
 * 이모지 한 개(화면에서 한 글자로 보이는 묶음) — 국기(지역 문자 둘) · 키캡(1️⃣) · 피부색 · ZWJ 로 이은
 * 가족 이모지까지 하나로 센다.
 *
 * `\p{…}` 를 못 읽는 엔진이면 만들 때 던진다 — 그때는 이 기능만 끄고(null) 평소 말풍선으로 둔다.
 */
function buildClusterRegex(): RegExp | null {
  try {
    const pict = '\\p{Extended_Pictographic}(?:\\p{Emoji_Modifier}|\\uFE0F)*';
    return new RegExp(
      `\\p{Regional_Indicator}\\p{Regional_Indicator}|[0-9#*]\\uFE0F?\\u20E3|${pict}(?:\\u200D${pict})*`,
      'gu',
    );
  } catch {
    return null;
  }
}

const CLUSTER = buildClusterRegex();

/** 이모지만이면 그 개수, 아니면 0. */
export function emojiOnlyCount(text: string): number {
  if (CLUSTER === null) return 0;
  const compact = text.replace(/\s+/g, '');
  if (compact.length === 0) return 0;
  const clusters = compact.match(CLUSTER);
  if (clusters === null) return 0;
  // 이모지 묶음을 다 이어 붙였을 때 원래 글과 같아야 한다 — 글자 하나라도 남으면 이모지만이 아니다.
  if (clusters.join('') !== compact) return 0;
  return clusters.length;
}

/** 이모지만 보낸 글의 글자 크기 · 줄 높이. 이모지만이 아니면 null. */
export function emojiOnlyTextStyle(text: string): { fontSize: number; lineHeight: number } | null {
  const count = emojiOnlyCount(text);
  if (count === 0) return null;
  const fontSize = count === 1 ? SINGLE_EMOJI_FONT_SIZE : MULTI_EMOJI_FONT_SIZE;
  // 이모지는 글자보다 위아래로 크다 — 줄 높이를 넉넉히 주지 않으면 iOS 에서 위가 잘린다.
  return { fontSize, lineHeight: Math.round(fontSize * 1.25) };
}
