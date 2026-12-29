/**
 * "OOO님이 나갔습니다" — 신호 발신 · 수신 · 문구.
 *
 * ⚠️ 이 기능은 **있는 줄 알았는데 죽어 있었다** (2026-08-16 확인).
 * `system-notice-store` 와 `SystemNoticeStrip` 은 2026-08 에 만들어 뒀는데,
 * 트리거인 `secret_group_member_left` 를 **서버가 한 번도 보낸 적이 없다**(서버 전
 * 소스 grep 0건). 그래서 그룹조차 알림이 안 떴고, 비밀 1:1 은 경로 자체가 없었다.
 *
 * 서버는 안 고친다 — `POST /signals` 릴레이가 임의 `type` 을 그대로 중계하므로
 * (allowlist 없음) 축만 맞추면 된다. `room_blast` · `room_kick_blast` 와 같은 방식.
 */

import type { WsSignalEvent } from '@/api/ws/events';
import {
  handleGroupStateChangedSignal,
  handleInviteNoticeSignal,
  handleLeaveNoticeSignal,
  signalEventTimeMs,
} from '@/features/chats/app-leave-notice-handler';
import { ROOM_LEAVE_SIGNAL } from '@/features/chats/leave-notice-signal';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import {
  __resetSkdmDeliveryTracking,
  createSkdmDelivered,
  getSkdmDelivered,
} from '@/features/chats/skdm-delivery-tracker';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';

const SECRET_ROOM = `sd_${'a'.repeat(64)}`;
const GROUP_ROOM = `sg_${'b'.repeat(64)}`;
// 비밀 그룹 전용 방 — 위 GROUP_ROOM 과 갈라 두 store 가 섞이지 않게 한다.
const SECRET_GROUP_ROOM = `sg_${'c'.repeat(64)}`;
const ME = 'ume0000000001';
const PEER = 'upeer00000002';

/**
 * 서버가 **실제로 중계하는 모양**. 요청의 `payload` 는 최상위로 펼쳐져서 온다
 * (messaging.py `_evt("signal", ..., **(extra_payload or {}))`) — `payload.room_id`
 * 로 오지 않는다. 이 helper 가 그 계약을 고정한다.
 */
function peerAxisSignal(over: Record<string, unknown> = {}): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: ROOM_LEAVE_SIGNAL,
    sender: PEER,
    peer_user_id: PEER,
    room_id: SECRET_ROOM,
    display_name: '캐롤',
    kicked: false,
    ...over,
  } as unknown as WsSignalEvent;
}

beforeEach(() => useSystemNoticeStore.setState({ byRoom: {} }));

describe('handleLeaveNoticeSignal · 비밀 1:1 (peer 축)', () => {
  it('중계된 최상위 room_id 로 그 방에 줄을 남긴다', () => {
    expect(handleLeaveNoticeSignal(peerAxisSignal(), { currentUserId: ME })).toBe(true);

    const notices = useSystemNoticeStore.getState().byRoom[SECRET_ROOM];
    expect(notices).toHaveLength(1);
    expect(notices?.[0]?.text).toBe('캐롤님이 나갔습니다.');
  });

  it('신호에 실려 온 표시명을 쓴다 — 아이디가 노출되면 안 된다', () => {
    handleLeaveNoticeSignal(peerAxisSignal(), { currentUserId: ME });
    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]?.[0]?.text).not.toContain(PEER);
  });

  it('표시명이 없으면 아이디로 폴백한다 — 줄이 아예 안 뜨는 것보다 낫다', () => {
    handleLeaveNoticeSignal(peerAxisSignal({ display_name: '' }), { currentUserId: ME });
    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]?.[0]?.text).toContain(PEER);
  });

  it('강퇴면 문장이 갈린다', () => {
    handleLeaveNoticeSignal(peerAxisSignal({ kicked: true }), { currentUserId: ME });
    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]?.[0]?.text).toBe(
      '캐롤님이 내보내졌습니다.',
    );
  });

  /**
   * 2026-10-14: 상대가 늘 같은 사람이라, "같은 사람의 나감은 한 번만" 규칙에 걸려 두 번째
   * 나감부터는 기록되지 않았다. 나갈 때마다 실려 오는 사건 id 로 가른다.
   */
  it('같은 상대가 다시 나가면(새 사건 id) 그 시점 자리에 줄이 하나 더 생긴다', () => {
    handleLeaveNoticeSignal(peerAxisSignal({ event_id: 'leave-1' }), {
      currentUserId: ME,
      now: () => 1_000,
      newestMessageTs: () => 100,
    });
    handleLeaveNoticeSignal(peerAxisSignal({ event_id: 'leave-2' }), {
      currentUserId: ME,
      now: () => 9_000,
      newestMessageTs: () => 500,
    });

    const notices = useSystemNoticeStore.getState().byRoom[SECRET_ROOM] ?? [];
    expect(notices.map((n) => [n.text, n.sortTs])).toEqual([
      ['캐롤님이 나갔습니다.', 100],
      ['캐롤님이 나갔습니다.', 500],
    ]);
  });

  it('같은 사건 id 로 다시 오면(재생) 줄이 늘지 않는다', () => {
    handleLeaveNoticeSignal(peerAxisSignal({ event_id: 'leave-1' }), {
      currentUserId: ME,
      now: () => 1_000,
    });
    handleLeaveNoticeSignal(peerAxisSignal({ event_id: 'leave-1' }), {
      currentUserId: ME,
      now: () => 9_999_999,
    });

    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]).toHaveLength(1);
  });

  it('사건 id 가 없는 옛 프레임은 예전처럼 같은 사람의 나감을 한 번만 남긴다', () => {
    handleLeaveNoticeSignal(peerAxisSignal(), { currentUserId: ME, now: () => 1_000 });
    handleLeaveNoticeSignal(peerAxisSignal(), { currentUserId: ME, now: () => 9_999_999 });

    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]).toHaveLength(1);
  });
});

describe('handleLeaveNoticeSignal · 그룹 (방 축)', () => {
  it('최상위 room_id 로 온 그룹 신호도 처리한다', () => {
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: PEER,
      room_id: GROUP_ROOM,
      display_name: '데이브',
      kicked: false,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.text).toBe(
      '데이브님이 나갔습니다.',
    );
  });
});

describe('handleLeaveNoticeSignal · 무시해야 하는 것', () => {
  it('다른 signal_type 은 건드리지 않는다', () => {
    const blast = peerAxisSignal({ signal_type: 'room_blast' });
    expect(handleLeaveNoticeSignal(blast, { currentUserId: ME })).toBe(false);
    expect(useSystemNoticeStore.getState().byRoom).toEqual({});
  });

  it('내가 보낸 신호가 되돌아와도 내 화면엔 안 띄운다', () => {
    const mine = peerAxisSignal({ sender: ME });
    expect(handleLeaveNoticeSignal(mine, { currentUserId: ME })).toBe(false);
    expect(useSystemNoticeStore.getState().byRoom).toEqual({});
  });

  it('방을 못 찾으면 아무것도 안 한다', () => {
    const noRoom = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: PEER,
      display_name: '캐롤',
    } as unknown as WsSignalEvent;
    expect(handleLeaveNoticeSignal(noRoom, { currentUserId: ME })).toBe(false);
  });
});

describe('handleLeaveNoticeSignal · 줄이 놓이는 자리', () => {
  it('그때 마지막이던 메시지 id 를 앵커로 박는다', () => {
    handleLeaveNoticeSignal(peerAxisSignal(), {
      currentUserId: ME,
      newestMessageTs: () => 4200,
    });
    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]?.[0]?.sortTs).toBe(4200);
  });

  it('방에 메시지가 없으면 앵커는 null — 맨 아래가 맡는다', () => {
    handleLeaveNoticeSignal(peerAxisSignal(), {
      currentUserId: ME,
      newestMessageTs: () => null,
    });
    // 메시지가 없으면 수신 시각으로 떨어진다 (예전에는 null → 맨 아래 고정이었다).
    expect(useSystemNoticeStore.getState().byRoom[SECRET_ROOM]?.[0]?.sortTs).toBeGreaterThan(0);
  });

  it('자리는 시각과 무관하다 — 알림 시각이 과거여도 앵커는 그대로다', () => {
    // 알림 시각은 받는 기기의 Date.now(), 메시지 시각은 보낸 기기가 찍은 값이라
    // 출처가 다르다. 예전엔 이 차이로 줄이 마지막 말풍선 위로 올라갔다.
    handleLeaveNoticeSignal(peerAxisSignal(), {
      currentUserId: ME,
      now: () => 1,
      newestMessageTs: () => 4200,
    });
    const n = useSystemNoticeStore.getState().byRoom[SECRET_ROOM]?.[0];
    expect(n?.sortTs).toBe(4200);
    expect(n?.ts).toBe(1);
  });

  /**
   * ⚠️ 위 테스트들은 전부 `newestMessageTs` **주입 seam** 을 쓴다. 그래서 실제
   * 프로덕션 기본 함수가 그룹 방 id 로 한 번도 실행되지 않았고, 그 함수가 1:1
   * 저장소(`messagesByConversation`)만 보고 있다는 사실이 드러나지 않았다.
   *
   * 그룹 메시지는 `messagesByGroup`(`useNormalGroupStore`)에 산다. 그래서 그룹에서는
   * 앵커가 **항상 null** 이었고, `SystemNoticeStrip` 의 `isBottom` 가지로 떨어져
   * "OOO님이 나갔습니다" 가 대화 맨 아래에 영구히 박혔다 — 새 메시지가 쌓여도 그
   * 줄이 계속 마지막 자리를 지켰다 (사용자가 세 번 신고한 "위치 불일치").
   *
   * 이 스위트는 **seam 없이** 기본 경로를 태운다.
   */
  it('그룹 방에서도 실제 저장소에서 앵커를 찾는다 (seam 없이)', () => {
    useNormalGroupStore.setState({
      messagesByGroup: new Map([
        [
          GROUP_ROOM,
          [
            { messageId: 'g-old', groupId: GROUP_ROOM, timestamp: 100 },
            { messageId: 'g-newest', groupId: GROUP_ROOM, timestamp: 900 },
            { messageId: 'g-mid', groupId: GROUP_ROOM, timestamp: 500 },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ] as any,
        ],
      ]),
    });

    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uleaver00001',
      room_id: GROUP_ROOM,
      display_name: '리버',
      kicked: false,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs).toBe(900);

    useNormalGroupStore.setState({ messagesByGroup: new Map() });
  });

  /**
   * ⚠️ 같은 버그가 **한 겹 더 있었다** (2026-08-18 제보: "채팅 하나 보내면 위로
   * 올라가게 해줘").
   *
   * 08-16 수정은 `useNormalGroupStore` 하나만 더했고, 주석에 "비밀 그룹도 같은
   * store 를 쓴다" 고 적었다. 틀렸다 — 비밀 그룹은 `useSecretGroupMessageStore`
   * 라는 **별도 인스턴스**를 쓴다(`use-normal-group.ts` 의
   * `deps.secretGroup?.messageStore ?? useNormalGroupStore` 스왑). 두 팩토리가 같은
   * shape 이라 코드가 똑같이 생겼을 뿐, **인스턴스가 다르면 Map 도 다르다.**
   *
   * 그래서 비밀 그룹에서는 앵커가 계속 null 이었고 줄이 맨 아래에 박혀 있었다.
   */
  it('비밀 그룹 방에서도 앵커를 찾는다 — 별도 store 인스턴스', () => {
    // 일반 그룹 store 는 비워 둔다. 비었는데도 앵커를 찾아야 비밀 store 를
    // 실제로 본다는 뜻이다.
    useNormalGroupStore.setState({ messagesByGroup: new Map() });
    useSecretGroupMessageStore.setState({
      messagesByGroup: new Map([
        [
          SECRET_GROUP_ROOM,
          [
            { messageId: 'sg-old', groupId: SECRET_GROUP_ROOM, timestamp: 100 },
            { messageId: 'sg-newest', groupId: SECRET_GROUP_ROOM, timestamp: 900 },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ] as any,
        ],
      ]),
    });

    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uleaver00001',
      room_id: SECRET_GROUP_ROOM,
      display_name: '리버',
      kicked: false,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    // 회귀 지점: 마지막 메시지 시각을 물려받아야 그 아래에 붙는다.
    expect(useSystemNoticeStore.getState().byRoom[SECRET_GROUP_ROOM]?.[0]?.sortTs).toBe(900);

    useSecretGroupMessageStore.setState({ messagesByGroup: new Map() });
  });

  it('그룹에 메시지가 없으면 수신 시각으로 떨어진다 — 맨 아래가 맡는다', () => {
    useNormalGroupStore.setState({ messagesByGroup: new Map() });
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uleaver00001',
      room_id: GROUP_ROOM,
      display_name: '리버',
      kicked: false,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs).toBeGreaterThan(0);
  });
});

describe('비밀 그룹 · 방 축', () => {
  it('강퇴 신호는 방 축으로 나가고 kicked 를 싣는다 — 남은 멤버 전원이 받는다', () => {
    // 강퇴 폐기 지시(room_kick_blast)는 당사자 1명에게만 간다. 남은 사람들이 누가
    // 왜 사라졌는지 알려면 방 축 알림이 따로 있어야 한다.
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uowner000001',
      room_id: GROUP_ROOM,
      display_name: '이브',
      kicked: true,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.text).toBe(
      '이브님이 내보내졌습니다.',
    );
  });

  /**
   * ⚠️ 강퇴는 **방장이** 신호를 보낸다 (2026-08-16 감사).
   *
   * 받는 쪽이 `sender` 만 보면 두 가지를 동시에 틀렸다:
   *   1. `byUserId` 에 방장이 저장돼, 방장이 한마디 하는 순간 `clearForUser` 가
   *      "OOO님이 내보내졌습니다" 를 지웠다.
   *   2. 강퇴 당사자 본인도 방 축 릴레이로 이 신호를 받아, 자기 이름의 3인칭
   *      줄을 자기 화면에서 봤다.
   *
   * `target_username` 이 그 둘을 가른다.
   */
  it('강퇴 알림은 발신자(방장)가 아니라 **떠난 사람**을 기록한다', () => {
    const OWNER = 'uowner000001';
    const KICKED = 'ueve00000001';
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: OWNER,
      room_id: GROUP_ROOM,
      display_name: '이브',
      kicked: true,
      target_username: KICKED,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    const notice = useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0];
    expect(notice?.byUserId).toBe(KICKED);
    expect(notice?.byUserId).not.toBe(OWNER);

    // 2026-09-27: 돌아와서 말해도 줄을 거두지 않는다. 나간 사실이 기록에서 사라지면
    // 안 되기 때문이다 — 자리는 `sortTs` 가 지난 시각으로 잡아 준다.
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(1);
  });

  it('강퇴 당사자 본인 화면에는 자기 이름의 3인칭 줄을 띄우지 않는다', () => {
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uowner000001',
      room_id: GROUP_ROOM,
      display_name: '나',
      kicked: true,
      target_username: ME,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(false);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toBeUndefined();
  });

  /**
   * ⚠️ 회귀 (2026-08-16 감사): `room_leave` 는 서버 기본 TTL 30일짜리 signal 이고
   * WS push 는 `delivered_at` 을 안 찍는다. 그룹 스레드는 배달 확정 경로를 쓰지
   * 않아 **재접속할 때마다 같은 신호가 다시 재생된다.** 옛 dedup 는 `text` 동일 +
   * `|Δts| < 3초` 였는데 `ts` 가 수신 기기의 `Date.now()` 라 매번 새 값이었다 —
   * 창이 늘 빗나가 줄이 30일 동안 계속 쌓였다.
   */
  it('재접속으로 같은 신호가 다시 와도 줄이 늘지 않는다', () => {
    const LEAVER = 'uleaver00001';
    const make = (): WsSignalEvent =>
      ({
        type: 'signal',
        signal_type: ROOM_LEAVE_SIGNAL,
        sender: LEAVER,
        room_id: GROUP_ROOM,
        display_name: '리버',
        kicked: false,
      }) as unknown as WsSignalEvent;

    handleLeaveNoticeSignal(make(), { currentUserId: ME, now: () => 1_000 });
    // 한참 뒤 재접속 — 시각이 완전히 달라도 같은 사건이다.
    handleLeaveNoticeSignal(make(), { currentUserId: ME, now: () => 9_999_999 });
    handleLeaveNoticeSignal(make(), { currentUserId: ME, now: () => 99_999_999 });

    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(1);
  });

  it('다른 사람이 나가면 줄은 따로 쌓인다', () => {
    const mk = (who: string, name: string): WsSignalEvent =>
      ({
        type: 'signal',
        signal_type: ROOM_LEAVE_SIGNAL,
        sender: who,
        room_id: GROUP_ROOM,
        display_name: name,
        kicked: false,
      }) as unknown as WsSignalEvent;

    handleLeaveNoticeSignal(mk('u1', '리버'), { currentUserId: ME, now: () => 1_000 });
    handleLeaveNoticeSignal(mk('u2', '데이브'), { currentUserId: ME, now: () => 1_100 });

    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(2);
  });

  it('target_username 이 없는 옛 프레임은 발신자로 폴백한다 (자진 나가기)', () => {
    const LEAVER = 'uleaver00001';
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: LEAVER,
      room_id: GROUP_ROOM,
      display_name: '리버',
      kicked: false,
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.byUserId).toBe(LEAVER);
  });

  it('그룹에서 그 사람이 다시 말해도 나감 줄은 남는다 (2026-09-27)', () => {
    const { add } = useSystemNoticeStore.getState();
    add(GROUP_ROOM, {
      text: '이브님이 나갔습니다.',
      ts: 1,
      sortTs: 1,
      byUserId: 'ueve00000001',
    });
    // 예전에는 여기서 `clearForUser` 로 거뒀다 — 나간 사실이 기록에서 사라져 되돌렸다.
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(1);
  });
});

/**
 * 초대 줄 — "OOO님이 초대되었습니다".
 *
 * 나감 줄과 **같은 store · 같은 앵커 규칙**을 쓴다. 두 사건이 같은 대화 흐름에
 * 나란히 놓여야 하므로, 자리를 정하는 방식이 갈리면 안 된다.
 */
describe('handleInviteNoticeSignal', () => {
  beforeEach(() => {
    useSystemNoticeStore.setState({ byRoom: {} });
  });

  it('초대 줄을 그 방에 남긴다', () => {
    const signal = {
      type: 'signal',
      signal_type: 'room_invite',
      sender: 'owner1',
      room_id: GROUP_ROOM,
      display_name: '캐롤',
      target_username: 'carol',
    } as unknown as WsSignalEvent;

    expect(
      handleInviteNoticeSignal(signal, { currentUserId: ME, newestMessageTs: () => 900 }),
    ).toBe(true);
    const n = useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0];
    expect(n?.text).toBe('캐롤님이 초대되었습니다.');
    expect(n?.sortTs).toBe(900);
  });

  /**
   * 회귀 (2026-10-21 · 에뮬 실측): 재접속할 때마다 서버가 같은 초대 신호를 다시 재생했고,
   * 초대 줄은 받은 시각으로만 중복을 갈라 접속할 때마다 한 줄씩 더 쌓였다(2줄 · 3줄).
   */
  it('같은 초대가 재접속으로 다시 와도 한 줄만 — 다른 때의 재초대는 새 줄', () => {
    const invite = (ts: string) =>
      ({
        type: 'signal',
        signal_type: 'room_invite',
        sender: 'owner1',
        room_id: GROUP_ROOM,
        display_name: '캐롤',
        target_username: 'carol',
        ts,
      }) as unknown as WsSignalEvent;
    let now = 1_000_000;
    const deps = { currentUserId: ME, newestMessageTs: () => 900, now: () => now };
    handleInviteNoticeSignal(invite('2026-10-21T05:41:41.100000+00:00'), deps); // 실시간
    now += 600_000;
    handleInviteNoticeSignal(invite('2026-10-21T05:41:41.140321+00:00'), deps); // 재생(저장 시각)
    now += 600_000;
    handleInviteNoticeSignal(invite('2026-10-21T05:41:41.140321+00:00'), deps); // 또 재생
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(1);

    handleInviteNoticeSignal(invite('2026-10-21T05:51:36.000000+00:00'), deps); // 나갔다 다시 초대
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(2);
  });

  /**
   * 회귀 (2026-10-21 · 2차 QA): 다시 초대된 사람이 앱을 켜면 서버가 들어오기 전 사건(남의 나감 ·
   * 초대)까지 재생해, 그 줄들이 방 맨 위에 몰려 생겼다.
   */
  it('재생된 사건이 내가 들어오기 전이면 줄을 안 그린다 — 들어온 뒤 사건은 그린다', async () => {
    const joinedAt = Date.parse('2026-10-21T08:00:00.000Z');
    const signal = (ts: string, who: string) =>
      ({
        type: 'signal',
        signal_type: 'room_invite',
        sender: 'owner1',
        room_id: GROUP_ROOM,
        display_name: who,
        target_username: who,
        ts,
      }) as unknown as WsSignalEvent;
    const deps = {
      currentUserId: ME,
      newestMessageTs: () => 900,
      now: () => joinedAt + 3_600_000,
      joinedAtOf: async () => joinedAt,
    };
    handleInviteNoticeSignal(signal('2026-10-21T07:30:00.000000+00:00', '옛사람'), deps);
    handleInviteNoticeSignal(signal('2026-10-21T07:59:58.000000+00:00', '나를들인초대'), deps);
    handleInviteNoticeSignal(signal('2026-10-21T08:30:00.000000+00:00', '새사람'), deps);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.map((n) => n.text)).toEqual([
      expect.stringContaining('나를들인초대'),
      expect.stringContaining('새사람'),
    ]);
  });

  it('들어온 시각을 모르면(조회 실패) 예전처럼 그린다', async () => {
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: PEER,
      room_id: GROUP_ROOM,
      display_name: '캐롤',
      ts: '2026-10-21T07:30:00.000000+00:00',
    } as unknown as WsSignalEvent;
    handleLeaveNoticeSignal(signal, {
      currentUserId: ME,
      now: () => Date.parse('2026-10-21T09:00:00Z'),
      joinedAtOf: async () => null,
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toHaveLength(1);
  });

  it('초대된 본인에게는 자기 이름의 3인칭 줄을 안 띄운다', () => {
    // 강퇴에서 이미 문제가 됐던 형태다 — "나님이 초대되었습니다".
    const signal = {
      type: 'signal',
      signal_type: 'room_invite',
      sender: 'owner1',
      room_id: GROUP_ROOM,
      display_name: '나',
      target_username: ME,
    } as unknown as WsSignalEvent;

    expect(handleInviteNoticeSignal(signal, { currentUserId: ME })).toBe(false);
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]).toBeUndefined();
  });

  it('표시명이 없으면 아이디로 떨어진다 — 없는 것보다 낫다', () => {
    const signal = {
      type: 'signal',
      signal_type: 'room_invite',
      sender: 'owner1',
      room_id: GROUP_ROOM,
      target_username: 'carol',
    } as unknown as WsSignalEvent;

    handleInviteNoticeSignal(signal, { currentUserId: ME, newestMessageTs: () => null });
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.text).toBe(
      'carol님이 초대되었습니다.',
    );
  });

  it('다른 신호는 건드리지 않는다', () => {
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'bob',
      room_id: GROUP_ROOM,
    } as unknown as WsSignalEvent;

    expect(handleInviteNoticeSignal(signal, { currentUserId: ME })).toBe(false);
  });
});

/**
 * 정본 변경 통보 — 방장만 고칠 수 있는 봉인 GroupState 를 고쳤다고 알리는 신호.
 *
 * ⚠️ 이게 없던 동안 헤더 인원수와 안읽음 "1" 이 **방장 화면에서만** 맞았다. 나감
 * 신호를 받은 모든 기기가 그 자리에서 정본을 다시 받는데, 그 시점이 방장의 PUT 보다
 * 0.28초 빨라서(실측) 옛 값을 그대로 다시 캐시했다.
 */
describe('handleGroupStateChangedSignal', () => {
  it('그룹 방 통보를 처리한다', () => {
    const signal = {
      type: 'signal',
      signal_type: 'group_state_changed',
      sender: 'owner1',
      room_id: GROUP_ROOM,
    } as unknown as WsSignalEvent;

    expect(handleGroupStateChangedSignal(signal)).toBe(true);
  });

  it('다른 신호는 건드리지 않는다', () => {
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'bob',
      room_id: GROUP_ROOM,
    } as unknown as WsSignalEvent;

    expect(handleGroupStateChangedSignal(signal)).toBe(false);
  });
});

/**
 * 정렬값은 **그 방의 가장 최신 메시지 timestamp** 여야 한다.
 *
 * 예전에는 앵커 메시지 **id** 를 골랐고, 시각이 동률이면 화면의 정렬 규칙과 똑같이
 * messageId 로 마저 갈라야 했다 — 두 곳이 어긋나면 줄이 "가끔 한두 칸 위" 에 떠서
 * 재현도 설명도 어려웠다. 숫자 하나로 바꾸면 동률이 곧 같은 값이라 그 문제가
 * 성립하지 않는다 (2026-09-27).
 */
describe('정렬값 선택', () => {
  function sortTsFor(rows: { messageId: string; timestamp: number }[]): number | null {
    useNormalGroupStore.setState({ messagesByGroup: new Map([[GROUP_ROOM, rows]]) as never });
    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uleaver00001',
      room_id: GROUP_ROOM,
      display_name: '리버',
    } as unknown as WsSignalEvent;
    useSystemNoticeStore.setState({ byRoom: {} });
    handleLeaveNoticeSignal(signal, { currentUserId: ME });
    const ts = useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs ?? null;
    useNormalGroupStore.setState({ messagesByGroup: new Map() });
    return ts;
  }

  it('가장 최신 메시지의 timestamp 를 물려받는다', () => {
    expect(
      sortTsFor([
        { messageId: 'a-last', timestamp: 100 },
        { messageId: 'z-first', timestamp: 300 },
        { messageId: 'm-mid', timestamp: 200 },
      ]),
    ).toBe(300);
  });

  it('시각이 동률이면 어느 쪽을 골라도 같은 값이다 — 갈릴 일이 없다', () => {
    expect(
      sortTsFor([
        { messageId: 'a-last', timestamp: 300 },
        { messageId: 'z-first', timestamp: 300 },
      ]),
    ).toBe(300);
  });
});

describe('나감 신호 · SKDM 전달 기록 정리', () => {
  /**
   * 나간 사람은 로컬 상태를 지우므로, 다시 초대되면 내 sender key 를 **처음부터
   * 다시 받아야** 한다. 기록에 남아 있으면 다음 발신 때 건너뛰어, 재입장자가
   * 자기 말은 보내지는데 남의 말은 하나도 못 보는 상태가 된다
   * (2026-09-27 에뮬 3대 실측).
   */
  it('나간 사람을 SKDM 전달 기록에서 지운다', () => {
    __resetSkdmDeliveryTracking();
    const known = createSkdmDelivered(GROUP_ROOM);
    known.add('uleaver00001');
    known.add('ustay000000001');

    const signal = {
      type: 'signal',
      signal_type: ROOM_LEAVE_SIGNAL,
      sender: 'uleaver00001',
      room_id: GROUP_ROOM,
      display_name: '리버',
    } as unknown as WsSignalEvent;

    expect(handleLeaveNoticeSignal(signal, { currentUserId: ME })).toBe(true);

    const after = getSkdmDelivered(GROUP_ROOM);
    expect(after?.has('uleaver00001')).toBe(false);
    // 남아 있는 사람은 그대로 — 그 사람에게 다시 보내면 replay 로 깨진다.
    expect(after?.has('ustay000000001')).toBe(true);

    __resetSkdmDeliveryTracking();
  });
});

describe('목록 인원수 갱신 (2026-10-20)', () => {
  // 예전엔 나감 · 초대 신호에서 봉인 GroupState 만 다시 받아, 방 헤더만 바뀌고 목록의
  // "· N" 은 그 방을 한 번 열 때까지 옛 숫자였다(에뮬 실측: 방장 목록 · 3 / 헤더 2명).
  it('나감 신호를 받으면 대화 목록도 다시 읽는다', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { queryClient } = require('@/lib/query-client');
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    handleLeaveNoticeSignal(peerAxisSignal({ room_id: GROUP_ROOM, conversation_id: GROUP_ROOM }), {
      currentUserId: ME,
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['conversations'] });
    spy.mockRestore();
  });

  it('초대 신호를 받으면 대화 목록도 다시 읽는다', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { queryClient } = require('@/lib/query-client');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ROOM_INVITE_SIGNAL } = require('@/features/chats/invite-notice-signal');
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    handleInviteNoticeSignal(
      peerAxisSignal({
        signal_type: ROOM_INVITE_SIGNAL,
        room_id: GROUP_ROOM,
        conversation_id: GROUP_ROOM,
        target_username: 'unew000000003',
      }),
      { currentUserId: ME },
    );
    expect(spy).toHaveBeenCalledWith({ queryKey: ['conversations'] });
    spy.mockRestore();
  });
});

/**
 * 표시명이 안 실려 온 신호의 이름 · 명부 갱신 (2026-10-27).
 *
 * 친구가 아닌 단톡 멤버는 친구 캐시에 없어서 곧장 아이디("u" + 12자)로 떨어졌다. 그 방
 * 명부나 아바타 조회로 이미 본 이름이 앱 공용 저장소에 있으면 그것을 쓴다. 그리고 열려 있는
 * 방의 명부도 다시 받는다 — 남이 나가거나 들어온 것을 이 기기 명부는 몰랐다.
 */
describe('친구 아닌 멤버의 이름 · 명부 갱신 (2026-10-27)', () => {
  beforeEach(() => useUserAvatarStore.getState().reset());

  it('나감 신호에 표시명이 없으면 저장소의 닉네임을 쓴다(아이디보다 먼저)', () => {
    useUserAvatarStore
      .getState()
      .remember([{ username: PEER, nickname: '떠난이', profile_image_url: null }]);
    handleLeaveNoticeSignal(
      peerAxisSignal({ room_id: GROUP_ROOM, conversation_id: GROUP_ROOM, display_name: '' }),
      { currentUserId: ME },
    );
    const text = useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.text;
    expect(text).toBe('떠난이님이 나갔습니다.');
    expect(text).not.toContain(PEER);
  });

  it('신호에 실려 온 표시명이 저장소보다 먼저다', () => {
    useUserAvatarStore
      .getState()
      .remember([{ username: PEER, nickname: '저장소이름', profile_image_url: null }]);
    handleLeaveNoticeSignal(peerAxisSignal({ room_id: GROUP_ROOM, conversation_id: GROUP_ROOM }), {
      currentUserId: ME,
    });
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.text).toBe(
      '캐롤님이 나갔습니다.',
    );
  });

  it('초대 신호도 표시명이 없으면 저장소의 닉네임을 쓴다', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ROOM_INVITE_SIGNAL } = require('@/features/chats/invite-notice-signal');
    useUserAvatarStore
      .getState()
      .remember([{ username: 'unew000000003', nickname: '새멤버', profile_image_url: null }]);
    handleInviteNoticeSignal(
      peerAxisSignal({
        signal_type: ROOM_INVITE_SIGNAL,
        room_id: GROUP_ROOM,
        conversation_id: GROUP_ROOM,
        target_username: 'unew000000003',
        display_name: '',
      }),
      { currentUserId: ME },
    );
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.text).toContain('새멤버');
  });

  it('나감 · 초대 신호를 받으면 그 방의 명부를 다시 받는다(열려 있는 방만)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { queryClient } = require('@/lib/query-client');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ROOM_INVITE_SIGNAL } = require('@/features/chats/invite-notice-signal');
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    const roster = { queryKey: ['group', 'members', GROUP_ROOM], refetchType: 'active' };

    handleLeaveNoticeSignal(peerAxisSignal({ room_id: GROUP_ROOM, conversation_id: GROUP_ROOM }), {
      currentUserId: ME,
    });
    expect(spy).toHaveBeenCalledWith(roster);

    spy.mockClear();
    handleInviteNoticeSignal(
      peerAxisSignal({
        signal_type: ROOM_INVITE_SIGNAL,
        room_id: GROUP_ROOM,
        conversation_id: GROUP_ROOM,
        target_username: 'unew000000003',
      }),
      { currentUserId: ME },
    );
    expect(spy).toHaveBeenCalledWith(roster);
    spy.mockRestore();
  });
});

/**
 * 재생된 신호의 자리 (2026-10-21 · 실기기).
 *
 * 알림 줄은 메모리에만 있어 앱을 다시 켜면 사라지고, 서버가 재접속 때 같은 나감 신호를
 * **원래 시각(`ts`)** 그대로 다시 보낸다. 예전엔 그때 "지금의 마지막 메시지" 를 앵커로 써서
 * m4 → 나감 → m5 였던 줄이 재시작 뒤 m5 **아래**로 떨어졌다(메시지를 아직 안 읽어 왔으면
 * 아예 맨 아래).
 */
describe('재생된 신호는 사건 시각 기준으로 자리를 잡는다', () => {
  const NOW = Date.parse('2026-10-21T03:10:00.000Z');
  const LEFT_AT = '2026-10-21T02:57:30.123456+00:00'; // 12분 전 · 서버는 마이크로초까지 찍는다
  const M4 = Date.parse('2026-10-21T02:56:40.000Z');
  const M5 = Date.parse('2026-10-21T02:58:10.000Z');

  function leave(over: Record<string, unknown> = {}): WsSignalEvent {
    return peerAxisSignal({
      room_id: GROUP_ROOM,
      conversation_id: GROUP_ROOM,
      sender: 'uleaver00001',
      peer_user_id: 'uleaver00001',
      display_name: '리버',
      event_id: 'ev-1',
      ts: LEFT_AT,
      ...over,
    });
  }

  it('서버 시각(마이크로초 포함)을 읽는다', () => {
    expect(signalEventTimeMs(leave())).toBe(Date.parse('2026-10-21T02:57:30.123Z'));
    expect(signalEventTimeMs(leave({ ts: undefined }))).toBeNull();
    expect(signalEventTimeMs(leave({ ts: '이상한 값' }))).toBeNull();
  });

  it('재생이면 사건 시각 자체 — m4 와 m5 사이, 맨 아래(m5 아래)가 아니다', () => {
    handleLeaveNoticeSignal(leave(), {
      currentUserId: ME,
      now: () => NOW,
      newestMessageTs: () => M5,
    });
    const sortTs = useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs;
    expect(sortTs).toBe(Date.parse('2026-10-21T02:57:30.123Z'));
    expect(sortTs).toBeGreaterThan(M4);
    expect(sortTs).toBeLessThan(M5);
  });

  /**
   * 회귀 (2026-10-21 · 2차 QA): 오프라인에서 돌아오면 나감 신호가 그 사이 메시지보다 먼저 와,
   * 그때 마지막이던 더 옛 메시지에 붙었다 — 나가기 직전 메시지가 나중에 들어와 줄 **아래**로.
   */
  it('나가기 직전 메시지가 나중에 들어와도 줄 위에 선다', () => {
    handleLeaveNoticeSignal(leave(), {
      currentUserId: ME,
      now: () => NOW,
      newestMessageTs: () => M4 - 60_000, // 그 사이 메시지(m4)는 아직 안 들어옴
    });
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs).toBeGreaterThan(M4);
  });

  it('방금 일어난 사건은 예전 그대로 지금의 마지막 메시지 아래', () => {
    handleLeaveNoticeSignal(leave({ ts: new Date(NOW - 2000).toISOString() }), {
      currentUserId: ME,
      now: () => NOW,
      newestMessageTs: () => M5,
    });
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs).toBe(M5);
  });

  it('초대 줄도 같은 규칙이다', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ROOM_INVITE_SIGNAL } = require('@/features/chats/invite-notice-signal');
    handleInviteNoticeSignal(
      leave({ signal_type: ROOM_INVITE_SIGNAL, target_username: 'unew000000003' }),
      {
        currentUserId: ME,
        now: () => NOW,
        newestMessageTs: () => M5,
      },
    );
    expect(useSystemNoticeStore.getState().byRoom[GROUP_ROOM]?.[0]?.sortTs).toBe(
      Date.parse('2026-10-21T02:57:30.123Z'),
    );
  });
});
