import { conversationsCacheStore } from './conversations-cache-store';
import { deleteSecretDatabase, sqliteStoreIfEncrypted } from './secret-message-db';
import { FailClosedSecretMessageStore, type SecretMessageStore } from './secret-message-store';
import { normalMessageStore } from './normal-message-store';

/**
 * App-wide secret-message store. Fail-closed: it persists to the SQLCipher DB
 * ONLY when SQLCipher is actually active (verified at runtime); on a build
 * without it, secret messages stay in memory rather than landing on an
 * unencrypted disk. Screens import this; tests use the stores directly.
 */
export const secretMessageStore: SecretMessageStore = new FailClosedSecretMessageStore(
  sqliteStoreIfEncrypted,
);

/**
 * Logout wipe of the persisted layer: drop all rows (1:1 + 그룹 + 일반 채팅
 * 캐시 + 채팅 목록 캐시), then delete the encrypted DB file + the per-install
 * SQLCipher key so no prior-user ciphertext, metadata, or plaintext cache
 * survives at rest (shared-device exposure). Called from logout.
 */
export async function purgeSecretPersistence(): Promise<void> {
  // Row-drop 은 단계별 best-effort — 어느 한 clearAll 이 실패해도 가장 중요한
  // 방어선인 파일+키 삭제(deleteSecretDatabase)에는 반드시 도달해야 한다.
  await secretMessageStore.clearAll().catch(() => {});
  // Legacy secretGroupMessageStore 는 P2-E 착수 시 폐기됨 (비밀 그룹은 정상 그룹
  // + K_author 재봉인 층으로 재구현) · 별도 wipe 불필요.
  await normalMessageStore.clearAll().catch(() => {});
  await conversationsCacheStore.clearAll().catch(() => {});
  await deleteSecretDatabase();
}
