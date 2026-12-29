/**
 * `crypto/normal/session-store` · 진입점
 *
 * Phase 1 세션 저장 · 방 타입별 백엔드 스왑 지점.
 *   • 인터페이스: `SessionState` · `SenderChainState` · `SessionStore`
 *   • 백엔드 (Phase 1): `SqlcipherSessionStore` (일반 채팅용)
 *   • 백엔드 (테스트/dev): `InMemorySessionStore`
 *   • 백엔드 (Phase 2 예정): `SealedSessionStore` (비밀 채팅용 · module_seal)
 *
 * ⚠️ 소비자는 · `SessionStore` 인터페이스만 · 사용.
 * ⚠️ 직접 SQLite/SQLCipher 접근 · 이 모듈 밖에선 · 금지 (session-store.ts 헤더 규율).
 */

export type { SenderChainState, SessionState, SessionStore } from './session-store';
export { InMemorySessionStore } from './in-memory-session-store';
export {
  NORMAL_SESSION_DB_NAME,
  SqlcipherSessionStore,
  deleteSqlcipherSessionDatabase,
  openSqlcipherSessionStoreWithSelfHeal,
} from './sqlcipher-session-store';
export {
  encodeSessionState,
  decodeSessionState,
  encodeSenderChainState,
  decodeSenderChainState,
} from './serialization';
