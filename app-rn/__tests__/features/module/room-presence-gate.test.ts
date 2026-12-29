/**
 * 방 재실 게이트 — **"내 메시지 잠금" 을 켠 방에서만** 방을 나갈 때 회수한다.
 *
 * 지켜야 할 계약 두 가지가 서로 반대 방향이라 둘 다 고정한다:
 *   - 잠그지 않은 방에서 신호를 쏘면 **기본 동작이 망가진다** (모듈 붙였는데 안 읽힘)
 *   - 잠근 방에서 안 쏘면 **잠금이 잠금이 아니다** (이미 준 키를 회수 못 함)
 *
 * 여기에 셋째 계약이 붙었다 (2026-08-08 머지 감사 회귀):
 *   - **앱 백그라운드→포그라운드 복귀는 리마운트가 아니다** — 그룹 마운트
 *     hydration 이 다시 돌지 않으므로, 복귀 경로(`restoreGroupWrap`)는 게이트가
 *     직접 wrap 을 재-relay 해야 한다. 안 그러면 leave 의 회수만 나가고 복구가
 *     없어, 방을 리마운트하기 전까지 멤버 화면에서 내 메시지가 잠긴 채 남는다.
 */

const sent: { kind: string; self: string; scope?: readonly string[] }[] = [];
const groupRevoked: { groupId: string; recipients: string[] }[] = [];
const groupRelayed: {
  groupId: string;
  wrapB64: string;
  sigB64: string;
  recipients: string[];
}[] = [];
const sealed: { groupId: string; self: string; members: string[]; identityProvider: unknown }[] =
  [];
const cryptoState: { identityProvider: unknown } = { identityProvider: null };
const relayState: { failure: Error | null } = { failure: null };

jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: {
    sendAuthorOffline: (self: string, scope?: readonly string[]) => {
      sent.push({ kind: 'offline', self, scope });
    },
    sendAuthorOnline: (self: string, scope?: readonly string[]) => {
      sent.push({ kind: 'online', self, scope });
    },
  },
}));

jest.mock('@/api/schemas/group-author-key', () => ({
  revokeGroupAuthorKey: (groupId: string, body: { recipient_ids: string[] }) => {
    groupRevoked.push({ groupId, recipients: body.recipient_ids });
    return Promise.resolve({});
  },
  relayGroupAuthorKey: (
    groupId: string,
    body: { wrap_base64: string; signature_base64: string; recipient_ids: string[] },
  ) => {
    if (relayState.failure !== null) return Promise.reject(relayState.failure);
    groupRelayed.push({
      groupId,
      wrapB64: body.wrap_base64,
      sigB64: body.signature_base64,
      recipients: body.recipient_ids,
    });
    return Promise.resolve({});
  },
}));

// 복귀 fallback (캐시 미스) 전용 — 실 구현은 모듈 BLE 왕복이라 기록만 한다.
// 첫 인자(모듈 client)는 기록하지 않는다: provider 의 미배선 스텁은 모든 property
// get 이 throw 하는 async fn 을 돌려주는 Proxy 라 matcher/pretty-format 을 못 탄다.
jest.mock('@/features/module/option-b/use-group-kauthor-hydration', () => ({
  sealAndRelayKAuthor: (
    _client: unknown,
    groupId: string,
    self: string,
    members: string[],
    identityProvider: unknown,
  ) => {
    sealed.push({ groupId, self, members, identityProvider });
    return Promise.resolve(true);
  },
}));

jest.mock('@/store/crypto-store', () => ({
  useCryptoStore: { getState: () => cryptoState },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
  deleteItemAsync: () => Promise.resolve(),
}));

import { toBase64 } from '@/crypto/encoding';
import { useCopresenceStore } from '@/features/chats/copresence-lock-store';
import { useGroupKAuthorWrapCacheStore } from '@/features/module/option-b/group-kauthor-wrap-cache';
import {
  currentPresenceRoom,
  enterRoomPresence,
  leaveRoomPresence,
  resetRoomPresence,
} from '@/features/module/option-b/room-presence-gate';

function lock(roomId: string): void {
  useCopresenceStore.getState().setMine(roomId, true);
}

beforeEach(() => {
  sent.length = 0;
  groupRevoked.length = 0;
  groupRelayed.length = 0;
  sealed.length = 0;
  cryptoState.identityProvider = null;
  relayState.failure = null;
  resetRoomPresence();
  useCopresenceStore.getState().resetMine();
  useGroupKAuthorWrapCacheStore.getState().flushAll();
});

describe('잠그지 않은 방 · 기본 동작', () => {
  it('들어가고 나가도 아무 신호도 안 나간다', async () => {
    await enterRoomPresence('bobb', 'alice', ['bobb']);
    await leaveRoomPresence('bobb', 'alice', ['bobb']);
    expect(sent).toEqual([]);
  });

  it('그룹도 마찬가지 — 회수 relay 가 안 나간다', async () => {
    await enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol']);
    await leaveRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol']);
    expect(groupRevoked).toEqual([]);
  });
});

describe('잠근 방 · 1:1', () => {
  it('나가면 그 상대에게만 회수 신호가 나간다', async () => {
    lock('bobb');
    await enterRoomPresence('bobb', 'alice', ['bobb']);
    await leaveRoomPresence('bobb', 'alice', ['bobb']);
    expect(sent).toEqual([
      { kind: 'online', self: 'alice', scope: ['bobb'] },
      { kind: 'offline', self: 'alice', scope: ['bobb'] },
    ]);
  });

  it('자기 자신은 수신자에서 빠진다', async () => {
    lock('bobb');
    await enterRoomPresence('bobb', 'alice', ['alice', 'bobb']);
    expect(sent[0]?.scope).toEqual(['bobb']);
  });

  it('상대가 아무도 없으면 신호를 안 쏜다 — 전체 회수로 오해될 수 있다', async () => {
    lock('bobb');
    await enterRoomPresence('bobb', 'alice', ['alice']);
    await leaveRoomPresence('bobb', 'alice', ['alice']);
    expect(sent).toEqual([]);
  });
});

describe('잠근 방 · 그룹', () => {
  it('나가면 남은 멤버에게 회수 relay 가 나간다', async () => {
    lock('sg_abcdef12');
    await enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol']);
    // 들어올 때는 relay 를 겹쳐 쏘지 않는다 — 마운트 hydration 이 이미 한다.
    expect(groupRevoked).toEqual([]);
    expect(groupRelayed).toEqual([]);
    expect(sealed).toEqual([]);
    expect(sent).toEqual([]);

    await leaveRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol']);
    expect(groupRevoked).toEqual([{ groupId: 'sg_abcdef12', recipients: ['bobb', 'carol'] }]);
  });
});

describe('잠근 방 · 그룹 · 포그라운드 복귀 (restoreGroupWrap)', () => {
  it('캐시된 wrap 이 있으면 BLE 없이 그대로 재-relay 한다 (self 제외 수신자)', async () => {
    lock('sg_abcdef12');
    const wrap = new Uint8Array([1, 2, 3, 4, 5]);
    const sig = new Uint8Array([9, 8, 7]);
    const wrapB64 = toBase64(new Uint8Array(wrap));
    const sigB64 = toBase64(new Uint8Array(sig));
    useGroupKAuthorWrapCacheStore.getState().setWrap('sg_abcdef12', wrap, sig);

    await enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol'], {
      restoreGroupWrap: true,
    });

    expect(groupRelayed).toEqual([
      { groupId: 'sg_abcdef12', wrapB64, sigB64, recipients: ['bobb', 'carol'] },
    ]);
    expect(sealed).toEqual([]);
  });

  it('캐시가 없으면 (BG 30s flush 후) 모듈 재봉인 fallback 을 태운다', async () => {
    lock('sg_abcdef12');
    cryptoState.identityProvider = { tag: 'idp' };

    await enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol'], {
      restoreGroupWrap: true,
    });

    expect(groupRelayed).toEqual([]);
    expect(sealed).toEqual([
      {
        groupId: 'sg_abcdef12',
        self: 'alice',
        members: ['bobb', 'carol', 'alice'],
        identityProvider: cryptoState.identityProvider,
      },
    ]);
  });

  it('캐시도 identityProvider 도 없으면 조용히 아무것도 안 한다', async () => {
    lock('sg_abcdef12');
    await expect(
      enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol'], {
        restoreGroupWrap: true,
      }),
    ).resolves.toBeUndefined();
    expect(groupRelayed).toEqual([]);
    expect(sealed).toEqual([]);
  });

  it('잠그지 않은 그룹은 복귀여도 아무 신호도 없다', async () => {
    useGroupKAuthorWrapCacheStore
      .getState()
      .setWrap('sg_abcdef12', new Uint8Array([1]), new Uint8Array([2]));
    await enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol'], {
      restoreGroupWrap: true,
    });
    expect(groupRelayed).toEqual([]);
    expect(sealed).toEqual([]);
  });

  it('재-relay 실패는 throw 하지 않는다 — 폴백은 방 재진입', async () => {
    lock('sg_abcdef12');
    useGroupKAuthorWrapCacheStore
      .getState()
      .setWrap('sg_abcdef12', new Uint8Array([1]), new Uint8Array([2]));
    relayState.failure = new Error('network down');
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(
        enterRoomPresence('sg_abcdef12', 'alice', ['alice', 'bobb', 'carol'], {
          restoreGroupWrap: true,
        }),
      ).resolves.toBeUndefined();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('1:1 은 복귀 플래그가 있어도 원래 경로(sendAuthorOnline) 그대로다', async () => {
    lock('bobb');
    await enterRoomPresence('bobb', 'alice', ['bobb'], { restoreGroupWrap: true });
    expect(sent).toEqual([{ kind: 'online', self: 'alice', scope: ['bobb'] }]);
    expect(groupRelayed).toEqual([]);
    expect(sealed).toEqual([]);
  });
});

describe('방 전환 순서', () => {
  it('B 에 들어가면 A 를 먼저 닫는다', async () => {
    lock('bobb');
    lock('carol');
    await enterRoomPresence('bobb', 'alice', ['bobb']);
    sent.length = 0;
    await enterRoomPresence('carol', 'alice', ['carol']);
    expect(sent).toEqual([
      { kind: 'offline', self: 'alice', scope: ['bobb'] },
      { kind: 'online', self: 'alice', scope: ['carol'] },
    ]);
    expect(currentPresenceRoom()).toBe('carol');
  });

  it('뒤늦게 도착한 옛 방 unmount 는 새 방을 끄지 않는다', async () => {
    lock('bobb');
    lock('carol');
    await enterRoomPresence('carol', 'alice', ['carol']);
    sent.length = 0;
    // RN 은 새 화면 mount 가 옛 화면 unmount 보다 먼저 도는 경우가 있다.
    await leaveRoomPresence('bobb', 'alice', ['bobb']);
    expect(sent).toEqual([]);
    expect(currentPresenceRoom()).toBe('carol');
  });
});
