/**
 * Option B · 비밀 그룹 · Alice 자기 K_author wrap · 로컬 RAM 캐시.
 *
 * ## 왜 필요한가
 *
 * P2-E · Step R1 · 서버 저장 폐기 후 · 순수 relay 로 전환. Alice 는 · 그룹 진입
 * 시 · SEAL_KAUTHOR_UNDER_GKEK 로 · 자기 K_author wrap (60B) 을 · 모듈에서 만들고
 * · 참여자 전원에게 · 서버 relay push. 나중에 · 오프라인이었던 참여자가 · 접속
 * 하면 · 다시 · Alice 가 · 같은 wrap 을 · 그 참여자에게 push 해야 한다.
 *
 * 매번 · 모듈에 · SEAL 을 · 요청하면 · BLE 왕복 (~50-100ms) · 참여자 접속 이벤트
 * 마다 · 부담. Alice 앱이 · wrap 을 · 로컬 캐시하면 · 재전송 · O(1) · 모듈 왕복
 * · 없음.
 *
 * ## 저장 위치 · RAM 만
 *
 * `Map<GroupId, {wrap, signature, updatedMs}>` · zustand · 비영속.
 *   - 앱 종료 시 · 소실 · 다음 실행 시 · 첫 그룹 진입 · 모듈 SEAL 재생성
 *   - Alice 자석 뗌 · signOut · BG 30s flush · 시 · 명시적 wipe
 *   - 디스크 저장 · 안 함 (지속 저장은 · 회고 노출 위험 · 우리 원칙 정합)
 *
 * ## 서버 저장 대비 · 안전
 *
 * 이전 · Step 2 · 서버 저장 방식은 · module 유출 시 · GKEK 뽑히면 · 저장된 wrap
 * · 전량 · 회고 복호 · 위험. 로컬 RAM 캐시는 · 앱 종료 시 · 자연 소실 · 폰 압수
 * 시나리오 · SQLCipher 봉인 (K_seal) · 자체 · 방어 층 · 위에 · 존재.
 */

import { create } from 'zustand';

import { zeroize } from '@/crypto/normal/primitives/zeroize';

import type { GroupId } from './group-kauthor-session-store';

/** 캐시된 wrap 한 개. 실제 60B wrap + 64B signature + 갱신 ms. */
export interface CachedGroupKAuthorWrap {
  wrap: Uint8Array;
  signature: Uint8Array;
  updatedMs: number;
}

export interface GroupKAuthorWrapCacheState {
  /** groupId → 자기 K_author 봉인 결과 캐시. */
  cache: Map<GroupId, CachedGroupKAuthorWrap>;

  /**
   * SEAL 결과 저장. 기존 항목 있으면 · 옛 buffer · zeroize 후 대체.
   *
   * wrap · signature · 저장 시 · caller 의 참조를 · 그대로 · 보관 (내부 사본 만
   * 들지 않음). Caller · 저장 이후 · 이 buffer 를 · 재사용하지 말 것.
   */
  setWrap(groupId: GroupId, wrap: Uint8Array, signature: Uint8Array): void;

  /** 캐시 조회. 없으면 null. side effect 없음. */
  getWrap(groupId: GroupId): CachedGroupKAuthorWrap | null;

  /** 특정 그룹 · 캐시 삭제 · zeroize. Alice 자석 뗌 · 방 나가기 시. */
  clearGroup(groupId: GroupId): void;

  /** 전체 wipe · signOut · BG 30s flush · 모듈 disconnect 시. */
  flushAll(): void;
}

export const useGroupKAuthorWrapCacheStore = create<GroupKAuthorWrapCacheState>((set, get) => ({
  cache: new Map(),

  setWrap(groupId, wrap, signature): void {
    const { cache } = get();
    const existing = cache.get(groupId);
    if (existing !== undefined) {
      zeroize(existing.wrap);
      zeroize(existing.signature);
    }
    const next = new Map(cache);
    next.set(groupId, { wrap, signature, updatedMs: Date.now() });
    set({ cache: next });
  },

  getWrap(groupId): CachedGroupKAuthorWrap | null {
    return get().cache.get(groupId) ?? null;
  },

  clearGroup(groupId): void {
    const { cache } = get();
    const existing = cache.get(groupId);
    if (existing === undefined) return;
    zeroize(existing.wrap);
    zeroize(existing.signature);
    const next = new Map(cache);
    next.delete(groupId);
    set({ cache: next });
  },

  flushAll(): void {
    const { cache } = get();
    for (const entry of cache.values()) {
      zeroize(entry.wrap);
      zeroize(entry.signature);
    }
    set({ cache: new Map() });
  },
}));
