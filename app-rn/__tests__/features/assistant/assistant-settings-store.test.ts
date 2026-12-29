/**
 * 라임이 설정 저장 — 방 나가기 때 켬 · 켰던 방 표시를 함께 빼고(같은 id 로 다시 만든 방이 물려받지 않게), 아직 안
 * 읽은 설정을 기본값으로 덮지 않는다.
 */
import * as SecureStore from 'expo-secure-store';

import {
  DEFAULT_ASSISTANT_SETTINGS,
  sanitizeSettings,
  useAssistantSettingsStore,
} from '@/features/assistant/assistant-settings-store';

const mockSecureStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

const KEY = 'binu.assistant.settings';

function stored(): Record<string, unknown> {
  return JSON.parse(mockSecureStore.get(KEY) ?? 'null') as Record<string, unknown>;
}

beforeEach(() => {
  mockSecureStore.clear();
  jest.clearAllMocks();
  useAssistantSettingsStore.setState({ ...DEFAULT_ASSISTANT_SETTINGS, hydrated: false });
});

describe('forgetRoomAi', () => {
  it('두 행 키를 켬 · 켰던 방 양쪽에서 빼고 저장한다 — 다른 방 · 다른 설정은 남는다', async () => {
    useAssistantSettingsStore.setState({
      aiRooms: { 'normal:carol': true, 'normal:dave': true },
      aiRoomsSeen: { 'normal:carol': true, 'group:carol': true, 'normal:dave': true },
      phoneCalendar: false,
      hydrated: true,
    });

    await useAssistantSettingsStore.getState().forgetRoomAi(['normal:carol', 'group:carol']);

    const s = useAssistantSettingsStore.getState();
    expect(s.aiRooms).toEqual({ 'normal:dave': true });
    expect(s.aiRoomsSeen).toEqual({ 'normal:dave': true });
    expect(s.phoneCalendar).toBe(false);
    expect(stored()).toMatchObject({
      aiRooms: { 'normal:dave': true },
      aiRoomsSeen: { 'normal:dave': true },
      phoneCalendar: false,
    });
  });

  it('아직 안 읽었으면 먼저 읽는다 — 저장된 설정을 기본값으로 덮지 않는다', async () => {
    mockSecureStore.set(
      KEY,
      JSON.stringify({
        aiRooms: { 'normal:carol': true, 'group:g_1': true },
        aiRoomsSeen: { 'normal:carol': true, 'group:g_1': true },
        phoneCalendar: false,
        leadMinutes: 30,
      }),
    );

    await useAssistantSettingsStore.getState().forgetRoomAi(['normal:carol', 'group:carol']);

    expect(stored()).toMatchObject({
      aiRooms: { 'group:g_1': true },
      aiRoomsSeen: { 'group:g_1': true },
      phoneCalendar: false,
      leadMinutes: 30,
    });
    expect(useAssistantSettingsStore.getState().hydrated).toBe(true);
  });

  it('지울 키가 없으면 쓰지 않는다', async () => {
    useAssistantSettingsStore.setState({ aiRooms: { 'normal:dave': true }, hydrated: true });

    const forgot = await useAssistantSettingsStore
      .getState()
      .forgetRoomAi(['normal:carol', 'group:carol']);

    expect(forgot).toBe(false);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(useAssistantSettingsStore.getState().aiRooms).toEqual({ 'normal:dave': true });
  });
});

describe('modelOfferAnswered', () => {
  it('답한 모델 id 를 저장하고 다시 읽는다', async () => {
    useAssistantSettingsStore.setState({ hydrated: true });
    await useAssistantSettingsStore.getState().update({ modelOfferAnswered: 'model-b' });
    expect(stored().modelOfferAnswered).toBe('model-b');

    useAssistantSettingsStore.setState({ ...DEFAULT_ASSISTANT_SETTINGS, hydrated: false });
    await useAssistantSettingsStore.getState().hydrate();
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe('model-b');
  });

  it('문자열이 아니면 답하지 않은 것이다 — 이 칸이 없던 저장값도 같다', () => {
    expect(sanitizeSettings({}).modelOfferAnswered).toBeNull();
    expect(sanitizeSettings({ modelOfferAnswered: true }).modelOfferAnswered).toBeNull();
    expect(sanitizeSettings({ modelOfferAnswered: 7 }).modelOfferAnswered).toBeNull();
  });

  it('전체 삭제 · 계정 전환이면 지운다', async () => {
    useAssistantSettingsStore.setState({ modelOfferAnswered: 'model-b', hydrated: true });
    await useAssistantSettingsStore.getState().clearAll();
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBeNull();
  });
});

describe('hydrate', () => {
  it('겹쳐 불러도 한 번만 읽는다', async () => {
    await Promise.all([
      useAssistantSettingsStore.getState().hydrate(),
      useAssistantSettingsStore.getState().hydrate(),
    ]);
    expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(1);
    expect(useAssistantSettingsStore.getState().hydrated).toBe(true);
  });
});
