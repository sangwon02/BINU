import { QueryClient } from '@tanstack/react-query';

import { friendsKeys } from '@/api/hooks/useFriends';
import { groupKeys } from '@/api/hooks/useGroups';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { notificationSenderAvatarUri } from '@/features/notifications/notification-sender-name';

const request = jest.fn();

function client(): QueryClient {
  return new QueryClient();
}

beforeEach(() => {
  request.mockClear();
  useUserAvatarStore.setState({ known: {}, request });
});

it('방금 받은 공용 저장소의 새 사진이 오래된 친구 목록보다 앞선다', () => {
  const queries = client();
  queries.setQueryData(friendsKeys.list(), [
    { username: 'alice', profile_image_url: 'https://cdn.test/old.jpg' },
  ]);
  useUserAvatarStore.setState({
    known: {
      alice: { url: 'https://cdn.test/new.jpg', expiresAt: Date.now() + 60_000 },
    },
  });
  expect(notificationSenderAvatarUri(queries, 'alice', 'alice')).toBe('https://cdn.test/new.jpg');
});

it('저장소가 오래됐으면 방 명부 · 친구 목록을 보고, 다시 물어 다음 알림에 대비한다', () => {
  const queries = client();
  queries.setQueryData(groupKeys.members('g_1'), [
    { username: 'bob', profile_image_url: 'https://cdn.test/bob.jpg' },
  ]);
  useUserAvatarStore.setState({
    known: { bob: { url: 'https://cdn.test/stale.jpg', expiresAt: Date.now() - 1 } },
  });
  expect(notificationSenderAvatarUri(queries, 'g_1', 'bob')).toBe('https://cdn.test/bob.jpg');
  expect(request).toHaveBeenCalledWith('bob');
});

it('사진이 없는 사람은 null — 앱 아이콘으로 뜬다', () => {
  const queries = client();
  queries.setQueryData(friendsKeys.list(), [{ username: 'carol', profile_image_url: null }]);
  expect(notificationSenderAvatarUri(queries, 'carol', 'carol')).toBeNull();
  expect(notificationSenderAvatarUri(queries, 'nobody', 'nobody')).toBeNull();
});
