/**
 * App-wide `NormalSignalMessageStore` singleton · Phase 1 M9 · B2
 *
 * 컴포넌트 · hook 은 · 이 singleton 을 · import 해서 · 사용. 테스트는 ·
 * `createNormalSignalMessageStore()` 로 · 새 인스턴스를 · 만들어 · 격리.
 *
 * `bindNormalSignalMessageDao()` 은 · 앱 부트스트랩(_layout.tsx) 이 · SQLCipher
 * 검증을 · 통과한 · DAO 를 · 주입. 실패(vanilla SQLite 등)면 · in-memory DAO 로
 * · fail-close. 이 파일은 · store 인스턴스만 · 노출하고 · fail-close 판정은 ·
 * 부트스트랩에 · 맡긴다 (테스트에서 · 결정성).
 */

import {
  InMemoryNormalMessageDao,
  deleteNormalMessageDatabase,
  sqliteNormalMessageDaoIfEncrypted,
  type NormalMessageDao,
} from './normal-message-db';
import { ROOM_PAGE_SIZE } from './message-page';
import { createNormalSignalMessageStore } from './normal-signal-message-store';

/** 앱 전역 · zustand 인스턴스. `useNormalSignalMessageStore.getState()` 로 접근. */
// 쪽 단위로 읽는다 — 쌓인 방을 통째로 올려 그리지 않게 (`message-page`).
export const useNormalSignalMessageStore = createNormalSignalMessageStore({
  pageSize: ROOM_PAGE_SIZE,
});

// expo-sqlite may reuse a native connection for the same file. Bind and logout
// purge must not race, and a second bind must not replace an open DAO.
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
 *
 * `preferInMemory` : 강제로 · in-memory DAO 사용 (테스트 · CI · SQLCipher 비활성
 * 빌드 진단용). 프로덕션은 · 지정 없이 호출.
 */
export function bindNormalSignalMessageDao(options?: {
  preferInMemory?: boolean;
}): Promise<NormalMessageDao> {
  return serializeLifecycle(async () => {
    const existing = useNormalSignalMessageStore.getState().dao;
    if (existing !== null) return existing;

    let dao: NormalMessageDao | null = null;
    if (options?.preferInMemory !== true) dao = await sqliteNormalMessageDaoIfEncrypted();
    if (dao === null) {
      dao = new InMemoryNormalMessageDao();
      await dao.open();
    }
    useNormalSignalMessageStore.getState().bind(dao);
    return dao;
  });
}

/**
 * Logout wipe: rows 를 · 먼저 · 비우고 · encrypted DB 파일 자체를 · 지운다.
 * `crypto-store.reset()` 이 · session-store master key 를 · 지우면 · 다음
 * 세션에서 · 새 master 로 · fresh DB 파일이 만들어지지만 · 이전 파일이 · 그대로
 * 남아있으면 · shared-device exposure 여지가 남으므로 · 여기서 · 명시적으로 · 삭제.
 *
 * best-effort 단계별 실행 — DAO wipe 가 · 실패해도 · 파일 삭제까지는 · 반드시
 * 도달한다 (`secret-message-store-instance.ts::purgeSecretPersistence` 와 · 동일 규율).
 */
export function purgeNormalSignalPersistence(): Promise<void> {
  return serializeLifecycle(async () => {
    const dao = useNormalSignalMessageStore.getState().dao;
    if (dao !== null) {
      await useNormalSignalMessageStore
        .getState()
        .deleteAllForLogout()
        .catch(() => {
          // best-effort
        });
      await dao.close().catch(() => {
        // best-effort
      });
      useNormalSignalMessageStore.setState({ dao: null });
    }
    await deleteNormalMessageDatabase();
  });
}
