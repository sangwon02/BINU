/**
 * App-wide `NormalGroupStore` singleton · Phase 1 M9 · B3
 *
 * 컴포넌트 · hook 은 · 이 singleton 을 · import 해서 · 사용. 테스트는 ·
 * `createNormalGroupStore()` 로 · 새 인스턴스를 · 만들어 · 격리.
 */

import {
  InMemoryNormalGroupMessageDao,
  deleteNormalGroupDatabase,
  sqliteNormalGroupMessageDaoIfEncrypted,
  type NormalGroupMessageDao,
} from './normal-group-message-db';
import { ROOM_PAGE_SIZE } from './message-page';
import { createNormalGroupStore } from './normal-group-store';

/** 앱 전역 · zustand 인스턴스. */
// 쪽 단위로 읽는다 — 쌓인 방을 통째로 올려 그리지 않게 (`message-page`).
export const useNormalGroupStore = createNormalGroupStore({ pageSize: ROOM_PAGE_SIZE });

let lifecycleTail: Promise<void> = Promise.resolve();

function serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const result = lifecycleTail.then(operation, operation);
  lifecycleTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * DAO 부트스트랩 · 성공한 backend (SQLCipher 활성 or fallback) 을 · store 에 주입.
 * idempotent · 여러 번 호출되면 · 이미 열린 DAO 를 재사용한다.
 */
export function bindNormalGroupDao(options?: {
  preferInMemory?: boolean;
}): Promise<NormalGroupMessageDao> {
  return serializeLifecycle(async () => {
    const existing = useNormalGroupStore.getState().dao;
    if (existing !== null) return existing;

    let dao: NormalGroupMessageDao | null = null;
    if (options?.preferInMemory !== true) dao = await sqliteNormalGroupMessageDaoIfEncrypted();
    if (dao === null) {
      dao = new InMemoryNormalGroupMessageDao();
      await dao.open();
    }
    useNormalGroupStore.getState().bind(dao);
    return dao;
  });
}

/**
 * Logout wipe: rows 를 · 먼저 · 비우고 · encrypted DB 파일 자체를 · 지운다.
 * `secret-message-store-instance.ts::purgeSecretPersistence` 와 · 동일 규율.
 */
export function purgeNormalGroupPersistence(): Promise<void> {
  return serializeLifecycle(async () => {
    const dao = useNormalGroupStore.getState().dao;
    if (dao !== null) {
      await useNormalGroupStore
        .getState()
        .deleteAllForLogout()
        .catch(() => {
          // best-effort
        });
      await dao.close().catch(() => {
        // best-effort
      });
      useNormalGroupStore.setState({ dao: null });
    }
    await deleteNormalGroupDatabase();
  });
}
