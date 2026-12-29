/**
 * Option B · Secret Vault Opener · SQLCipher DB 오픈 팩토리.
 *
 * ## 스코프
 *
 * `bootstrapSecretModule` 이 · K_seal 로부터 · 파생한 · `VaultKeys` 를 · 받아 ·
 * **비밀 채팅 전용** 의 · Signal 스토어들 · 오픈:
 *   - `SessionStore` (Double Ratchet · Sender Chain state)  ← vaultKeys.ratchet
 *   - `PrekeyStore`  (SPK · OPK)                            ← vaultKeys.prekey
 *
 * 정상 채팅의 · `binu-normal-sessions.db` · `binu-normal-prekeys.db` 와 · 파일
 * 분리 · 논리 분리 · 서로 · 오염 없음.
 *
 * ## 왜 opener 인터페이스로 분리?
 *
 * 실기기 SQLCipher · Jest 는 · mock 필요. `defaultSecretVaultOpener()` 는 · Real
 * SQLCipher 를 · 여는 · 프로덕션 경로 · 테스트는 · fake opener 를 · 주입.
 */

import {
  InMemoryPrekeyStore,
  openSqlcipherPrekeyStoreWithSelfHeal,
  type PrekeyStore,
} from '@/crypto/normal/prekeys';
import {
  openSqlcipherSessionStoreWithSelfHeal,
  type SessionStore,
} from '@/crypto/normal/session-store';

import { hkdfSha256, ZERO_SALT_32 } from '@/crypto/normal/primitives';
import { useAuthStore } from '@/store/auth-store';
import {
  SqliteEpochMessageDatabase,
  type EpochMessageDatabase,
} from '@/features/chats/epoch/epoch-message-store';

import type { VaultKeys } from './k-seal-vault';

/**
 * 비밀 채팅 · 파일 이름. Phase 1 · normal-chat 과 · 분리 · 프로덕션 · 릴리스 시
 * · 마이그레이션 없이 · 새 DB 로 · 병행 실행.
 */
export const SECRET_SESSION_DB_NAME = 'binu-secret-sessions.db';
export const SECRET_PREKEY_DB_NAME = 'binu-secret-prekeys.db';

/**
 * Opener 가 · 반환하는 · 열린 벌트 · 핸들. `close()` 는 · 로그아웃 · 세션 종료
 * · 모듈 분리 등 · 앱 상위 이벤트에서 · 호출.
 */
export interface OpenedSecretVault {
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  epochDatabase?: EpochMessageDatabase;
  close(): Promise<void>;
}

/**
 * Opener 계약 · 실기기 (SQLCipher) · Jest fake · 둘 다 · 이 계약 구현.
 */
export type SecretVaultOpener = (vaultKeys: VaultKeys) => Promise<OpenedSecretVault>;

/**
 * 프로덕션 · Real · SQLCipher-backed opener. `openSqlcipherSessionStoreWithSelfHeal`
 * · `openSqlcipherPrekeyStoreWithSelfHeal` 재사용 (정상 채팅과 · 같은 · 자기 치
 * 유 로직).
 */
export function defaultSecretVaultOpener(): SecretVaultOpener {
  return async (vaultKeys: VaultKeys): Promise<OpenedSecretVault> => {
    const sessionStore = await openSqlcipherSessionStoreWithSelfHeal(
      vaultKeys.ratchet,
      SECRET_SESSION_DB_NAME,
    );
    let prekeyStore: PrekeyStore | null = null;
    let epochDatabase: EpochMessageDatabase | null = null;
    const closeStores = async () => {
      // Close every handle even if one close fails.
      const results = await Promise.allSettled([
        epochDatabase?.close(),
        (prekeyStore as { close?: () => Promise<void> } | null)?.close?.(),
        (sessionStore as { close?: () => Promise<void> }).close?.(),
      ]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    };
    try {
      prekeyStore = await openSqlcipherPrekeyStoreWithSelfHeal(
        vaultKeys.prekey,
        SECRET_PREKEY_DB_NAME,
      );
      const epochKey = hkdfSha256(vaultKeys.messages, ZERO_SALT_32, 'binu-secret-epoch-db-v1', 32);
      try {
        // No recreation on decryption failure: this DB holds irreplaceable body prekeys.
        epochDatabase = await SqliteEpochMessageDatabase.open(
          epochKey,
          useAuthStore.getState().username,
        );
      } finally {
        epochKey.fill(0);
      }
      return { sessionStore, prekeyStore, epochDatabase, close: closeStores };
    } catch (err) {
      await closeStores().catch(() => undefined);
      throw err;
    }
  };
}

/**
 * Fail-open · dev/Jest 안전 opener · SQLCipher 미활성 (Expo Go · Jest jsdom)
 * 에서도 · 파이프라인이 · 그럴듯하게 · 굴러가도록 · InMemoryPrekeyStore + fake
 * SessionStore. 프로덕션 · 절대 사용 금지.
 */
export function makeInMemorySecretVaultOpener(): SecretVaultOpener {
  return async (_vaultKeys: VaultKeys): Promise<OpenedSecretVault> => {
    const prekeyStore = new InMemoryPrekeyStore();
    const sessionStore: SessionStore = new FakeMemorySessionStore();
    return {
      sessionStore,
      prekeyStore,
      async close(): Promise<void> {
        // In-memory · 명시적 close · 불필요. 참조 폐기 시 · GC.
      },
    };
  };
}

/**
 * Jest 용 · 세션 상태 · 메모리 저장. `SessionStore` 계약 · 최소 구현.
 */
class FakeMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<
    string,
    import('@/crypto/normal/session-store').SessionState
  >();
  private readonly senderChains = new Map<
    string,
    import('@/crypto/normal/session-store').SenderChainState
  >();

  async loadSession(
    sessionId: string,
  ): Promise<import('@/crypto/normal/session-store').SessionState | null> {
    return this.sessions.get(sessionId) ?? null;
  }
  async saveSession(
    sessionId: string,
    state: import('@/crypto/normal/session-store').SessionState,
  ): Promise<void> {
    this.sessions.set(sessionId, state);
  }
  async deleteSession(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId);
  }
  async loadSenderChain(
    groupId: string,
  ): Promise<import('@/crypto/normal/session-store').SenderChainState | null> {
    return this.senderChains.get(groupId) ?? null;
  }
  async saveSenderChain(
    groupId: string,
    state: import('@/crypto/normal/session-store').SenderChainState,
  ): Promise<void> {
    this.senderChains.set(groupId, state);
  }
  async deleteSenderChain(groupId: string): Promise<void> {
    this.senderChains.delete(groupId);
  }
  async clear(): Promise<void> {
    this.sessions.clear();
    this.senderChains.clear();
  }
}
