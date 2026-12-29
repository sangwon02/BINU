import type { WsSignalEvent } from '@/api/ws/events';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import {
  secretDirectRoomScope,
  signalConversationId,
  signalConversationIdWithSenderFallback,
} from '@/features/chats/signal-axis';

/**
 * 2026-08-06 실기기 회귀 — 비밀 1:1 의 미디어 저장 승인 요청이 작성자에게 도달하지
 * 않았다. 서버 peer 축 릴레이(`_queue_signal_for_peer`)는 방 필드를 싣지 않고
 * `peer_user_id` 에 발신자를 담는데, 앱의 수신 가드 11곳이 방 필드만 보고 있었다.
 */

function signal(fields: Partial<WsSignalEvent>): WsSignalEvent {
  return { type: 'signal', ...fields } as WsSignalEvent;
}

describe('signalConversationId', () => {
  it('room 축 · conversation_id 를 우선한다', () => {
    expect(
      signalConversationId(signal({ conversation_id: 'sg_abc', room_id: 'other', room: 'other2' })),
    ).toBe('sg_abc');
  });

  it('room 축 · conversation_id 가 없으면 room_id → room 순으로 떨어진다', () => {
    expect(signalConversationId(signal({ room_id: 'g_1' }))).toBe('g_1');
    expect(signalConversationId(signal({ room: 'g_2' }))).toBe('g_2');
  });

  it('peer 축 · 방 필드가 없으면 peer_user_id 를 대화 id 로 쓴다 (저장 승인 회귀)', () => {
    // 서버는 수신자 관점에서 peer_user_id 에 **발신자**를 담는다.
    const frame = signal({
      signal_type: 'secret_media_save_request',
      peer_user_id: 'bobb',
      sender: 'bobb',
      media_message_id: 'deadbeef',
    });
    expect(signalConversationId(frame)).toBe('bobb');
  });

  it('room 축 프레임은 peer_user_id 가 섞여 와도 방 id 를 유지한다', () => {
    expect(signalConversationId(signal({ room_id: 'sg_x', peer_user_id: 'bobb' }))).toBe('sg_x');
  });

  it('전역 신호(module_off 등)는 null — 특정 대화에 매이지 않는다', () => {
    expect(signalConversationId(signal({ signal_type: 'module_off', sender: 'alice' }))).toBeNull();
  });

  it('빈 문자열 방 필드는 무시하고 peer 축으로 넘어간다', () => {
    expect(signalConversationId(signal({ room_id: '', peer_user_id: 'alice' }))).toBe('alice');
  });
});

describe('signalConversationIdWithSenderFallback', () => {
  it('peer_user_id 가 없어도 sender 를 1:1 대화 id 로 쓴다', () => {
    expect(signalConversationIdWithSenderFallback(signal({ sender: 'alice' }))).toBe('alice');
  });

  it('peer_user_id 가 있으면 그것을 우선한다', () => {
    expect(
      signalConversationIdWithSenderFallback(signal({ peer_user_id: 'bobb', sender: 'bobb' })),
    ).toBe('bobb');
  });

  it('아무 축도 없으면 null', () => {
    expect(signalConversationIdWithSenderFallback(signal({}))).toBeNull();
  });
});

/**
 * 비밀 1:1 peer 축 신호의 방 지목 (2026-10-20).
 *
 * 같은 두 사람 사이에 H(alice,bob) · H(bob,alice) 두 방이 있을 수 있다. 발신측이 방 id 를
 * payload 에 싣고 서버(`_queue_signal_for_peer`)가 그걸 top-level 로 펴 주면, 받는 쪽은
 * 상대 username 이 아니라 **그 방** 으로 해석해야 한다.
 */
describe('secretDirectRoomScope', () => {
  const MINE = secretDirectRoomId('alice', 'bob');
  const THEIRS = secretDirectRoomId('bob', 'alice');

  /** 서버 peer 축 릴레이가 만드는 WS 프레임 — payload 를 top-level 로 splat. */
  function relayedByServer(sender: string, payload: Record<string, unknown>): WsSignalEvent {
    return signal({
      signal_type: 'delete',
      local_message_id: 'msg-1',
      peer_user_id: sender,
      sender,
      ...payload,
    } as Partial<WsSignalEvent>);
  }

  it('비밀 1:1 방 id 면 room_id 로 싣는다', () => {
    expect(secretDirectRoomScope(MINE)).toEqual({ room_id: MINE });
  });

  it('일반 1:1(상대 username) · 그룹 · 빈 값에는 아무것도 싣지 않는다', () => {
    expect(secretDirectRoomScope('bob')).toEqual({});
    expect(secretDirectRoomScope(`sg_${'a'.repeat(64)}`)).toEqual({});
    expect(secretDirectRoomScope('')).toEqual({});
  });

  it('받는 쪽은 실려 온 방으로 해석한다 — 두 방이 서로 섞이지 않는다', () => {
    expect(
      signalConversationIdWithSenderFallback(relayedByServer('bob', secretDirectRoomScope(MINE))),
    ).toBe(MINE);
    expect(
      signalConversationIdWithSenderFallback(relayedByServer('bob', secretDirectRoomScope(THEIRS))),
    ).toBe(THEIRS);
  });

  it('방 id 가 없는 옛 프레임은 예전처럼 상대 username 으로 떨어진다', () => {
    expect(signalConversationIdWithSenderFallback(relayedByServer('bob', {}))).toBe('bob');
  });
});
