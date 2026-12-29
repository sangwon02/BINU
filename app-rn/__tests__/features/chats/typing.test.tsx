/**
 * '작성 중' 표시 (2026-10-30) — `typing.ts` · `TypingIndicator`.
 *
 * 지키는 것:
 * - 받는 쪽: WS `typing` start 면 그 방 키에 그 사람(마스티콘 포함)이 서고 stop · 메시지를 보냄 · 시간이
 *   지나면 내린다. 일반 1:1 은 방 id 가 없어 보낸 사람이 곧 방이다. 모르는 마스티콘은 기본(라임).
 *   이상한 이벤트는 버린다. 나 자신은 그리지 않는다. 내가 차단한 사람은 그리지 않는다 · stop · 메시지
 *   바로 뒤(1.5초 안)에 온 start 는 버린다 (2026-10-31).
 * - 보내는 쪽: 글자가 **바뀌어야** 보낸다(방을 열 때 저장된 임시 글로는 안 보낸다) · 쓰는 동안 3초에 한 번
 *   · 입력창이 비면 stop · 화면을 떠나면 stop · 글자는 싣지 않는다. 옛 서버(404)면 10분 동안 안 보내고
 *   그 뒤 · 로그인 · 소켓 재접속 때 다시 해 본다 · 100명이 넘으면 나눠 보낸다 · start 는 짧게 끊는다
 *   (2026-10-31). 옛 비밀 1:1(`sd_` 가 아닌 방 id)은 방 id 를 싣지 않는다.
 * - 화면: 쓰는 사람이 있으면 마스티콘 + 점, 없으면 아무것도 안 그린다. `allow` 를 주면 그 사람들만
 *   그린다 — 방 id 는 보낸 사람이 정하는 값이다 (2026-10-31).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, render, renderHook } from '@testing-library/react-native';
import React from 'react';

import { ApiRequestError } from '@/api/client';
import { TypingIndicator } from '@/features/chats/components/typing-indicator';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  TYPING_MAX_PEERS,
  TYPING_PING_INTERVAL_MS,
  TYPING_RESTART_GUARD_MS,
  TYPING_SHOW_MS,
  TYPING_START_TIMEOUT_MS,
  TYPING_UNSUPPORTED_RETRY_MS,
  __resetTypingSupport,
  activeTypers,
  applyTypingEvent,
  postTyping,
  secretDirectTypingConversationId,
  typingKey,
  useTypingEvents,
  useTypingSender,
  useTypingStore,
  type TypingTarget,
} from '@/features/chats/typing';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import { publishIncomingNormalMessage } from '@/features/notifications/incoming-message-bus';

const mockRequest = jest.fn(async (..._args: unknown[]) => ({}));
jest.mock('@/api/client', () => {
  const actual = jest.requireActual('@/api/client');
  return { ...actual, apiClient: { request: (...args: unknown[]) => mockRequest(...args) } };
});

// 앱 전역 소켓 — 타입별 구독만 흉내 낸다(`useTypingEvents` 가 `typing` · `ws_open` 을 구독한다).
const mockSocketHandlers = new Map<string, Set<(event: unknown) => void>>();
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    onType: (type: string, handler: (event: unknown) => void) => {
      const set = mockSocketHandlers.get(type) ?? new Set();
      set.add(handler);
      mockSocketHandlers.set(type, set);
      return () => set.delete(handler);
    },
  },
}));

function emitSocket(type: string, event: unknown = { type }): void {
  for (const handler of mockSocketHandlers.get(type) ?? []) handler(event);
}

beforeEach(() => {
  mockRequest.mockReset();
  mockRequest.mockResolvedValue({});
  __resetTypingSupport();
  useTypingStore.getState().reset();
  useBlockedUsersStore.getState().reset();
  useVeilPatternStore.setState({ pattern: 'octopus' });
});

/** 마이크로태스크(요청의 catch)까지 비운다. */
async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('받는 쪽 — WS typing 이벤트', () => {
  it('start 면 그 방에 그 사람이 마스티콘과 함께 서고, stop 이면 내린다', () => {
    applyTypingEvent(
      {
        type: 'typing',
        sender: 'bob',
        conversation_id: 'g_1',
        secret: false,
        state: 'start',
        masticon: 'pink',
      },
      1000,
    );
    const room = useTypingStore.getState().byKey[typingKey(false, 'g_1')];
    expect(room?.bob).toEqual({ userId: 'bob', masticon: 'pink', until: 1000 + TYPING_SHOW_MS });

    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'stop' }, 2000);
    expect(useTypingStore.getState().byKey[typingKey(false, 'g_1')]?.bob).toBeUndefined();
  });

  it('일반 1:1 은 방 id 가 없다 — 보낸 사람이 곧 방이다. 비밀은 키가 따로다', () => {
    applyTypingEvent({ sender: 'bob', conversation_id: null, secret: false, state: 'start' }, 0);
    applyTypingEvent({ sender: 'bob', conversation_id: 'sd_x', secret: true, state: 'start' }, 0);
    const byKey = useTypingStore.getState().byKey;
    expect(Object.keys(byKey).sort()).toEqual(['n:bob', 's:sd_x']);
  });

  it('모르는 마스티콘은 기본(라임) · 보낸 사람이 없는 이벤트는 버린다', () => {
    applyTypingEvent({ sender: 'bob', masticon: '<x>' }, 0);
    expect(useTypingStore.getState().byKey['n:bob']?.bob?.masticon).toBe('lime');
    applyTypingEvent({ conversation_id: 'g_1', state: 'start' }, 0);
    applyTypingEvent(null, 0);
    expect(Object.keys(useTypingStore.getState().byKey)).toEqual(['n:bob']);
  });

  it('시간이 지난 사람 · 나 자신은 보이지 않는다 · 메시지를 보내면 모든 방에서 내린다', () => {
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, 0);
    applyTypingEvent({ sender: 'Alice', conversation_id: 'g_1', state: 'start' }, 0);
    const room = useTypingStore.getState().byKey['n:g_1'];
    expect(activeTypers(room, TYPING_SHOW_MS - 1, 'alice').map((t) => t.userId)).toEqual(['bob']);
    expect(activeTypers(room, TYPING_SHOW_MS, 'alice')).toEqual([]);

    applyTypingEvent({ sender: 'bob', conversation_id: 'g_2', state: 'start' }, 0);
    useTypingStore.getState().clearUser('bob');
    const byKey = useTypingStore.getState().byKey;
    expect(byKey['n:g_1']?.bob).toBeUndefined();
    expect(byKey['n:g_2']?.bob).toBeUndefined();
  });

  it('(2026-10-31) allow 를 주면 그 사람들만 — 이 방 사람이 아닌데 이 방 id 를 실은 신호는 거른다', () => {
    // mallory 가 frank 와의 1:1 키(n:frank)로 보냈다 — 서버는 mallory ↔ 나 사이만 본다.
    applyTypingEvent({ sender: 'mallory', conversation_id: 'frank', state: 'start' }, 0);
    // 대소문자는 가리지 않는다.
    applyTypingEvent({ sender: 'Frank', conversation_id: 'frank', state: 'start' }, 0);
    const room = useTypingStore.getState().byKey[typingKey(false, 'frank')];
    expect(activeTypers(room, 1, 'me', ['frank']).map((t) => t.userId)).toEqual(['Frank']);
    // 안 주면 예전처럼 거르지 않는다 · 빈 목록이면(멤버를 아직 모른다) 아무도 그리지 않는다.
    expect(activeTypers(room, 1, 'me').map((t) => t.userId)).toEqual(['Frank', 'mallory']);
    expect(activeTypers(room, 1, 'me', [])).toEqual([]);
  });

  it('(2026-10-31) 내가 차단한 사람의 신호는 버린다', () => {
    useBlockedUsersStore.getState().add('Mallory');
    applyTypingEvent({ sender: 'mallory', conversation_id: 'g_1', state: 'start' }, 0);
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, 0);
    expect(Object.keys(useTypingStore.getState().byKey['n:g_1'] ?? {})).toEqual(['bob']);
  });

  it('(2026-10-31) stop 바로 뒤에 늦게 닿은 start 는 버린다 — 창이 지나면 다시 선다', () => {
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, 1000);
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'stop' }, 2000);
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, 2900);
    expect(useTypingStore.getState().byKey['n:g_1']?.bob).toBeUndefined();
    // 다른 방 · 다른 사람은 막지 않는다.
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_2', state: 'start' }, 2900);
    applyTypingEvent({ sender: 'carol', conversation_id: 'g_1', state: 'start' }, 2900);
    expect(useTypingStore.getState().byKey['n:g_2']?.bob).toBeDefined();
    expect(useTypingStore.getState().byKey['n:g_1']?.carol).toBeDefined();
    // 정말 다시 쓰기 시작했다면 다음 start(3초 뒤)가 세운다.
    applyTypingEvent(
      { sender: 'bob', conversation_id: 'g_1', state: 'start' },
      2000 + TYPING_RESTART_GUARD_MS,
    );
    expect(useTypingStore.getState().byKey['n:g_1']?.bob).toBeDefined();
  });

  it('(2026-10-31) 메시지 바로 뒤에 늦게 닿은 start 도 버린다(모든 방)', () => {
    useTypingStore.getState().clearUser('bob', 5000);
    applyTypingEvent({ sender: 'bob', conversation_id: null, state: 'start' }, 5500);
    applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, 5500);
    expect(useTypingStore.getState().byKey).toEqual({});
  });

  it('(2026-10-31) 옛 비밀 1:1 — 방 id 없이 온 비밀 신호는 보낸 사람 키(s:A)에 서서 B 화면에 보인다', async () => {
    // B 쪽 옛 방의 방 id 는 상대 이름('alice')이다.
    applyTypingEvent({ sender: 'alice', conversation_id: null, secret: true, state: 'start' }, 0);
    expect(Object.keys(useTypingStore.getState().byKey)).toEqual([typingKey(true, 'alice')]);
    useTypingStore.getState().reset();

    const view = await render(
      <TypingIndicator typingKey={typingKey(true, 'alice')} selfId="bob" allow={['alice']} />,
    );
    try {
      await act(async () => {
        applyTypingEvent(
          { sender: 'alice', conversation_id: null, secret: true, state: 'start' },
          Date.now(),
        );
      });
      expect(view.getByTestId('typing-indicator')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });
});

describe('비밀 1:1 이 싣는 방 id — secretDirectTypingConversationId', () => {
  it('방장별 방(sd_…)은 그 id, 옛 방(상대 이름)은 null', () => {
    const sd = secretDirectRoomId('alice', 'bob');
    expect(secretDirectTypingConversationId(sd)).toBe(sd);
    expect(secretDirectTypingConversationId('bob')).toBeNull();
    expect(secretDirectTypingConversationId('sd_short')).toBeNull();
  });
});

describe('보내는 쪽 — useTypingSender', () => {
  const target: TypingTarget = { peers: ['bob'], conversationId: 'g_1', secret: false };
  const bodies = () =>
    mockRequest.mock.calls.map(([path, opts]) => ({
      path,
      body: (opts as { body: Record<string, unknown> }).body,
    }));

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 9, 30, 12, 0, 0));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('방을 열 때 들어 있던 임시 글로는 보내지 않는다 — 글자가 바뀌어야 쓰는 중이다', async () => {
    const hook = await renderHook(({ text }: { text: string }) => useTypingSender(target, text), {
      initialProps: { text: '저장된 임시 글' },
    });
    expect(mockRequest).not.toHaveBeenCalled();
    await hook.rerender({ text: '저장된 임시 글!' });
    expect(bodies()).toEqual([
      {
        path: '/typing',
        body: {
          peer_user_ids: ['bob'],
          conversation_id: 'g_1',
          secret: false,
          state: 'start',
          masticon: 'octopus',
        },
      },
    ]);
    // 글자는 싣지 않는다.
    expect(JSON.stringify(bodies())).not.toContain('임시');
    await hook.unmount();
  });

  it('쓰는 동안 3초에 한 번 · 입력창이 비면 stop', async () => {
    const hook = await renderHook(({ text }: { text: string }) => useTypingSender(target, text), {
      initialProps: { text: '' },
    });
    await hook.rerender({ text: '안' });
    await hook.rerender({ text: '안녕' });
    jest.advanceTimersByTime(TYPING_PING_INTERVAL_MS - 1);
    await hook.rerender({ text: '안녕하' });
    expect(bodies().map((b) => b.body.state)).toEqual(['start']);
    jest.advanceTimersByTime(1);
    await hook.rerender({ text: '안녕하세' });
    await hook.rerender({ text: '' });
    expect(bodies().map((b) => b.body.state)).toEqual(['start', 'start', 'stop']);
    await hook.unmount();
    // 이미 멈춘 뒤라 떠날 때 또 보내지 않는다.
    expect(bodies()).toHaveLength(3);
  });

  it('쓰다가 화면을 떠나면 stop', async () => {
    const hook = await renderHook(({ text }: { text: string }) => useTypingSender(target, text), {
      initialProps: { text: '' },
    });
    await hook.rerender({ text: 'a' });
    await hook.unmount();
    expect(bodies().map((b) => b.body.state)).toEqual(['start', 'stop']);
  });

  it('상대를 아직 모르면(null) 아무것도 안 한다', async () => {
    const hook = await renderHook(({ text }: { text: string }) => useTypingSender(null, text), {
      initialProps: { text: '' },
    });
    await hook.rerender({ text: 'a' });
    await hook.unmount();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('옛 서버(404)면 그 뒤로 보내지 않는다', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    const hook = await renderHook(({ text }: { text: string }) => useTypingSender(target, text), {
      initialProps: { text: '' },
    });
    await hook.rerender({ text: 'a' });
    await act(async () => {
      await flush();
    });
    await hook.rerender({ text: '' });
    jest.advanceTimersByTime(TYPING_PING_INTERVAL_MS);
    await hook.rerender({ text: 'ab' });
    await hook.unmount();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('(2026-10-31) 옛 서버 판정은 10분 뒤 풀린다 — 서버가 올라갔을 수 있다', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    postTyping(target, 'start');
    await flush();
    jest.advanceTimersByTime(TYPING_UNSUPPORTED_RETRY_MS - 1);
    postTyping(target, 'start');
    expect(mockRequest).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    postTyping(target, 'start');
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('(2026-10-31) 옛 서버 판정은 로그인 · 소켓 재접속(ws_open) 때 바로 풀린다', async () => {
    const events = await renderHook(() => useTypingEvents());
    try {
      mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
      postTyping(target, 'start');
      await flush();
      postTyping(target, 'start');
      expect(mockRequest).toHaveBeenCalledTimes(1);

      emitSocket('ws_open');
      postTyping(target, 'start');
      expect(mockRequest).toHaveBeenCalledTimes(2);
    } finally {
      await events.unmount();
    }

    // 다시 로그인(앱 셸이 새로 마운트) — 판정이 지워진다.
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    postTyping(target, 'start');
    await flush();
    const again = await renderHook(() => useTypingEvents());
    postTyping(target, 'start');
    expect(mockRequest).toHaveBeenCalledTimes(4);
    await again.unmount();
  });

  it('(2026-10-31) 100명이 넘으면 100명씩 나눠 보낸다 — 방 · 상태는 같다', () => {
    const peers = Array.from({ length: 150 }, (_, i) => `u${i}`);
    postTyping({ peers, conversationId: 'g_big', secret: false }, 'start');
    const sent = bodies();
    expect(sent).toHaveLength(2);
    expect(sent[0]?.body.peer_user_ids).toEqual(peers.slice(0, TYPING_MAX_PEERS));
    expect(sent[1]?.body.peer_user_ids).toEqual(peers.slice(TYPING_MAX_PEERS));
    for (const { body } of sent) {
      expect(body.conversation_id).toBe('g_big');
      expect(body.state).toBe('start');
    }
  });

  it('(2026-10-31) start 는 짧게 끊고(늦게 닿으면 쓸모없다) stop 은 끊지 않는다', () => {
    postTyping(target, 'start');
    postTyping(target, 'stop');
    const opts = mockRequest.mock.calls.map(([, o]) => o as { timeoutMs?: number });
    expect(opts[0]?.timeoutMs).toBe(TYPING_START_TIMEOUT_MS);
    expect(opts[1]?.timeoutMs).toBeUndefined();
  });
});

describe('useTypingEvents', () => {
  it('WS typing 을 받고, 그 사람이 메시지를 보내면 내린다 · 떠나면 비운다', async () => {
    const hook = await renderHook(() => useTypingEvents());
    emitSocket('typing', { sender: 'bob', conversation_id: 'g_1', state: 'start' });
    expect(useTypingStore.getState().byKey['n:g_1']?.bob).toBeDefined();

    publishIncomingNormalMessage({
      conversationId: 'g_1',
      senderId: 'bob',
      bodyText: '안녕',
      isSecret: false,
    });
    expect(useTypingStore.getState().byKey['n:g_1']?.bob).toBeUndefined();

    emitSocket('typing', { sender: 'carol', conversation_id: 'g_1', state: 'start' });
    await hook.unmount();
    expect(useTypingStore.getState().byKey).toEqual({});
  });
});

describe('TypingIndicator', () => {
  it('쓰는 사람이 있으면 마스티콘 + 점, 없으면 아무것도 그리지 않는다', async () => {
    const view = await render(<TypingIndicator typingKey="n:g_1" selfId="alice" />);
    try {
      expect(view.queryByTestId('typing-indicator')).toBeNull();
      await act(async () => {
        applyTypingEvent(
          { sender: 'bob', conversation_id: 'g_1', state: 'start', masticon: 'teal' },
          Date.now(),
        );
      });
      expect(view.getByTestId('typing-indicator')).toBeTruthy();
      // 마스티콘은 장식이라 접근성 트리에서 숨긴다 — 숨긴 것까지 찾는다.
      expect(
        view.getByTestId('typing-indicator-face-bob', { includeHiddenElements: true }),
      ).toBeTruthy();
      await act(async () => {
        applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'stop' }, Date.now());
      });
      expect(view.queryByTestId('typing-indicator')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('(2026-11-12) 표시가 뜨고 질 때만 onShowingChange 를 부른다 — 처음 그릴 때 · 같은 사람의 반복 신호에는 안 부른다', async () => {
    const onShowingChange = jest.fn();
    const view = await render(
      <TypingIndicator typingKey="n:g_1" selfId="alice" onShowingChange={onShowingChange} />,
    );
    try {
      expect(onShowingChange).not.toHaveBeenCalled();
      await act(async () => {
        applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, Date.now());
      });
      await act(async () => {
        applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'start' }, Date.now());
      });
      expect(onShowingChange.mock.calls).toEqual([[true]]);
      await act(async () => {
        applyTypingEvent({ sender: 'bob', conversation_id: 'g_1', state: 'stop' }, Date.now());
      });
      expect(onShowingChange.mock.calls).toEqual([[true], [false]]);
    } finally {
      await view.unmount();
    }
  });

  it('(2026-10-31) 이미 쓰는 중으로 선 사람을 차단하면 바로 내린다 — stop 을 기다리지 않는다', async () => {
    const view = await render(<TypingIndicator typingKey="n:g_1" selfId="alice" />);
    try {
      await act(async () => {
        applyTypingEvent({ sender: 'Mallory', conversation_id: 'g_1', state: 'start' }, Date.now());
      });
      expect(view.getByTestId('typing-indicator')).toBeTruthy();
      await act(async () => {
        useBlockedUsersStore.getState().add('mallory');
      });
      expect(view.queryByTestId('typing-indicator')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('(2026-10-31) 친구와의 1:1 화면(allow=[친구])에 모르는 사람이 같은 키로 보낸 신호는 안 그린다', async () => {
    const view = await render(
      <TypingIndicator typingKey={typingKey(false, 'frank')} selfId="alice" allow={['frank']} />,
    );
    try {
      await act(async () => {
        applyTypingEvent(
          { sender: 'mallory', conversation_id: 'frank', state: 'start' },
          Date.now(),
        );
      });
      expect(view.queryByTestId('typing-indicator')).toBeNull();
      await act(async () => {
        applyTypingEvent({ sender: 'frank', conversation_id: null, state: 'start' }, Date.now());
      });
      expect(
        view.getByTestId('typing-indicator-face-frank', { includeHiddenElements: true }),
      ).toBeTruthy();
      expect(
        view.queryByTestId('typing-indicator-face-mallory', { includeHiddenElements: true }),
      ).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
