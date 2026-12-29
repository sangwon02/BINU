import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { StationPad } from '@/features/games/components/arcade-scene';

const U = 2;
const X = { left: 10 * U, right: 33 * U, jump: 102 * U };

const touchesOf = (...list: [number, number][]) =>
  list.map(([identifier, locationX]) => ({ identifier, locationX }));

async function setup() {
  const onPad = jest.fn();
  const onJump = jest.fn();
  const view = await render(<StationPad u={U} onPad={onPad} onJump={onJump} />);
  const pad = view.getByTestId('game-pad');
  // 마지막 손가락이 새로 누른 손가락이다.
  const start = (...t: [number, number][]) =>
    fireEvent(pad, 'touchStart', {
      nativeEvent: { touches: touchesOf(...t), changedTouches: touchesOf(...t.slice(-1)) },
    });
  const end = (gone: number, ...t: [number, number][]) =>
    fireEvent(pad, 'touchEnd', {
      nativeEvent: {
        touches: touchesOf(...t),
        changedTouches: [{ identifier: gone, locationX: 0 }],
      },
    });
  return { onPad, onJump, start, end };
}

describe('StationPad — 두 손가락', () => {
  it('방향을 누른 채 점프하고, 점프를 떼도 이동이 이어진다', async () => {
    const { onPad, onJump, start, end } = await setup();
    await start([1, X.left]);
    expect(onPad).toHaveBeenLastCalledWith('dx', -1);

    await start([1, X.left], [2, X.jump]);
    expect(onJump).toHaveBeenCalledTimes(1);

    onPad.mockClear();
    await end(2, [1, X.left]);
    expect(onPad).not.toHaveBeenCalled();

    await end(1);
    expect(onPad).toHaveBeenLastCalledWith('dx', 0);
  });

  it('오른쪽을 떼도 왼쪽을 누르고 있으면 왼쪽으로 간다', async () => {
    const { onPad, start, end } = await setup();
    await start([1, X.right]);
    await start([1, X.right], [2, X.left]);
    await end(1, [2, X.left]);
    expect(onPad).toHaveBeenLastCalledWith('dx', -1);
  });

  it('게임 판을 누른 손가락은 패드 버튼으로 치지 않고, 이동이 남지 않는다', async () => {
    const { onPad, onJump, start, end } = await setup();
    // 9번 손가락은 판 위에 있다 — iOS 의 touches 에는 들어오지만 패드에서 시작하지 않았다.
    await start([9, X.left], [2, X.jump]);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onPad).not.toHaveBeenCalled();
    await end(2, [9, X.left]);
    expect(onPad).not.toHaveBeenCalled();
  });

  it('점프는 누를 때 한 번만이다', async () => {
    const { onJump, start } = await setup();
    await start([1, X.jump]);
    await start([1, X.jump]);
    expect(onJump).toHaveBeenCalledTimes(1);
  });
});
