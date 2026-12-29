/**
 * 앱 소리 선택 시트 (2026-10-30) — 설정의 알림음 · 보낼 때 · 받을 때 소리.
 *
 * 지키는 것: 1번 ~ 6번이 모두 보인다 · 연 자리의 제목과 그 자리의 지금 값에 ✓ · 누르면 그 자리에
 * 저장하고 그 소리를 들려준다(시트는 닫지 않는다 — 번갈아 들어 보게).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { fireEvent, render, within } from '@testing-library/react-native';
import React from 'react';
import { Linking } from 'react-native';

import { AppSoundSheet } from '@/features/notifications/components/app-sound-sheet';
import { useAppSoundStore } from '@/features/notifications/app-sound-store';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockPreview = jest.fn();
jest.mock('@/features/chats/send-sound', () => ({
  playAppSoundPreview: (id: string) => mockPreview(id),
}));

beforeEach(() => {
  mockPreview.mockClear();
  useLanguageStore.setState({ language: 'ko' });
  useAppSoundStore.setState({ notifyChannelQuieted: null });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('AppSoundSheet', () => {
  it('연 자리의 제목과 값 — 1번 ~ 6번, 지금 값에 ✓', async () => {
    const view = await render(
      <AppSoundSheet
        visible
        slot="send"
        values={{ notify: '1', send: '4', receive: '6' }}
        onSelect={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    try {
      expect(view.getByText('보낼 때 소리')).toBeTruthy();
      for (const id of ['1', '2', '3', '4', '5', '6']) {
        expect(view.getByTestId(`app-sound-${id}`)).toBeTruthy();
      }
      expect(within(view.getByTestId('app-sound-4')).getByText('✓')).toBeTruthy();
      expect(within(view.getByTestId('app-sound-1')).queryByText('✓')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('설명은 소리 느낌만 — 게임 이름(~풍)은 넣지 않는다 (2026-10-31)', async () => {
    const view = await render(
      <AppSoundSheet
        visible
        slot="send"
        values={{ notify: '1', send: '1', receive: '1' }}
        onSelect={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    try {
      expect(within(view.getByTestId('app-sound-1')).getByText('둥둥 + 레이저')).toBeTruthy();
      expect(within(view.getByTestId('app-sound-6')).getByText('짧은 뾰잉')).toBeTruthy();
      expect(view.queryByText(/풍/)).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('누르면 그 자리에 저장하고 그 소리를 들려준다 — 시트는 닫지 않는다', async () => {
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const view = await render(
      <AppSoundSheet
        visible
        slot="receive"
        values={{ notify: '1', send: '1', receive: '1' }}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    try {
      await fireEvent.press(view.getByTestId('app-sound-5'));
      expect(onSelect).toHaveBeenCalledWith('receive', '5');
      expect(mockPreview).toHaveBeenCalledWith('5');
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });
});

/**
 * 되살아난 채널 안내 (2026-10-31) — 지운 번호를 다시 골라 안드로이드가 예전 설정(꺼 둠 · 무음)을 되살리면
 * 알림음 자리에서 안내와 '설정 열기' 를 띄운다.
 */
describe('AppSoundSheet · 되살아난 채널 안내', () => {
  const sheet = (slot: 'notify' | 'send', notify: '3' | '5') => (
    <AppSoundSheet
      visible
      slot={slot}
      values={{ notify, send: '1', receive: '1' }}
      onSelect={jest.fn()}
      onClose={jest.fn()}
    />
  );

  it('고른 알림음의 채널이 꺼진 채 되살아났으면 안내를 띄우고, 설정 열기를 누르면 설정을 열고 안내를 내린다', async () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    useAppSoundStore.setState({ notifyChannelQuieted: '3' });
    const view = await render(sheet('notify', '3'));
    try {
      expect(view.getByTestId('app-sound-channel-notice')).toBeTruthy();
      await fireEvent.press(view.getByText('설정 열기'));
      expect(openSettings).toHaveBeenCalledTimes(1);
      expect(useAppSoundStore.getState().notifyChannelQuieted).toBeNull();
      expect(view.queryByTestId('app-sound-channel-notice')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('다른 번호를 골랐거나 알림음이 아닌 자리면 띄우지 않는다', async () => {
    useAppSoundStore.setState({ notifyChannelQuieted: '3' });
    const other = await render(sheet('notify', '5'));
    try {
      expect(other.queryByTestId('app-sound-channel-notice')).toBeNull();
    } finally {
      await other.unmount();
    }
    const send = await render(sheet('send', '3'));
    try {
      expect(send.queryByTestId('app-sound-channel-notice')).toBeNull();
    } finally {
      await send.unmount();
    }
  });
});
