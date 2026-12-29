/**
 * 보내기 버튼 — 두 번 보내짐 · iOS 천지인 마지막 글자 (2026-10-22 · TestFlight 실기기 제보).
 *
 *  - 활발한 단톡에서 한 번 보낸 글이 내 화면 · 상대 화면 모두 두 줄로 생겼다. 화면이 바쁘면 첫
 *    누름의 결과(입력창 비우기)가 그려지기 전에 두 번째 누름이 들어와 같은 글로 각각 보냈다.
 *  - 천지인으로 "아야" 를 보내면 "아ㅇ" 가 갔다. 마지막 글자가 조합 중이라 입력창 글(state)에
 *    아직 없었다 — 조합을 확정한 실제 글로 보낸다.
 */

import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

const mockCommit = jest.fn<Promise<string | null>, []>();
let mockCanCommit = false;
jest.mock('@/features/chats/text-composition', () => ({
  canCommitTextComposition: () => mockCanCommit,
  commitTextComposition: () => mockCommit(),
}));

import { ComposerBar } from '@/features/chats/components/composer-bar';

function props(over: Partial<React.ComponentProps<typeof ComposerBar>> = {}) {
  return { testIDPrefix: 'test', value: '', onChangeText: jest.fn(), onSend: jest.fn(), ...over };
}

beforeEach(() => {
  mockCanCommit = false;
  mockCommit.mockReset();
});

describe('<ComposerBar /> · 두 번 보내짐', () => {
  it('입력창이 비워지기 전에 들어온 두 번째 누름은 버린다', async () => {
    const p = props({ value: 'ㅋㅋ' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(1);
    expect(p.onSend).toHaveBeenCalledWith('ㅋㅋ');
    await view.unmount();
  });

  it('비워진 뒤 같은 글을 다시 쓰면 다시 보낸다', async () => {
    const p = props({ value: 'ㅋㅋ' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await view.rerender(<ComposerBar {...p} value="" />);
    await view.rerender(<ComposerBar {...p} value="ㅋㅋ" />);
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});

describe('<ComposerBar /> · iOS 조합 확정', () => {
  it('조합을 확정한 실제 글로 보낸다 — "아ㅇ" 가 아니라 "아야"', async () => {
    mockCanCommit = true;
    mockCommit.mockResolvedValue('아야');
    const p = props({ value: '아ㅇ' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith('아야'));
    expect(p.onSend).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('확정을 기다리는 동안 들어온 누름은 버리고, 확정 실패면 지금 글로 보낸다', async () => {
    mockCanCommit = true;
    let resolve: (v: string | null) => void = () => undefined;
    mockCommit.mockReturnValue(new Promise((r) => (resolve = r)));
    const p = props({ value: '안녕' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await fireEvent.press(view.getByTestId('test-send'));
    resolve(null);
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith('안녕'));
    expect(p.onSend).toHaveBeenCalledTimes(1);
    expect(mockCommit).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('<ComposerBar /> · 마지막 글자 빠짐', () => {
  // 2026-10-23 QA: 보내자마자 'c6' 을 치고 0.25~0.6초 뒤 보내면 'c' 가 갔다. 화면이 바쁘면 마지막
  // 글자 입력과 보내기 누름이 한 번에 들어와, 마지막 글자가 그려지기 전의 `value` 로 보냈다.
  // 아래에서 `rerender` 를 안 하는 것이 "아직 안 그려짐" 이다.

  it('아직 그려지지 않은 마지막 입력까지 보낸다 — "c" 가 아니라 "c6"', async () => {
    const p = props({ value: 'c' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.changeText(view.getByTestId('test-input'), 'c6');
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(1);
    expect(p.onSend).toHaveBeenCalledWith('c6');
    expect(p.onChangeText).toHaveBeenCalledWith('c6');
    await view.unmount();
  });

  it('그렇게 보낸 뒤 비워지기 전에 또 누르면 여전히 한 번만 보낸다', async () => {
    const p = props({ value: 'c' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.changeText(view.getByTestId('test-input'), 'c6');
    await fireEvent.press(view.getByTestId('test-send'));
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('보낸 뒤 다시 쳤으면 같은 글이라도 새 글로 보낸다', async () => {
    const p = props({ value: 'ㅋㅋ' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await fireEvent.changeText(view.getByTestId('test-input'), 'ㅋ');
    await fireEvent.changeText(view.getByTestId('test-input'), 'ㅋㅋ');
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('부모가 바꾼 값(임시 저장 복원 · 비우기)을 따라간다', async () => {
    const p = props({ value: 'a' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.changeText(view.getByTestId('test-input'), 'ab');
    await view.rerender(<ComposerBar {...p} value="restored" />);
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledWith('restored');
    await view.unmount();
  });

  it('다 지웠는데 아직 안 그려졌으면 빈 글을 보내지 않는다', async () => {
    const p = props({ value: 'a' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.changeText(view.getByTestId('test-input'), '');
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('iOS — 조합 확정 전에 친 마지막 글자도 확정 실패 시 보낸다', async () => {
    mockCanCommit = true;
    mockCommit.mockResolvedValue(null);
    const p = props({ value: 'c' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.changeText(view.getByTestId('test-input'), 'c6');
    await fireEvent.press(view.getByTestId('test-send'));
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith('c6'));
    await view.unmount();
  });

  it('iOS — 확정하며 들어온 입력이 있어도 확정한 글을 두 번 보내지 않는다', async () => {
    mockCanCommit = true;
    let resolve: (v: string | null) => void = () => undefined;
    mockCommit.mockReturnValue(new Promise((r) => (resolve = r)));
    const p = props({ value: '아ㅇ' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    // 네이티브가 조합을 확정하며 입력창 글이 바뀐다.
    await fireEvent.changeText(view.getByTestId('test-input'), '아야');
    resolve('아야');
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith('아야'));
    mockCommit.mockResolvedValue('아야');
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('<ComposerBar /> · 이모티콘만 보내기', () => {
  it('글이 없어도 고른 이모티콘이 있으면 보낸다', async () => {
    const p = props({ value: '', hasPendingAttachment: true });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledWith('');
    await view.unmount();
  });

  it('두 번째 이모티콘도 보낸다 — 빈 글은 두 번 보내기 막기에 걸리지 않는다', async () => {
    const p = props({ value: '', hasPendingAttachment: true });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await view.rerender(<ComposerBar {...p} hasPendingAttachment={false} />);
    await view.rerender(<ComposerBar {...p} hasPendingAttachment />);
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('iOS 조합 확정 경로에서도 이모티콘만 보낸다', async () => {
    mockCanCommit = true;
    mockCommit.mockResolvedValue('');
    const p = props({ value: '', hasPendingAttachment: true });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith(''));
    await view.unmount();
  });

  it('이모티콘도 글도 없으면 보내지 않는다', async () => {
    const p = props({ value: '' });
    const view = await render(<ComposerBar {...p} />);
    await fireEvent.press(view.getByTestId('test-send'));
    expect(p.onSend).not.toHaveBeenCalled();
    await view.unmount();
  });
});
