/**
 * Option B · 지금 화면에 떠 있는 비밀방 · 앱 RAM 힌트 (React-free).
 *
 * ## 왜
 *
 * `restore_kauthor` / `revoke_kauthor` 는 그 작성자와 공유하는 **모든 방** 의 목록을
 * 실어 온다. dispatcher 는 그 목록을 서버가 준 순서(= `RoomMember` 행 순서) 대로 한
 * 방씩 `await` 하며 훑는데, 사용자가 지금 보고 있는 방이 목록 끝이면 앞의 방들이
 * 릴레이 왕복(요청당 최대 15초 타임아웃)을 끝낼 때까지 화면의 잠긴 말풍선이 그대로
 * 남는다. 같은 상대와 방이 N 개면 체감 지연이 N 배가 된다 — 비밀 1:1 은 대화를 시작할
 * 때마다 새 방이 생겨서 N 이 쉽게 커진다.
 *
 * 화면에 떠 있는 방을 맨 앞으로 돌리면 체감 지연이 방 개수와 무관해진다.
 *
 * ## 이건 보안 값이 아니다
 *
 * **순서 힌트일 뿐** 이다. 틀려도(마운트/언마운트 경합) 결과는 같다 — 모든 방이 결국
 * 처리되고, 어떤 방이 열리는지는 K_author 왕복과 모듈 서명 검증이 결정한다. 이 값으로
 * 게이트를 열거나 닫지 않는다.
 */

let activeRoomId: string | null = null;

/** 방 진입 · 포커스. */
export function setActiveSecretRoom(roomId: string): void {
  if (roomId === '') return;
  activeRoomId = roomId;
}

/**
 * 방 이탈. 이미 다른 방이 포커스를 가져갔으면 건드리지 않는다 — 방 A → 방 B 전환 시
 * React 는 B 를 마운트한 뒤 A 를 정리할 수 있어서, 무조건 `null` 로 밀면 방금 잡은 B
 * 의 포커스를 지운다.
 */
export function clearActiveSecretRoom(roomId: string): void {
  if (activeRoomId === roomId) activeRoomId = null;
}

export function getActiveSecretRoom(): string | null {
  return activeRoomId;
}

/**
 * 순수 · 포커스된 방을 맨 앞으로. 중복 · 빈 문자열 · 비-문자열은 걸러내고 나머지
 * 순서는 보존한다. 포커스된 방이 목록에 없으면 목록만 정제해서 돌려준다.
 */
export function orderRoomsByFocus(
  roomIds: readonly unknown[],
  focusedRoomId: string | null,
): string[] {
  const seen = new Set<string>();
  const rest: string[] = [];
  let focusedPresent = false;

  for (const raw of roomIds) {
    if (typeof raw !== 'string' || raw === '') continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    if (focusedRoomId !== null && raw === focusedRoomId) {
      focusedPresent = true;
      continue;
    }
    rest.push(raw);
  }

  if (focusedPresent && focusedRoomId !== null) return [focusedRoomId, ...rest];
  return rest;
}
