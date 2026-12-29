/**
 * 일반 채팅 모듈 보호 · "모듈 없으면 가리기" 설정 (2026-11-03) — 기본은 꺼짐(예전처럼 다 보임), 설정 화면의
 * 전체 스위치로 한 번에 켜고 끄며, 방 설정에서 방마다 다르게 바꾼다. 켠 방에서 모듈 없이 보내면 내 화면에만
 * 안내 한 줄.
 */
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockSecure.delete(k);
  },
}));

import { act, waitFor } from '@testing-library/react-native';

import {
  __resetModuleGateNotice,
  noteGatedSendWithoutModule,
  useModuleGateNoticeStore,
} from '@/features/chats/module-gate-notice';
import {
  isModuleGateRoom,
  moduleGateOn,
  useModuleGateRoomStore,
} from '@/features/chats/module-gate-room-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';

const on = (id: string) => moduleGateOn(useModuleGateRoomStore.getState(), id);

beforeEach(async () => {
  mockSecure.clear();
  await useModuleGateRoomStore.getState().clearAll();
  useModuleGateRoomStore.setState({ hydrated: false });
  useSecretModuleStore.setState({ phase: 'idle' });
  __resetModuleGateNotice();
});

describe('설정 저장 — 전체 스위치 + 방마다', () => {
  it('기본은 꺼짐 — 어느 방도 가리지 않는다', async () => {
    expect(await isModuleGateRoom('bob')).toBe(false);
    expect(await isModuleGateRoom('g_x')).toBe(false);
  });

  it('방 설정은 그 방만 켠다', async () => {
    await useModuleGateRoomStore.getState().hydrate();
    useModuleGateRoomStore.getState().setRoom('bob', true);
    expect(on('bob')).toBe(true);
    expect(on('carol')).toBe(false);
  });

  it('전체 스위치는 기본값 — 따로 정하지 않은 방(앞으로 생길 방 포함)만 따른다', async () => {
    await useModuleGateRoomStore.getState().hydrate();
    useModuleGateRoomStore.getState().setAll(true);
    expect(on('new-room')).toBe(true);
    useModuleGateRoomStore.getState().setRoom('carol', false);
    expect(on('carol')).toBe(false);
    useModuleGateRoomStore.getState().setAll(false);
    expect(on('new-room')).toBe(false);
  });

  it('방에서 따로 켜 둔 방은 전체 스위치를 켰다 꺼도 계속 가린다 (2026-11-03 사용자 결정)', async () => {
    await useModuleGateRoomStore.getState().hydrate();
    useModuleGateRoomStore.getState().setRoom('bob', true);
    useModuleGateRoomStore.getState().setAll(true);
    useModuleGateRoomStore.getState().setAll(false);
    expect(on('bob')).toBe(true);
    // 전체를 켠 채로 방에서 켠 것도 마찬가지다 — 같은 값이어도 방 값으로 남는다.
    useModuleGateRoomStore.getState().setAll(true);
    useModuleGateRoomStore.getState().setRoom('dave', true);
    useModuleGateRoomStore.getState().setAll(false);
    expect(on('dave')).toBe(true);
  });

  it('다시 켠 앱에서도 그대로 — 저장본을 읽고 답한다', async () => {
    useModuleGateRoomStore.getState().setAll(true);
    useModuleGateRoomStore.getState().setRoom('carol', false);
    await waitFor(() => expect(mockSecure.size).toBe(1));
    useModuleGateRoomStore.setState({ allOn: false, overrides: {}, hydrated: false });
    expect(await isModuleGateRoom('bob')).toBe(true);
    expect(await isModuleGateRoom('carol')).toBe(false);
  });

  it('방을 나가면 그 방 값을 버리고, 로그아웃이면 모두 비운다', async () => {
    await useModuleGateRoomStore.getState().hydrate();
    useModuleGateRoomStore.getState().setRoom('bob', true);
    useModuleGateRoomStore.getState().clearRoom('bob');
    expect(on('bob')).toBe(false);
    useModuleGateRoomStore.getState().setAll(true);
    await useModuleGateRoomStore.getState().clearAll();
    expect(on('bob')).toBe(false);
    expect(mockSecure.size).toBe(0);
  });
});

describe('가린 방에서 모듈 없이 보냄 — 내 화면 맨 아래 안내 한 줄', () => {
  const noted = (room: string) => useModuleGateNoticeStore.getState().rooms[room] === true;

  it('모듈이 없을 때만 띄우고, 모듈이 붙으면 거둔다 — 다시 떨어진 채 보내면 다시', () => {
    noteGatedSendWithoutModule('bob');
    expect(noted('bob')).toBe(true);
    expect(noted('carol')).toBe(false);
    act(() => {
      useSecretModuleStore.setState({ phase: 'ready' });
    });
    expect(noted('bob')).toBe(false);
    noteGatedSendWithoutModule('bob');
    expect(noted('bob')).toBe(false);
    act(() => {
      useSecretModuleStore.setState({ phase: 'idle' });
    });
    noteGatedSendWithoutModule('bob');
    expect(noted('bob')).toBe(true);
  });
});
