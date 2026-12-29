/**
 * 강퇴 폐기 지시(`room_kick_blast`)의 **권한 검증**.
 *
 * 이 경로는 원격 프레임으로 트리거되고 대상 기기의 방을 통째로 지운다. 검증이 무너지면
 * 프레임 한 장으로 남의 방을 날릴 수 있다 — 이 스위트가 지키는 건 그 한 줄이다.
 *
 * 그룹이 새로 위험해진 이유: 예전 그룹 폭파는 **방 축**(전원 릴레이)이라 서버가
 * 멤버십을 검사해 줬다. 강퇴는 **peer 축**이라 서버 게이트가 "친구 또는 같은 방 멤버"
 * 까지만 본다 — 같은 방의 아무 멤버나 남의 방을 지우라고 보낼 수 있다는 뜻이다.
 */

import type { WsSignalEvent } from '@/api/ws/events';
import { isAuthorizedBlast, isKnownGroupRoom } from '@/features/chats/app-blast-handler';
import { isRoomTeardownSignal } from '@/features/chats/secret-room-model';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { queryClient } from '@/lib/query-client';
import { conversationsQueryKey } from '@/api/hooks/useConversations';

const GROUP = `sg_${'a'.repeat(64)}`;

function signal(sender: string): WsSignalEvent {
  return { type: 'signal', signal_type: 'room_kick_blast', sender } as unknown as WsSignalEvent;
}

function setConversations(rows: unknown[]): void {
  // ⚠️ 키를 손으로 쓰면 안 된다 — 이 테스트가 예전에 `['conversations']` 로 넣고
  // 구현도 같은 오타를 써서 **둘 다 틀린 채로 초록**이었다. 실제 목록 키는
  // `['conversations','all']` 이고, 운영에서는 getQueryData 가 늘 undefined 라
  // 비밀 그룹 폭파가 상대측에서 100% 거부되고 있었다.
  queryClient.setQueryData(conversationsQueryKey(), rows);
}

afterEach(() => queryClient.clear());

describe('isRoomTeardownSignal', () => {
  it('강퇴 폐기 지시도 teardown 으로 본다 — 받는 쪽이 하는 일은 폭파와 같다', () => {
    expect(isRoomTeardownSignal('room_kick_blast')).toBe(true);
    expect(isRoomTeardownSignal('room_blast')).toBe(true);
  });

  it('메시지 단위 삭제는 teardown 이 아니다', () => {
    expect(isRoomTeardownSignal('delete')).toBe(false);
    expect(isRoomTeardownSignal('module_off')).toBe(false);
  });
});

describe('isAuthorizedBlast · 그룹', () => {
  it('방장이 보냈으면 통과한다', () => {
    setConversations([{ conversation_id: GROUP, owner_username: 'alice' }]);
    expect(isAuthorizedBlast(signal('alice'), GROUP, 'bob')).toBe(true);
  });

  it('방장이 아니면 거부한다 — 같은 방 멤버라도 남을 못 내보낸다', () => {
    setConversations([{ conversation_id: GROUP, owner_username: 'alice' }]);
    expect(isAuthorizedBlast(signal('carol'), GROUP, 'bob')).toBe(false);
  });

  it('대소문자는 무시한다 — 서버가 표기를 보존해 돌려준다는 보장이 없다', () => {
    setConversations([{ conversation_id: GROUP, owner_username: 'Alice' }]);
    expect(isAuthorizedBlast(signal('alice'), GROUP, 'bob')).toBe(true);
  });

  it('대화 목록이 비어 있으면 거부한다 (fail-closed)', () => {
    // 콜드 스타트 직후 등. 못 지운 건 나중에 정리되지만 잘못 지운 건 못 되돌린다.
    expect(isAuthorizedBlast(signal('alice'), GROUP, 'bob')).toBe(false);
  });

  it('방장을 모르는 요약이면 거부한다', () => {
    setConversations([{ conversation_id: GROUP, owner_username: null }]);
    expect(isAuthorizedBlast(signal('alice'), GROUP, 'bob')).toBe(false);
  });

  it('발신자가 없으면 거부한다', () => {
    setConversations([{ conversation_id: GROUP, owner_username: 'alice' }]);
    expect(isAuthorizedBlast(signal(''), GROUP, 'bob')).toBe(false);
  });
});

/**
 * 폐기 대상이 **그룹 저장소까지** 지워야 하는 방인가.
 *
 * ⚠️ 회귀 (2026-08-16 감사): 이 게이트가 비밀 그룹(`sg_`)만 통과시켰다. 그래서
 * 일반 단톡방(`g_`)에서 강퇴당한 사람 기기에서는 그룹 메시지·요약·Sender Chain 이
 * **하나도 안 지워졌고**, 방장이 본 확인 문구("그 사람 기기에서 이 방의 대화가
 * 삭제됩니다")가 거짓이었다. 강퇴 폐기는 방 종류와 무관한 계약이다.
 *
 * 동시에 방어의 본체(**내 대화 목록에 있는 방일 것**)는 그대로 유지돼야 한다 —
 * 접두만으로 통과시키면 아무나 프레임 하나로 남의 단톡방을 날릴 수 있다.
 */
describe('isKnownGroupRoom · 그룹 저장소 폐기 게이트', () => {
  const NORMAL_GROUP = `g_${'b'.repeat(64)}`;

  it('일반 단톡방(g_)도 통과한다 — 예전에는 여기서 막혀 아무것도 안 지워졌다', () => {
    setConversations([{ conversation_id: NORMAL_GROUP, type: 'group' }]);
    expect(isKnownGroupRoom(NORMAL_GROUP)).toBe(true);
  });

  it('비밀 그룹(sg_)도 그대로 통과한다', () => {
    setConversations([{ conversation_id: GROUP, type: 'group' }]);
    expect(isKnownGroupRoom(GROUP)).toBe(true);
  });

  it('내 목록에 없는 방은 거부한다 — 남의 방 id 를 실어 보내는 공격 차단', () => {
    setConversations([{ conversation_id: NORMAL_GROUP, type: 'group' }]);
    expect(isKnownGroupRoom(`g_${'c'.repeat(64)}`)).toBe(false);
  });

  it('목록 캐시가 비어 있으면 거부한다 (fail-closed · 콜드 스타트)', () => {
    expect(isKnownGroupRoom(NORMAL_GROUP)).toBe(false);
  });

  it('1:1 방은 그룹 저장소 폐기 대상이 아니다', () => {
    setConversations([{ conversation_id: 'bob', type: 'normal' }]);
    expect(isKnownGroupRoom('bob')).toBe(false);
  });
});

describe('isAuthorizedBlast · 비밀 1:1', () => {
  it('발신자가 방장인 방일 때만 통과한다', () => {
    // sd_ 방 id 는 H(방장, 상대) 라 발신자가 방장인 방은 하나뿐이다.
    const ownedByAlice = secretDirectRoomId('alice', 'bob');
    expect(isAuthorizedBlast(signal('alice'), ownedByAlice, 'bob')).toBe(true);
  });

  it('내가 방장인 방을 상대가 지우라고 하면 거부한다', () => {
    const ownedByBob = secretDirectRoomId('bob', 'alice');
    expect(isAuthorizedBlast(signal('alice'), ownedByBob, 'bob')).toBe(false);
  });
});
