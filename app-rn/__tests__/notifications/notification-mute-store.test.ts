/**
 * 방별 알림 mute — 설정 시트의 "알림" 스위치가 쓰고, 알림 게이트가 읽는 계약.
 *
 * ⚠️ 회귀 방어: 게이트는 `chat-notifications.ts` 의 `post()` 안 **한 줄**
 * (`if (isConversationMuted(...)) return;`) 이다. 그 한 줄이 사라져도 앱은 멀쩡히
 * 돌고 알림만 다시 울린다 — 사용자가 껐다고 믿는 방에서. 계약을 여기서 고정한다.
 *
 * mute 는 "알리지 않는다" 이지 "세지 않는다" 가 아니다. 배지·목록 갱신은 게이트
 * 앞(`noteArrival`)에서 이미 끝나므로 이 스토어와 무관하다.
 */

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

import * as SecureStore from 'expo-secure-store';

import {
  isConversationMuted,
  useNotificationMuteStore,
} from '@/features/notifications/notification-mute-store';

beforeEach(() => {
  useNotificationMuteStore.setState({ muted: {}, hydrated: false });
  jest.clearAllMocks();
});

describe('notification mute store', () => {
  it('기본값은 알림을 받는다', () => {
    expect(isConversationMuted('r_1')).toBe(false);
  });

  it('mute 는 그 방에만 걸린다', () => {
    useNotificationMuteStore.getState().setMuted('r_1', true);
    expect(isConversationMuted('r_1')).toBe(true);
    expect(isConversationMuted('r_2')).toBe(false);
  });

  it('해제하면 다시 받는다', () => {
    useNotificationMuteStore.getState().setMuted('r_1', true);
    useNotificationMuteStore.getState().setMuted('r_1', false);
    expect(isConversationMuted('r_1')).toBe(false);
  });

  it('hydrate 가 디스크의 mute 목록을 복원한다', async () => {
    // 복원이 안 되면 앱을 껐다 켤 때마다 꺼 둔 방이 다시 울린다.
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValueOnce(JSON.stringify(['r_1', 'r_3']));
    await useNotificationMuteStore.getState().hydrate();
    expect(isConversationMuted('r_1')).toBe(true);
    expect(isConversationMuted('r_3')).toBe(true);
    expect(isConversationMuted('r_2')).toBe(false);
  });

  it('저장된 값이 깨져 있어도 부팅을 막지 않는다', async () => {
    // fail-open 이 맞는 자리다 — 알림이 울리는 건 되돌릴 수 있지만, 여기서 throw 하면
    // 알림 훅의 첫 effect 가 죽는다.
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValueOnce('not json');
    await useNotificationMuteStore.getState().hydrate();
    expect(useNotificationMuteStore.getState().hydrated).toBe(true);
    expect(isConversationMuted('r_1')).toBe(false);
  });
});
