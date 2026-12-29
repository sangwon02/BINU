/**
 * 3초펑 예약 · **앱을 껐다 켜도 살아남는가**.
 *
 * 이 파일이 지키는 계약은 하나다: 앱이 꺼져 있던 사이에 만료된 메시지는
 * 되살아나면 안 된다. `setTimeout` 만 쓰던 시절엔 재부팅이 곧 사면이었다.
 *
 * SecureStore 는 in-memory fake 로 교체 (Jest 환경에서 실 SecureStore 접근 불가).
 * 저장소 4종은 `deleteMessage` 만 기록하는 스파이로 교체 — 여기서 검증할 것은
 * "언제 지우기로 했는가" 지 SQLCipher 동작이 아니다.
 */

const mockSecureStoreMap = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: (key: string) => Promise.resolve(mockSecureStoreMap.get(key) ?? null),
  setItemAsync: (key: string, value: string) => {
    mockSecureStoreMap.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    mockSecureStoreMap.delete(key);
    return Promise.resolve();
  },
}));

const deleted: { conversationId: string; messageId: string }[] = [];

function mockFakeStore() {
  return {
    getState: () => ({
      deleteMessage: (conversationId: string, messageId: string) => {
        deleted.push({ conversationId, messageId });
        return Promise.resolve();
      },
    }),
  };
}

jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  useNormalSignalMessageStore: mockFakeStore(),
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  useSecretSignalMessageStore: mockFakeStore(),
  bindSecretSignalMessageDao: jest.fn(),
}));
jest.mock('@/features/chats/normal-group-store-instance', () => ({
  useNormalGroupStore: mockFakeStore(),
}));
jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  useSecretGroupMessageStore: mockFakeStore(),
}));

import {
  cancelAllTtl,
  cancelTtlForConversation,
  hydrateTtlSchedule,
  isTtlMessage,
  pendingTtlCount,
  rememberTtl,
  scheduleTtlDelete,
  scheduledTtlCount,
  startTtlForRead,
} from '@/features/chats/ttl-schedule';

const STORAGE_KEY = 'binu.chats.ttl-schedule';

/** 저장 키 구분자 — ttl-schedule.ts 와 같은 값이어야 한다 (U+001F). */
const SEP = String.fromCharCode(31);

/** persist() 는 fire-and-forget 이라 microtask 한 바퀴를 돌려준다. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  cancelAllTtl();
  mockSecureStoreMap.clear();
  deleted.length = 0;
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('TTL 예약 · 저장', () => {
  it('예약하면 절대 만료 시각이 SecureStore 에 남는다', async () => {
    scheduleTtlDelete('bobb', 'msg-1', 3, 1_000_000);
    await settle();
    const raw = mockSecureStoreMap.get(STORAGE_KEY);
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw as string) as { due: Record<string, number> };
    expect(Object.values(parsed.due)).toEqual([1_003_000]);
  });

  it('안 읽은 것은 초만 기억하고 카운트는 시작하지 않는다', async () => {
    rememberTtl('bobb', 'msg-1', 5);
    await settle();
    expect(scheduledTtlCount()).toBe(0);
    expect(pendingTtlCount()).toBe(1);

    // 방을 열면 그때부터 센다 — 그룹 "각자 읽은 시점" 규율이 여기서 나온다.
    startTtlForRead('bobb', 2_000_000);
    expect(scheduledTtlCount()).toBe(1);
    expect(pendingTtlCount()).toBe(0);
  });

  it('같은 메시지를 두 번 걸어도 먼저 것이 이긴다', async () => {
    scheduleTtlDelete('bobb', 'msg-1', 3, 1_000_000);
    scheduleTtlDelete('bobb', 'msg-1', 60, 1_000_000);
    await settle();
    const parsed = JSON.parse(mockSecureStoreMap.get(STORAGE_KEY) as string) as {
      due: Record<string, number>;
    };
    expect(Object.values(parsed.due)).toEqual([1_003_000]);
  });
});

describe('TTL 예약 · 부팅 복원', () => {
  it('앱이 꺼져 있던 사이 만료된 것은 부팅 즉시 지운다', async () => {
    scheduleTtlDelete('bobb', 'msg-1', 3, 1_000_000);
    await settle();

    // 앱 종료 = 런타임 타이머 소멸. 저장본만 남긴다.
    cancelAllTtl();
    const saved = JSON.stringify({ due: { [`bobb${SEP}msg-1`]: 1_003_000 }, unread: {} });
    mockSecureStoreMap.set(STORAGE_KEY, saved);
    deleted.length = 0;

    // 한참 뒤에 다시 켠다.
    await hydrateTtlSchedule(9_999_999);
    expect(deleted).toContainEqual({ conversationId: 'bobb', messageId: 'msg-1' });
  });

  it('아직 안 지난 것은 남은 시간만큼 다시 건다', async () => {
    mockSecureStoreMap.set(
      STORAGE_KEY,
      JSON.stringify({ due: { [`bobb${SEP}msg-2`]: 1_010_000 }, unread: {} }),
    );
    await hydrateTtlSchedule(1_000_000);
    expect(deleted).toHaveLength(0);
    expect(scheduledTtlCount()).toBe(1);

    jest.advanceTimersByTime(10_000);
    await settle();
    expect(deleted).toContainEqual({ conversationId: 'bobb', messageId: 'msg-2' });
  });

  it('안 읽은 대기분도 복원된다', async () => {
    mockSecureStoreMap.set(
      STORAGE_KEY,
      JSON.stringify({ due: {}, unread: { [`sg_abcdef12${SEP}msg-3`]: 5 } }),
    );
    await hydrateTtlSchedule(1_000_000);
    expect(pendingTtlCount()).toBe(1);
    startTtlForRead('sg_abcdef12', 1_000_000);
    expect(scheduledTtlCount()).toBe(1);
  });

  it('저장본이 깨져 있어도 부팅을 막지 않는다', async () => {
    mockSecureStoreMap.set(STORAGE_KEY, '{not json');
    await expect(hydrateTtlSchedule(1_000_000)).resolves.toBeUndefined();
    expect(scheduledTtlCount()).toBe(0);
  });
});

describe('TTL 예약 · 정리', () => {
  it('방을 나가면 그 방 예약만 사라진다', async () => {
    scheduleTtlDelete('bobb', 'msg-1', 30, 1_000_000);
    scheduleTtlDelete('carol', 'msg-2', 30, 1_000_000);
    rememberTtl('bobb', 'msg-3', 30);
    await settle();

    cancelTtlForConversation('bobb');
    expect(scheduledTtlCount()).toBe(1);
    expect(pendingTtlCount()).toBe(0);

    jest.advanceTimersByTime(60_000);
    await settle();
    // carol 만 남는다. 한 건이 두 번 찍히는 건 정상 — 1:1 은 어느 저장소인지
    // 알 수 없어 일반/비밀 양쪽을 치고, 없는 행 삭제는 no-op 이다.
    expect(deleted.map((d) => d.conversationId)).toEqual(['carol', 'carol']);
    expect(deleted.some((d) => d.conversationId === 'bobb')).toBe(false);
  });

  it('로그아웃하면 저장본까지 비운다 — 다음 유저가 물려받으면 안 된다', async () => {
    scheduleTtlDelete('bobb', 'msg-1', 30, 1_000_000);
    await settle();
    expect(mockSecureStoreMap.has(STORAGE_KEY)).toBe(true);

    cancelAllTtl();
    await settle();
    expect(mockSecureStoreMap.has(STORAGE_KEY)).toBe(false);
    expect(scheduledTtlCount()).toBe(0);
  });
});

/**
 * 3초펑 메시지인가 — 동기 조회 (2026-10-31). 받은 3초펑은 껍질을 벗겨 저장하므로 메뉴의 '댓글' 이
 * 본문 대신 이 예약을 본다(`canCommentOn`).
 */
describe('TTL 예약 · 3초펑 메시지인가', () => {
  it('받고 아직 안 읽은 것 · 카운트 중인 것은 3초펑이다', () => {
    rememberTtl('bobb', 'msg-in', 3);
    scheduleTtlDelete('bobb', 'msg-out', 3, 1_000_000);
    expect(isTtlMessage('bobb', 'msg-in')).toBe(true);
    expect(isTtlMessage('bobb', 'msg-out')).toBe(true);
    // 읽어서 카운트가 시작돼도 그대로다.
    startTtlForRead('bobb', 1_000_000);
    expect(isTtlMessage('bobb', 'msg-in')).toBe(true);
  });

  it('예약이 없는 메시지 · 다른 방의 같은 id · 빈 값은 아니다', () => {
    rememberTtl('bobb', 'msg-in', 3);
    expect(isTtlMessage('bobb', 'msg-plain')).toBe(false);
    expect(isTtlMessage('carol', 'msg-in')).toBe(false);
    expect(isTtlMessage('', 'msg-in')).toBe(false);
    expect(isTtlMessage('bobb', '')).toBe(false);
  });

  it('지워지거나(시간이 다 됨) 방을 나가면 더는 3초펑이 아니다', async () => {
    scheduleTtlDelete('bobb', 'msg-1', 3, Date.now());
    rememberTtl('carol', 'msg-2', 3);
    jest.advanceTimersByTime(3_000);
    await settle();
    expect(isTtlMessage('bobb', 'msg-1')).toBe(false);
    cancelTtlForConversation('carol');
    expect(isTtlMessage('carol', 'msg-2')).toBe(false);
  });
});
