/**
 * 리액션 신호 발신 — 비밀 1:1 은 **방 id** 를 함께 싣는다 (2026-10-20).
 *
 * 같은 상대와 방이 둘(H(나,상대) · H(상대,나))일 수 있는데 peer 축 프레임은 라우팅 값
 * (상대 username)만 싣고 와서, 받는 쪽이 리액션을 방이 아니라 상대 username 키로
 * 저장했다. 라우팅은 그대로 peer 축이고 방 id 는 payload 안에 둔다 — 최상위 `room_id`
 * 로 실으면 서버가 방 축으로 라우팅해 아무에게도 안 간다.
 */

import { act, cleanup, renderHook } from '@testing-library/react-native';

import { useMessageReactionsStore } from '@/features/chats/message-reactions-store';
import { REACTION_EMOJI } from '@/features/chats/reactions';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { REACTION_SIGNAL_TYPE, useReactionToggler } from '@/features/chats/use-message-reactions';

// `mock` 접두사는 jest.mock 팩토리 호이스팅 규칙(babel-plugin-jest-hoist)이 요구한다.
const mockMutate = jest.fn();
jest.mock('@/api/hooks/useMessages', () => ({
  usePostSignal: () => ({ mutate: mockMutate }),
}));

const ME = 'alice';
const PEER = 'bob';
const MINE = secretDirectRoomId(ME, PEER);

function sentVars(): Record<string, unknown> {
  return mockMutate.mock.calls[0]?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  mockMutate.mockClear();
  useMessageReactionsStore.setState({ byMessageId: new Map() });
});

afterEach(() => {
  cleanup();
});

describe('리액션 발신 · 방 지목', () => {
  it('비밀 1:1 은 peer 축으로 보내고 방 id 를 payload 에 싣는다', async () => {
    const { result } = await renderHook(() =>
      useReactionToggler({
        conversationId: MINE,
        reactor: ME,
        signalAxis: 'peer',
        signalTargetId: PEER,
      }),
    );

    await act(async () => {
      await result.current('msg-1', REACTION_EMOJI.heart);
    });

    const vars = sentVars();
    expect(vars.type).toBe(REACTION_SIGNAL_TYPE);
    expect(vars.peerUserId).toBe(PEER);
    expect(vars.roomId).toBeUndefined();
    expect(vars.payload).toEqual({ emoji: 'heart', room_id: MINE });
  });

  it('일반 1:1 은 방 id 를 싣지 않는다 (예전 그대로)', async () => {
    const { result } = await renderHook(() =>
      useReactionToggler({ conversationId: PEER, reactor: ME, signalAxis: 'peer' }),
    );

    await act(async () => {
      await result.current('msg-1', REACTION_EMOJI.heart);
    });

    expect(sentVars().peerUserId).toBe(PEER);
    expect(sentVars().payload).toEqual({ emoji: 'heart' });
  });

  it('그룹(방 축)은 예전 그대로 room_id 로 라우팅하고 payload 에 방을 덧싣지 않는다', async () => {
    const group = `sg_${'a'.repeat(64)}`;
    const { result } = await renderHook(() =>
      useReactionToggler({ conversationId: group, reactor: ME, signalAxis: 'room' }),
    );

    await act(async () => {
      await result.current('msg-1', REACTION_EMOJI.heart);
    });

    expect(sentVars().roomId).toBe(group);
    expect(sentVars().payload).toEqual({ emoji: 'heart' });
  });
});
