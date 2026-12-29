/**
 * useSecretGroupKAuthorHydration · React hook · unit tests.
 *
 * ## 검증 · 스코프
 *
 * hydration · 훅은 · mount-시 · 능동 · 액션만 · 담당:
 *   1. self-secret-groups · store · 등록 · unmount · 제거 (Hall · fan-out · 소스)
 *   2. 방장 · 판정 · + · GKEK · mint · + · 매 · mount · 멤버 · fanout
 *   3. K_author · mint · + · seal · + · relay · + · self · acquire · + · pending · flush
 *
 * WSS · 인바운드 · (`group_gkek_wrap_offered` · `group_kauthor_offered`) · 처리는
 * · 앱-레벨 · `group-kauthor-ws-subscriber` · 테스트 · 파일에서 · 별도 · 검증.
 *
 * ## Mock 정책
 *
 * module · client · not_connected · stub · 반환. relay REST · postGkekWrap · 등은
 * · 각 · 테스트가 · 필요 시 · 재정의. DAO · flush · 는 · zustand · dao · null · silent skip.
 */

import { renderHook, waitFor } from '@testing-library/react-native';

import type { IdentityKeyProvider } from '@/crypto/normal/identity/identity-key-provider';

// --------------------------------------------------------------------------
// Mocks · 반드시 · import · 전에 · 선언.
// --------------------------------------------------------------------------

jest.mock('@/api/schemas/group-author-key', () => ({
  relayGroupAuthorKey: jest.fn(),
  postGkekWrap: jest.fn(),
}));

jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  getGroupSecretModuleClient: jest.fn(),
}));

jest.mock('@/features/module/option-b/module-identity-api', () => ({
  fetchModuleIdentityPub: jest.fn(async () => null),
}));

// DAO · flush · zustand · dao · null · silent · skip. 실 · flush · 검증은 · subscriber · 테스트.
jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  useSecretGroupMessageStore: {
    getState: () => ({ dao: null, loadGroup: async () => [] }),
  },
}));

// 기본 · 참여자 · 시나리오 · owner priv · null. 방장 · 케이스는 · 개별 · 테스트 · override.
jest.mock('@/features/chats/group-master-key-store', () => ({
  getGroupOwnerPriv: jest.fn(async () => null),
}));

// --------------------------------------------------------------------------
// import · mock 이후.
// --------------------------------------------------------------------------

import { relayGroupAuthorKey } from '@/api/schemas/group-author-key';
import {
  __resetGroupKAuthorSessionStore,
  useGroupKAuthorSessionStore,
} from '@/features/module/option-b/group-kauthor-session-store';
import { useGroupKAuthorWrapCacheStore } from '@/features/module/option-b/group-kauthor-wrap-cache';
import { getGroupSecretModuleClient } from '@/features/module/option-b/group-secret-module-provider';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';
import { SecretModuleRequestError } from '@/features/module/option-b/types';
import { useSecretGroupKAuthorHydration } from '@/features/module/option-b/use-group-kauthor-hydration';
import { __resetGroupKAuthorRequestDedup } from '@/features/module/option-b/group-kauthor-request-signal';

// --------------------------------------------------------------------------
// helper
// --------------------------------------------------------------------------

const relayMock = relayGroupAuthorKey as jest.MockedFunction<typeof relayGroupAuthorKey>;
const getClientMock = getGroupSecretModuleClient as jest.MockedFunction<
  typeof getGroupSecretModuleClient
>;

function makeIdentityProvider(): IdentityKeyProvider {
  return {
    identityPub: jest.fn(async () => new Uint8Array(32).fill(0xaa)),
    sign: jest.fn(async () => new Uint8Array(64).fill(0xbb)),
    dh: jest.fn(async () => new Uint8Array(32)),
    clear: jest.fn(async () => undefined),
  };
}

function makeNotConnectedClient(): ReturnType<typeof getGroupSecretModuleClient> {
  const throwNotConnected = async (): Promise<never> => {
    throw new SecretModuleRequestError('not_connected', 'test stub');
  };
  return {
    mintGroupKAuthor: jest.fn(throwNotConnected),
    getMyGroupKAuthor: jest.fn(throwNotConnected),
    sealGroupKAuthorUnderGkek: jest.fn(throwNotConnected),
    unwrapGroupKAuthorUnderGkek: jest.fn(throwNotConnected),
    destroyGroupKAuthor: jest.fn(throwNotConnected),
    mintGkek: jest.fn(throwNotConnected),
    wrapGkekForPeer: jest.fn(throwNotConnected),
    installGkek: jest.fn(throwNotConnected),
    destroyGkek: jest.fn(throwNotConnected),
  };
}

// --------------------------------------------------------------------------
// setup
// --------------------------------------------------------------------------

let warnSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  useSelfSecretGroupsStore.getState().clear();
  useGroupKAuthorWrapCacheStore.getState().flushAll();
  __resetGroupKAuthorSessionStore();

  getClientMock.mockReturnValue(makeNotConnectedClient());

  // acquireRemoteGroupKAuthor · WS · subscriber · 담당 · 이 · 테스트에서는 · unused.
  useGroupKAuthorSessionStore.setState((prev) => ({
    ...prev,
    acquireRemoteGroupKAuthor: jest.fn(async () => ({
      groupId: 'g_test',
      authorId: 'x',
      bytes: new Uint8Array(32),
    })) as unknown as (typeof prev)['acquireRemoteGroupKAuthor'],
  }));

  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  warnSpy.mockRestore();
  // 키 다시 요청 타이머(6 · 20 · 60초)를 남기면 CI(`--runInBand`)에서 Jest 가 끝나지 않는다.
  __resetGroupKAuthorRequestDedup();
});

// --------------------------------------------------------------------------
// tests
// --------------------------------------------------------------------------

describe('useSecretGroupKAuthorHydration · not ready', () => {
  it('ready=false · 아무 · 부수효과 · 발생 없음', async () => {
    const rendered = await renderHook(() =>
      useSecretGroupKAuthorHydration({
        groupId: 'sg_1',
        currentUserId: 'alice',
        members: ['alice', 'bob'],
        identityProvider: makeIdentityProvider(),
        ready: false,
        modulePhase: 'ready',
      }),
    );

    await new Promise((r) => setTimeout(r, 0));

    expect(useSelfSecretGroupsStore.getState().groups.size).toBe(0);
    expect(relayMock).not.toHaveBeenCalled();

    rendered.unmount();
  });
});

describe('useSecretGroupKAuthorHydration · modulePhase ≠ ready', () => {
  it('self-secret-groups · 등록만 · 실행 · API 호출 없음', async () => {
    const rendered = await renderHook(() =>
      useSecretGroupKAuthorHydration({
        groupId: 'sg_1',
        currentUserId: 'alice',
        members: ['alice', 'bob'],
        identityProvider: makeIdentityProvider(),
        ready: true,
        modulePhase: 'connecting',
      }),
    );

    await new Promise((r) => setTimeout(r, 0));

    const groups = useSelfSecretGroupsStore.getState().groups;
    expect(groups.has('sg_1')).toBe(true);
    expect(groups.get('sg_1')).toEqual(['alice', 'bob']);

    expect(relayMock).not.toHaveBeenCalled();

    rendered.unmount();
  });
});

describe('useSecretGroupKAuthorHydration · module not wired', () => {
  it('not_connected · 조용히 · skip · self-secret-groups · 등록 · relay · skip', async () => {
    const rendered = await renderHook(() =>
      useSecretGroupKAuthorHydration({
        groupId: 'sg_happy',
        currentUserId: 'alice',
        members: ['alice', 'bob', 'carol'],
        identityProvider: makeIdentityProvider(),
        ready: true,
        modulePhase: 'ready',
      }),
    );

    await waitFor(() => {
      const groups = useSelfSecretGroupsStore.getState().groups;
      expect(groups.has('sg_happy')).toBe(true);
    });

    // module · not_connected · seal · 실패 · relay · 호출 안 됨.
    expect(relayMock).not.toHaveBeenCalled();

    // wrap · 캐시 · 저장 · 안 됨.
    expect(useGroupKAuthorWrapCacheStore.getState().getWrap('sg_happy')).toBeNull();

    rendered.unmount();
  });
});

describe('useSecretGroupKAuthorHydration · unmount', () => {
  it('unmount 해도 self-secret-groups 에 남는다 (2026-08-06 · 계약 변경)', async () => {
    // 이 목록의 의미는 "내가 참여 중인 비밀 그룹" 이지 "지금 화면에 띄운 방" 이
    // 아니다. 예전에는 unmount cleanup 이 제거했는데 그 때문에:
    //   • 방을 잠깐 벗어난 사이 자석을 떼면 Hall detach revoke fan-out
    //     (use-secret-module-bootstrap 이 이 store 를 순회) 대상에서 빠져
    //     상대 화면에서 내 메시지가 안 가려졌다
    //   • 저장 라우팅이 이 목록을 보고 있어 비밀 그룹 평문이 정상 DB 로 샜다
    // 실제 제거는 방 나가기·폭파(purgeSecretRoomLocal) 와 로그아웃이 한다.
    const rendered = await renderHook(() =>
      useSecretGroupKAuthorHydration({
        groupId: 'sg_unmount',
        currentUserId: 'alice',
        members: ['alice', 'bob'],
        identityProvider: makeIdentityProvider(),
        ready: true,
        modulePhase: 'ready',
      }),
    );

    await waitFor(() => {
      expect(useSelfSecretGroupsStore.getState().groups.has('sg_unmount')).toBe(true);
    });

    rendered.unmount();
    await new Promise((r) => setTimeout(r, 0));

    expect(useSelfSecretGroupsStore.getState().groups.has('sg_unmount')).toBe(true);
  });
});

describe('useSecretGroupKAuthorHydration · GKEK 없이도 자기 키는 올린다', () => {
  /**
   * 2026-09-27 · emulator-5554 실측 회귀.
   *
   * GKEK 가 아직 안 온 멤버는 `sealGroupKAuthorUnderGkek` 이 실패한다. 예전에는 그
   * 실패로 effect 가 통째로 return 해서 `acquireSelfKAuthorAndFlush` 까지 건너뛰었고,
   * 키는 모듈에 있는데 **앱 RAM 캐시가 빈 채로 남아** 발신이
   * `kauthor_missing_self` 로 죽었다.
   *
   * seal+relay 실패는 "남이 내 글을 못 읽는다" 이지 "내가 못 보낸다" 가 아니다.
   * self 획득(0x58)은 GKEK 를 보지 않는다.
   */
  function makeNoGkekClient(): ReturnType<typeof getGroupSecretModuleClient> {
    const throwUnknownRoom = async (): Promise<never> => {
      throw new SecretModuleRequestError('unknown_room', 'GKEK 없음');
    };
    return {
      mintGroupKAuthor: jest.fn(async () => undefined),
      // ⚠️ 반환 타입은 raw 32B 가 아니라 `GroupKAuthor` 객체다. 여기를 틀리면
      // `bytes: undefined` 가 캐시에 들어가 flushAll 의 zeroize 가 터진다.
      getMyGroupKAuthor: jest.fn(async (groupId: string) => ({
        groupId,
        authorId: 'alice',
        bytes: new Uint8Array(32).fill(0x77),
      })),
      // GKEK 가 필요한 것들만 실패한다.
      sealGroupKAuthorUnderGkek: jest.fn(throwUnknownRoom),
      unwrapGroupKAuthorUnderGkek: jest.fn(throwUnknownRoom),
      wrapGkekForPeer: jest.fn(throwUnknownRoom),
      destroyGroupKAuthor: jest.fn(async () => undefined),
      mintGkek: jest.fn(throwUnknownRoom),
      installGkek: jest.fn(async () => undefined),
      destroyGkek: jest.fn(async () => undefined),
    } as unknown as ReturnType<typeof getGroupSecretModuleClient>;
  }

  it('seal 이 실패해도 self K_author 가 캐시에 올라온다', async () => {
    getClientMock.mockReturnValue(makeNoGkekClient());

    const rendered = await renderHook(() =>
      useSecretGroupKAuthorHydration({
        groupId: 'sg_nogkek',
        currentUserId: 'alice',
        members: ['alice', 'bob'],
        identityProvider: makeIdentityProvider(),
        ready: true,
        modulePhase: 'ready',
      }),
    );

    // 수정 전에는 여기가 영영 null 이었다.
    await waitFor(() => {
      expect(useGroupKAuthorSessionStore.getState().peek('sg_nogkek', 'alice')).not.toBeNull();
    });

    // 남에게 나눠주는 것은 여전히 못 한다 — 그건 GKEK 가 와야 풀린다.
    expect(relayMock).not.toHaveBeenCalled();

    rendered.unmount();
  });

  it('모듈이 아예 없으면 캐시는 빈 채로 남는다 — fail-closed 유지', async () => {
    getClientMock.mockReturnValue(makeNotConnectedClient());

    const rendered = await renderHook(() =>
      useSecretGroupKAuthorHydration({
        groupId: 'sg_nomodule',
        currentUserId: 'alice',
        members: ['alice', 'bob'],
        identityProvider: makeIdentityProvider(),
        ready: true,
        modulePhase: 'ready',
      }),
    );

    await waitFor(() => {
      expect(useSelfSecretGroupsStore.getState().groups.has('sg_nomodule')).toBe(true);
    });

    // 모듈이 없으면 키가 없다 — 발신은 그대로 막혀야 한다.
    expect(useGroupKAuthorSessionStore.getState().peek('sg_nomodule', 'alice')).toBeNull();
    expect(relayMock).not.toHaveBeenCalled();

    rendered.unmount();
  });
});
