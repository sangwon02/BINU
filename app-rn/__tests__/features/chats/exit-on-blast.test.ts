/**
 * 폭파되면 **상대도 방에서 나가진다** (2026-08-16).
 *
 * ⚠️ 예전 동작: 방장이 폭파하면 상대 기기는 로컬을 전부 지웠지만 **화면은 그대로 뒀다.**
 * 상대는 텅 빈 방을 계속 들여다보고, 뭔가 보내려 할 때에야 "상대를 확인하지 못했어요"
 * 같은 오류를 만났다. 방이 없어졌으면 방에서 나가는 게 맞다.
 *
 * 전역 blast 핸들러는 `_layout` 에 마운트돼 어느 방이 열려 있는지 모른다. 그래서
 * 표식(tombstone)만 남기고, 자기 id 를 아는 방 화면이 그 표식을 보고 나간다.
 */

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockDismissTo = jest.fn();
jest.mock('expo-router', () => ({
  router: {
    canGoBack: () => true,
    back: (...args: unknown[]) => mockBack(...args),
    replace: (...args: unknown[]) => mockReplace(...args),
    dismissTo: (...args: unknown[]) => mockDismissTo(...args),
  },
}));

// eslint-disable-next-line import/first
import { renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { Alert } from 'react-native';

// eslint-disable-next-line import/first
import { useBlastedRoomsStore } from '@/features/chats/blasted-rooms-store';
// eslint-disable-next-line import/first
import { autoRegisterSecretPeerConversation } from '@/features/chats/normal-message-subscription';
// eslint-disable-next-line import/first
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
// eslint-disable-next-line import/first
import {
  __resetSecretPeerConversationsStore,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
// eslint-disable-next-line import/first
import { exitRoomIfOpen, useExitOnBlast } from '@/features/chats/use-exit-on-blast';

const ROOM = `sd_${'a'.repeat(64)}`;
const OTHER = `sg_${'b'.repeat(64)}`;

beforeEach(() => useBlastedRoomsStore.getState().reset());

describe('blasted-rooms-store', () => {
  it('표식을 남기면 그 방만 폭파로 본다', () => {
    useBlastedRoomsStore.getState().mark(ROOM);
    expect(useBlastedRoomsStore.getState().isBlasted(ROOM)).toBe(true);
    expect(useBlastedRoomsStore.getState().isBlasted(OTHER)).toBe(false);
  });

  it('같은 방을 여러 번 받아도 무해하다 (신호가 중복될 수 있다)', () => {
    const s = useBlastedRoomsStore.getState();
    s.mark(ROOM, 1000);
    s.mark(ROOM, 2000);
    expect(useBlastedRoomsStore.getState().rooms.size).toBe(1);
  });

  it('빈 방 id 는 무시한다', () => {
    useBlastedRoomsStore.getState().mark('');
    expect(useBlastedRoomsStore.getState().rooms.size).toBe(0);
  });

  it('나간 뒤 표식을 지운다 — 같은 id 의 방을 다시 만들 수 있다', () => {
    // 비밀 1:1 방 id 는 H(방장,상대) 라 같은 상대와 다시 만들면 **같은 id** 가 나온다.
    // 표식을 남겨 두면 새 방이 열리자마자 다시 튕겨 나간다.
    useBlastedRoomsStore.getState().mark(ROOM);
    useBlastedRoomsStore.getState().clear(ROOM);
    expect(useBlastedRoomsStore.getState().isBlasted(ROOM)).toBe(false);
  });

  it('없는 방을 지워도 안전하다', () => {
    expect(() => useBlastedRoomsStore.getState().clear('없는방')).not.toThrow();
  });

  it('무한히 쌓이지 않는다 — 오래된 것부터 버린다', () => {
    const s = useBlastedRoomsStore.getState();
    for (let i = 0; i < 60; i++) s.mark(`sd_${String(i).padStart(64, '0')}`, i);
    const rooms = useBlastedRoomsStore.getState().rooms;
    expect(rooms.size).toBe(50);
    // 가장 먼저 넣은 것은 빠져 있다.
    expect(rooms.has(`sd_${String(0).padStart(64, '0')}`)).toBe(false);
    expect(rooms.has(`sd_${String(59).padStart(64, '0')}`)).toBe(true);
  });
});

/**
 * 2026-10-20 — 손님이 방에 없을 때 폭파를 받으면 표식이 남는다. 그 뒤 방장이 같은 방(방 id 가
 * 결정적이라 같은 값)을 다시 만들어 메시지를 보내면 방이 되살아나는데, 표식이 그대로면
 * 되살아난 방을 처음 여는 순간 "폭파된 방" 으로 튕겨 나갔다. 되살리면서 표식을 거둔다.
 */
describe('useExitOnBlast · 되살아난 방 (2026-10-20)', () => {
  const ME = 'bobb';
  const OWNER = 'alice';
  const OWNER_ROOM = secretDirectRoomId(OWNER, ME);
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockBack.mockClear();
    mockReplace.mockClear();
    mockDismissTo.mockClear();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    __resetSecretPeerConversationsStore();
    useSecretPeerConversationsStore.setState({
      hydrated: true,
      records: { [OWNER_ROOM]: { createdBy: OWNER, createdAt: 1, peer: OWNER } },
    });
  });

  afterEach(() => {
    alertSpy.mockRestore();
    __resetSecretPeerConversationsStore();
  });

  /** 원격 폭파 수신 — `useAppBlastPurge` 의 순서 그대로 (표식 → purge 의 방 기록 정리). */
  function receiveBlast(): void {
    useBlastedRoomsStore.getState().mark(OWNER_ROOM);
    useSecretPeerConversationsStore.getState().markDeleted(OWNER_ROOM);
  }

  it('대조 — 되살아나지 않은 폭파 방을 열면 안내와 함께 나간다', async () => {
    receiveBlast();

    await renderHook(() => useExitOnBlast(OWNER_ROOM));

    expect(alertSpy).toHaveBeenCalledTimes(1);
    // 대화 목록까지 내려간다 — `back()` 은 방 위의 그룹 정보 · 프로필만 닫고 폭파된 빈 방을
    // 남겼다(2026-10-21 실기기 재현).
    expect(mockDismissTo).toHaveBeenCalledWith('/chats');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('방장이 다시 만들어 보낸 메시지로 되살아난 방은 처음 열어도 안 튕긴다', async () => {
    receiveBlast();
    // 방장이 같은 방을 다시 만들어 보낸 새 메시지가 저장됐다 (수신 폴백).
    autoRegisterSecretPeerConversation(OWNER_ROOM, OWNER, ME);

    await renderHook(() => useExitOnBlast(OWNER_ROOM));

    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockDismissTo).not.toHaveBeenCalled();
  });
});

describe('내가 PC 에서 나간 방', () => {
  it('지금 열려 있을 때만 안내 없이 목록으로 나간다', async () => {
    mockDismissTo.mockClear();
    const alertSpy = jest.spyOn(Alert, 'alert').mockClear();
    const view = await renderHook(() => useExitOnBlast(ROOM));
    exitRoomIfOpen(OTHER);
    expect(mockDismissTo).not.toHaveBeenCalled();
    exitRoomIfOpen(ROOM);
    expect(mockDismissTo).toHaveBeenCalledWith('/chats');
    expect(alertSpy).not.toHaveBeenCalled();

    await view.unmount();
    mockDismissTo.mockClear();
    exitRoomIfOpen(ROOM);
    expect(mockDismissTo).not.toHaveBeenCalled();
  });
});
