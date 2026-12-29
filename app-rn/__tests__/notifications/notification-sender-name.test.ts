/**
 * 알림 제목 — 보낸 사람의 username(서버 난수 아이디) 대신 닉네임 (2026-09-29 제보).
 */

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import { QueryClient } from '@tanstack/react-query';
import { AppState } from 'react-native';

import { friendsKeys } from '@/api/hooks/useFriends';
import { groupKeys } from '@/api/hooks/useGroups';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import {
  notificationSenderName,
  resolveNotificationSenderName,
} from '@/features/notifications/notification-sender-name';

beforeEach(() => {
  mockRequest.mockReset();
  useUserAvatarStore.getState().reset();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
});

function client() {
  return new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
}

describe('notificationSenderName', () => {
  it('친구 목록 캐시의 닉네임을 쓴다', () => {
    const qc = client();
    qc.setQueryData(friendsKeys.list(), [{ username: 'uxe99po2s1p6x', nickname: '민재' }]);
    expect(notificationSenderName(qc, 'uxe99po2s1p6x', 'uxe99po2s1p6x')).toBe('민재');
  });

  it('단톡은 방 멤버 명부를 먼저 본다 — 친구가 아닌 멤버도 이름이 나온다', () => {
    const qc = client();
    qc.setQueryData(groupKeys.members('g_1'), [{ username: 'abc123xyz', nickname: '유나' }]);
    expect(notificationSenderName(qc, 'g_1', 'abc123xyz')).toBe('유나');
  });

  it('어디에도 없으면 username 그대로', () => {
    expect(notificationSenderName(client(), 'room', 'stranger01')).toBe('stranger01');
  });

  it('친구도 명부도 아니면 앱 공용 저장소의 이름을 쓴다 — 나간 멤버 · 명부를 못 받은 방 (2026-10-27)', () => {
    useUserAvatarStore.getState().remember([{ username: 'u444444444444', nickname: '가람' }]);
    expect(notificationSenderName(client(), 'g_1', 'u444444444444')).toBe('가람');
  });
});

describe('resolveNotificationSenderName — 캐시가 비어도 이름으로 (2026-10-27)', () => {
  it('어디에도 없는 내부 아이디면 프로필을 기다렸다가 그 이름을 쓴다', async () => {
    mockRequest.mockResolvedValue({
      username: 'u555555555555',
      nickname: '도윤',
      handle: 'doyun',
      profile_image_url: null,
    });
    await expect(resolveNotificationSenderName(client(), 'g_1', 'u555555555555')).resolves.toBe(
      '도윤',
    );
  });

  it('캐시로 풀리면 묻지 않는다', async () => {
    const qc = client();
    qc.setQueryData(friendsKeys.list(), [{ username: 'u666666666666', nickname: '하린' }]);
    await expect(resolveNotificationSenderName(qc, 'u666666666666', 'u666666666666')).resolves.toBe(
      '하린',
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('제때 못 받으면 아이디로라도 띄운다', async () => {
    mockRequest.mockReturnValue(new Promise(() => {}));
    await expect(resolveNotificationSenderName(client(), 'g_1', 'u777777777777', 20)).resolves.toBe(
      'u777777777777',
    );
  });

  it('사람이 정한 옛 아이디는 그 자체로 읽히니 묻지 않는다', async () => {
    await expect(resolveNotificationSenderName(client(), 'room', 'stranger01')).resolves.toBe(
      'stranger01',
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('앱이 뒤에 있으면 기다리지 않는다 — 조회만 걸어 두고 아이디로 바로 돌려준다', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
    mockRequest.mockReturnValue(new Promise(() => {}));
    await expect(resolveNotificationSenderName(client(), 'g_1', 'u888888888888')).resolves.toBe(
      'u888888888888',
    );
    expect(mockRequest).toHaveBeenCalledWith('/friends/u888888888888', expect.anything());
  });
});
