/**
 * Option B · Secret Chat · Presence 컨트롤러.
 *
 * 정본 참조: docs/PHASE2_KAUTHOR_PROTOCOL.md § 3.6 (세션 종료 무효화).
 *
 * ## 2026-07-25 · K_author 리팩터 후 축소
 *
 * 원 구현은 · WS presence 이벤트로 · `setLockState` · `markPeerLocked/Unlocked`
 * 를 · 오케스트레이션했다. K_author 배급 게이팅으로 흡수되면서 · presence off
 * 신호 시 · 앱 RAM 의 · K_author 세션 캐시만 · flush 하면 · 충분 (다음 요청 시
 * · 자연스럽게 · 재배급 · 왕복 또는 · author_offline 실패로 · 잠금 UX).
 *
 * ## Signal → Action
 *
 * | Signal | Action |
 * |---|---|
 * | `peer_left` · `module_off` | `useKAuthorSessionStore.flushAll()` |
 * | `peer_entered` · `module_heartbeat` | noop (다음 요청 시 · 재획득) |
 *
 * WHY · 개별 authorId 만 flush 하지 않고 · 전량 flush · K_author 세션 캐시는 ·
 * 앱 RAM · 재획득 왕복이 · 세션당 1회로 · 저렴하고 · 어떤 peer 가 · 어떤 방의
 * · K_author 를 · 요청할 수 있는지의 · 인과 그래프가 · 상위에 없다. 정본 § 3.6
 * · 백그라운드 30초 · 전량 flush 원칙을 · 그대로 · 준용.
 *
 * ## Fail-safe
 *
 * - 15초 · presence beacon 미수신 → `peer_left` · 강제 flush · 여기서는 · 신호
 *   만 처리 · timer 는 · 상위 (WS layer) 담당.
 * - Phase 1 · JS timer · 조작 앱 우회 가능 · Phase 3 · Native + APPROTECT.
 */

import { revokeEpochAuthor } from '@/features/chats/epoch/epoch-lifecycle';

import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';
import { useKAuthorSessionStore } from './k-author-session-store';
import type { AuthorId, RoomId } from './types';

/**
 * Presence 신호 · 종류. WS · Signal dispatcher 와 · 계약.
 *
 * `module_off` · `module_heartbeat` 는 · **한 peer 의 · 모든 · 활성 방** 에 ·
 * 일괄 적용 (그 peer 의 · 모듈이 · 완전히 꺼졌으므로 · 모든 방에서 · locked).
 */
export type SecretPresenceSignal =
  | { kind: 'peer_left'; roomId: RoomId; peerId: AuthorId }
  | { kind: 'peer_entered'; roomId: RoomId; peerId: AuthorId }
  | { kind: 'module_off'; peerId: AuthorId }
  | { kind: 'module_heartbeat'; peerId: AuthorId };

/**
 * WS · Signal dispatcher 가 · 이 함수 · 호출. K_author 세션 캐시 · flush 여부만
 * · 결정.
 *
 * @returns  캐시 flush 를 · 실제 수행했는지.
 */
export function applySecretPresenceSignal(signal: SecretPresenceSignal): boolean {
  switch (signal.kind) {
    case 'peer_left':
    case 'module_off': {
      revokeEpochAuthor(signal.peerId, signal.kind === 'peer_left' ? signal.roomId : undefined);
      // K_author 세션 캐시 · 전량 flush · 다음 요청 시 · 재획득 왕복 또는 ·
      // author_offline 실패로 · 잠금 UX.
      //
      // **두 축 모두** 비운다. 예전엔 1:1 캐시만 비워서, 상대가 모듈을 끄면
      // (module_off) 비밀 1:1 은 잠기는데 비밀 그룹은 계속 읽혔다 (2026-08-07).
      // 모듈이 꺼졌다는 사실은 축과 무관한 기기 단위 사건이다.
      useKAuthorSessionStore.getState().flushAll();
      useGroupKAuthorSessionStore.getState().flushAll();
      return true;
    }

    case 'peer_entered':
    case 'module_heartbeat':
      // 재획득은 · 다음 실제 요청 (메시지 열람) 시점에 · lazy 로 · 자연 재순환.
      return false;

    default: {
      const _exhaustive: never = signal;
      void _exhaustive;
      return false;
    }
  }
}
