/**
 * 채팅 설정은 **토글을 바꾸는 즉시 저장**된다.
 *
 * ⚠️ 회귀 방어 1 (2026-07-28 제보): 예전에는 "정책 적용" 버튼을 눌러야 저장됐는데, 그
 * 버튼이 시트 스크롤 아래에 있어 첫 화면에 보이지 않았다. 사용자는 토글만 바꾸고
 * 닫았고 — 아무것도 저장되지 않았다. "눌러서 보기 · 사라지는 메시지가 안 된다" 는
 * 제보의 정체가 이것이었다.
 *
 * ⚠️ 회귀 방어 2 (2026-08-14): 설정을 셋(알림 · 눌러서 보기 · 화면잠금)으로 줄이면서
 * 저장처가 서버 정책에서 로컬 스토어로 바뀌었다. 내린 항목이 슬그머니 돌아오면
 * 서버 왕복도 같이 돌아오므로 그것도 여기서 막는다.
 */

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useSecretKeyMeta: () => ({ data: null }),
  useBlastSecretRoom: () => ({ mutate: jest.fn(), isPending: false }),
  useSecretRoomOwner: () => ({ data: null }),
}));

jest.mock('@/features/chats/components/secret-pin-section', () => ({
  SecretPinSection: () => null,
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { useTapToRevealStore } from '@/features/chats/tap-to-reveal-store';
import { useNotificationMuteStore } from '@/features/notifications/notification-mute-store';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

function renderSheet() {
  return render(
    <ConversationSettingsSheet roomId="r_1" isSecretRoom={false} onClose={() => {}} />,
    { wrapper },
  );
}

// ⚠️ 첫 렌더가 이 스위트의 **모듈 그래프 전체를 처음 적재**한다 (설정 시트가 폭파 ·
// 방장 판정까지 끌고 들어온다). 뒤의 케이스가 수십 ms 인데 첫 케이스만 초 단위인
// 이유가 그것이고, 느린 머신에서는 jest 기본 5초를 넘겨 **이 파일 첫 테스트만**
// 실패했다. 적재 비용은 테스트가 재는 대상이 아니므로 상한을 넉넉히 준다.
jest.setTimeout(30_000);

beforeEach(() => {
  useTapToRevealStore.setState({ enabled: {}, hydrated: true });
  useNotificationMuteStore.setState({ muted: {}, hydrated: true });
});
afterEach(() => cleanup());

/** 스위치 순서는 화면 순서와 같다: 0 = 알림, 1 = 눌러서 보기. */
const SWITCH_NOTIFY = 0;
const SWITCH_REVEAL = 1;

describe('채팅 설정 · 토글 즉시 저장', () => {
  it('"눌러서 보기" 를 켜면 그 자리에서 저장된다', async () => {
    const view = await renderSheet();
    await waitFor(() => expect(view.queryByText('Tap to View')).not.toBeNull());

    await act(async () => {
      fireEvent(view.getAllByRole('switch')[SWITCH_REVEAL], 'valueChange', true);
    });

    expect(useTapToRevealStore.getState().enabled['r_1']).toBe(true);
  });

  it('"눌러서 보기" 를 끄면 그 방만 지워진다', async () => {
    useTapToRevealStore.setState({ enabled: { r_1: true, r_2: true }, hydrated: true });
    const view = await renderSheet();
    await waitFor(() => expect(view.queryByText('Tap to View')).not.toBeNull());

    await act(async () => {
      fireEvent(view.getAllByRole('switch')[SWITCH_REVEAL], 'valueChange', false);
    });

    expect(useTapToRevealStore.getState().enabled['r_1']).toBeUndefined();
    expect(useTapToRevealStore.getState().enabled['r_2']).toBe(true);
  });

  it('알림을 끄면 그 방이 mute 된다', async () => {
    const view = await renderSheet();
    await waitFor(() => expect(view.queryByText('Notifications')).not.toBeNull());

    await act(async () => {
      fireEvent(view.getAllByRole('switch')[SWITCH_NOTIFY], 'valueChange', false);
    });

    expect(useNotificationMuteStore.getState().muted['r_1']).toBe(true);
  });

  it('더 이상 "정책 적용" 버튼에 의존하지 않는다', async () => {
    const view = await renderSheet();
    await waitFor(() => expect(view.queryByText('Tap to View')).not.toBeNull());
    expect(view.queryByTestId('settings-apply')).toBeNull();
    expect(view.queryByTestId('settings-done')).not.toBeNull();
  });

  it('방 설정에서 내린 항목은 시트에 없다', async () => {
    // 되살아나면 서버 정책 왕복도 같이 돌아온다 — 셋으로 줄인 결정이 코드에 남아
    // 있는지를 여기서 지킨다.
    const view = await renderSheet();
    await waitFor(() => expect(view.queryByText('Tap to View')).not.toBeNull());

    expect(view.queryByText('사라지는 메시지')).toBeNull();
    expect(view.queryByText('읽음 알림')).toBeNull();
    expect(view.queryByText('다운 금지')).toBeNull();
    // 알림 · 눌러서 보기 + 일반 방의 '모듈 없으면 가리기'(2026-11-03 · 기기 로컬 · 서버 왕복 없음).
    expect(view.getAllByRole('switch')).toHaveLength(3);
  });
});
