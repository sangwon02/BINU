import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { GameScreen } from '@/features/games/components/game-screen';
import { parseGameBody } from '@/features/games/game-body';

jest.mock('@/features/games/game-played-store', () => ({
  markAnswered: jest.fn(),
  useAnswered: () => false,
}));

const grant = { nativeEvent: { locationX: 50, locationY: 20 } };

async function playUntilOver() {
  // 아무것도 안 하면 끝난다 — ship 은 떨어져서, rush 는 벌레가 선까지 내려와서.
  // 걸음 하나씩 돌리면 판이 끝날 때까지 act 가 1500 번이라 테스트 시간을 넘긴다.
  for (let i = 0; i < 300; i += 1) {
    await act(async () => {
      jest.advanceTimersByTime(200);
    });
  }
}

describe('GameScreen', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('새 도전 — 고르기 → 하기 → 도전장 보내기', async () => {
    const onSend = jest.fn(async () => undefined);
    const onClose = jest.fn();
    await render(<GameScreen launch={{ mode: 'new' }} onSend={onSend} onClose={onClose} />);
    await fireEvent.press(screen.getByTestId('game-pick-rush'));
    await fireEvent(screen.getByTestId('game-canvas'), 'responderGrant', grant);
    await fireEvent(screen.getByTestId('game-canvas'), 'responderRelease', grant);
    await playUntilOver();
    expect(screen.getByTestId('game-result')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('game-send-challenge'));
    expect(onSend).toHaveBeenCalledTimes(1);
    const sent = parseGameBody((onSend.mock.calls[0] as unknown as [string])[0]);
    expect(sent).toMatchObject({ kind: 'challenge', game: 'rush' });
    expect(onClose).toHaveBeenCalled();
    // 한 판을 끝까지 돌려서 오래 걸린다.
  }, 30000);

  it('받은 도전 — 같은 판으로 한 번, 끝나면 결과가 바로 간다', async () => {
    const onSend = jest.fn(async () => undefined);
    await render(
      <GameScreen
        launch={{
          mode: 'answer',
          challengerName: '민지',
          challenge: { kind: 'challenge', game: 'ship', cid: 'abc123def456', seed: 42, score: 999 },
        }}
        onSend={onSend}
        onClose={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('game-pick-ship')).toBeNull();
    await fireEvent(screen.getByTestId('game-canvas'), 'responderGrant', grant);
    await fireEvent(screen.getByTestId('game-canvas'), 'responderRelease', grant);
    await playUntilOver();
    expect(onSend).toHaveBeenCalledTimes(1);
    const sent = parseGameBody((onSend.mock.calls[0] as unknown as [string])[0]);
    expect(sent).toMatchObject({ kind: 'result', cid: 'abc123def456', seed: 42, rival: 999 });
    expect(screen.getByText('You lose…')).toBeTruthy();
  });
});
