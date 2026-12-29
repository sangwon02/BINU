import { fireEvent, render, screen } from '@testing-library/react-native';

import { ReactionRow } from '@/features/chats/components/reaction-row';
import { reactionWhoList } from '@/features/chats/components/reaction-who-sheet';

jest.mock('@/features/friends/use-display-name', () => ({
  useDisplayName: () => (u: string) => (u === 'minji' ? '민지' : u),
}));
jest.mock('@/features/friends/use-avatar-resolver', () => ({
  useAvatarResolver: () => () => null,
}));

describe('reactionWhoList', () => {
  it('공감 순서대로, 같은 공감이면 나 먼저 · 모르는 값은 버린다', () => {
    const list = reactionWhoList(
      { minji: 'check', me: 'heart', bob: 'heart', x: 'unknown' as never },
      'me',
    );
    expect(list).toEqual([
      { userId: 'me', emoji: 'heart' },
      { userId: 'bob', emoji: 'heart' },
      { userId: 'minji', emoji: 'check' },
    ]);
  });
});

describe('ReactionRow · 공감한 사람', () => {
  const reactions = { me: 'heart', minji: 'heart', bob: 'check' } as const;

  it('칩을 짧게 누르면 지금처럼 내 공감 토글, 길게 누르면 그 공감 탭으로 시트가 열린다', async () => {
    const onToggle = jest.fn();
    await render(
      <ReactionRow reactions={reactions} selfId="me" mine={false} onToggle={onToggle} />,
    );
    await fireEvent.press(screen.getByTestId('reaction-chip-heart'));
    expect(onToggle).toHaveBeenCalledWith('heart');
    expect(screen.queryByTestId('reaction-who-sheet')).toBeNull();

    await fireEvent(screen.getByTestId('reaction-chip-heart'), 'longPress');
    expect(screen.getByTestId('reaction-who-sheet')).toBeTruthy();
    // 하트 탭 — 나 · 민지만.
    expect(screen.getByTestId('reaction-who-row-me')).toBeTruthy();
    expect(screen.getByTestId('reaction-who-row-minji')).toBeTruthy();
    expect(screen.queryByTestId('reaction-who-row-bob')).toBeNull();
    expect(screen.getByText('민지')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('reaction-who-tab-all'));
    expect(screen.getByTestId('reaction-who-row-bob')).toBeTruthy();
  });

  it('단톡은 스레드가 준 이름(방 명부)을 쓴다', async () => {
    await render(
      <ReactionRow
        reactions={reactions}
        selfId="me"
        mine
        nameOf={(u) => (u === 'bob' ? '밥(단톡)' : u)}
      />,
    );
    await fireEvent(screen.getByTestId('reaction-chip-check'), 'longPress');
    expect(screen.getByText('밥(단톡)')).toBeTruthy();
  });
});
