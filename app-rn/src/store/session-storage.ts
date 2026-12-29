import * as SecureStore from 'expo-secure-store';

import type { LocalDataOwnerStorage, PersistedSession, SessionStorage } from './auth';

/**
 * Default SessionStorage backed by expo-secure-store (Keychain / Keystore). The
 * bearer token is sensitive, so it is never written to AsyncStorage/MMKV in
 * plaintext (CLAUDE.md §5). The whole session is stored as one small JSON value.
 */

const SESSION_KEY = 'binu.auth.session';

export const secureStoreSessionStorage: SessionStorage = {
  async load(): Promise<PersistedSession | null> {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedSession>;
      if (typeof parsed.token === 'string' && typeof parsed.username === 'string') {
        return {
          token: parsed.token,
          username: parsed.username,
          nickname:
            typeof parsed.nickname === 'string' && parsed.nickname.length > 0
              ? parsed.nickname
              : parsed.username,
          // legacy 세션에는 handle 이 없다 — undefined 로 두고, 최초 GET /me 응답으로 채운다.
          handle: typeof parsed.handle === 'string' ? parsed.handle : undefined,
        };
      }
      return null;
    } catch {
      return null;
    }
  },
  async save(session: PersistedSession): Promise<void> {
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
  },
  async clear(): Promise<void> {
    await SecureStore.deleteItemAsync(SESSION_KEY);
  },
};

/**
 * 로컬 데이터 주인(username) 기록. 세션 키와 **따로** 둔다 — 로그아웃은 세션만 지우고
 * 이 값은 남겨, 다음 로그인이 다른 계정인지 판정할 수 있게 한다(`LocalDataOwnerStorage`).
 */
const LOCAL_DATA_OWNER_KEY = 'binu.auth.local-data-owner';

export const secureStoreLocalDataOwnerStorage: LocalDataOwnerStorage = {
  async load(): Promise<string | null> {
    const raw = await SecureStore.getItemAsync(LOCAL_DATA_OWNER_KEY);
    return raw && raw.length > 0 ? raw : null;
  },
  async save(username: string): Promise<void> {
    await SecureStore.setItemAsync(LOCAL_DATA_OWNER_KEY, username);
  },
};
