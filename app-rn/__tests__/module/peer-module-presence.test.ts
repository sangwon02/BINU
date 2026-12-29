import {
  PEER_MODULE_SCOPE,
  PEER_MODULE_STATE,
  readPeerModuleState,
  reducePeerModulePresence,
  resolvePeerModuleDeviceState as resolve,
  usePeerModulePresenceStore as store,
  type PeerModulePresenceMap,
} from '@/features/module/option-b/peer-module-presence';

const EMPTY: PeerModulePresenceMap = {};

// P2-CD Step 6 · 원 · `roomIds` · → · `peerIds`. 값 · 은 · peer user id · 배열. scope 이름
// (`'room'`) 은 · 안정성 · 위해 · 유지 (peer-module-presence.ts 설명 참고).
const detachDevice = (authorId: string) =>
  ({ authorId, peerIds: [], attached: false, scope: PEER_MODULE_SCOPE.device }) as const;
const attachDevice = (authorId: string) =>
  ({ authorId, peerIds: [], attached: true, scope: PEER_MODULE_SCOPE.device }) as const;
const leavePeer = (authorId: string, peerIds: string[]) =>
  ({ authorId, peerIds, attached: false, scope: PEER_MODULE_SCOPE.room }) as const;
const enterPeer = (authorId: string, peerIds: string[]) =>
  ({ authorId, peerIds, attached: true, scope: PEER_MODULE_SCOPE.room }) as const;

describe('reducePeerModulePresence', () => {
  it('device scope marks the author attached/detached across every peer', () => {
    const off = reducePeerModulePresence(EMPTY, detachDevice('bob'));
    expect(readPeerModuleState(off, 'bob', 'p1')).toBe(PEER_MODULE_STATE.detached);
    expect(readPeerModuleState(off, 'bob', 'p2')).toBe(PEER_MODULE_STATE.detached);

    const on = reducePeerModulePresence(off, attachDevice('bob'));
    expect(readPeerModuleState(on, 'bob', 'p1')).toBe(PEER_MODULE_STATE.attached);
    expect(readPeerModuleState(on, 'bob', 'p2')).toBe(PEER_MODULE_STATE.attached);
  });

  it('peer scope (copresence) only touches the listed peers', () => {
    const state = reducePeerModulePresence(EMPTY, leavePeer('bob', ['p1']));
    expect(readPeerModuleState(state, 'bob', 'p1')).toBe(PEER_MODULE_STATE.detached);
    // 켜지도 않은 다른 관계까지 잠긴 것처럼 보이면 안 된다.
    expect(readPeerModuleState(state, 'bob', 'p2')).toBe(PEER_MODULE_STATE.unknown);
  });

  it('a device event clears stale peer verdicts (magnet re-attach must not stay locked)', () => {
    const left = reducePeerModulePresence(EMPTY, leavePeer('bob', ['p1']));
    const reattached = reducePeerModulePresence(left, attachDevice('bob'));
    expect(readPeerModuleState(reattached, 'bob', 'p1')).toBe(PEER_MODULE_STATE.attached);
  });

  it('device detach outranks a peer-level attach (fail-closed)', () => {
    const off = reducePeerModulePresence(EMPTY, detachDevice('bob'));
    const peerOn = reducePeerModulePresence(off, enterPeer('bob', ['p1']));
    expect(readPeerModuleState(peerOn, 'bob', 'p1')).toBe(PEER_MODULE_STATE.detached);
  });

  it('never touches other authors', () => {
    const state = reducePeerModulePresence(EMPTY, detachDevice('bob'));
    expect(readPeerModuleState(state, 'carol', 'p1')).toBe(PEER_MODULE_STATE.unknown);
  });

  it('returns the SAME reference when nothing changes (signal-storm guard)', () => {
    const once = reducePeerModulePresence(EMPTY, attachDevice('bob'));
    expect(reducePeerModulePresence(once, attachDevice('bob'))).toBe(once);

    const peer = reducePeerModulePresence(EMPTY, leavePeer('bob', ['p1']));
    expect(reducePeerModulePresence(peer, leavePeer('bob', ['p1']))).toBe(peer);
  });

  it('ignores blank author ids and non-string / empty peer ids', () => {
    expect(reducePeerModulePresence(EMPTY, detachDevice('   '))).toBe(EMPTY);
    expect(
      reducePeerModulePresence(EMPTY, {
        authorId: 'bob',
        peerIds: ['', 42, null],
        attached: false,
        scope: PEER_MODULE_SCOPE.room,
      }),
    ).toBe(EMPTY);
  });
});

describe('readPeerModuleState', () => {
  it('is unknown for an author we have heard nothing about', () => {
    expect(readPeerModuleState(EMPTY, 'bob', 'p1')).toBe(PEER_MODULE_STATE.unknown);
  });

  it('is unknown for blank ids', () => {
    const state = reducePeerModulePresence(EMPTY, attachDevice('bob'));
    expect(readPeerModuleState(state, '', 'p1')).toBe(PEER_MODULE_STATE.unknown);
    expect(readPeerModuleState(state, 'bob', '')).toBe(PEER_MODULE_STATE.unknown);
  });

  it('falls back to the peer verdict when the device verdict is unknown', () => {
    const state = reducePeerModulePresence(EMPTY, enterPeer('bob', ['p1']));
    expect(readPeerModuleState(state, 'bob', 'p1')).toBe(PEER_MODULE_STATE.attached);
    expect(readPeerModuleState(state, 'bob', 'p9')).toBe(PEER_MODULE_STATE.unknown);
  });
});

/**
 * 프로필 배지 = 실시간 신호 ⊕ 서버 기억 (2026-10-21). 비밀 대화를 한 번도 안 연 친구는
 * 실시간 신호를 못 받아 늘 "알 수 없음" 이었다 — 서버가 기억해 두고 프로필에 실어 준다.
 */
describe('resolvePeerModuleDeviceState', () => {
  it('신호를 못 받은 친구도 서버가 붙어 있다고 하면 붙음', () => {
    expect(
      resolve({ local: 'unknown', localAt: undefined, server: 'attached', serverAt: 100 }),
    ).toBe('attached');
  });

  it('서버 응답보다 뒤에 온 실시간 신호가 이긴다 — 방금 뗐으면 바로 해제', () => {
    expect(resolve({ local: 'detached', localAt: 200, server: 'attached', serverAt: 100 })).toBe(
      'detached',
    );
  });

  it('서버 응답이 더 나중이면 서버 — 놓친 신호를 바로잡는다', () => {
    expect(resolve({ local: 'attached', localAt: 50, server: 'detached', serverAt: 100 })).toBe(
      'detached',
    );
  });

  it('서버도 모른다고 하면 그보다 오래된 붙음은 버린다 — 뗌과 더 나중의 신호는 그대로 (2026-12-11)', () => {
    expect(resolve({ local: 'attached', localAt: 50, server: null, serverAt: 100 })).toBe(
      'unknown',
    );
    expect(resolve({ local: 'detached', localAt: 50, server: null, serverAt: 100 })).toBe(
      'detached',
    );
    expect(resolve({ local: 'attached', localAt: 150, server: null, serverAt: 100 })).toBe(
      'attached',
    );
  });

  it('validSince 보다 먼저 확인한 붙음은 믿지 않는다 (2026-12-11)', () => {
    const old = { localAt: 50, serverAt: 100, validSince: 200 } as const;
    expect(resolve({ ...old, local: 'attached', server: undefined })).toBe('unknown');
    expect(resolve({ ...old, local: 'unknown', server: 'attached' })).toBe('unknown');
    expect(resolve({ ...old, local: 'detached', server: undefined })).toBe('detached');
    expect(resolve({ ...old, local: 'attached', localAt: 200, server: undefined })).toBe(
      'attached',
    );
  });

  it('응답을 못 받았으면 실시간 신호만 본다', () => {
    expect(resolve({ local: 'attached', localAt: 50, server: undefined, serverAt: 0 })).toBe(
      'attached',
    );
    expect(resolve({ local: 'unknown', localAt: undefined, server: undefined, serverAt: 0 })).toBe(
      'unknown',
    );
  });
});

describe('usePeerModulePresenceStore · deviceAt', () => {
  beforeEach(() => store.getState().reset());

  it('기기 단위 신호는 판정이 그대로여도 받은 시각을 갱신한다', () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1000);
    store.getState().apply({ authorId: 'alice', peerIds: [], attached: true, scope: 'device' });
    const presence = store.getState().presence;
    now.mockReturnValue(2000);
    store.getState().apply({ authorId: 'alice', peerIds: [], attached: true, scope: 'device' });
    expect(store.getState().deviceAt.alice).toBe(2000);
    // 판정은 그대로라 참조도 그대로 — 헤더 점 같은 구독자는 다시 그리지 않는다.
    expect(store.getState().presence).toBe(presence);
    now.mockRestore();
  });

  it('방 단위(copresence) 신호는 시각을 남기지 않는다', () => {
    store.getState().apply({ authorId: 'bob', peerIds: ['me'], attached: false, scope: 'room' });
    expect(store.getState().deviceAt.bob).toBeUndefined();
  });
});
