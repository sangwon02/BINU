/**
 * 비밀 1:1 · "방장 각자 생성" 방 기록 스토어 (task #14 · B1).
 *
 * 이 스토어가 지키는 계약:
 *   - noteStarted 멱등 — 개설(D1)·신호(D2)·수신 폴백(A1) 세 경로가 같은 방에
 *     겹쳐 들어와도 첫 기록이 유지된다.
 *   - 레코드는 **방 id → {createdBy, createdAt, peer}** — 방 축에서는 키가 해시라
 *     상대를 되꺼낼 수 없어 `peer` 를 반드시 같이 남겨야 한다.
 *   - persist 는 반드시 hydrate 이후 — 전체 맵 통째 쓰기라, hydrate 전 상태로
 *     쓰면 이전 세션의 방 기록이 통째로 날아간다.
 *   - markDeleted/clearAll 대칭 정리 — 지운 방은 표식으로 남아 신호로는 안 되살아나고
 *     (markDeleted · 2026-10-20 · 예전 remove), 로그아웃은 다음 계정 세션에 이전 계정의
 *     상대 목록이 남지 않게 표식까지 통째로 지운다 (clearAll).
 *   - 옛 peer 축 파일(v1)은 hydrate 때 **지운다** — 그 레코드는 상대를 모르므로
 *     목록에 열리지 않는 빈 행이 된다.
 *
 * ⚠️ 이번 단계에서는 roomId 자리에 여전히 peerUserId 가 들어간다 (값 무변화).
 * 그래서 아래 테스트도 두 자리에 같은 값을 넣는다.
 */

jest.mock('expo-secure-store', () => {
  const storage = new Map<string, string>();
  return {
    __storage: storage,
    getItemAsync: jest.fn(async (key: string) => storage.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      storage.delete(key);
    }),
  };
});

// 로그아웃 wipe 경로(purgeSecretSignalPersistence)가 통과하는 SQLCipher DAO 층은
// 이 스위트의 관심사가 아니다 — expo-sqlite import 없이 무해한 stub 으로 세운다.
jest.mock('@/features/chats/secret-signal-message-db', () => ({
  InMemorySecretSignalMessageDao: class {},
  sqliteSecretSignalMessageDaoIfEncrypted: jest.fn(async () => null),
  deleteSecretSignalMessageDatabase: jest.fn(async () => undefined),
  SecretSignalInsertError: class extends Error {},
}));

// eslint-disable-next-line import/first
import * as SecureStore from 'expo-secure-store';

// eslint-disable-next-line import/first
import { useBlastedRoomsStore } from '@/features/chats/blasted-rooms-store';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  isSecretRoomDeleted,
  peerOwnedRooms,
  predatesSecretRoomDeletion,
  SECRET_ROOM_DELETION_SKEW_MS,
  SECRET_ROOM_TOMBSTONE_TTL_MS,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { purgeSecretSignalPersistence } from '@/features/chats/secret-signal-message-store-instance';

const STORAGE_KEY = 'binu.chats.secret-peer-conversations.v2';
const LEGACY_STORAGE_KEY = 'binu.chats.secret-peer-conversations';

const mockStorage = (SecureStore as unknown as { __storage: Map<string, string> }).__storage;

/** 이번 단계의 호출 모양 — roomId 자리에 peer 를 그대로 넣는다 (값 무변화). */
function start(peer: string, createdBy: string): void {
  useSecretPeerConversationsStore.getState().noteStarted({ roomId: peer, peer, createdBy });
}

/** persist 체인(hydrate await + setItemAsync)이 정착할 때까지 태스크 큐를 비운다. */
async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  mockStorage.clear();
  __resetSecretPeerConversationsStore();
  useBlastedRoomsStore.getState().reset();
});

describe('useSecretPeerConversationsStore · noteStarted', () => {
  it('방 시작을 기록하고 SecureStore 에 persist 한다', async () => {
    start('bob', 'alice');
    await flushAsync();

    const record = useSecretPeerConversationsStore.getState().records['bob'];
    expect(record?.createdBy).toBe('alice');
    expect(record?.peer).toBe('bob');
    expect(record?.createdAt).toBeGreaterThan(0);

    const persisted = JSON.parse(mockStorage.get(STORAGE_KEY) ?? '{}') as Record<
      string,
      { createdBy: string; peer: string }
    >;
    expect(persisted['bob']).toMatchObject({ createdBy: 'alice', peer: 'bob' });
  });

  it('멱등 — 두 번째 호출은 첫 기록(createdBy·createdAt)을 건드리지 않는다', async () => {
    start('bob', 'alice');
    const first = useSecretPeerConversationsStore.getState().records['bob'];
    // 다른 경로(수신 폴백)가 다른 createdBy 로 겹쳐 들어와도 유지.
    start('bob', 'bob');
    await flushAsync();

    expect(useSecretPeerConversationsStore.getState().records['bob']).toBe(first);
  });

  it('빈 roomId·peer·createdBy 는 무시한다', () => {
    const store = useSecretPeerConversationsStore.getState();
    store.noteStarted({ roomId: '', peer: 'bob', createdBy: 'alice' });
    store.noteStarted({ roomId: 'bob', peer: '', createdBy: 'alice' });
    store.noteStarted({ roomId: 'bob', peer: 'bob', createdBy: '' });
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
  });
});

describe('peerOwnedRooms · 소유권 재발신 대상', () => {
  it('상대가 방장인 방만 고른다', () => {
    start('alice', 'alice'); // 상대가 연/보낸 방.
    start('carol', 'me'); // 내가 연 방.

    expect(peerOwnedRooms(useSecretPeerConversationsStore.getState().records)).toEqual([
      { roomId: 'alice', peer: 'alice' },
    ]);
  });

  it('판별 축은 키가 아니라 레코드의 peer 다 (방 축에서 키는 해시)', () => {
    // 방 축이 값으로 들어온 뒤의 모양을 미리 넣어 본다 — 키가 상대 이름이 아니어도
    // 판별이 성립해야 한다. 옛 `createdBy === key` 규칙이면 여기서 빈 배열이 된다.
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: {
        sd_deadbeef: { createdBy: 'alice', createdAt: 1, peer: 'alice' },
        sd_cafebabe: { createdBy: 'me', createdAt: 2, peer: 'alice' },
      },
    });

    expect(peerOwnedRooms(useSecretPeerConversationsStore.getState().records)).toEqual([
      { roomId: 'sd_deadbeef', peer: 'alice' },
    ]);
  });

  it('지운 손님 방은 다시 알리지 않는다 (2026-10-20) — 상대 기기에 빈 방이 되살아난다', () => {
    start('alice', 'alice');
    start('dave', 'dave');
    useSecretPeerConversationsStore.getState().markDeleted('alice');

    expect(peerOwnedRooms(useSecretPeerConversationsStore.getState().records)).toEqual([
      { roomId: 'dave', peer: 'dave' },
    ]);
  });
});

describe('useSecretPeerConversationsStore · hydrate (재시작 복원)', () => {
  it('이전 세션의 기록이 hydrate 로 복원된다', async () => {
    start('bob', 'alice');
    await flushAsync();

    // 앱 재시작 시뮬레이션 — 메모리만 리셋, SecureStore 파일은 유지.
    __resetSecretPeerConversationsStore();
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});

    await useSecretPeerConversationsStore.getState().hydrate();
    const record = useSecretPeerConversationsStore.getState().records['bob'];
    expect(record?.createdBy).toBe('alice');
    expect(record?.peer).toBe('bob');
    expect(useSecretPeerConversationsStore.getState().hydrated).toBe(true);
  });

  it('옛 peer 축 파일(v1)은 읽지 않고 지운다 — 열리지 않는 빈 행 방지', async () => {
    // v1 레코드는 키가 username 이고 peer 필드가 없다. 방 축으로 해석하면 상대를
    // 알 수 없어 제목도 라우팅도 못 만든다.
    mockStorage.set(
      LEGACY_STORAGE_KEY,
      JSON.stringify({ bob: { createdBy: 'bob', createdAt: 111 } }),
    );

    await useSecretPeerConversationsStore.getState().hydrate();
    await flushAsync();

    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(mockStorage.has(LEGACY_STORAGE_KEY)).toBe(false);
  });

  it('peer 없는 손상 레코드는 그 항목만 버린다', async () => {
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({
        bob: { createdBy: 'alice', createdAt: 111 }, // peer 누락 · 버린다.
        carol: { createdBy: 'me', createdAt: 222, peer: 'carol' },
      }),
    );
    await useSecretPeerConversationsStore.getState().hydrate();

    const records = useSecretPeerConversationsStore.getState().records;
    expect(records['bob']).toBeUndefined();
    expect(records['carol']?.peer).toBe('carol');
  });

  it('hydrate 전에 기록된 방이 있어도 persist 가 이전 세션 기록을 지우지 않는다', async () => {
    // 이전 세션: old 기록.
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({ old: { createdBy: 'old', createdAt: 111, peer: 'old' } }),
    );

    // 새 세션: hydrate 완료 전에 noteStarted 가 먼저 들어온다 (부트 직후 신호 수신).
    start('new', 'me');
    await flushAsync();

    const records = useSecretPeerConversationsStore.getState().records;
    expect(records['old']?.createdBy).toBe('old');
    expect(records['new']?.createdBy).toBe('me');

    // persist 파일에도 둘 다 남는다 — 전체 맵 통째 쓰기가 hydrate 를 기다린 증거.
    const persisted = JSON.parse(mockStorage.get(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    expect(Object.keys(persisted).sort()).toEqual(['new', 'old']);
  });

  it('손상된 JSON 이면 빈 상태로 출발하되 hydrated 는 true', async () => {
    mockStorage.set(STORAGE_KEY, '{not-json');
    await useSecretPeerConversationsStore.getState().hydrate();
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(useSecretPeerConversationsStore.getState().hydrated).toBe(true);
  });
});

/**
 * 2026-10-14 — 상대가 만든 방은 첫 메시지 전에는 목록에 안 뜬다. 한 번 이력이 생긴 방은
 * `revealedAt` 으로 기억해, 나중에 메시지가 다 사라져도 목록에서 빠지지 않게 한다.
 */
describe('useSecretPeerConversationsStore · markRevealed', () => {
  it('처음 드러난 시각을 기록하고 저장한다 — 두 번째 호출은 바꾸지 않는다', async () => {
    start('bob', 'bob');
    useSecretPeerConversationsStore.getState().markRevealed('bob');
    const first = useSecretPeerConversationsStore.getState().records['bob']?.revealedAt;
    useSecretPeerConversationsStore.getState().markRevealed('bob');
    await flushAsync();

    expect(first).toBeGreaterThan(0);
    expect(useSecretPeerConversationsStore.getState().records['bob']?.revealedAt).toBe(first);
    const persisted = JSON.parse(mockStorage.get(STORAGE_KEY) ?? '{}') as Record<
      string,
      { revealedAt?: number }
    >;
    expect(persisted['bob']?.revealedAt).toBe(first);
  });

  it('기록이 없는 방이면 아무것도 하지 않는다', () => {
    useSecretPeerConversationsStore.getState().markRevealed('nobody');
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
  });

  it('재시작 후에도 남는다', async () => {
    start('bob', 'bob');
    useSecretPeerConversationsStore.getState().markRevealed('bob');
    await flushAsync();

    __resetSecretPeerConversationsStore();
    await useSecretPeerConversationsStore.getState().hydrate();

    expect(useSecretPeerConversationsStore.getState().records['bob']?.revealedAt).toBeGreaterThan(
      0,
    );
  });

  it('hydrate 전에 드러난 방이 저장본(드러나기 전)에 덮여 다시 숨지 않는다', async () => {
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({ bob: { createdBy: 'bob', createdAt: 111, peer: 'bob' } }),
    );
    // 부트 직후 hydrate 가 끝나기 전에 첫 메시지가 들어온 경우.
    start('bob', 'bob');
    useSecretPeerConversationsStore.getState().markRevealed('bob');
    await flushAsync();

    const record = useSecretPeerConversationsStore.getState().records['bob'];
    expect(record?.createdAt).toBe(111);
    expect(record?.revealedAt).toBeGreaterThan(0);
  });
});

/**
 * 2026-10-20 — 지운 방은 **표식(tombstone)으로 남는다.** 예전엔 기록을 통째로 지워서
 * "지웠다" 는 사실도 사라졌고, 상대의 소유권 재발신(`noteStarted`)이 지운 방을 새 메시지
 * 없이 빈 행으로 되살렸다. 이제 신호로는 안 되살아나고, 내가 다시 열거나 상대가 새
 * 메시지를 보낼 때(`revive`)만 되살아난다.
 */
describe('useSecretPeerConversationsStore · markDeleted (폭파/나가기 대칭 · 지운 방 표식)', () => {
  it('기록을 표식으로 바꾸고 재시작 후에도 표식이 남는다 (살아 있는 방으로 부활하지 않는다)', async () => {
    start('bob', 'alice');
    start('carol', 'alice');
    await flushAsync();

    useSecretPeerConversationsStore.getState().markDeleted('bob');
    await flushAsync();

    const bob = useSecretPeerConversationsStore.getState().records['bob'];
    expect(isSecretRoomDeleted(bob)).toBe(true);
    // 상대·방장은 남는다 — 방 id 는 해시라 다시 열 때 라우팅에 필요하다.
    expect(bob).toMatchObject({ peer: 'bob', createdBy: 'alice' });
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['carol'])).toBe(
      false,
    );

    // 재시작 — 지운 방이 persist 층에서 살아 있는 방으로 되살아나면 "폭파한 방 부활" 그 자체다.
    __resetSecretPeerConversationsStore();
    await useSecretPeerConversationsStore.getState().hydrate();
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['bob'])).toBe(
      true,
    );
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['carol'])).toBe(
      false,
    );
  });

  it('hydrate 완료 전의 markDeleted 도 hydrate 결과에 뒤집히지 않는다', async () => {
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({ bob: { createdBy: 'bob', createdAt: 111, peer: 'bob' } }),
    );

    // 부트 직후 원격 blast 수신 — hydrate 가 끝나기 전에 지우기가 먼저 온다.
    useSecretPeerConversationsStore.getState().markDeleted('bob');
    await useSecretPeerConversationsStore.getState().hydrate();
    await flushAsync();

    const bob = useSecretPeerConversationsStore.getState().records['bob'];
    expect(isSecretRoomDeleted(bob)).toBe(true);
    expect(bob?.peer).toBe('bob');
  });

  it('지운 방은 noteStarted(시작 신호 · 소유권 재발신)로 되살아나지 않는다 (핵심 회귀)', async () => {
    start('bob', 'alice');
    await flushAsync();
    useSecretPeerConversationsStore.getState().markDeleted('bob');
    await flushAsync();

    // 폭파를 못 받은 상대가 소켓을 열 때마다 보내는 재발신이 여기로 온다.
    start('bob', 'alice');
    await flushAsync();

    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['bob'])).toBe(
      true,
    );
  });

  it('폭파 뒤의 재시작은 정당한 새 방으로 기록된다 — 직접 다시 연 경우(revive)', async () => {
    // 예전에는 remove 직후 짧은 창 안의 **원격** 재기록을 근거의 강도(source)로
    // 갈라 억제했다. 그 판정은 소유자 교정 기계의 일부라 함께 걷어냈다 — 방 id 가
    // 결정적이 되면 방장을 방 id 에서 도출할 수 있어 근거를 저장할 이유가 없다.
    // 2026-10-20 부터 지운 방을 다시 세우는 건 `revive`(내가 다시 열기 · 상대의 새
    // 메시지)다 — 신호로 들어오는 noteStarted 는 위 테스트처럼 막힌다.
    start('bob', 'bob');
    await flushAsync();
    useSecretPeerConversationsStore.getState().markDeleted('bob');
    await flushAsync();

    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: 'bob', peer: 'bob', createdBy: 'bob' });
    await flushAsync();

    const record = useSecretPeerConversationsStore.getState().records['bob'];
    expect(record?.createdBy).toBe('bob');
    expect(isSecretRoomDeleted(record)).toBe(false);

    // 재시작 후에도 살아 있다 — 되살린 기록이 파일에도 갔다.
    __resetSecretPeerConversationsStore();
    await useSecretPeerConversationsStore.getState().hydrate();
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['bob'])).toBe(
      false,
    );
  });

  it('되살린 방은 새 방이다 — 드러남(revealedAt)이 없어 상대 방이면 첫 메시지 전에는 숨는다', async () => {
    start('bob', 'bob');
    useSecretPeerConversationsStore.getState().markRevealed('bob');
    await flushAsync();
    useSecretPeerConversationsStore.getState().markDeleted('bob');

    expect(useSecretPeerConversationsStore.getState().records['bob']?.revealedAt).toBeUndefined();
    // 표식은 드러내지 않는다 — 목록 effect 가 남은 요약을 보고 불러도 그대로다.
    useSecretPeerConversationsStore.getState().markRevealed('bob');
    expect(useSecretPeerConversationsStore.getState().records['bob']?.revealedAt).toBeUndefined();

    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: 'bob', peer: 'bob', createdBy: 'bob' });
    expect(useSecretPeerConversationsStore.getState().records['bob']?.revealedAt).toBeUndefined();
  });

  it('살아 있는 방에서 revive 는 noteStarted 와 같은 멱등이다 (첫 기록 유지)', () => {
    start('bob', 'alice');
    const first = useSecretPeerConversationsStore.getState().records['bob'];
    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: 'bob', peer: 'bob', createdBy: 'bob' });
    expect(useSecretPeerConversationsStore.getState().records['bob']).toBe(first);
  });

  it('되살리면 폭파 표식도 거둔다 — 다시 연 방에서 튕겨 나가지 않게', () => {
    start('bob', 'bob');
    useBlastedRoomsStore.getState().mark('bob');
    useSecretPeerConversationsStore.getState().markDeleted('bob');

    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: 'bob', peer: 'bob', createdBy: 'bob' });

    expect(useBlastedRoomsStore.getState().isBlasted('bob')).toBe(false);
  });

  it('기록 없이 지운 비밀 1:1 방(sd_)도 표식을 남긴다 — 상대를 몰라도', async () => {
    // v2 축 전환 전에 만든 방처럼 이력만 있고 기록이 없는 방. 표식이 없으면 상대의
    // 재발신이 그 방을 빈 행으로 되살린다.
    const room = secretDirectRoomId('alice', 'bob');
    useSecretPeerConversationsStore.setState({ hydrated: true });
    useSecretPeerConversationsStore.getState().markDeleted(room);
    await flushAsync();

    const tomb = useSecretPeerConversationsStore.getState().records[room];
    expect(isSecretRoomDeleted(tomb)).toBe(true);
    expect(tomb?.peer).toBe('');

    // 상대를 모르는 표식도 재시작을 견딘다 (peer 없는 살아 있는 기록은 버리지만 표식은 남긴다).
    __resetSecretPeerConversationsStore();
    await useSecretPeerConversationsStore.getState().hydrate();
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[room])).toBe(
      true,
    );

    // 시작 신호가 와도 그대로다.
    useSecretPeerConversationsStore
      .getState()
      .noteStarted({ roomId: room, peer: 'bob', createdBy: 'alice' });
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[room])).toBe(
      true,
    );
  });

  it('비밀 1:1 이 아닌 id(sg_ 등)는 기록이 없으면 아무것도 남기지 않는다', () => {
    useSecretPeerConversationsStore.setState({ hydrated: true });
    useSecretPeerConversationsStore.getState().markDeleted(`sg_${'b'.repeat(64)}`);
    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
  });

  it('hydrate 전에 되살린 방은 저장본의 표식에 덮이지 않는다', async () => {
    // 보관 기한 안의 표식이어야 한다 — 기한이 지난 표식은 hydrate 가 버려 이 테스트가 헛돈다.
    const deletedAt = Date.now() - 60_000;
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({ bob: { createdBy: 'bob', createdAt: 111, peer: 'bob', deletedAt } }),
    );
    // 대조 — revive 없이 hydrate 하면 표식이 그대로 올라온다.
    await useSecretPeerConversationsStore.getState().hydrate();
    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['bob'])).toBe(
      true,
    );
    __resetSecretPeerConversationsStore();

    // 부트 직후 상대의 새 메시지(또는 내가 다시 열기)가 hydrate 보다 먼저 왔다.
    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: 'bob', peer: 'bob', createdBy: 'bob' });
    await useSecretPeerConversationsStore.getState().hydrate();

    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['bob'])).toBe(
      false,
    );
  });

  it('hydrate 전 revive 라도 저장본이 살아 있는 기록이면 저장본(첫 기록)이 이긴다', async () => {
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({ bob: { createdBy: 'bob', createdAt: 111, peer: 'bob' } }),
    );
    useSecretPeerConversationsStore
      .getState()
      .revive({ roomId: 'bob', peer: 'bob', createdBy: 'bob' });
    await useSecretPeerConversationsStore.getState().hydrate();

    expect(useSecretPeerConversationsStore.getState().records['bob']?.createdAt).toBe(111);
  });
});

describe('지운 방 표식 · 보관 기한', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('기한이 지난 표식은 hydrate 때 버린다', async () => {
    const old = Date.now() - SECRET_ROOM_TOMBSTONE_TTL_MS - DAY;
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({
        stale: { createdBy: 'bob', createdAt: old, peer: 'bob', deletedAt: old },
        fresh: { createdBy: 'bob', createdAt: old, peer: 'carol', deletedAt: Date.now() - DAY },
      }),
    );
    await useSecretPeerConversationsStore.getState().hydrate();

    const records = useSecretPeerConversationsStore.getState().records;
    expect(records['stale']).toBeUndefined();
    expect(isSecretRoomDeleted(records['fresh'])).toBe(true);
  });

  it('재발신이 계속 오는 동안은 기한이 늘어난다 — 기한이 지나 빈 행이 다시 생기지 않게', async () => {
    const old = Date.now() - SECRET_ROOM_TOMBSTONE_TTL_MS + DAY;
    mockStorage.set(
      STORAGE_KEY,
      JSON.stringify({ bob: { createdBy: 'alice', createdAt: old, peer: 'bob', deletedAt: old } }),
    );
    await useSecretPeerConversationsStore.getState().hydrate();

    // 상대의 재발신(noteStarted)이 표식에 부딪힌다 → 기한 연장.
    start('bob', 'alice');
    await flushAsync();
    const touched = useSecretPeerConversationsStore.getState().records['bob'];
    expect(isSecretRoomDeleted(touched)).toBe(true);
    expect(touched?.deletedSeenAt).toBeGreaterThan(old);
    // 지운 시각 자체는 그대로다 — 옛 메시지 판정의 기준이라 움직이면 안 된다.
    expect(touched?.deletedAt).toBe(old);

    // 원래 기한이 지난 뒤에 다시 켜도 표식이 남는다.
    const nowSpy = jest
      .spyOn(Date, 'now')
      .mockReturnValue(old + SECRET_ROOM_TOMBSTONE_TTL_MS + DAY);
    try {
      __resetSecretPeerConversationsStore();
      await useSecretPeerConversationsStore.getState().hydrate();
      expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records['bob'])).toBe(
        true,
      );
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('predatesSecretRoomDeletion · 지우기 전에 보낸 메시지인가', () => {
  const deletedAt = 1_700_000_000_000;
  const tomb = { createdBy: 'bob', createdAt: 1, peer: 'bob', deletedAt };

  it('지운 시각 이전 · 시계 차이 여유 안쪽이면 지우기 전 메시지다', () => {
    expect(predatesSecretRoomDeletion(tomb, deletedAt - 60_000)).toBe(true);
    expect(predatesSecretRoomDeletion(tomb, deletedAt)).toBe(true);
    // 보낸 기기 시계가 몇 초 빠르면 지우기 직전 메시지가 "지운 뒤" 로 찍힌다.
    expect(predatesSecretRoomDeletion(tomb, deletedAt + SECRET_ROOM_DELETION_SKEW_MS)).toBe(true);
  });

  it('여유를 넘겨 보낸 메시지는 새 메시지다', () => {
    expect(predatesSecretRoomDeletion(tomb, deletedAt + SECRET_ROOM_DELETION_SKEW_MS + 1)).toBe(
      false,
    );
  });

  it('살아 있는 방 · 기록 없는 방 · 시각 모름은 버리지 않는다', () => {
    expect(predatesSecretRoomDeletion({ createdBy: 'bob', createdAt: 1, peer: 'bob' }, 1)).toBe(
      false,
    );
    expect(predatesSecretRoomDeletion(undefined, 1)).toBe(false);
    expect(predatesSecretRoomDeletion(tomb, Number.NaN)).toBe(false);
  });
});

describe('clearAll · 로그아웃 wipe', () => {
  it('메모리와 SecureStore 파일을 모두 비운다', async () => {
    start('bob', 'alice');
    await flushAsync();

    useSecretPeerConversationsStore.getState().clearAll();
    await flushAsync();

    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(mockStorage.has(STORAGE_KEY)).toBe(false);
  });

  it('purgeSecretSignalPersistence (로그아웃) 가 방 기록까지 wipe 한다', async () => {
    start('bob', 'alice');
    await flushAsync();

    await purgeSecretSignalPersistence();
    await flushAsync();

    expect(useSecretPeerConversationsStore.getState().records).toEqual({});
    expect(mockStorage.has(STORAGE_KEY)).toBe(false);
  });
});
