/** 친구 요청 모달도 친구 목록과 같은 기본 프로필을 쓴다 — 예전엔 옛 색을 따로 박아 두었다. */

import { render } from '@testing-library/react-native';

import { ContactRequestModal } from '@/features/friends/components/add-friend-modals';
import { AVATAR_FALLBACK_MARK } from '@/features/friends/components/friend-row';

jest.mock('@/features/onboarding/components/onboarding-pixel-mark', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    OnboardingPixelMark: ({ color }: { color: string }) => <Text testID="pixel-mark">{color}</Text>,
  };
});

const props = {
  visible: true,
  name: 'Alice',
  handle: 'alice',
  statusMessage: null,
  isSubmitting: false,
  onAccept: jest.fn(),
  onDecline: jest.fn(),
  onClose: jest.fn(),
};

it('사진이 없으면 공용 기본 프로필 색으로 그린다', async () => {
  const screen = await render(<ContactRequestModal {...props} imageUri={null} />);
  expect(screen.getByTestId('pixel-mark').props.children).toBe(AVATAR_FALLBACK_MARK);
});

it('사진이 있으면 기본 프로필을 그리지 않는다', async () => {
  const screen = await render(
    <ContactRequestModal {...props} imageUri="https://cdn.test/alice.jpg" />,
  );
  expect(screen.queryByTestId('pixel-mark')).toBeNull();
});
