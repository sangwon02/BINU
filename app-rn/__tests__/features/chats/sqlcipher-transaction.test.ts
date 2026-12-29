/**
 * SQLCipher DB 쓰기는 **키가 적용된 공유 커넥션**에서만 돌아야 한다.
 *
 * ⚠️ 회귀 방어(2026-07-28, 에뮬 로그로 확정): expo-sqlite 의
 * `withExclusiveTransactionAsync` 는 같은 파일에 **새 커넥션**을 열어 잠그는데, 그
 * 커넥션에는 `PRAGMA key` 가 적용되지 않는다. 그래서 암호화된 파일에서는 트랜잭션이
 * 통째로
 *   `Error code 26: file is not a database`
 * 로 실패한다. 호출부가 실패를 삼키고 있어 **채팅 목록 캐시와 일반채팅 메시지 캐시가
 * 조용히 하나도 저장되지 않았다** — 오프라인에서 목록이 늘 비던 진짜 원인.
 *
 * 이 스위트는 그 DB 를 흉내 낸다: exclusive 커넥션은 실패하고, 키가 적용된 공유
 * 커넥션의 트랜잭션만 성공한다. 저장이 성공해야 통과하므로, 누가 다시 exclusive 로
 * 되돌리면 여기서 걸린다.
 */

const mockRows: unknown[][] = [];
let mockExclusiveCalls = 0;

/** SQLCipher 파일을 키 없는 커넥션이 열었을 때 나는 실제 오류. */
const MOCK_NOT_A_DATABASE = 'Error code 26: file is not a database';

const mockDb = {
  execAsync: async () => {},
  closeAsync: async () => {},
  getFirstAsync: async () => ({ cipher_version: '4.5.5' }),
  getAllAsync: async (sql: string) => (/sqlite_master/i.test(sql) ? [] : mockRows),
  runAsync: async (sql: string, params: unknown[] = []) => {
    if (/DELETE FROM conversations_cache/i.test(sql)) mockRows.length = 0;
    else if (/INSERT OR REPLACE INTO conversations_cache/i.test(sql)) mockRows.push(params);
  },
  // 키 없는 전용 커넥션 — 실제 기기에서 나는 실패를 그대로 재현한다.
  withExclusiveTransactionAsync: async () => {
    mockExclusiveCalls += 1;
    throw new Error(MOCK_NOT_A_DATABASE);
  },
  withTransactionAsync: async (fn: () => Promise<void>) => {
    await fn();
  },
};

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => mockDb,
  deleteDatabaseAsync: async () => {},
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => 'dGVzdC1rZXk=',
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

import {
  SqliteConversationsCacheStore,
  persistableConversations,
} from '@/features/chats/conversations-cache-store';
import { withSecretDbTransaction } from '@/features/chats/secret-message-db';

import type { ConversationSummary } from '@/api/schemas/conversations';

function summary(over: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    conversation_id: 'c1',
    type: 'direct',
    participant_user_ids: [],
    unread_count: 0,
    ...over,
  } as ConversationSummary;
}

beforeEach(() => {
  mockRows.length = 0;
  mockExclusiveCalls = 0;
});

describe('SQLCipher 트랜잭션 규율', () => {
  it('채팅 목록 캐시 저장이 실제로 행을 남긴다(= exclusive 커넥션을 쓰지 않는다)', async () => {
    const store = new SqliteConversationsCacheStore();

    await store.replaceAll([
      summary({ conversation_id: 'c1' }),
      summary({ conversation_id: 'c2' }),
    ]);

    expect(mockRows).toHaveLength(2);
    // 키 없는 전용 커넥션은 단 한 번도 열지 않는다.
    expect(mockExclusiveCalls).toBe(0);
  });

  it('한 번의 쓰기 실패가 이후 쓰기를 막지 않는다(직렬화 큐가 끊기지 않는다)', async () => {
    await expect(
      withSecretDbTransaction(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const store = new SqliteConversationsCacheStore();
    await store.replaceAll([summary({ conversation_id: 'c3' })]);
    expect(mockRows).toHaveLength(1);
  });

  it('겹쳐 부른 트랜잭션이 서로 섞이지 않는다(순서대로 실행)', async () => {
    const order: string[] = [];
    const first = withSecretDbTransaction(async () => {
      order.push('start-1');
      await Promise.resolve();
      order.push('end-1');
    });
    const second = withSecretDbTransaction(async () => {
      order.push('start-2');
      order.push('end-2');
    });
    await Promise.all([first, second]);

    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
  });

  it('비밀방은 캐시에 넣지 않는다(무저장 철학)', () => {
    const kept = persistableConversations([
      summary({ conversation_id: 'n1', type: 'direct' }),
      summary({ conversation_id: 's1', type: 'secret' }),
      summary({ conversation_id: 'sg1', type: 'secret_group' }),
    ]);
    expect(kept.map((s) => s.conversation_id)).toEqual(['n1']);
  });
});
