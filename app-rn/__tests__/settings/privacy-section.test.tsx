/**
 * 설정 "개인정보" 구역 (2026-10-27) — 비공개 계정 스위치 + 차단한 사용자 입구.
 *
 * 구역 자체는 순수 컴포넌트다. 서버가 이 기능을 모르면(옛 서버) 설정 화면이 이 구역을 아예 안
 * 그린다 — 그 판정(`isSocialCapable`)은 `use-social-capability.test.ts` 가 지킨다.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { useLanguageStore } from '@/features/i18n/language-store';
import {
  PrivacySection,
  type PrivacySectionProps,
} from '@/features/settings/components/privacy-section';

function props(over: Partial<PrivacySectionProps> = {}): PrivacySectionProps {
  return {
    isPrivate: false,
    updating: false,
    onTogglePrivate: jest.fn(),
    onOpenBlockedUsers: jest.fn(),
    ...over,
  };
}

describe('PrivacySection', () => {
  it('스위치는 지금 값을 보여 주고, 바꾸면 새 값으로 콜백한다', async () => {
    const p = props({ isPrivate: false });
    const view = await render(<PrivacySection {...p} />);
    try {
      const toggle = view.getByTestId('settings-private-account');
      expect(toggle.props.value).toBe(false);
      await fireEvent(toggle, 'valueChange', true);
      expect(p.onTogglePrivate).toHaveBeenCalledWith(true);
    } finally {
      await view.unmount();
    }
  });

  it('바꾸는 중에는 스위치를 잠근다', async () => {
    const view = await render(<PrivacySection {...props({ isPrivate: true, updating: true })} />);
    try {
      const toggle = view.getByTestId('settings-private-account');
      expect(toggle.props.value).toBe(true);
      expect(toggle.props.disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('차단한 사용자 행은 목록 화면을 연다', async () => {
    const p = props();
    const view = await render(<PrivacySection {...p} />);
    try {
      await fireEvent.press(view.getByTestId('settings-blocked-users'));
      expect(p.onOpenBlockedUsers).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it('한국어 문구 — 개인정보 · 비공개 계정 · 안내 · 차단한 사용자', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<PrivacySection {...props()} />);
    try {
      expect(view.getByText('개인정보')).toBeTruthy();
      expect(view.getByText('비공개 계정')).toBeTruthy();
      expect(view.getByText('켜면 나를 추가할 때 내 승인이 필요해요')).toBeTruthy();
      expect(view.getByText('차단한 사용자')).toBeTruthy();
    } finally {
      await view.unmount();
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('연락처로 친구 자동 추가 스위치 (2026-10-30) — 넘기면 서고, 바꾸면 콜백 · 켜는 중엔 잠근다', async () => {
    const onToggleContactAutoAdd = jest.fn();
    const view = await render(
      <PrivacySection
        {...props({ contactAutoAdd: false, onToggleContactAutoAdd, contactAutoAddBusy: false })}
      />,
    );
    try {
      const toggle = view.getByTestId('settings-contact-auto-add');
      expect(toggle.props.value).toBe(false);
      await fireEvent(toggle, 'valueChange', true);
      expect(onToggleContactAutoAdd).toHaveBeenCalledWith(true);
      await view.rerender(
        <PrivacySection
          {...props({ contactAutoAdd: true, onToggleContactAutoAdd, contactAutoAddBusy: true })}
        />,
      );
      expect(view.getByTestId('settings-contact-auto-add').props.disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('켜 두었는데 연락처 권한이 꺼져 있으면 (2026-10-31) — 안내 대신 "권한 꺼짐" · 누르면 설정 앱', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const onOpenContactSettings = jest.fn();
    const base = {
      contactAutoAdd: true,
      onToggleContactAutoAdd: jest.fn(),
      onOpenContactSettings,
    };
    const view = await render(
      <PrivacySection {...props({ ...base, contactPermissionOff: true })} />,
    );
    try {
      const warning = view.getByTestId('settings-contact-permission-off');
      expect(view.getByText('연락처 권한 꺼짐 · 눌러서 설정에서 켜 주세요')).toBeTruthy();
      await fireEvent.press(warning);
      expect(onOpenContactSettings).toHaveBeenCalledTimes(1);
      // 권한이 있으면 원래 안내 문장.
      await view.rerender(<PrivacySection {...props({ ...base, contactPermissionOff: false })} />);
      expect(view.queryByTestId('settings-contact-permission-off')).toBeNull();
      // 꺼 둔 상태면 권한과 상관없이 원래 안내 문장.
      await view.rerender(
        <PrivacySection
          {...props({ ...base, contactAutoAdd: false, contactPermissionOff: true })}
        />,
      );
      expect(view.queryByTestId('settings-contact-permission-off')).toBeNull();
    } finally {
      await view.unmount();
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('콜백을 안 넘기면 연락처 스위치는 없다', async () => {
    const view = await render(<PrivacySection {...props()} />);
    try {
      expect(view.queryByTestId('settings-contact-auto-add')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
