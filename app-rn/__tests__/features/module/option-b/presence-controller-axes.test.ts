/**
 * peer_left / module_off — **두 축을 모두 비운다.**
 *
 * 상대가 모듈을 끄거나 방을 떠났다는 사실은 축과 무관한 사건인데, 예전엔 1:1
 * 캐시만 비웠다. 그래서 비밀 1:1 은 잠기는데 비밀 그룹은 계속 읽혔다
 * (2026-08-07 · "1:1 은 되는데 그룹만 안 된다" 로 보고된 것과 같은 모양).
 */

import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { applySecretPresenceSignal } from '@/features/module/option-b/secret-presence-controller';

const AUTHOR = 'alice';
const GROUP = 'sg_abcdef12';
const ROOM = 'bobb';

function seedBothAxes(): void {
  useKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    outer.set(
      AUTHOR,
      new Map([
        ['bobb', { bytes: new Uint8Array(32).fill(1), authorId: AUTHOR, conversationId: 'bobb' }],
      ]),
    );
    return { cache: outer } as never;
  });
  useGroupKAuthorSessionStore.setState((state) => {
    const outer = new Map(state.cache);
    outer.set(
      GROUP,
      new Map([[AUTHOR, { bytes: new Uint8Array(32).fill(2), groupId: GROUP, authorId: AUTHOR }]]),
    );
    return { cache: outer } as never;
  });
}

function axesEmpty(): { oneToOne: boolean; group: boolean } {
  return {
    oneToOne: useKAuthorSessionStore.getState().cache.size === 0,
    group: useGroupKAuthorSessionStore.getState().cache.size === 0,
  };
}

beforeEach(() => {
  useKAuthorSessionStore.setState({ cache: new Map() } as never);
  useGroupKAuthorSessionStore.setState({ cache: new Map() } as never);
});

describe('비밀 presence 신호', () => {
  it('module_off 는 1:1 과 그룹 캐시를 모두 비운다', () => {
    seedBothAxes();

    expect(applySecretPresenceSignal({ kind: 'module_off', peerId: AUTHOR })).toBe(true);

    expect(axesEmpty()).toEqual({ oneToOne: true, group: true });
  });

  it('peer_left 도 두 축을 모두 비운다', () => {
    seedBothAxes();

    expect(applySecretPresenceSignal({ kind: 'peer_left', roomId: ROOM, peerId: AUTHOR })).toBe(
      true,
    );

    expect(axesEmpty()).toEqual({ oneToOne: true, group: true });
  });

  it('heartbeat 나 재입장은 아무것도 버리지 않는다 — 재획득은 lazy 로 돈다', () => {
    seedBothAxes();

    expect(applySecretPresenceSignal({ kind: 'module_heartbeat', peerId: AUTHOR })).toBe(false);
    expect(applySecretPresenceSignal({ kind: 'peer_entered', roomId: ROOM, peerId: AUTHOR })).toBe(
      false,
    );

    expect(axesEmpty()).toEqual({ oneToOne: false, group: false });
  });
});
