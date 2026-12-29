/**
 * group-kauthor-ws-subscriber · 앱-레벨 · WSS · 인바운드 · 핸들러 · 유닛 · 테스트.
 *
 * ## 검증 · 스코프
 *
 * 1. GKEK · wrap · offered · 프레임 · 도착 · module · installGkek · 호출
 * 2. K_author · offered · 프레임 · 도착 · authorIkPub · 조회 · + · store · acquire
 *    · + · DAO · pending · flush · + · store · loadGroup · UI · 재렌더
 * 3. 자기 · frame · 은 · skip
 * 4. 개별 · 실패 · silent · skip · 다른 · 프레임 · 계속 · 처리
 * 5. unmount · 시 · 리스너 · 해제
 */

import { renderHook, waitFor } from '@testing-library/react-native';

// --------------------------------------------------------------------------
// Mocks
// --------------------------------------------------------------------------

jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: jest.fn(),
}));

jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  getGroupSecretModuleClient: jest.fn(),
}));

const mockGkekUnsubSpy = jest.fn();
const mockKauthorUnsubSpy = jest.fn();
let mockCapturedGkekListener: ((frame: unknown) => void) | null = null;
let mockCapturedKAuthorListener: ((frame: unknown) => void) | null = null;

jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: {
    onGroupGkekWrapOffered: jest.fn((listener: (frame: unknown) => void) => {
      mockCapturedGkekListener = listener;
      return mockGkekUnsubSpy;
    }),
    onGroupKAuthorOffered: jest.fn((listener: (frame: unknown) => void) => {
      mockCapturedKAuthorListener = listener;
      return mockKauthorUnsubSpy;
    }),
  },
}));

const mockDaoFlushSpy = jest.fn(async () => 2);
const mockStoreLoadGroupSpy = jest.fn(async () => []);

jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  useSecretGroupMessageStore: {
    getState: () => ({
      dao: {
        flushPendingForAuthor: mockDaoFlushSpy,
      },
      loadGroup: mockStoreLoadGroupSpy,
    }),
  },
}));

// --------------------------------------------------------------------------
// import · mock 이후
// --------------------------------------------------------------------------

import { fetchIdentityPub } from '@/features/chats/normal-message-api';
import {
  __resetGroupKAuthorSessionStore,
  useGroupKAuthorSessionStore,
} from '@/features/module/option-b/group-kauthor-session-store';
import { getGroupSecretModuleClient } from '@/features/module/option-b/group-secret-module-provider';
import { useGroupKAuthorWsSubscriber } from '@/features/module/option-b/group-kauthor-ws-subscriber';
import { SecretModuleRequestError } from '@/features/module/option-b/types';
import { useAuthStore } from '@/store/auth-store';

const fetchIdMock = fetchIdentityPub as jest.MockedFunction<typeof fetchIdentityPub>;
const getClientMock = getGroupSecretModuleClient as jest.MockedFunction<
  typeof getGroupSecretModuleClient
>;

// --------------------------------------------------------------------------
// setup
// --------------------------------------------------------------------------

let installGkekSpy: jest.Mock;
let unwrapSpy: jest.Mock;
let acquireRemoteSpy: jest.Mock;
let warnSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  __resetGroupKAuthorSessionStore();
  mockCapturedGkekListener = null;
  mockCapturedKAuthorListener = null;

  useAuthStore.setState({ username: 'alice' });

  installGkekSpy = jest.fn(async () => undefined);
  unwrapSpy = jest.fn(async () => ({
    groupId: 'sg_1',
    authorId: 'x',
    bytes: new Uint8Array(32).fill(0x11),
  }));

  getClientMock.mockReturnValue({
    mintGroupKAuthor: jest.fn(),
    getMyGroupKAuthor: jest.fn(),
    sealGroupKAuthorUnderGkek: jest.fn(),
    unwrapGroupKAuthorUnderGkek: unwrapSpy,
    destroyGroupKAuthor: jest.fn(),
    mintGkek: jest.fn(),
    wrapGkekForPeer: jest.fn(),
    installGkek: installGkekSpy,
    destroyGkek: jest.fn(),
  } as unknown as ReturnType<typeof getGroupSecretModuleClient>);

  acquireRemoteSpy = jest.fn(async () => ({
    groupId: 'sg_1',
    authorId: 'bob',
    bytes: new Uint8Array(32).fill(0x22),
  }));
  useGroupKAuthorSessionStore.setState((prev) => ({
    ...prev,
    acquireRemoteGroupKAuthor:
      acquireRemoteSpy as unknown as (typeof prev)['acquireRemoteGroupKAuthor'],
  }));

  fetchIdMock.mockResolvedValue(new Uint8Array(32).fill(0xaa));

  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  warnSpy.mockRestore();
});

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

// --------------------------------------------------------------------------
// tests
// --------------------------------------------------------------------------

describe('useGroupKAuthorWsSubscriber · GKEK wrap offered', () => {
  it('프레임 도착 · installGkek 호출', async () => {
    const rendered = await renderHook(() => useGroupKAuthorWsSubscriber());
    await waitFor(() => expect(mockCapturedGkekListener).not.toBeNull());

    const wrap = new Uint8Array(92).fill(0x77);
    mockCapturedGkekListener?.({
      kind: 'group_gkek_wrap_offered',
      group_id: 'sg_alpha',
      from_user_id: 'bob',
      wrapped_gkek_base64: toBase64(wrap),
    });

    await waitFor(() => expect(installGkekSpy).toHaveBeenCalledTimes(1));
    const [gid, receivedWrap] = installGkekSpy.mock.calls[0]!;
    expect(gid).toBe('sg_alpha');
    expect(receivedWrap).toBeInstanceOf(Uint8Array);
    expect((receivedWrap as Uint8Array).length).toBe(92);

    rendered.unmount();
  });

  it('installGkek · not_connected · silent · 다른 · 프레임 · 계속 · 처리', async () => {
    installGkekSpy.mockRejectedValueOnce(
      new SecretModuleRequestError('not_connected', 'module offline'),
    );

    const rendered = await renderHook(() => useGroupKAuthorWsSubscriber());
    await waitFor(() => expect(mockCapturedGkekListener).not.toBeNull());

    mockCapturedGkekListener?.({
      kind: 'group_gkek_wrap_offered',
      group_id: 'sg_first',
      from_user_id: 'bob',
      wrapped_gkek_base64: toBase64(new Uint8Array(92).fill(1)),
    });
    // 두 번째 · 프레임 · 성공.
    mockCapturedGkekListener?.({
      kind: 'group_gkek_wrap_offered',
      group_id: 'sg_second',
      from_user_id: 'bob',
      wrapped_gkek_base64: toBase64(new Uint8Array(92).fill(2)),
    });

    await waitFor(() => expect(installGkekSpy).toHaveBeenCalledTimes(2));

    rendered.unmount();
  });
});

describe('useGroupKAuthorWsSubscriber · K_author offered', () => {
  it('다른 · author · 프레임 · 도착 · acquireRemote + flush + loadGroup', async () => {
    const rendered = await renderHook(() => useGroupKAuthorWsSubscriber());
    await waitFor(() => expect(mockCapturedKAuthorListener).not.toBeNull());

    mockCapturedKAuthorListener?.({
      kind: 'group_kauthor_offered',
      group_id: 'sg_1',
      author_id: 'bob',
      wrap_base64: toBase64(new Uint8Array(60).fill(3)),
      signature_base64: toBase64(new Uint8Array(64).fill(4)),
    });

    await waitFor(() => expect(acquireRemoteSpy).toHaveBeenCalledTimes(1));
    const call = acquireRemoteSpy.mock.calls[0]?.[0] as {
      groupId: string;
      authorId: string;
    };
    expect(call.groupId).toBe('sg_1');
    expect(call.authorId).toBe('bob');

    // acquire · 성공 · DAO · flush · + · store · loadGroup · 자동.
    await waitFor(() => expect(mockDaoFlushSpy).toHaveBeenCalledWith('sg_1', 'bob'));
    await waitFor(() => expect(mockStoreLoadGroupSpy).toHaveBeenCalledWith('sg_1'));

    rendered.unmount();
  });

  it('자기 · author · 프레임 · skip', async () => {
    const rendered = await renderHook(() => useGroupKAuthorWsSubscriber());
    await waitFor(() => expect(mockCapturedKAuthorListener).not.toBeNull());

    mockCapturedKAuthorListener?.({
      kind: 'group_kauthor_offered',
      group_id: 'sg_1',
      author_id: 'alice', // = self
      wrap_base64: toBase64(new Uint8Array(60).fill(5)),
      signature_base64: toBase64(new Uint8Array(64).fill(6)),
    });

    await new Promise((r) => setTimeout(r, 0));
    expect(acquireRemoteSpy).not.toHaveBeenCalled();
    expect(mockDaoFlushSpy).not.toHaveBeenCalled();

    rendered.unmount();
  });

  it('author · identity · 미등록 · fetchIdentityPub · null · skip', async () => {
    fetchIdMock.mockResolvedValueOnce(null);

    const rendered = await renderHook(() => useGroupKAuthorWsSubscriber());
    await waitFor(() => expect(mockCapturedKAuthorListener).not.toBeNull());

    mockCapturedKAuthorListener?.({
      kind: 'group_kauthor_offered',
      group_id: 'sg_1',
      author_id: 'bob',
      wrap_base64: toBase64(new Uint8Array(60).fill(7)),
      signature_base64: toBase64(new Uint8Array(64).fill(8)),
    });

    await new Promise((r) => setTimeout(r, 0));
    expect(acquireRemoteSpy).not.toHaveBeenCalled();

    rendered.unmount();
  });
});

describe('useGroupKAuthorWsSubscriber · unmount', () => {
  it('unmount · 리스너 · 해제 · gkek + kauthor · 둘 다', async () => {
    const rendered = await renderHook(() => useGroupKAuthorWsSubscriber());
    await waitFor(() => {
      expect(mockCapturedGkekListener).not.toBeNull();
      expect(mockCapturedKAuthorListener).not.toBeNull();
    });

    rendered.unmount();

    await waitFor(() => {
      expect(mockGkekUnsubSpy).toHaveBeenCalledTimes(1);
      expect(mockKauthorUnsubSpy).toHaveBeenCalledTimes(1);
    });
  });
});
