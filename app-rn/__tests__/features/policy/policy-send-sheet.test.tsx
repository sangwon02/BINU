/**
 * SEND 카드 버튼 — [그대로 보내기] 는 늘, [비밀방으로] 는 연결 + 열 수 있는 상대일 때만.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Dimensions, Keyboard, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { useLanguageStore } from '@/features/i18n/language-store';
import type { PolicyModuleState } from '@/features/policy/send/policy-module-state';
import {
  PolicySendSheet,
  type PolicySendSheetProps,
} from '@/features/policy/send/policy-send-sheet';
import type { PolicyHit } from '@/features/policy/types';

const rrn: PolicyHit = {
  key: 'format:rrn',
  kind: 'format',
  label: '주민등록번호',
  origin: 'builtin',
};

function props(over: Partial<PolicySendSheetProps> = {}): PolicySendSheetProps {
  return {
    visible: true,
    phase: 'card',
    hits: [rrn],
    moduleState: 'none',
    secretAllowed: true,
    busy: false,
    onSecret: jest.fn(),
    onSendAnyway: jest.fn(),
    onCloseStart: jest.fn(),
    onClose: jest.fn(),
    ...over,
  };
}

describe('버튼', () => {
  it.each<[PolicyModuleState, boolean, boolean]>([
    ['connected', true, true],
    ['connected', false, false],
    ['detached', true, false],
    ['none', true, false],
  ])(
    '모듈 %s · 열 수 있는 상대 %s → [비밀방으로] %s',
    async (moduleState, secretAllowed, shown) => {
      await render(<PolicySendSheet {...props({ moduleState, secretAllowed })} />);
      expect(screen.getByTestId('policy-send-anyway')).toBeTruthy();
      expect(screen.queryByTestId('policy-send-secret') !== null).toBe(shown);
    },
  );

  it('누르면 각자 부른다', async () => {
    const p = props({ moduleState: 'connected' });
    await render(<PolicySendSheet {...p} />);
    await act(async () => fireEvent.press(screen.getByTestId('policy-send-secret')));
    await act(async () => fireEvent.press(screen.getByTestId('policy-send-anyway')));
    expect(p.onSecret).toHaveBeenCalledTimes(1);
    expect(p.onSendAnyway).toHaveBeenCalledTimes(1);
  });

  it('비밀방을 여는 동안에는 둘 다 잠긴다', async () => {
    const p = props({ moduleState: 'connected', busy: true });
    await render(<PolicySendSheet {...p} />);
    await act(async () => fireEvent.press(screen.getByTestId('policy-send-secret')));
    await act(async () => fireEvent.press(screen.getByTestId('policy-send-anyway')));
    expect(p.onSecret).not.toHaveBeenCalled();
    expect(p.onSendAnyway).not.toHaveBeenCalled();
  });

  it('여는 동안(돌림표만 보일 때)도 스크린리더는 버튼 이름을 읽는다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await render(<PolicySendSheet {...props({ moduleState: 'connected', busy: true })} />);
    expect(screen.getByTestId('policy-send-secret')).toHaveAccessibleName('비밀방으로');
    expect(screen.getByTestId('policy-send-anyway')).toHaveAccessibleName('그대로 보내기');
  });

  it('떨어졌다가 시트가 떠 있는 동안 연결되면 그 자리에서 나타나고 문구도 바뀐다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const p = props({ moduleState: 'detached' });
    const view = await render(<PolicySendSheet {...p} />);
    expect(screen.queryByTestId('policy-send-secret')).toBeNull();
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(
      '「주민등록번호」 형식이 들어 있어요. 모듈을 붙이면 비밀방으로 보낼 수 있어요.',
    );
    await view.rerender(<PolicySendSheet {...p} moduleState="connected" />);
    expect(screen.getByTestId('policy-send-secret')).toHaveTextContent('비밀방으로');
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(
      '「주민등록번호」 형식이 들어 있어요. 비밀방으로 보낼까요?',
    );
  });
});

it('확인 중에는 [그대로 보내기] 만 둔다', async () => {
  await render(<PolicySendSheet {...props({ phase: 'checking', moduleState: 'connected' })} />);
  expect(screen.getByTestId('policy-send-checking')).toBeTruthy();
  expect(screen.queryByTestId('policy-send-secret')).toBeNull();
  expect(screen.getByTestId('policy-send-anyway')).toBeTruthy();
});

it('바깥을 누르면 닫기만 한다(보내지 않는다) — 취소는 내려가기 전에 먼저 알린다', async () => {
  const p = props();
  const order: string[] = [];
  (p.onCloseStart as jest.Mock).mockImplementation(() => order.push('start'));
  (p.onClose as jest.Mock).mockImplementation(() => order.push('close'));
  await render(<PolicySendSheet {...p} />);
  await act(async () => fireEvent.press(screen.getByTestId('policy-send-backdrop')));
  expect(order).toEqual(['start', 'close']);
  expect(p.onSendAnyway).not.toHaveBeenCalled();
});

describe('자판', () => {
  const BOTTOM_INSET = 34;
  const padding = () =>
    StyleSheet.flatten(screen.getByTestId('policy-send-sheet').props.style).paddingBottom;
  const renderWithInsets = (over: Partial<PolicySendSheetProps> = {}) =>
    render(
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: BOTTOM_INSET, left: 0 }}>
        <PolicySendSheet {...props({ moduleState: 'connected', ...over })} />
      </SafeAreaInsetsContext.Provider>,
    );

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('SEND 는 자판이 떠 있는 채 눌린다 — 시트를 자판 위로 올려 버튼이 자판 뒤에 깔리지 않게', async () => {
    const lift = 336;
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    jest.spyOn(Keyboard, 'metrics').mockReturnValue({
      screenX: 0,
      screenY: Dimensions.get('screen').height - lift,
      width: 390,
      height: lift,
    });
    await renderWithInsets();
    expect(padding()).toBe(12 + lift);
  });

  it("'확인 중' 도 같다", async () => {
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    jest.spyOn(Keyboard, 'metrics').mockReturnValue({
      screenX: 0,
      screenY: Dimensions.get('screen').height - 300,
      width: 390,
      height: 300,
    });
    await renderWithInsets({ phase: 'checking' });
    expect(padding()).toBe(12 + 300);
  });

  it('자판이 닫혀 있으면 하단 안전영역만', async () => {
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
    await renderWithInsets();
    expect(padding()).toBe(12 + BOTTOM_INSET);
  });
});
