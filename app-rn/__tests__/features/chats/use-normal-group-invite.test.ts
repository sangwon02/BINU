/**
 * 그룹 초대 · 회귀 고정 (2026-08-05).
 *
 * ## 이 스위트가 존재하는 이유
 *
 * 초대는 "완료" 라고 뜨는데 초대받은 사람이 메시지를 **하나도 못 받는** 버그가 있었다.
 * `inviteNormalGroupMember` 는 서버 멤버 목록과 sender key 배포만 하고 **로컬 group
 * meta 의 `memberIds` 를 안 채웠는데**, 전송 fan-out 대상은
 * `useNormalGroupWithDeps.sendViaPipeline` 이 로컬 store 에서만 읽는다. 그래서 초대
 * 이후 내가 보내는 모든 메시지가 그 사람 봉투를 아예 만들지 않았다. 서버 참여자
 * sync effect 는 `memberIds.length > 0` 이면 early-return 이라 한 번 채워진 방은 다시
 * 안 덮어써서 영구히 복구되지 않았고, WS `group_member_joined` 는 소비처가 0 건이다.
 *
 * ⚠️ **기존 초대 테스트가 이 버그를 못 잡은 이유**: 그쪽은 `useSecretGroup` 을 통째로
 * mock 해서 store 를 아예 보지 않는다(스레드가 훅을 부르는가만 본다). 그래서 여기서는
 * 진짜 store(in-memory DAO 바인딩) + 진짜 lifecycle client 를 쓰고, mock 은 REST 표면
 * (`normal-group-api` · `normal-message-api`)과 crypto codec 까지만 내린다.
 *
 * ⚠️ 대상 훅이 `useSecretGroup` 이 아니라 `useNormalGroupWithDeps` 인 것도 의도다.
 * 비밀 그룹 훅은 이 훅에 그대로 위임하므로(`option-b/use-secret-group.ts` 의
 * `useNormalGroupWithDeps(groupId, deps)`), 초대 경로는 일반 그룹과 **같은 코드**다.
 * 여기 고정하면 두 방이 같이 지켜지고, React Query(QueryClientProvider) 를 끌고 오지
 * 않아도 된다.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { SessionState } from '@/crypto/normal/session-store/session-store';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { NormalGroupInviteError } from '@/features/chats/normal-group-lifecycle-client';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { useNormalGroupWithDeps, type NormalGroupDeps } from '@/features/chats/use-normal-group';

const mockPostCreate = jest.fn();
const mockPostInvite = jest.fn();
const mockPostLeave = jest.fn();
const mockPostDist = jest.fn();
const mockFetchMembers = jest.fn();

jest.mock('@/features/chats/normal-group-api', () => ({
  postCreateGroup: (...args: unknown[]) => mockPostCreate(...args),
  postInviteMember: (...args: unknown[]) => mockPostInvite(...args),
  postLeaveGroup: (...args: unknown[]) => mockPostLeave(...args),
  postSenderKeyDist: (...args: unknown[]) => mockPostDist(...args),
  fetchGroupMembers: (...args: unknown[]) => mockFetchMembers(...args),
}));

/** fan-out 이 실제로 누구에게 봉투를 만들었는지 — 이 배열이 이 스위트의 핵심 증거다. */
const sentTo: string[] = [];

jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: async () => new Uint8Array(32).fill(0x11),
  fetchPrekeyBundle: async () => null,
  sendMessage: async (envelope: { recipientId: string }) => {
    sentTo.push(envelope.recipientId);
    return { messageId: '' };
  },
}));

// 실제 Sealed Sender / Ratchet / Sender Keys 연산은 통합 테스트 몫이다. 여기서 보고
// 싶은 것은 "누구를 대상으로 봉투가 만들어졌는가" 하나뿐이라 codec 만 갈아 끼운다.
jest.mock('@/crypto/normal/envelope', () => {
  const actual = jest.requireActual('@/crypto/normal/envelope');
  class MockSignalEnvelopeCodec {
    async encode(recipientId: string, _plaintext: Uint8Array, session: unknown) {
      return { wire: new Uint8Array([0xee, recipientId.length]), sessionNext: session };
    }
  }
  return {
    ...actual,
    SignalEnvelopeCodec: MockSignalEnvelopeCodec,
    GroupEnvelopeCodec: class {
      async encodeGroup(_groupId: string, _plaintext: Uint8Array, state: unknown) {
        return { wire: new Uint8Array([1, 2, 3]), stateNext: state };
      }
    },
    sealGroupEnvelopeForRecipient: () => new Uint8Array([9, 9, 9]),
    sealGroupEnvelopeForRecipientViaProvider: async () => new Uint8Array([9, 9, 9]),
  };
});

const GROUP = 'grp-invite';

async function bindFreshInMemoryDao(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  useNormalGroupStore.setState({ messagesByGroup: new Map(), groupSummaries: [] });
  return dao;
}

function fakeSession(): SessionState {
  return {
    rootKey: new Uint8Array(32),
    sendChain: {
      dhPriv: new Uint8Array(32),
      dhPub: new Uint8Array(32),
      chainKey: new Uint8Array(32),
      messageNumber: 0,
    },
    recvChain: null,
    skippedMessageKeys: new Map(),
    previousCounter: 0,
    associatedData: new Uint8Array(64),
  };
}

function makeDeps(): NormalGroupDeps {
  const sessionStore = new InMemorySessionStore();
  // 초대 봉인은 1:1 세션을 탄다 — 미리 심어 X3DH init 경로를 피한다.
  void sessionStore.saveSession('bob', fakeSession());
  void sessionStore.saveSession('carol', fakeSession());
  return {
    currentUserId: 'alice',

    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
    } as any,
    identityPub: new Uint8Array(32).fill(0x11),
    sessionStore,

    prekeyStore: {} as any,
    senderIdentityPrivProvider: async () => new Uint8Array(64).fill(0x22),
    identityLookup: async () => new Uint8Array(32).fill(0x33),
    now: () => 1_700_000_000_000,
  };
}

/** alice 가 만든 방: 로컬 memberIds=['alice','bob'] · 자기 own sender chain 존재. */
async function primeRoom(deps: NormalGroupDeps): Promise<void> {
  await useNormalGroupStore.getState().upsertGroupMeta({
    groupId: GROUP,
    groupName: '단톡',
    ownerId: 'alice',
    memberIds: ['alice', 'bob'],
  });
  await deps.sessionStore.saveSenderChain(GROUP, {
    ownChain: {
      chainKey: new Uint8Array(32).fill(0x33),
      signingPriv: new Uint8Array(64).fill(0x44),
      signingPub: new Uint8Array(32).fill(0x55),
      messageNumber: 0,
    },
    otherChains: new Map(),
  });
}

function localMemberIds(): string[] {
  const summary = useNormalGroupStore.getState().groupSummaries.find((s) => s.groupId === GROUP);
  return summary?.memberIds ?? [];
}

beforeEach(() => {
  mockPostCreate.mockReset();
  mockPostInvite.mockReset();
  mockPostLeave.mockReset();
  mockPostDist.mockReset();
  mockFetchMembers.mockReset();
  sentTo.length = 0;
});

describe('초대 성공 → 로컬 group meta 갱신 → fan-out 에 실제로 포함된다', () => {
  it('초대 뒤에 보낸 메시지가 초대받은 사람 봉투를 만든다 (원래 버그)', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockResolvedValue({ delivered: ['carol'] });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));

    // 초대 전: bob 만 대상이다.
    await act(async () => {
      await result.current.sendMessage('before invite');
    });
    expect(sentTo).toEqual(['bob']);

    sentTo.length = 0;
    await act(async () => {
      await result.current.inviteMember('carol');
    });

    // 로컬 meta 가 실제로 갱신됐는가 — 여기가 비어 있으면 아래 fan-out 이 무조건 실패한다.
    expect(localMemberIds()).toEqual(['alice', 'bob', 'carol']);

    await act(async () => {
      await result.current.sendMessage('after invite');
    });
    expect(sentTo.sort()).toEqual(['bob', 'carol']);
  });

  it('헤더 인원수 · expectedReaders 의 출처인 members 가 초대 후 늘어난다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockResolvedValue({ delivered: ['carol'] });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    expect(result.current.members).toEqual(['alice', 'bob']);

    await act(async () => {
      await result.current.inviteMember('carol');
    });

    // 스레드 헤더는 `members.length` 를, 안읽음 인원 수는 `members.length - 1` 을 쓴다.
    await waitFor(() => expect(result.current.members).toEqual(['alice', 'bob', 'carol']));
  });

  it('그룹 이름 · ownerId 를 덮어쓰지 않는다 (멤버만 합친다)', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockResolvedValue({ delivered: ['carol'] });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    await act(async () => {
      await result.current.inviteMember('carol');
    });

    const summary = useNormalGroupStore.getState().groupSummaries.find((s) => s.groupId === GROUP);
    expect(summary?.groupName).toBe('단톡');
    expect(summary?.ownerId).toBe('alice');
  });

  it('부분 성공(delivered 가 비어 있음)도 던지지 않고 그대로 돌려준다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    // 서버가 봉투를 큐에 못 넣었다 — 방엔 있는데 키는 없는 상태.
    mockPostDist.mockResolvedValue({ delivered: [] });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    let delivered: string[] | undefined;
    await act(async () => {
      delivered = (await result.current.inviteMember('carol')).delivered;
    });

    expect(delivered).toEqual([]);
    // 서버 멤버로는 들어갔으므로 로컬 목록에도 들어간다(인원수·재시도 판정의 근거).
    expect(localMemberIds()).toContain('carol');
  });
});

describe('2단계 연산 · 실패를 단계별로 구분한다', () => {
  it('내 sender chain 이 없으면 서버를 아예 부르지 않는다 (유령 멤버 방지)', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: GROUP,
      groupName: '단톡',
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    let caught: unknown;
    await act(async () => {
      caught = await result.current.inviteMember('carol').catch((e: unknown) => e);
    });

    expect(caught).toBeInstanceOf(NormalGroupInviteError);
    expect((caught as NormalGroupInviteError).stage).toBe('not-ready');
    // ⚠️ 순서가 뒤집히면(초대 먼저 · 체인 검사 나중) 서버엔 추가되고 키는 절대 못 가는
    // 되돌릴 수 없는 유령 멤버가 생긴다.
    expect(mockPostInvite).not.toHaveBeenCalled();
    expect(localMemberIds()).toEqual(['alice', 'bob']);
  });

  it('① POST /groups/invite 실패 = 초대 안 됨 · 로컬 멤버도 안 늘어난다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockRejectedValue(new Error('HTTP 503 upstream'));

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    let caught: unknown;
    await act(async () => {
      caught = await result.current.inviteMember('carol').catch((e: unknown) => e);
    });

    expect((caught as NormalGroupInviteError).stage).toBe('server-invite');
    expect(mockPostDist).not.toHaveBeenCalled();
    expect(localMemberIds()).toEqual(['alice', 'bob']);
  });

  it('②③ 실패 = 서버엔 추가됨 · 키만 없음 → 로컬 멤버에는 넣는다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockRejectedValue(new Error('HTTP 500 sender_key_dist'));

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    let caught: unknown;
    await act(async () => {
      caught = await result.current.inviteMember('carol').catch((e: unknown) => e);
    });

    expect((caught as NormalGroupInviteError).stage).toBe('key-distribution');
    // 서버 방 멤버라는 사실은 지워지지 않는다 — 인원수도 실제 방과 맞아야 한다.
    expect(localMemberIds()).toEqual(['alice', 'bob', 'carol']);
  });

  it('원문 에러는 개발자용으로만 남기고 stage 로 구분 가능하다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockRejectedValue(new Error('HTTP 500 sender_key_dist'));

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    let caught: unknown;
    await act(async () => {
      caught = await result.current.inviteMember('carol').catch((e: unknown) => e);
    });

    const err = caught as NormalGroupInviteError;
    expect(err.inviteeId).toBe('carol');
    expect(err.groupId).toBe(GROUP);
    // 원문은 보존한다(로그용). 화면 문구는 UI 가 stage 로 고른다.
    expect(err.message).toContain('sender_key_dist');
  });
});

describe('재초대는 언제나 전체 초대를 다시 태운다 (서버가 idempotent)', () => {
  // ⚠️ 예전엔 "로컬 멤버 목록에 있으면 ①을 건너뛰고 키만 다시" 였다. 그런데 이 로컬
  // 목록은 줄어드는 경로가 없어서(멤버가 나가도 그대로 남는다), 나갔던 사람을
  // 재초대하면 ①을 건너뛰어 **서버에 영영 다시 안 들어가는데 "초대 완료" 라고** 뜨는
  // 회귀가 났다. 서버 `POST /groups/invite` 는 idempotent(이미 멤버면 already_member)
  // 라 건너뛸 이유가 없다 — 언제나 ①을 부른다.
  it('키 배포 실패 후 다시 누르면 초대와 키 배포를 둘 다 다시 부른다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps);
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockRejectedValueOnce(new Error('HTTP 500 sender_key_dist'));

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    await act(async () => {
      await result.current.inviteMember('carol').catch(() => undefined);
    });
    expect(mockPostInvite).toHaveBeenCalledTimes(1);

    mockPostDist.mockResolvedValue({ delivered: ['carol'] });
    let delivered: string[] | undefined;
    await act(async () => {
      delivered = (await result.current.inviteMember('carol')).delivered;
    });

    // 둘 다 2회 — 서버 초대는 idempotent 라 재호출이 안전하고, 그래야 나갔던
    // 사람도 다시 들어온다.
    expect(mockPostInvite).toHaveBeenCalledTimes(2);
    expect(mockPostDist).toHaveBeenCalledTimes(2);
    expect(delivered).toEqual(['carol']);
  });

  it('나갔던 사람(로컬 목록엔 남아 있음)을 재초대하면 서버 초대가 다시 나간다', async () => {
    // 회귀의 핵심 재현: bob 이 나가도 로컬 memberIds 엔 그대로 남는다. 그 상태에서
    // 재초대하면 예전엔 ①을 건너뛰어 서버에 다시 안 들어갔다.
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await primeRoom(deps); // 로컬 memberIds = ['alice','bob']
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockResolvedValue({ delivered: ['bob'] });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    await act(async () => {
      await result.current.inviteMember('bob');
    });

    // 로컬에 이미 있어도 서버 초대를 건너뛰지 않는다.
    expect(mockPostInvite).toHaveBeenCalledTimes(1);
  });
});

describe('로컬 meta 가 비어 있을 때는 잘라 쓰지 않는다', () => {
  // 로컬 목록이 아직 안 채워진 상태에서 `[나, 초대한 사람]` 만 써 넣으면 길이가 0 이
  // 아니게 되고, 서버 참여자 sync effect 는 `memberIds.length > 0` 이면 early-return
  // 이라 **원래 방에 있던 사람들이 영구히 fan-out 에서 빠진다.** 초대 하나 고치려다
  // 방 전체를 깨는 쪽이 훨씬 나쁘므로, 이 경우엔 쓰지 않고 sync 에 맡긴다.
  it('meta 가 없으면 초대는 성공하되 잘린 멤버 목록을 만들지 않는다', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    await deps.sessionStore.saveSenderChain(GROUP, {
      ownChain: {
        chainKey: new Uint8Array(32).fill(0x33),
        signingPriv: new Uint8Array(64).fill(0x44),
        signingPub: new Uint8Array(32).fill(0x55),
        messageNumber: 0,
      },
      otherChains: new Map(),
    });
    mockPostInvite.mockResolvedValue(undefined);
    mockPostDist.mockResolvedValue({ delivered: ['carol'] });

    const { result } = await renderHook(() => useNormalGroupWithDeps(GROUP, deps));
    let delivered: string[] | undefined;
    await act(async () => {
      delivered = (await result.current.inviteMember('carol')).delivered;
    });

    expect(delivered).toEqual(['carol']);
    expect(localMemberIds()).toEqual([]);
  });
});
