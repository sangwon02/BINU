/**
 * InMemorySessionStore · testing/dev backend (PROTOCOL_SPEC § 14.2)
 *
 * SqlcipherSessionStore 와 · 인터페이스 동일 · 프로세스 재시작 시 사라짐.
 * Double Ratchet · Sender Keys 단위 테스트 · Jest 환경 기본 백엔드.
 *
 * ⚠️ save/load 는 deep-copy · 호출자가 저장된 상태 mutate 하는 사고 방지.
 * ⚠️ delete 는 · best-effort zeroize · in-memory 잔여 최소화 (T-APP-2).
 */

import {
  cloneSenderChainState,
  cloneSessionState,
  zeroizeSenderChainState,
  zeroizeSessionState,
} from './serialization';
import type { SenderChainState, SessionState, SessionStore } from './session-store';

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionState>();
  private readonly senderChains = new Map<string, SenderChainState>();

  async saveSession(sessionId: string, state: SessionState): Promise<void> {
    // 기존 상태를 · 새 상태로 덮어쓰기 전에 · 잔여 zeroize.
    const existing = this.sessions.get(sessionId);
    if (existing) {
      zeroizeSessionState(existing);
    }
    this.sessions.set(sessionId, cloneSessionState(state));
  }

  async loadSession(sessionId: string): Promise<SessionState | null> {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return null;
    // 호출자에게는 · 항상 복사본 · 저장본 참조 유출 방지.
    return cloneSessionState(state);
  }

  async deleteSession(sessionId: string): Promise<void> {
    const state = this.sessions.get(sessionId);
    if (state === undefined) return;
    zeroizeSessionState(state);
    this.sessions.delete(sessionId);
  }

  async saveSenderChain(groupId: string, state: SenderChainState): Promise<void> {
    const existing = this.senderChains.get(groupId);
    if (existing) {
      zeroizeSenderChainState(existing);
    }
    this.senderChains.set(groupId, cloneSenderChainState(state));
  }

  async loadSenderChain(groupId: string): Promise<SenderChainState | null> {
    const state = this.senderChains.get(groupId);
    if (state === undefined) return null;
    return cloneSenderChainState(state);
  }

  async deleteSenderChain(groupId: string): Promise<void> {
    const state = this.senderChains.get(groupId);
    if (state === undefined) return;
    zeroizeSenderChainState(state);
    this.senderChains.delete(groupId);
  }

  async listSessionIds(): Promise<string[]> {
    return [...this.sessions.keys()];
  }

  async listSenderChainGroupIds(): Promise<string[]> {
    return [...this.senderChains.keys()];
  }

  /**
   * ⚠️ TEST/DEV ONLY · 전체 wipe · 테스트 격리용.
   * 프로덕션 로직에서 · 이 API 를 · 절대 · 부르지 마시오.
   */
  _testClearAll(): void {
    for (const state of this.sessions.values()) {
      zeroizeSessionState(state);
    }
    for (const state of this.senderChains.values()) {
      zeroizeSenderChainState(state);
    }
    this.sessions.clear();
    this.senderChains.clear();
  }
}
