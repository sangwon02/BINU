/**
 * PIN 게이트(PinEntry · RoomPinGate) · 2026-08 리디자인 회귀 방어.
 *
 * 게이트는 리디자인된 스레드(#000000 배경 · 라임 #D8F859) **바로 앞**에 그려지는
 * 화면인데, 레거시 팔레트가 남아 있었다: PinEntry 버튼이 `palette.binuLime`(#D6FE51),
 * 스피너가 #C6E96B, 게이트 배경이 #111111 — 통과하는 순간 라임 두 종과 배경이
 * 번쩍 갈렸다. 자물쇠도 🔒 이모지(OS 마다 색·크기가 달라 혼자 튄다)였다.
 * new-conversation-redesign.test.tsx 와 같은 방식으로 지킨다:
 *
 *  1. **🔒 이모지가 아니라 UiIcon lock** — 눈으로만 보이는 회귀라 타입체크로 못 잡는다.
 *  2. **레거시 라임 두 종(#D6FE51 · #C6E96B)이 트리 어디에도 없을 것** — 버튼은
 *     CTA 토큰, 스피너는 리디자인 라임, 배경은 리디자인 배경 토큰.
 *  3. **기능 배선 유지** — 4자리 미만 비활성 · 제출 · 취소가 비주얼 교체로 끊기지
 *     않았을 것. (게이트 자체의 잠금 동작은 room-password-guard.test.tsx 가 지킨다.)
 *
 * RNTL v14 의 render/fireEvent 는 async — await 필수.
 */

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    getItemAsync: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: jest.fn() }),
}));

import { act, cleanup, render, waitFor, fireEvent } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import * as SecureStore from 'expo-secure-store';

import { PasswordKeypadForm } from '@/features/chats/components/password-keypad-form';
import { RoomPinGate } from '@/features/chats/components/room-pin-gate';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { setPin } from '@/features/chats/secret-pin-lock';
import { redesignColors } from '@/theme/redesign';

/** 레거시 팔레트 라임(palette.binuLime). 트리에 다시 나타나면 회귀다. */
const LEGACY_LIME = '#D6FE51';
/** 예전 게이트 스피너에 하드코딩돼 있던 제3의 라임. */
const LEGACY_SPINNER_LIME = '#C6E96B';

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;
const ROOM = 'r_redesign';

beforeEach(() => {
  store.clear();
  mockBack.mockClear();
  useRoomLockStore.setState({ locked: {}, hydrated: true });
});

afterEach(() => cleanup());

/** JSON 트리 전체에서 style 색 값을 모은다 — 레거시 라임 잔존 스캔용. */
function collectStyleColors(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectStyleColors(child, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { props?: { style?: unknown }; children?: unknown };
  if (typed.props?.style !== undefined) {
    const flat = StyleSheet.flatten(typed.props.style as never) as Record<string, unknown> | null;
    if (flat) {
      for (const key of ['color', 'backgroundColor', 'borderColor'] as const) {
        if (flat[key] !== undefined) out.push(flat[key]);
      }
    }
  }
  collectStyleColors(typed.children, out);
  return out;
}

/** JSON 트리에서 host 타입이 일치하는 노드를 모은다 — 스피너 prop 검사용. */
function collectHostNodes(
  node: unknown,
  type: string,
  out: { props?: Record<string, unknown> }[] = [],
): { props?: Record<string, unknown> }[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectHostNodes(child, type, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as { type?: string; props?: Record<string, unknown>; children?: unknown };
  if (typed.type === type) out.push(typed);
  collectHostNodes(typed.children, type, out);
  return out;
}

/** 키패드로 숫자를 누른다. */
async function typeOnKeypad(view: Awaited<ReturnType<typeof render>>, digits: string) {
  for (const d of digits) {
    await act(async () => {
      fireEvent.press(view.getByTestId(`keypad-${d}`));
    });
  }
}

// 예전 입장 화면(PinEntry)은 2026-09-29 에 지웠다 — 세 곳(해제 · 방 입장 · 비밀방 입장)이
// 모두 목업 "Remove Password" 모양의 PasswordKeypadForm 을 쓴다.
describe('PasswordKeypadForm · 리디자인', () => {
  it('레거시 라임은 트리에 없고, 제목은 리디자인 라임이다', async () => {
    const view = await render(
      <PasswordKeypadForm
        title={'Enter\nPassword'}
        onSubmit={jest.fn(async () => false)}
        backLabel="Back"
        onBack={jest.fn()}
      />,
    );
    const colors = collectStyleColors(view.toJSON());
    expect(colors).not.toContain(LEGACY_LIME);
    expect(colors).not.toContain(LEGACY_SPINNER_LIME);
    expect(colors).toContain(redesignColors.lime);
    await view.unmount();
  });

  it('배선: 4자리 전에는 확인하지 않고, 4자리가 차면 바로 확인 · 틀리면 오류 · Back', async () => {
    const onSubmit = jest.fn(async () => false);
    const onBack = jest.fn();
    const view = await render(
      <PasswordKeypadForm
        title={'Enter\nPassword'}
        onSubmit={onSubmit}
        backLabel="Back"
        onBack={onBack}
      />,
    );

    await typeOnKeypad(view, '123');
    expect(onSubmit).not.toHaveBeenCalled();

    await typeOnKeypad(view, '4');
    expect(onSubmit).toHaveBeenCalledWith('1234');
    await waitFor(() => expect(view.queryByText('Incorrect password.')).not.toBeNull());

    await act(async () => {
      fireEvent.press(view.getByTestId('pin-back'));
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    await view.unmount();
  });
});

describe('RoomPinGate · 리디자인', () => {
  it('잠긴 방 게이트의 배경은 리디자인 배경 토큰이다 (#111111 아님)', async () => {
    await setPin(ROOM, '1234');
    useRoomLockStore.getState().setLocked(ROOM, true);

    const view = await render(
      <RoomPinGate conversationId={ROOM}>
        <Text testID="thread">방 내용</Text>
      </RoomPinGate>,
    );
    await waitFor(() => expect(view.queryByTestId('pin-current-input')).not.toBeNull());

    const root = StyleSheet.flatten(view.getByTestId('room-pin-gate').props.style) as {
      backgroundColor?: string;
    };
    // 게이트 뒤 스레드가 redesignColors.background(#000000)라, 게이트만 다르면
    // 통과 순간 배경이 번쩍 갈린다.
    expect(root.backgroundColor).toBe(redesignColors.background);
    expect(root.backgroundColor).not.toBe('#111111');

    const colors = collectStyleColors(view.toJSON());
    expect(colors).not.toContain(LEGACY_LIME);
    expect(colors).not.toContain(LEGACY_SPINNER_LIME);

    await view.unmount();
  });

  it('판정 중 스피너는 리디자인 라임이다 (#C6E96B 아님)', async () => {
    // hasPin 의 SecureStore 조회를 영원히 붙잡아 'checking' 상태를 고정한다.
    (SecureStore.getItemAsync as jest.Mock).mockImplementationOnce(
      () => new Promise<never>(() => {}),
    );

    const view = await render(
      <RoomPinGate conversationId={ROOM}>
        <Text testID="thread">방 내용</Text>
      </RoomPinGate>,
    );

    // 자식(thread)은 아직 렌더되지 않고 스피너만 떠 있다.
    expect(view.queryByTestId('thread')).toBeNull();
    const spinners = collectHostNodes(view.toJSON(), 'ActivityIndicator');
    expect(spinners).toHaveLength(1);
    expect(spinners[0]!.props?.color).toBe(redesignColors.lime);
    expect(spinners[0]!.props?.color).not.toBe(LEGACY_SPINNER_LIME);

    await view.unmount();
  });
});
