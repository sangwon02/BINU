/**
 * 채팅방 말풍선 한 줄을 **바뀐 것만** 다시 그리기 위한 비교 (2026-10-22).
 *
 * FlatList 의 `renderItem` 은 메시지 하나가 오거나 읽음 커서가 움직일 때마다 새로 만들어지고,
 * 그러면 화면에 올라 있는 셀이 전부 다시 그려졌다 — 쌓인 비밀 단톡에서 수신 한 통마다
 * 수백 개 말풍선을 다시 그려 화면이 멈췄다(에뮬 실측 0.6~0.9초). 줄 컴포넌트를 `memo` 로
 * 감싸고 이 비교로 "그 줄에 보이는 것" 이 같으면 건너뛴다.
 *
 * store 는 갱신 때마다 메시지 **사본**을 만들어 넘기므로(`use-normal-group` · `use-normal-
 * conversation` 의 deep-copy 규율) 참조로는 늘 다르다 — 그래서 메시지는 필드를 얕게 본다.
 * 콜백은 줄마다 새로 만들지 않고 화면이 한 벌(`handlers`)만 넘긴다.
 */

function sameShallow(a: object, b: object): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  for (const k of ka) if (ra[k] !== rb[k]) return false;
  return true;
}

/** 두 메시지 행이 화면상 같은가 — 필드를 얕게 비교한다. */
export function sameMessageRow(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return sameShallow(a, b);
}

/** 사진 묶음 구성원처럼 메시지 배열 — 길이와 각 행이 같으면 같다. */
export function sameMessageRows(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((m, i) => sameMessageRow(m, b[i]));
}

/**
 * `memo` 비교 — `item` 과 `albumMembers` 는 내용으로, 나머지는 참조로 본다. 같으면 true
 * (= 다시 그리지 않는다).
 */
export function sameThreadRowProps<P extends object>(prev: P, next: P): boolean {
  const pa = prev as Record<string, unknown>;
  const pb = next as Record<string, unknown>;
  const keys = Object.keys(pb);
  if (keys.length !== Object.keys(pa).length) return false;
  for (const key of keys) {
    const a = pa[key];
    const b = pb[key];
    if (a === b) continue;
    if (key === 'item' && sameMessageRow(a, b)) continue;
    if (key === 'albumMembers' && sameMessageRows(a, b)) continue;
    return false;
  }
  return true;
}
