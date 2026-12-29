// 앱 루트 훅(`useAppBlastPurge`)이 구독하는 소켓 — 프레임을 손으로 흘린다.
const mockSocketHandlers = new Map<string, Set<(event: unknown) => void>>();
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connected: false,
    send: jest.fn(),
    onType: (type: string, handler: (event: unknown) => void) => {
      const set = mockSocketHandlers.get(type) ?? new Set();
      set.add(handler);
      mockSocketHandlers.set(type, set);
      return () => set.delete(handler);
    },
  },
}));

// purge 본체(DB · 모듈 · 쿼리 캐시)는 `secret-room-purge-axis` 가 따로 본다. 여기서는 그
// 안의 방 기록 정리(지운 방 표식)만 남겨 "폭파 수신 → 되살아남" 흐름을 잇는다.
const mockPurgeSecret = jest.fn(async (_roomId: string) => undefined);
jest.mock('@/features/chats/secret-room-purge', () => ({
  purgeSecretRoomLocal: (roomId: string) => mockPurgeSecret(roomId),
  purgeGroupRoomLocal: jest.fn(async () => undefined),
}));

// eslint-disable-next-line import/first
import { renderHook } from '@testing-library/react-native';

// eslint-disable-next-line import/first
import type { WsSignalEvent } from '@/api/ws/events';
// eslint-disable-next-line import/first
import {
  blastTargetConversationId,
  handleAppBlastSignal,
  useAppBlastPurge,
} from '@/features/chats/app-blast-handler';
// eslint-disable-next-line import/first
import { useBlastedRoomsStore } from '@/features/chats/blasted-rooms-store';
// eslint-disable-next-line import/first
import { autoRegisterSecretPeerConversation } from '@/features/chats/normal-message-subscription';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { mergeSecretConversations } from '@/features/chats/use-local-secret-conversations';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';

function signal(over: Partial<WsSignalEvent>): WsSignalEvent {
  return { type: 'signal', signal_type: null, ...over };
}

describe('blastTargetConversationId', () => {
  it('prefers conversation_id, then room_id, then room', () => {
    expect(
      blastTargetConversationId(signal({ conversation_id: 'c', room_id: 'r', room: 'x' })),
    ).toBe('c');
    expect(blastTargetConversationId(signal({ room_id: 'r', room: 'x' }))).toBe('r');
    expect(blastTargetConversationId(signal({ room: 'x' }))).toBe('x');
    expect(blastTargetConversationId(signal({}))).toBeNull();
  });
});

describe('handleAppBlastSignal (app-level room_blast purge)', () => {
  it('purges the target conversation on a room_blast — even with no room screen mounted', () => {
    const cleared: string[] = [];
    const handled = handleAppBlastSignal(
      signal({ signal_type: 'room_blast', conversation_id: 'r_closed' }),
      { clearRoom: (id) => void cleared.push(id) },
    );
    // No mounted-room context is consulted — the purge runs purely from the signal.
    expect(handled).toBe(true);
    expect(cleared).toEqual(['r_closed']);
  });

  it('falls back to room_id / room for the target', () => {
    const cleared: string[] = [];
    handleAppBlastSignal(signal({ signal_type: 'room_blast', room_id: 'r_2' }), {
      clearRoom: (id) => void cleared.push(id),
    });
    expect(cleared).toEqual(['r_2']);
  });

  it('does NOT purge for a single-message `delete` signal (scoped to room_blast only)', () => {
    const cleared: string[] = [];
    const handled = handleAppBlastSignal(
      signal({ signal_type: 'delete', conversation_id: 'r_1', local_message_id: 'm9' }),
      { clearRoom: (id) => void cleared.push(id) },
    );
    expect(handled).toBe(false);
    expect(cleared).toEqual([]);
  });

  it('ignores gate/transient signals (module_off, room_active)', () => {
    const cleared: string[] = [];
    for (const t of ['module_off', 'module_heartbeat', 'room_active', 'room_inactive']) {
      handleAppBlastSignal(signal({ signal_type: t, conversation_id: 'r_1' }), {
        clearRoom: (id) => void cleared.push(id),
      });
    }
    expect(cleared).toEqual([]);
  });

  it('is a no-op when a room_blast carries no target id', () => {
    const cleared: string[] = [];
    const handled = handleAppBlastSignal(signal({ signal_type: 'room_blast' }), {
      clearRoom: (id) => void cleared.push(id),
    });
    expect(handled).toBe(false);
    expect(cleared).toEqual([]);
  });
});

/**
 * ## [보안] 원격 `room_blast` 는 **그 방의 방장만** 날릴 수 있다 (2026-08-10)
 *
 * 방장별 방 분리로 폭파가 방장 전용 권한이 됐다. UI 에서 버튼만 숨기면 프레임 한
 * 장으로 남의 방을 계속 날릴 수 있으므로, 수신 측이 발신자를 검증한다.
 *
 * 판정은 방 id 도출이다 — 참여자가 {나, 발신자} 인 방 중 **발신자가 방장인 방**은
 * `H(발신자, 나)` 하나뿐이다. 기록도 서버 조회도 필요 없다.
 */
describe('handleAppBlastSignal · 방장 검증 (비밀 1:1)', () => {
  const ROOM_ALICE_OWNS = secretDirectRoomId('alice', 'bobb');
  const ROOM_I_OWN = secretDirectRoomId('bobb', 'alice');

  it('발신자가 방장인 방이면 폭파를 받아들인다', () => {
    const cleared: string[] = [];
    const handled = handleAppBlastSignal(
      signal({ signal_type: 'room_blast', room_id: ROOM_ALICE_OWNS, sender: 'alice' }),
      { clearRoom: (id) => void cleared.push(id), currentUserId: 'bobb' },
    );
    expect(handled).toBe(true);
    expect(cleared).toEqual([ROOM_ALICE_OWNS]);
  });

  it('**내가 방장인 방**을 상대가 날리려 하면 거부한다 (핵심 구멍)', () => {
    const cleared: string[] = [];
    const handled = handleAppBlastSignal(
      signal({ signal_type: 'room_blast', room_id: ROOM_I_OWN, sender: 'alice' }),
      { clearRoom: (id) => void cleared.push(id), currentUserId: 'bobb' },
    );
    expect(handled).toBe(false);
    expect(cleared).toEqual([]);
  });

  it('제3자가 남의 방 id 를 실어 보내도 거부한다', () => {
    const cleared: string[] = [];
    handleAppBlastSignal(
      signal({ signal_type: 'room_blast', room_id: ROOM_ALICE_OWNS, sender: 'mallory' }),
      { clearRoom: (id) => void cleared.push(id), currentUserId: 'bobb' },
    );
    expect(cleared).toEqual([]);
  });

  it('내 이름을 모르면 거부한다 (fail-closed · 검증 불가)', () => {
    const cleared: string[] = [];
    handleAppBlastSignal(
      signal({ signal_type: 'room_blast', room_id: ROOM_ALICE_OWNS, sender: 'alice' }),
      { clearRoom: (id) => void cleared.push(id) },
    );
    expect(cleared).toEqual([]);
  });

  // 2026-08 강퇴: 그룹도 **방장이 보냈을 때만** 통과한다. 예전에는 sd_ 가 아니면
  // 무조건 통과였는데, 강퇴가 peer 축으로 개인에게 폐기 지시를 보낼 수 있게 되면서
  // 같은 방 아무 멤버나 남의 방을 지울 수 있는 구멍이 됐다. 방장 판정은 서버 요약의
  // `owner_username` 이고, 모르면 거부한다(fail-closed) — 그래서 요약이 없는 이 케이스는
  // 지워지지 않는 것이 맞다. (통과하는 경우는 kick-blast-authorization.test.ts 가 덮는다.)
  it('그룹 대상은 방장을 모르면 거부한다 (fail-closed)', () => {
    const cleared: string[] = [];
    handleAppBlastSignal(
      signal({ signal_type: 'room_blast', room_id: 'sg_beef', sender: 'alice' }),
      { clearRoom: (id) => void cleared.push(id), currentUserId: 'bobb' },
    );
    expect(cleared).toEqual([]);
  });
});

/**
 * 2026-10-20 — 손님(bobb)이 원격 폭파를 받은 뒤 방장(alice)이 같은 방을 다시 만들어 보낸다.
 * 비밀 1:1 방 id 는 `H(방장, 상대)` 라 같은 값이 다시 나온다. 폭파 수신이 남긴 두 표식 —
 * 지운 방 표식(방 기록)과 폭파 표식(화면 퇴장용) — 이 새 메시지로 함께 풀려야 방이 그
 * 메시지부터 다시 생기고, 처음 열 때 튕기지 않는다.
 */
describe('useAppBlastPurge · 폭파 뒤 방장이 다시 만들어 보내면 (2026-10-20)', () => {
  const ME = 'bobb';
  const OWNER = 'alice';
  const ROOM = secretDirectRoomId(OWNER, ME);

  beforeEach(() => {
    __resetSecretPeerConversationsStore();
    useBlastedRoomsStore.getState().reset();
    useAuthStore.setState({ username: ME });
    mockPurgeSecret.mockImplementation(async (roomId: string) => {
      useSecretPeerConversationsStore.getState().markDeleted(roomId);
    });
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [ROOM]: { createdBy: OWNER, createdAt: 1, peer: OWNER, revealedAt: 2 } },
    });
  });

  afterEach(() => {
    __resetSecretPeerConversationsStore();
    useBlastedRoomsStore.getState().reset();
  });

  function emitSignal(event: WsSignalEvent): void {
    for (const handler of mockSocketHandlers.get('signal') ?? []) handler(event);
  }

  it('폭파 수신 → 지운 방 · 행 없음 → 새 메시지 → 되살아나고 폭파 표식도 풀린다', async () => {
    const { unmount } = await renderHook(() => useAppBlastPurge());

    emitSignal(signal({ signal_type: 'room_blast', room_id: ROOM, sender: OWNER }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockPurgeSecret).toHaveBeenCalledWith(ROOM);
    expect(useBlastedRoomsStore.getState().isBlasted(ROOM)).toBe(true);
    const afterBlast = useSecretPeerConversationsStore.getState().records;
    expect(isSecretRoomDeleted(afterBlast[ROOM])).toBe(true);
    expect(mergeSecretConversations([], [], afterBlast, ME).rows).toHaveLength(0);

    // 방장이 다시 만들어 보낸 새 메시지가 저장됐다 (수신 폴백).
    autoRegisterSecretPeerConversation(ROOM, OWNER, ME);

    expect(isSecretRoomDeleted(useSecretPeerConversationsStore.getState().records[ROOM])).toBe(
      false,
    );
    expect(useBlastedRoomsStore.getState().isBlasted(ROOM)).toBe(false);
    unmount();
  });
});
