import {
  mapMessageResponse,
  sortMessages,
  upsertMessage,
  type ChatMessage,
} from './chat-room-model';
import type { MessageResponse } from '@/api/schemas/messages';

/**
 * 일반채팅 E2E(1:1) 전용 순수 로직 — 방키 교환 프로토콜의 결정론적 부분과
 * D10 미디어 하이브리드 병합. 컴포넌트(`NormalE2EChatThread`)가 이 순수 함수들
 * 위에 effect/state 를 얹는다. 여기엔 렌더·네트워크·크립토가 없어 유닛 테스트로
 * 프로토콜 규칙을 고정한다.
 *
 * 배경: 일반채팅 E2E 는 "하드웨어 모듈 없는 소프트웨어 키 비밀채팅"(HANDOFF §0).
 * 대화당 단일 공유 방키(D1)를 인밴드 `room_key` 시그널로 1회 배포하고 서버는
 * 릴레이만·무저장(D2). 텍스트만 E2E, 미디어는 서버 유지(D10).
 */

/**
 * `POST /signals` 타입 — 인밴드 방키 배포. provisioner 가 새 방키 K 를 상대
 * `chat_enc_public_key` 로 ECIES wrap 해 `payload:{room_key_wrap}` 로 보낸다.
 * 서버는 릴레이만(무저장), 수신자는 `acceptRoomKeyWrap` 으로 로컬에만 저장.
 */
export const NORMAL_ROOM_KEY_SIGNAL = 'room_key';

/**
 * `POST /signals` 타입 — 방키 재요청. 수신자가 입장했는데 아직 방키가 없으면(첫
 * 배포 시그널을 놓쳤거나 provisioner 가 아직 안 보냄) 이 신호를 보내 provisioner
 * 가 다시 `room_key` 를 배포하게 한다. 무저장·라이브 전용.
 */
export const NORMAL_ROOM_KEY_REQUEST_SIGNAL = 'room_key_request';

/**
 * `POST /signals` 타입 — 메시지 수정(D6). 발신자가 새 평문을 방키로 재암호화해
 * `payload:{ciphertext_body, body_nonce}` 로 보내면 수신자가 해당 프레임의
 * ciphertext 를 교체한다(무저장 릴레이, 로컬 프레임만 교체).
 */
export const NORMAL_EDIT_SIGNAL = 'edit';

/** 대소문자 무시 비교용 정규화 — 사용자명 비교는 서버·클라 공통 소문자 기준. */
function norm(user: string): string {
  return user.trim().toLowerCase();
}

/**
 * 1:1 대화의 상대 username 을 참가자 목록에서 뽑는다. 나를 제외한 첫 참가자.
 * 참가자가 정확히 나 하나이거나(자기 대화) 목록이 비면 null(=peer 미상, 방키
 * 교환 보류).
 */
export function normalPeer(participantIds: readonly string[], me: string): string | null {
  const meN = norm(me);
  for (const p of participantIds) {
    if (norm(p) !== meN) return p;
  }
  return null;
}

/**
 * 방키 생성·배포 주체(provisioner) 판정 — 두 참가자 username 을 소문자 사전순으로
 * 정렬해 **작은 쪽**이 provisioner. 결정론적이라 양쪽이 독립적으로 같은 결론에
 * 도달하고(서버 메타데이터 불필요), 둘이 동시에 provision 해 서로 다른 K 를 만드는
 * race 를 구조적으로 배제한다. 큰 쪽은 수신자로서 `room_key` 를 기다린다.
 */
export function isRoomKeyProvisioner(me: string, peer: string): boolean {
  const meN = norm(me);
  const peerN = norm(peer);
  if (meN === peerN) return true; // 동일인(자기 대화) — 내가 곧 provisioner.
  return meN < peerN;
}

/**
 * D10 하이브리드 렌더 병합 — E2E 로 복호화된 텍스트 메시지(`textMessages`, 이미
 * decrypt-at-render 된 ChatMessage[])와 서버 미디어 히스토리(`GET /messages` 중
 * `kind==="media"` 만)를 타임스탬프로 병합한다. 텍스트는 오직 ciphertext 프레임
 * 에서, 미디어는 오직 서버에서 온다 — 서로 겹치지 않아 이중 표시가 없다. 병합 후
 * 정렬은 `sortMessages`(ts→createdAtMillis) 규칙을 그대로 쓴다.
 *
 * `historyRaw` 는 서버 원본이며 여기서 `kind==="media"` 로 필터한다. Phase 8 배포
 * 후 서버는 텍스트를 저장하지 않아 이 목록이 자연히 미디어만 되지만, 배포 전에도
 * 필터가 텍스트 평문을 걸러 forward-compatible 하다.
 */
export function mergeMediaHistory(
  textMessages: readonly ChatMessage[],
  historyRaw: readonly MessageResponse[],
  currentUsername: string,
): ChatMessage[] {
  let acc: ChatMessage[] = [...textMessages];
  for (const raw of historyRaw) {
    if (raw.kind !== 'media') continue;
    acc = upsertMessage(acc, mapMessageResponse(raw, currentUsername));
  }
  return sortMessages(acc);
}
