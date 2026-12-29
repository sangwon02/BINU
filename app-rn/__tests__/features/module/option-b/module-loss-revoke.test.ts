/**
 * 모듈을 잃으면 **1:1 과 그룹 둘 다** 회수한다.
 *
 * ## 왜 그룹만 안 됐나 (2026-08-07 실기기)
 *
 * 자석을 떼면 두 사건 중 하나가 온다 — Hall notify(`detach_imminent`) 가 링크보다
 * 먼저 도착하거나, notify 없이 BLE 부터 끊기거나(`disconnected`). 실기기 로그를
 * 보니 자석을 뗀 폰에 `DETACH_IMMINENT` 은 아예 없고 `ble_disconnected` 만 찍혔다.
 *
 * 1:1 회수(`sendAuthorOffline`)는 두 경로 모두에 있었는데 **그룹 fan-out 은 앞쪽
 * 경로에만** 있었다. 그래서 비밀 1:1 은 잠기는데 비밀 그룹만 안 잠겼다.
 *
 * 같은 일을 하는 경로가 둘이면 한쪽에서 조용히 빠진다. 이제 한 함수로 모았고,
 * 이 테스트가 그 함수가 두 축을 모두 친다는 것을 고정한다.
 */

const mockOffline: string[] = [];
const mockGroupRevokes: { groupId: string; self: string }[] = [];
const mockFlushedAuthors: string[] = [];
const mockGroupsToRevoke: string[] = [];

jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: {
    sendAuthorOffline: (self: string) => {
      mockOffline.push(self);
    },
    sendAuthorOnline: () => {},
    sendAuthorAlive: () => {},
  },
}));

jest.mock('@/features/module/option-b/group-kauthor-revoke', () => ({
  listMySecretGroups: () => mockGroupsToRevoke,
  resolveGroupRecipients: (groupId: string) => mockRecipientsByGroup[groupId] ?? [],
  revokeMyGroupKAuthor: (groupId: string, self: string) => {
    mockGroupRevokes.push({ groupId, self });
    return Promise.resolve();
  },
}));

const mockRecipientsByGroup: Record<string, string[]> = {};
const mockRelays: { groupId: string; members: string[] }[] = [];

jest.mock('@/features/module/option-b/use-group-kauthor-hydration', () => ({
  sealAndRelayKAuthor: (_client: unknown, groupId: string, _self: string, members: string[]) => {
    mockRelays.push({ groupId, members });
    return Promise.resolve(true);
  },
}));

jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  bindGroupSecretModuleClient: jest.fn(),
  getGroupSecretModuleClient: () => ({}),
}));

jest.mock('@/store/crypto-store', () => ({
  useCryptoStore: { getState: () => ({ identityProvider: { sign: jest.fn() } }) },
}));

jest.mock('@/features/module/option-b/group-kauthor-session-store', () => ({
  useGroupKAuthorSessionStore: {
    getState: () => ({
      flushAuthor: (author: string) => {
        mockFlushedAuthors.push(author);
      },
    }),
  },
}));

import {
  restoreGroupKAuthorsOnModuleReady,
  revokeEverywhereOnModuleLoss,
} from '@/features/module/option-b/use-secret-module-bootstrap';

beforeEach(() => {
  mockOffline.length = 0;
  mockGroupRevokes.length = 0;
  mockFlushedAuthors.length = 0;
  mockGroupsToRevoke.length = 0;
  mockRelays.length = 0;
  for (const k of Object.keys(mockRecipientsByGroup)) delete mockRecipientsByGroup[k];
});

describe('모듈 상실 시 회수', () => {
  it('1:1 축과 그룹 축을 모두 친다', () => {
    mockGroupsToRevoke.push('sg_one', 'sg_two');

    revokeEverywhereOnModuleLoss('alice');

    expect(mockOffline).toEqual(['alice']);
    expect(mockGroupRevokes).toEqual([
      { groupId: 'sg_one', self: 'alice' },
      { groupId: 'sg_two', self: 'alice' },
    ]);
  });

  it('참여 그룹이 없어도 1:1 회수는 나간다', () => {
    revokeEverywhereOnModuleLoss('alice');

    expect(mockOffline).toEqual(['alice']);
    expect(mockGroupRevokes).toEqual([]);
  });

  it('내 로컬 그룹 캐시도 비운다 — 모듈이 없으면 내 화면도 잠겨야 한다', () => {
    revokeEverywhereOnModuleLoss('alice');

    expect(mockFlushedAuthors).toEqual(['alice']);
  });

  it('로그인 전(빈 사용자)에는 아무것도 보내지 않는다', () => {
    mockGroupsToRevoke.push('sg_one');

    revokeEverywhereOnModuleLoss('');

    expect(mockOffline).toEqual([]);
    expect(mockGroupRevokes).toEqual([]);
  });
});

describe('모듈 재부착 시 그룹 복구', () => {
  it('참여 중인 비밀 그룹 전부에 wrap 을 다시 뿌린다', async () => {
    // 1:1 은 서버가 restore_kauthor 를 밀어 주지만 그룹 축에는 그 대칭이 없다.
    // 예전엔 그 방 화면을 열어야만 wrap 이 나가서, 자석을 다시 붙여도 상대
    // 화면이 잠긴 채 남았다 (2026-08-07 · "1:1 은 바로 되는데 그룹만 안 된다").
    mockGroupsToRevoke.push('sg_one', 'sg_two');
    mockRecipientsByGroup['sg_one'] = ['bobb'];
    mockRecipientsByGroup['sg_two'] = ['carol', 'dave'];

    await restoreGroupKAuthorsOnModuleReady('alice');

    expect(mockRelays.map((r) => r.groupId)).toEqual(['sg_one', 'sg_two']);
  });

  it('수신자가 없는 그룹은 건너뛴다 — 0명 relay 는 조용한 실패다', async () => {
    mockGroupsToRevoke.push('sg_empty');

    await restoreGroupKAuthorsOnModuleReady('alice');

    expect(mockRelays).toEqual([]);
  });

  it('로그인 전에는 아무것도 하지 않는다', async () => {
    mockGroupsToRevoke.push('sg_one');
    mockRecipientsByGroup['sg_one'] = ['bobb'];

    await restoreGroupKAuthorsOnModuleReady('');

    expect(mockRelays).toEqual([]);
  });
});
