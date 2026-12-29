import { act, render } from '@testing-library/react-native';

import { useLanguageStore } from '@/features/i18n/language-store';
import { notificationAgeLabel } from '@/features/notifications/chat-notification-model';
import {
  InAppNotificationBanner,
  useInAppBannerStore,
} from '@/features/notifications/in-app-banner';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 59, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/features/chats/use-open-chat-room', () => ({ useOpenChatRoom: () => jest.fn() }));

const base = { conversationId: 'alice', title: 'Alice', body: '안녕', isSecret: false };

afterEach(async () => {
  await act(async () => useInAppBannerStore.getState().dismiss());
});

it('1:1 에는 단톡방 이름 줄이 없다', async () => {
  const screen = await render(<InAppNotificationBanner />);
  await act(async () => useInAppBannerStore.getState().show(base));
  expect(screen.queryByTestId('in-app-banner-group')).toBeNull();
});

it('단톡방은 이름 줄이 나오고, 본문은 2줄에서 줄인다', async () => {
  const screen = await render(<InAppNotificationBanner />);
  await act(async () =>
    useInAppBannerStore.getState().show({ ...base, conversationId: 'g_1', groupName: '동아리방' }),
  );
  expect(screen.getByTestId('in-app-banner-group').props.children).toBe('동아리방');
  expect(screen.getByTestId('in-app-banner-body').props.numberOfLines).toBe(2);
});

it('프사가 있으면 그 사진, 없으면 앱 로고', async () => {
  const screen = await render(<InAppNotificationBanner />);
  await act(async () => useInAppBannerStore.getState().show(base));
  expect(screen.queryByTestId('in-app-banner-avatar')).toBeNull();
  await act(async () =>
    useInAppBannerStore.getState().show({ ...base, senderAvatarUri: 'https://cdn.test/a.jpg' }),
  );
  expect(screen.getByTestId('in-app-banner-avatar').props.source).toEqual({
    uri: 'https://cdn.test/a.jpg',
  });
});

describe('notificationAgeLabel', () => {
  const now = 1_800_000_000_000;
  const MIN = 60_000;

  it.each([
    [undefined, 'now'],
    [now - 30_000, 'now'],
    [now + 5 * MIN, 'now'], // 기기 시계가 늦어도 음수로 찍지 않는다
    [now - 5 * MIN, '5m ago'],
    [now - 60 * MIN, '1h ago'],
    [now - 25 * 60 * MIN, '1d ago'],
  ])('%s → %s', (sentAt, label) => {
    useLanguageStore.setState({ language: 'en' });
    expect(notificationAgeLabel(sentAt, now)).toBe(label);
  });
});
