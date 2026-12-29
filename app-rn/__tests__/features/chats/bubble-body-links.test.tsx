import { fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Linking } from 'react-native';

import { BubbleBody } from '@/features/chats/components/bubble-body';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));

describe('BubbleBody · 링크 바로가기', () => {
  it('주소를 링크로 — 누르면 확인 창, 열기를 고르면 브라우저', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await render(<BubbleBody text="여기 www.binu.app 봐" mine={false} linkify />);
    await fireEvent.press(screen.getByTestId('bubble-link'));
    expect(alert).toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2]!;
    expect(open).not.toHaveBeenCalled();
    buttons.find((b) => b.style !== 'cancel')!.onPress!();
    expect(open).toHaveBeenCalledWith('https://www.binu.app');
  });

  it('linkify 를 끄면(비밀 채팅) 링크가 없다', async () => {
    await render(<BubbleBody text="www.binu.app" mine={false} />);
    expect(screen.queryByTestId('bubble-link')).toBeNull();
  });

  it('약속 강조와 함께 — 겹치지 않으면 둘 다 그린다', async () => {
    const text = '내일 3시 https://binu.app';
    await render(
      <BubbleBody
        text={text}
        mine
        linkify
        highlights={[{ start: 0, end: 5 }]}
        highlightStyle={{ color: 'red' }}
      />,
    );
    expect(screen.getByTestId('bubble-link')).toBeTruthy();
    expect(screen.getByText('내일 3시')).toBeTruthy();
  });
});
