/**
 * 메시지 리액션 (공감) · 부트스트랩 helper. SQLCipher DAO open · 실패 시 in-memory
 * fallback · store 에 주입. `_layout.tsx` 가 · 앱 부트 시점에 · 한번 호출.
 */

import {
  InMemoryMessageReactionsDao,
  deleteMessageReactionsDatabase,
  sqliteMessageReactionsDaoIfEncrypted,
  type MessageReactionsDao,
} from './message-reactions-db';
import { useMessageReactionsStore } from './message-reactions-store';

let lifecycleTail: Promise<void> = Promise.resolve();
let bound = false;

function serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const result = lifecycleTail.then(operation, operation);
  lifecycleTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function bindMessageReactionsDao(options?: {
  preferInMemory?: boolean;
}): Promise<MessageReactionsDao> {
  return serializeLifecycle(async () => {
    if (bound) return useMessageReactionsStore.getState().dao;
    let dao: MessageReactionsDao | null = null;
    if (options?.preferInMemory !== true) dao = await sqliteMessageReactionsDaoIfEncrypted();
    if (dao === null) {
      dao = new InMemoryMessageReactionsDao();
      await dao.open();
    }
    await useMessageReactionsStore.getState().setDao(dao);
    bound = true;
    return dao;
  });
}

/**
 * Logout · rows wipe · DAO close · 파일 삭제. best-effort · 로그아웃 후 · 다음
 * 세션에서 · 새 master 로 · fresh DB 재생성.
 */
export function purgeMessageReactionsPersistence(): Promise<void> {
  return serializeLifecycle(async () => {
    const state = useMessageReactionsStore.getState();
    try {
      await state.wipeAll();
    } catch {
      // best-effort
    }
    try {
      await state.dao.close();
    } catch {
      // best-effort
    }
    bound = false;
    await deleteMessageReactionsDatabase();
  });
}
