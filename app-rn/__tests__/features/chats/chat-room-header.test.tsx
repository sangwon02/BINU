/**
 * 채팅방 공용 상단바 — 부제(인원수) × 잠금 상태줄 공존 회귀 방어.
 *
 * 머지 감사에서 잡힌 죽은 배선: 잠금 상태 문구가 부제 줄을 독점해, 비밀 그룹이
 * 넘기는 `${n}명` subtitle 이 어떤 경우에도 렌더되지 않았다 (일반 그룹은 잠금이
 * 없어 인원수가 보였다). 지금은 잠금 문구 앞에 `n명 · 잠금 문구` 로 병기한다 —
 * 여기서 그 계약을 고정한다.
 *
 * 잠금 스위치는 채팅 설정 시트로 옮겼다(2026-11-05 · my-message-lock-sheet.test).
 * 상단바에 버튼은 없어도 상태 문구는 남아야 한다 — 이 기능에서 가장 나쁜 상태는
 * "켠 줄 알았는데 안 켜져 있는" 것이다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { ChatRoomHeader } from '@/features/chats/components/chat-room-header';
import { useLanguageStore } from '@/features/i18n/language-store';

describe('ChatRoomHeader · 부제와 잠금 상태줄', () => {
  it('lockOn 없는 방(일반 그룹)은 subtitle 이 단독으로 보인다', async () => {
    const view = await render(
      <ChatRoomHeader title="스터디방" subtitle="4 members" onBack={() => {}} />,
    );
    expect(view.getByText('4 members')).toBeTruthy();
    expect(view.queryByText(/Members can read anytime/)).toBeNull();

    await view.unmount();
  });

  it('lockOn + subtitle 이면 인원수가 잠금 문구에 병기된다 (꺼짐)', async () => {
    const view = await render(
      <ChatRoomHeader title="비밀방" subtitle="3 members" onBack={() => {}} lockOn={false} />,
    );
    expect(view.getByText('3 members · Members can read anytime')).toBeTruthy();

    await view.unmount();
  });

  it('lockOn + subtitle 이면 인원수가 잠금 문구에 병기된다 (켜짐)', async () => {
    const view = await render(
      <ChatRoomHeader title="비밀방" subtitle="3 members" onBack={() => {}} lockOn />,
    );
    expect(view.getByText("3 members · Members can read only while I'm in this chat")).toBeTruthy();

    await view.unmount();
  });

  it('한국어 모드는 잠금 문구 · 라벨이 예전 한국어 그대로다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const view = await render(
        <ChatRoomHeader
          title="비밀방"
          subtitle="3명"
          onBack={() => {}}
          onOpenSettings={() => {}}
          lockOn
        />,
      );
      expect(view.getByText('3명 · 내가 이 방에 있을 때만 멤버가 읽을 수 있음')).toBeTruthy();
      expect(view.getByLabelText('뒤로')).toBeTruthy();
      expect(view.getByLabelText('채팅방 설정')).toBeTruthy();
      await view.unmount();
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('subtitle 이 null 이면 잠금 문구만 단독으로 보인다 (선행 · 없음)', async () => {
    const view = await render(
      <ChatRoomHeader title="비밀방" subtitle={null} onBack={() => {}} lockOn={false} />,
    );
    expect(view.getByText('Members can read anytime')).toBeTruthy();

    await view.unmount();
  });

  it('상단바에는 잠금 버튼이 없다 — 켜져 있어도 상태 문구만 남는다', async () => {
    const view = await render(
      <ChatRoomHeader
        title="비밀방"
        subtitle="3명"
        onBack={() => {}}
        onOpenSettings={() => {}}
        lockOn
      />,
    );
    expect(view.queryByTestId('copresence-toggle')).toBeNull();
    expect(view.queryByRole('switch')).toBeNull();
    expect(view.getByText("3명 · Members can read only while I'm in this chat")).toBeTruthy();

    await view.unmount();
  });
});
