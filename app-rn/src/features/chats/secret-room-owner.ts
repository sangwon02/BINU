import { isSecretRoomOwner } from './secret-destructive-model';

/**
 * 비밀방 · 단톡방 방장 표시용 순수 로직.
 *
 * 비밀 1:1 은 **매번 새 방**이 만들어진다(서버 `create_direct_conversation` — 비밀방
 * room_name 에 랜덤 접미사를 붙여 dedup 을 일부러 막는다). 그래서 같은 상대와도
 * 방이 여러 개 생기고, 목록에서는 제목(상대 닉네임)이 전부 똑같아 **어느 쪽이 내가
 * 만든 방인지 구분할 수가 없다**. 방장이 누구냐는 표시가 아니라 실제 권한 차이도
 * 있다 — 방장만 "비밀방 폭파"(DELETE /blast)를 할 수 있고 나머지는 나가기뿐이다
 * ({@link resolveDestructiveAction}).
 *
 * 방장 = `SecretConversationKey.created_by` (서버가 최초 생성자로 고정, 재키/상대측
 * PUT 로도 바뀌지 않는다). 목록에서는 `GET /conversations` 의 `owner_username`,
 * 방 안에서는 `GET /conversations/{id}/secret-key-meta` 의 `created_by` 로 온다.
 *
 * React/IO 없이 순수하게 둬서 단위 테스트가 가능하다(#16).
 */

export const SECRET_OWNER_ROLE = {
  /** 내가 만든 방 — 폭파 권한이 있는 쪽. */
  mine: 'MINE',
  /** 상대가 만든 방 — 나는 나가기만 가능. */
  peer: 'PEER',
} as const;
export type SecretOwnerRole = (typeof SECRET_OWNER_ROLE)[keyof typeof SECRET_OWNER_ROLE];

/**
 * 방장이 누구인지 분류한다. 방장을 **모르면 null** — 서버가 아직 안 내려줬거나(구
 * 버전 서버 / 캐시된 목록), 로그인 사용자가 비어 있는 경우다. 이때는 배지를 아예
 * 그리지 않는다: "상대가 방장"이라고 잘못 단정하는 것보다 침묵이 낫다.
 */
export function secretOwnerRole(
  ownerUsername: string | null | undefined,
  currentUsername: string | null | undefined,
): SecretOwnerRole | null {
  const me = currentUsername ?? '';
  if (!ownerUsername || !me) return null;
  return isSecretRoomOwner(ownerUsername, me) ? SECRET_OWNER_ROLE.mine : SECRET_OWNER_ROLE.peer;
}

/**
 * 배지 문구. `peerLabel`(상대 닉네임)이 있으면 이름을 넣어 "누구 방인지"가 한눈에
 * 들어오게 하고, 없으면 "상대가 방장"으로 떨어진다. 방 제목이 상대 닉네임이라
 * 목록 행에서는 이름이 중복되므로 호출부가 일부러 생략한다.
 */
export function secretOwnerBadgeLabel(
  role: SecretOwnerRole | null,
  peerLabel?: string | null,
): string | null {
  if (role === null) return null;
  if (role === SECRET_OWNER_ROLE.mine) return '👑 내가 방장';
  const peer = peerLabel?.trim();
  return peer ? `👑 ${peer} 방장` : '👑 상대가 방장';
}

/**
 * 채팅 목록 아래 줄의 방장 표시 — 다른 사람이 만든 단톡방 · 비밀 그룹. 앱 문구가 영어라
 * "Owner · 가람" 으로 쓰고, 왕관 이모지는 쓰지 않는다(예전 "👑 가람 방장" 은 검정 · 라임
 * 테마에서 혼자 튀었다). 내 방은 제목 옆 "(ME)" 가 맡는다.
 */
export function ownerLineLabel(ownerName: string): string {
  return `Owner · ${ownerName.trim()}`;
}

/**
 * 이 발신자가 방장인가 — 단톡방 · 비밀 그룹 말풍선 이름 옆 "Owner" 표시용.
 *
 * 예전엔 이름 문자열 앞에 "👑 " 를 붙였다(`withOwnerCrown`). 그러면 이모지가 테마와 안 맞고,
 * 사진 없는 방장의 아바타 이니셜까지 그 문자열에서 계산됐다. 이제 말풍선이 `owner` 플래그로
 * "Owner" 표시를 그린다 — 셀당 훅이 붙지 않게 스레드가 이미 들고 있는 `ownerUsername` 으로만 판정한다.
 *
 * 방장을 모르면(`ownerUsername === null`) false — 잘못 단정하는 것보다 침묵이 낫다.
 */
export function isRoomOwnerSender(
  senderId: string,
  ownerUsername: string | null | undefined,
): boolean {
  if (!ownerUsername || senderId === '') return false;
  return isSecretRoomOwner(ownerUsername, senderId);
}
