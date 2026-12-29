import {
  totalUnread,
  unreadBucketKey,
  unreadForRow,
  useUnreadStore,
} from '@/features/notifications/unread-store';

beforeEach(() => {
  useUnreadStore.setState({ counts: {} });
});

/**
 * 안읽음 버킷 규칙 — P2-CD peer 축 이관 이후.
 *
 * ⚠️ 회귀 방어: 일반·비밀 1:1 은 **둘 다 상대 user_id** 를 대화 식별자로 쓰고
 * (서버 방 폐기), 목록 행도 `row.id === peerUsername` 이다. 그래서
 *   - 두 축(방 id + 상대 id)을 그대로 합산하면 일반 1:1 배지가 **2배**가 되고,
 *   - 일반/비밀이 같은 버킷을 읽어 같은 상대의 두 방 배지가 **섞였다**.
 * 비밀 1:1 은 `secret:` prefix 버킷으로 분리한다.
 */
describe('unreadForRow · 버킷 규칙', () => {
  it('일반 1:1 (id === peer) — 도착 1건이면 배지도 1. 두 축 합산으로 2가 되지 않는다', () => {
    // 도착 파이프라인은 상대 id 로 1회만 센다.
    expect(unreadForRow({ bob: 1 }, { id: 'bob', peerUsername: 'bob' })).toBe(1);
    expect(unreadForRow({ bob: 3 }, { id: 'bob', peerUsername: 'bob' })).toBe(3);
  });

  it('레거시 서버-방 형태(id=r_..., 카운트는 peer 키)는 여전히 같은 행에 모인다', () => {
    expect(unreadForRow({ bob: 2 }, { id: 'r_1', peerUsername: 'bob' })).toBe(2);
    // 축이 실제로 다르면(서로 다른 도착이 다른 키에 세어짐) 합산한다.
    expect(unreadForRow({ r_1: 1, bob: 2 }, { id: 'r_1', peerUsername: 'bob' })).toBe(3);
  });

  it('상대가 없는 방(단톡)은 방 id 축만 본다', () => {
    expect(unreadForRow({ g_1: 4 }, { id: 'g_1', peerUsername: null })).toBe(4);
  });

  it('아무것도 없으면 0', () => {
    expect(unreadForRow({}, { id: 'bob', peerUsername: 'bob' })).toBe(0);
  });
});

/**
 * ⚠️ 회귀 방어(2026-07-28 제보 · P2-CD 이후 구조적 재발 방지): 일반채팅에서 온
 * 안읽음이 같은 상대의 비밀방 행에 겹쳐 떴다. 이제 일반/비밀 1:1 이 **같은 peer
 * 식별자**를 쓰므로, 비밀 1:1 은 `secret:` 버킷으로만 세고/읽고/지운다.
 */
describe('안읽음 · 일반/비밀 버킷 분리', () => {
  it('일반 도착은 같은 상대의 비밀방 행에 겹치지 않는다', () => {
    const counts = { bob: 3 };
    const normalRow = { id: 'bob', peerUsername: 'bob', isSecret: false };
    const secretRow = { id: 'bob', peerUsername: 'bob', isSecret: true };

    expect(unreadForRow(counts, normalRow)).toBe(3);
    expect(unreadForRow(counts, secretRow)).toBe(0);
  });

  it('비밀 1:1 도착은 secret 버킷으로만 세어지고, 일반 행에는 겹치지 않는다', () => {
    useUnreadStore.getState().increment('bob', true);
    const counts = useUnreadStore.getState().counts;
    expect(counts[unreadBucketKey('bob', true)]).toBe(1);

    expect(unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: true })).toBe(1);
    expect(unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: false })).toBe(0);
  });

  it('비밀 단톡은 방 id(sg_...) 버킷 그대로 — username 과 충돌하지 않아 prefix 불필요', () => {
    const counts = { bob: 5, sg_1: 1 };
    expect(unreadForRow(counts, { id: 'sg_1', peerUsername: null, isSecretGroup: true })).toBe(1);
  });

  it('탭 합계(totalUnread)와 행 배지 합이 일치한다', () => {
    useUnreadStore.getState().increment('bob', false); // 일반 1:1
    useUnreadStore.getState().increment('bob', true); // 같은 상대 비밀 1:1
    useUnreadStore.getState().increment('sg_1', false); // 비밀 단톡

    const counts = useUnreadStore.getState().counts;
    const rows =
      unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: false }) +
      unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: true }) +
      unreadForRow(counts, { id: 'sg_1', peerUsername: null, isSecretGroup: true });
    expect(rows).toBe(3);
    expect(totalUnread(useUnreadStore.getState())).toBe(3);
  });
});

describe('clearRow · 연 방과 같은 종류의 버킷만 비운다', () => {
  it('방을 열면 방 id·상대 id 카운트를 함께 비운다', () => {
    useUnreadStore.setState({ counts: { r_1: 1, bob: 2, r_2: 5 } });
    useUnreadStore.getState().clearRow('r_1', 'bob');
    expect(useUnreadStore.getState().counts).toEqual({ r_2: 5 });
  });

  it('상대를 모르면 방 id 축만 비운다', () => {
    useUnreadStore.setState({ counts: { r_1: 1, bob: 2 } });
    useUnreadStore.getState().clearRow('r_1', null);
    expect(useUnreadStore.getState().counts).toEqual({ bob: 2 });
  });

  it('일반 방을 열어도 같은 상대의 비밀방 배지는 남는다', () => {
    useUnreadStore.getState().increment('bob', false);
    useUnreadStore.getState().increment('bob', true);

    useUnreadStore.getState().clearRow('bob', 'bob'); // 일반 방 입장
    const counts = useUnreadStore.getState().counts;
    expect(unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: false })).toBe(0);
    expect(unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: true })).toBe(1);
  });

  it('비밀방을 열어도 같은 상대의 일반 방 배지는 남는다', () => {
    useUnreadStore.getState().increment('bob', false);
    useUnreadStore.getState().increment('bob', true);

    useUnreadStore.getState().clearRow('bob', 'bob', true); // 비밀 방 입장
    const counts = useUnreadStore.getState().counts;
    expect(unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: true })).toBe(0);
    expect(unreadForRow(counts, { id: 'bob', peerUsername: 'bob', isSecret: false })).toBe(1);
  });
});
