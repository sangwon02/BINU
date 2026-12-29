/**
 * Option B · Secret Vault · Zustand store · 열린 세션/prekey 스토어 · 앱 전역.
 *
 * Bootstrap 완료 후 · SessionStore + PrekeyStore 를 · 이 store 에 · 게시. Signal
 * 파이프라인 (Slice 6) 이 · 소비.
 *
 * ## 라이프사이클
 *
 * - `open(vaultKeys, opener?)` · Bootstrap 후 · 호출. opener 는 · 기본으로 ·
 *   `defaultSecretVaultOpener()` (프로덕션 SQLCipher). 테스트는 · 다른 opener 주입.
 * - `close()` · 로그아웃 · module_off · 앱 종료 시 · 호출. 스토어 참조 · null 로.
 * - Idempotent · 두 번 open 호출 시 · 두 번째는 · 이미 · opened 면 · noop.
 */

import { create } from 'zustand';

import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';

import type { EpochMessageDatabase } from '@/features/chats/epoch/epoch-message-store';

import type { VaultKeys } from './k-seal-vault';
import {
  defaultSecretVaultOpener,
  type OpenedSecretVault,
  type SecretVaultOpener,
} from './secret-vault-opener';

export type SecretVaultPhase = 'closed' | 'opening' | 'open' | 'error';

export interface SecretVaultState {
  phase: SecretVaultPhase;
  sessionStore: SessionStore | null;
  prekeyStore: PrekeyStore | null;
  epochDatabase: EpochMessageDatabase | null;
  error: string | null;

  /**
   * VaultKeys 로 · 세션 · Prekey 스토어 · 열기. opener 는 · 기본 프로덕션 · 테
   * 스트에서 · 주입.
   *
   * @returns 열린 · 스토어 참조 (내부 · getState() 로도 · 조회 가능).
   */
  open(
    vaultKeys: VaultKeys,
    opener?: SecretVaultOpener,
  ): Promise<{ sessionStore: SessionStore; prekeyStore: PrekeyStore }>;

  /**
   * 열린 벌트 · 닫기. `close()` 는 · opener 가 · 준 · `OpenedSecretVault.close`
   * 를 · 호출 (필요 시 · SQLCipher · 연결 종료).
   */
  close(): Promise<void>;

  /** phase='error' → 'closed' 로 · 리셋. 재시도 준비. */
  clearError(): void;
}

export const useSecretVaultStore = create<SecretVaultState>((set, get) => {
  let opened: OpenedSecretVault | null = null;
  let revision = 0;

  return {
    phase: 'closed',
    sessionStore: null,
    prekeyStore: null,
    epochDatabase: null,
    error: null,

    async open(
      vaultKeys,
      opener,
    ): Promise<{ sessionStore: SessionStore; prekeyStore: PrekeyStore }> {
      const current = get();
      if (
        current.phase === 'open' &&
        current.sessionStore !== null &&
        current.prekeyStore !== null
      ) {
        // 이미 · 열림 · idempotent · 그대로 반환.
        return {
          sessionStore: current.sessionStore,
          prekeyStore: current.prekeyStore,
        };
      }
      if (current.phase === 'opening') throw new Error('secret_vault_open_in_progress');
      const requestedRevision = ++revision;
      set({ phase: 'opening', error: null });
      try {
        const factory = opener ?? defaultSecretVaultOpener();
        const result = await factory(vaultKeys);
        if (requestedRevision !== revision) {
          await result.close().catch(() => undefined);
          throw new Error('secret_vault_open_cancelled');
        }
        opened = result;
        set({
          phase: 'open',
          sessionStore: result.sessionStore,
          prekeyStore: result.prekeyStore,
          epochDatabase: result.epochDatabase ?? null,
          error: null,
        });
        return {
          sessionStore: result.sessionStore,
          prekeyStore: result.prekeyStore,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (requestedRevision === revision) set({ phase: 'error', error: message });
        throw err;
      }
    },

    async close(): Promise<void> {
      revision += 1;
      const previous = opened;
      opened = null;
      // Remove live handles immediately; a slow close/open must not republish them.
      set({
        phase: 'closed',
        sessionStore: null,
        prekeyStore: null,
        epochDatabase: null,
        error: null,
      });
      await previous?.close().catch(() => undefined);
    },

    clearError(): void {
      if (get().phase === 'error') set({ phase: 'closed', error: null });
    },
  };
});
