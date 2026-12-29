import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { unreadBucketKey } from '@/features/notifications/unread-store';
import {
  AppIconBadgeSync,
  BADGE_REPORT_DEBOUNCE_MS,
  appIconBadgeCount,
} from '@/features/notifications/app-icon-badge';

/**
 * 앱 아이콘 숫자 (2026-10-20). 비밀채팅은 세지 않고, 서버에는 모아서 한 번만 알린다.
 */

function row(id: string, opts: Partial<ChatRow> = {}): ChatRow {
  const isSecret = opts.isSecret ?? false;
  const isSecretGroup = opts.isSecretGroup ?? false;
  return {
    id,
    rowKey: chatRowKey({ id, isSecret, isSecretGroup, isGroup: false }),
    title: id,
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret,
    isSecretGroup,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
    ...opts,
  };
}

describe('appIconBadgeCount', () => {
  it('일반 1:1 · 일반 단톡만 센다 — 비밀 1:1 · 비밀 단톡은 빼고', () => {
    const rows = [
      row('alice', { unreadCount: 2 }),
      row('g_room', { unreadCount: 3 }),
      row('alice', { isSecret: true }),
      row('sg_room', { isSecretGroup: true, unreadCount: 7 }),
    ];
    const counts = { [unreadBucketKey('alice', true)]: 5, sg_room: 4 };
    expect(appIconBadgeCount(rows, counts)).toBe(5);
  });

  it('행 숫자와 같은 규칙 — 저장된 수와 이번 실행에서 센 수 중 큰 쪽', () => {
    const rows = [row('alice', { unreadCount: 2 })];
    expect(appIconBadgeCount(rows, { alice: 4 })).toBe(4);
    expect(appIconBadgeCount(rows, { alice: 1 })).toBe(2);
  });

  it('같은 상대의 비밀 1:1 도착이 일반 1:1 숫자에 섞이지 않는다', () => {
    const rows = [row('alice'), row('alice', { isSecret: true })];
    expect(appIconBadgeCount(rows, { [unreadBucketKey('alice', true)]: 3 })).toBe(0);
  });
});

describe('AppIconBadgeSync', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function setup(reportResult: boolean | Error = true) {
    const shown: number[] = [];
    const reported: number[] = [];
    const sync = new AppIconBadgeSync({
      setIconBadge: async (n) => {
        shown.push(n);
      },
      report: async (n) => {
        reported.push(n);
        if (reportResult instanceof Error) throw reportResult;
        return reportResult;
      },
    });
    return { sync, shown, reported };
  }

  async function settle(ms = BADGE_REPORT_DEBOUNCE_MS) {
    await jest.advanceTimersByTimeAsync(ms);
  }

  it('아이콘은 바로 바꾸고, 서버에는 몰려 온 변화를 모아 한 번만 알린다', async () => {
    const { sync, shown, reported } = setup();
    sync.update(1);
    sync.update(2);
    sync.update(3);
    expect(shown).toEqual([1, 2, 3]);
    expect(reported).toEqual([]);
    await settle();
    expect(reported).toEqual([3]);
  });

  it('같은 숫자는 다시 그리지도 · 알리지도 않는다', async () => {
    const { sync, shown, reported } = setup();
    sync.update(2);
    await settle();
    sync.update(2);
    await settle();
    expect(shown).toEqual([2]);
    expect(reported).toEqual([2]);
  });

  it('올렸다가 바로 원래 숫자로 돌아오면 서버에 알리지 않는다', async () => {
    const { sync, reported } = setup();
    sync.update(2);
    await settle();
    sync.update(3);
    sync.update(2);
    await settle();
    expect(reported).toEqual([2]);
  });

  it('백그라운드로 가면 기다리지 않고 · 숫자가 같아도 다시 알린다', async () => {
    const { sync, reported } = setup();
    sync.update(4);
    await settle();
    sync.flush();
    await settle(0);
    expect(reported).toEqual([4, 4]);
  });

  it('알림 토큰이 아직 없으면(서버 updated=false) 다음 변화 때 다시 알린다', async () => {
    const { sync, reported } = setup(false);
    sync.update(1);
    await settle();
    sync.update(1);
    await settle();
    expect(reported).toEqual([1, 1]);
  });

  it('망 오류는 삼키고 다음 기회에 다시 보낸다', async () => {
    const { sync, reported } = setup(new Error('offline'));
    sync.update(1);
    await settle();
    sync.flush();
    await settle(0);
    expect(reported).toEqual([1, 1]);
  });

  it('로그아웃 — 아이콘을 0 으로 · 다시 로그인하면 같은 숫자도 처음부터 알린다', async () => {
    const { sync, shown, reported } = setup();
    sync.update(3);
    await settle();
    sync.reset();
    expect(shown).toEqual([3, 0]);
    sync.update(3);
    await settle();
    expect(shown).toEqual([3, 0, 3]);
    expect(reported).toEqual([3, 3]);
  });

  it('앱으로 돌아오면 숫자가 같아도 아이콘을 다시 그리고 서버 기준을 다시 잡는다(알림이 올려 둔 숫자를 지운다)', async () => {
    const { sync, shown, reported } = setup();
    sync.update(0);
    await settle();
    // 앱이 꺼진 동안 알림이 아이콘을 1 로 바꿨다 — 앱 안 숫자는 그대로 0
    sync.resume();
    await settle(0);
    expect(shown).toEqual([0, 0]);
    expect(reported).toEqual([0, 0]);
  });

  it('아이콘을 못 그렸으면(배지 권한 없음) 같은 숫자라도 다음에 다시 그린다', async () => {
    const painted: number[] = [];
    const sync = new AppIconBadgeSync({
      setIconBadge: async (n) => {
        painted.push(n);
        return false;
      },
      report: async () => true,
    });
    sync.update(2);
    await settle(0);
    sync.update(2);
    expect(painted).toEqual([2, 2]);
  });

  it('서버 알림은 한 번에 하나 — 늦게 끝난 옛 숫자(3)가 새 숫자(0)를 덮지 않는다', async () => {
    const sent: number[] = [];
    let release: () => void = () => undefined;
    const sync = new AppIconBadgeSync({
      setIconBadge: async () => undefined,
      report: (n) => {
        sent.push(n);
        return n === 3 ? new Promise((r) => (release = () => r(true))) : Promise.resolve(true);
      },
    });
    sync.update(3);
    await settle();
    sync.update(0);
    await settle();
    expect(sent).toEqual([3]); // 3 이 끝나기 전엔 0 을 보내지 않는다
    release();
    await settle(0);
    expect(sent).toEqual([3, 0]); // 마지막에 서버에 닿는 건 최신 0
  });

  it('로그아웃 전에 걸려 있던 알림은 보내지 않는다', async () => {
    const { sync, reported } = setup();
    sync.update(5);
    sync.reset();
    await settle();
    expect(reported).toEqual([]);
  });
});
