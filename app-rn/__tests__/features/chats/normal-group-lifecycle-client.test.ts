/**
 * normal-group-lifecycle-client · P2-B Step 2 (2026-08-03) 재배선 후 테스트.
 *
 * 이 파일은 · createNormalGroup · inviteNormalGroupMember · leaveNormalGroup
 * · joinNormalGroup · rekeyOnPeerLeft 를 · 검증한다. lifecycle 은 · 이제 다음을 · 조합:
 *
 *   1. 봉인 GroupState API (`group-api.ts`) — create/PUT/GET.
 *   2. 그룹 마스터 키 SecureStore (`group-master-key-store.ts`).
 *   3. Master key X3DH 1:1 fanout (`group-master-key-dist.ts` · postMasterKeyDist).
 *   4. SKDM (Sender Chain seed) fanout — `postSenderKeyDist` · 서버 · 유지.
 *
 * crypto/normal (FROZEN) 은 · mock 하지 않고 · 실제 호출. REST · SecureStore ·
 * SignalEnvelopeCodec 만 · mock 한다.
 */

const mockPostDist = jest.fn();
const mockPostMasterKeyDist = jest.fn();
const mockCreateGroupState = jest.fn();
const mockUpdateGroupState = jest.fn();
const mockGetGroupState = jest.fn();
const mockFetchMembers = jest.fn();
const mockPostInvite = jest.fn(async (..._args: unknown[]) => undefined);

const mockSecureStoreMap = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  getItemAsync: (key: string) => Promise.resolve(mockSecureStoreMap.get(key) ?? null),
  setItemAsync: (key: string, value: string) => {
    mockSecureStoreMap.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    mockSecureStoreMap.delete(key);
    return Promise.resolve();
  },
}));

jest.mock('@/features/chats/normal-group-api', () => ({
  postCreateGroup: async (i: { groupId: string }) => ({ groupId: i.groupId }),
  postInviteMember: (...args: unknown[]) => mockPostInvite(...args),
  postLeaveGroup: async () => undefined,
  postSenderKeyDist: (...args: unknown[]) => mockPostDist(...args),
  fetchGroupMembers: (...args: unknown[]) => mockFetchMembers(...args),
}));

jest.mock('@/features/chats/group-api', () => ({
  createGroupState: (...args: unknown[]) => mockCreateGroupState(...args),
  updateGroupState: (...args: unknown[]) => mockUpdateGroupState(...args),
  getGroupState: (...args: unknown[]) => mockGetGroupState(...args),
}));

jest.mock('@/features/chats/group-master-key-dist', () => {
  const actual = jest.requireActual('@/features/chats/group-master-key-dist');
  return {
    ...actual,
    postMasterKeyDist: (...args: unknown[]) => mockPostMasterKeyDist(...args),
  };
});

jest.mock('@/features/chats/normal-message-api', () => ({
  fetchIdentityPub: async () => new Uint8Array(32).fill(0x11),
  fetchPrekeyBundle: async () => null,
  sendMessage: async () => ({ deliveryReceiptId: 'x' }),
}));

// P2-E Path 2a (2026-08-05) · sg_ 초대 시 · GKEK · wrap + relay push · 새 · 종속성.
const mockPostGkekWrap = jest.fn();
const mockFetchModuleIdentityPub = jest.fn();
const mockGetGroupSecretModuleClient = jest.fn();

jest.mock('@/api/schemas/group-author-key', () => {
  const actual = jest.requireActual('@/api/schemas/group-author-key');
  return {
    ...actual,
    postGkekWrap: (...args: unknown[]) => mockPostGkekWrap(...args),
  };
});

jest.mock('@/features/module/option-b/module-identity-api', () => ({
  fetchModuleIdentityPub: (...args: unknown[]) => mockFetchModuleIdentityPub(...args),
}));

jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  getGroupSecretModuleClient: () => mockGetGroupSecretModuleClient(),
}));

// Path 4 · leaveNormalGroup · sg_ 시 · flushGroup · store · 호출. non-sg 는 · 미호출.
jest.mock('@/features/module/option-b/group-kauthor-session-store', () => ({
  useGroupKAuthorSessionStore: {
    getState: () => ({
      flushGroup: jest.fn(),
    }),
  },
}));

// P2-E · sg_ · 초대 · 테스트 · seal/unseal · 실 · crypto · 대신 · 결정론 · payload
// · fake 로 · GKEK · 경로 · 실 · exercise. actual · 함수는 · 시그니처만 · 유지.
const mockSealGroupState = jest.fn();
const mockUnsealGroupState = jest.fn();
const mockSignGroupState = jest.fn();

jest.mock('@/features/chats/group-state-crypto', () => {
  const actual = jest.requireActual('@/features/chats/group-state-crypto');
  return {
    ...actual,
    sealGroupState: (...args: unknown[]) => mockSealGroupState(...args),
    signGroupState: (...args: unknown[]) => mockSignGroupState(...args),
    unsealGroupState: (...args: unknown[]) => mockUnsealGroupState(...args),
  };
});

jest.mock('@/crypto/normal/envelope', () => {
  const actual = jest.requireActual('@/crypto/normal/envelope');
  class MockSignalEnvelopeCodec {
    async encode(recipientId: string, plaintext: Uint8Array, session: unknown) {
      const wire = new Uint8Array(4 + recipientId.length + plaintext.length);
      wire[0] = 0xee;
      wire[1] = plaintext.length & 0xff;
      wire[2] = recipientId.length & 0xff;
      wire.set(new TextEncoder().encode(recipientId), 3);
      wire.set(plaintext, 3 + recipientId.length);
      wire[wire.length - 1] = 0xff;
      return { wire, sessionNext: session };
    }
    async decode() {
      throw new Error('MockSignalEnvelopeCodec.decode not used');
    }
    async encodeGroup() {
      throw new Error('MockSignalEnvelopeCodec.encodeGroup not used');
    }
    async decodeGroup() {
      throw new Error('MockSignalEnvelopeCodec.decodeGroup not used');
    }
  }
  return { ...actual, SignalEnvelopeCodec: MockSignalEnvelopeCodec };
});

import { ed25519 } from '@noble/curves/ed25519.js';

import { InMemorySessionStore } from '@/crypto/normal/session-store';
import type { SessionState } from '@/crypto/normal/session-store/session-store';
import {
  createNormalGroup,
  inviteNormalGroupMember,
  joinNormalGroup,
  leaveNormalGroup,
  rekeyOnPeerLeft,
  type NormalGroupLifecycleCryptoDeps,
} from '@/features/chats/normal-group-lifecycle-client';

/** 실 · Ed25519 · pub · 생성 · toMontgomery · 유효 · 좌표 · 필요. fill(0x??) · 무효. */
function validEd25519Pub(): Uint8Array {
  return ed25519.keygen().publicKey;
}

function makeDeps(sessionSeed?: SessionState): NormalGroupLifecycleCryptoDeps {
  const sessionStore = new InMemorySessionStore();
  if (sessionSeed !== undefined) {
    void sessionStore.saveSession('bob', sessionSeed);
    void sessionStore.saveSession('carol', sessionSeed);
    void sessionStore.saveSession('dave', sessionSeed);
  }
  return {
    currentUserId: 'alice',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    identityPub: new Uint8Array(32).fill(0x11),
    sessionStore,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prekeyStore: {} as any,
    senderIdentityPrivProvider: async () => new Uint8Array(32).fill(0x22),
    identityLookup: async () => new Uint8Array(32).fill(0x33),
    now: () => 1_700_000_000_000,
  };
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

beforeEach(() => {
  mockPostDist.mockReset();
  mockPostMasterKeyDist.mockReset();
  mockCreateGroupState.mockReset();
  mockUpdateGroupState.mockReset();
  mockGetGroupState.mockReset();
  mockFetchMembers.mockReset();
  mockPostGkekWrap.mockReset();
  mockFetchModuleIdentityPub.mockReset();
  mockGetGroupSecretModuleClient.mockReset();
  mockSealGroupState.mockReset();
  mockUnsealGroupState.mockReset();
  mockSignGroupState.mockReset();
  mockSecureStoreMap.clear();

  // 기본 · seal/unseal/sign · 결정론 · fake. 개별 · 테스트가 · 필요 · 시 · 재-mock.
  mockSealGroupState.mockReturnValue({ encryptedBlob: new Uint8Array(200).fill(0xaa) });
  mockSignGroupState.mockReturnValue(new Uint8Array(64).fill(0xbb));
});

describe('createNormalGroup', () => {
  it('seals GroupState + posts master key dist + SKDM per member', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob', 'carol'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob', 'carol'] });
    const deps = makeDeps(fakeSession());

    const result = await createNormalGroup(
      { groupId: 'g_abcdef12', memberIds: ['bob', 'carol'] },
      deps,
    );

    expect(result.groupId).toBe('g_abcdef12');
    expect(result.delivered).toEqual(['bob', 'carol']);
    // Owner Sender Chain 저장.
    const state = await deps.sessionStore.loadSenderChain('g_abcdef12');
    expect(state).not.toBeNull();
    // Sealed GroupState POST.
    expect(mockCreateGroupState).toHaveBeenCalledTimes(1);
    const [createArg] = mockCreateGroupState.mock.calls[0];
    expect(createArg.id).toBe('g_abcdef12');
    expect(createArg.roomType).toBe('group');
    expect(createArg.pinnedOwnerPubKey.length).toBe(32);
    expect(createArg.encryptedStateBlob.length).toBeGreaterThan(0);
    expect(createArg.stateSignature.length).toBe(64);
    // Master key fanout.
    expect(mockPostMasterKeyDist).toHaveBeenCalledTimes(1);
    const [mkGid, mkEnvs] = mockPostMasterKeyDist.mock.calls[0];
    expect(mkGid).toBe('g_abcdef12');
    expect(mkEnvs.map((e: { recipientId: string }) => e.recipientId).sort()).toEqual(
      ['bob', 'carol'].sort(),
    );
    // SKDM fanout.
    expect(mockPostDist).toHaveBeenCalledTimes(1);
    const [skdmGid, skdmEnvs] = mockPostDist.mock.calls[0];
    expect(skdmGid).toBe('g_abcdef12');
    expect(skdmEnvs.map((e: { recipientId: string }) => e.recipientId).sort()).toEqual(
      ['bob', 'carol'].sort(),
    );
    // SecureStore 에 · owner priv + master key 저장.
    expect(mockSecureStoreMap.has('group.owner_priv.g_abcdef12')).toBe(true);
    expect(mockSecureStoreMap.has('group.master_key.g_abcdef12')).toBe(true);
  });

  it('skips owner and empty memberIds', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob'] });
    const deps = makeDeps(fakeSession());
    await createNormalGroup({ groupId: 'g_abcdef12', memberIds: ['bob', 'alice', ''] }, deps);
    const [mkGid, mkEnvs] = mockPostMasterKeyDist.mock.calls[0];
    expect(mkGid).toBe('g_abcdef12');
    expect(mkEnvs).toHaveLength(1);
    expect(mkEnvs[0].recipientId).toBe('bob');
  });

  it('skips master key + SKDM when there are no other members', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    const deps = makeDeps(fakeSession());
    const result = await createNormalGroup({ groupId: 'g_abcdef12', memberIds: [] }, deps);
    expect(result.groupId).toBe('g_abcdef12');
    expect(mockPostMasterKeyDist).not.toHaveBeenCalled();
    expect(mockPostDist).not.toHaveBeenCalled();
    // Owner solo state 는 저장.
    expect(mockSecureStoreMap.has('group.master_key.g_abcdef12')).toBe(true);
  });

  it('throws when groupId missing (P2-B Step 2 · caller must supply)', async () => {
    const deps = makeDeps(fakeSession());
    await expect(createNormalGroup({ memberIds: ['bob'] } as never, deps)).rejects.toThrow(
      /groupId is required/,
    );
  });
});

describe('inviteNormalGroupMember', () => {
  it('fails when no local sender chain (not a member)', async () => {
    const deps = makeDeps(fakeSession());
    await expect(
      inviteNormalGroupMember({ groupId: 'g_abcdef12', inviteeId: 'dave' }, deps),
    ).rejects.toThrow(/no sender chain/);
  });

  it('방장이 아닌 멤버도 초대한다 — 서버 추가 · 마스터키 · SKDM 은 보내고 봉인 state 는 건드리지 않는다 (2026-10-21)', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob'] });
    const deps = makeDeps(fakeSession());
    await createNormalGroup({ groupId: 'g_abcdef12', memberIds: ['bob'] }, deps);
    // 방장 키가 없는 멤버 폰 — 마스터키만 있다.
    mockSecureStoreMap.delete('group.owner_priv.g_abcdef12');
    mockUpdateGroupState.mockClear();
    mockGetGroupState.mockClear();
    mockPostMasterKeyDist.mockClear();
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['dave'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['dave'] });

    const result = await inviteNormalGroupMember(
      { groupId: 'g_abcdef12', inviteeId: 'dave' },
      deps,
    );

    expect(result).toEqual({ delivered: ['dave'], serverInvited: true });
    // 봉인 state 는 방장 기기가 초대 알림을 받고 채운다(`addMemberToGroupState`).
    expect(mockUpdateGroupState).not.toHaveBeenCalled();
    expect(mockGetGroupState).not.toHaveBeenCalled();
    expect(mockPostInvite).toHaveBeenCalledWith('g_abcdef12', 'dave');
    expect(mockPostMasterKeyDist).toHaveBeenCalledTimes(1);
  });

  it('normal group invite (g_) · does NOT wrap GKEK · does NOT call postGkekWrap', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob'] });
    const deps = makeDeps(fakeSession());
    await createNormalGroup({ groupId: 'g_abcdef12', memberIds: ['bob'] }, deps);

    // 초대 흐름 · full · path · 도달 · seal/unseal · 모킹 · 세팅.
    mockGetGroupState.mockResolvedValueOnce({
      encryptedStateBlob: new Uint8Array(200),
      pinnedOwnerPubKey: new Uint8Array(32),
      stateSignature: new Uint8Array(64),
    });
    mockUnsealGroupState.mockReturnValueOnce({
      version: 1,
      ownerId: 'alice',
      members: ['alice', 'bob'],
      name: null,
      description: null,
      imageRef: null,
      epoch: 1,
      updatedAt: '2025-01-01T00:00:00Z',
    });
    mockUpdateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['dave'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['dave'] });

    // 초대 · 성공 · GKEK · 흐름 · 그러나 · g_ 접두 · 이므로 · sg_ · 게이트 · false · skip.
    await inviteNormalGroupMember({ groupId: 'g_abcdef12', inviteeId: 'dave' }, deps);

    expect(mockPostGkekWrap).not.toHaveBeenCalled();
    expect(mockFetchModuleIdentityPub).not.toHaveBeenCalled();
    expect(mockGetGroupSecretModuleClient).not.toHaveBeenCalled();
  });

  it('secret group invite (sg_) · fetches peer module pub · wraps GKEK · posts relay', async () => {
    // 시크릿 모듈 client · 사전 · stub · createNormalGroup · sg_ · Path 1 · mintGkek + 멤버
    // · GKEK · fanout · 흐름 · 통과. wrapGkekForPeer · 결정론 · 92B blob 반환.
    const wrappedBlob = new Uint8Array(92).fill(0xaa);
    const wrapSpy = jest.fn(async () => wrappedBlob);
    const mintSpy = jest.fn(async () => undefined);
    mockGetGroupSecretModuleClient.mockReturnValue({
      mintGkek: mintSpy,
      wrapGkekForPeer: wrapSpy,
    });
    mockFetchModuleIdentityPub.mockResolvedValue(validEd25519Pub());
    mockPostGkekWrap.mockResolvedValue({ status: 'ok', pushed: 1 });

    // 준비 · createNormalGroup · owner priv · master key · SecureStore 저장 + sg_ · Path 1
    // · 흐름 · exercised (초기 · 멤버 · bob · GKEK · 배포).
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob'] });
    const deps = makeDeps(fakeSession());
    await createNormalGroup({ groupId: 'sg_deadbeef', memberIds: ['bob'] }, deps);

    // createNormalGroup · Path 1 · 검증 · mintGkek + bob 에게 · wrap+relay 1회.
    expect(mintSpy).toHaveBeenCalledTimes(1);
    expect(mintSpy).toHaveBeenCalledWith('sg_deadbeef');
    expect(mockPostGkekWrap).toHaveBeenCalledTimes(1); // bob · 초기 멤버 · 1회.

    // 초대 · 흐름 · 위해 · 카운터 · 리셋 (기존 · 호출 · 무시).
    wrapSpy.mockClear();
    mockFetchModuleIdentityPub.mockClear();
    mockPostGkekWrap.mockClear();

    // 초대 · 흐름 · getGroupState · 서버 · 응답 · unsealGroupState · 로 · 복호 · 성공
    // · 시나리오 · 세팅. real · crypto · 우회 · 결정론 · payload.
    mockGetGroupState.mockResolvedValueOnce({
      encryptedStateBlob: new Uint8Array(200).fill(0xaa),
      pinnedOwnerPubKey: new Uint8Array(32).fill(0xcc),
      stateSignature: new Uint8Array(64).fill(0xdd),
    });
    mockUnsealGroupState.mockReturnValueOnce({
      version: 1,
      ownerId: 'alice',
      members: ['alice', 'bob'], // dave · 아직 · 없음 → · epoch++ · path
      name: null,
      description: null,
      imageRef: null,
      epoch: 1,
      updatedAt: '2025-01-01T00:00:00Z',
    });
    mockUpdateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['dave'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['dave'] });
    mockFetchModuleIdentityPub.mockResolvedValue(validEd25519Pub());

    // Act.
    await inviteNormalGroupMember({ groupId: 'sg_deadbeef', inviteeId: 'dave' }, deps);

    // 실 · GKEK · 흐름 · exercised · 확인 (조건부 · 아님).
    expect(mockFetchModuleIdentityPub).toHaveBeenCalledWith('dave');
    expect(wrapSpy).toHaveBeenCalledTimes(1);
    expect(wrapSpy).toHaveBeenCalledWith('sg_deadbeef', expect.any(Uint8Array));

    expect(mockPostGkekWrap).toHaveBeenCalledTimes(1);
    const [gid, body] = mockPostGkekWrap.mock.calls[0]!;
    expect(gid).toBe('sg_deadbeef');
    expect(body.recipient_id).toBe('dave');
    expect(typeof body.wrapped_gkek_base64).toBe('string');
    expect(body.wrapped_gkek_base64.length).toBeGreaterThan(0);
  });
});

describe('leaveNormalGroup', () => {
  it('deletes local sender chain and master key entries', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob'] });
    const deps = makeDeps(fakeSession());
    await createNormalGroup({ groupId: 'g_abcdef12', memberIds: ['bob'] }, deps);
    expect(await deps.sessionStore.loadSenderChain('g_abcdef12')).not.toBeNull();
    // Owner leave · PUT called (best-effort).
    mockGetGroupState.mockResolvedValueOnce(null);
    await leaveNormalGroup({ groupId: 'g_abcdef12' }, deps);
    expect(await deps.sessionStore.loadSenderChain('g_abcdef12')).toBeNull();
    expect(mockSecureStoreMap.has('group.master_key.g_abcdef12')).toBe(false);
    expect(mockSecureStoreMap.has('group.owner_priv.g_abcdef12')).toBe(false);
  });
});

describe('rekeyOnPeerLeft', () => {
  it('null when not a member (no local chain)', async () => {
    mockFetchMembers.mockResolvedValueOnce(['alice']);
    const deps = makeDeps(fakeSession());
    const result = await rekeyOnPeerLeft({ groupId: 'g_notmember', leavingMemberId: 'bob' }, deps);
    expect(result).toBeNull();
  });

  it('rotates own chain and distributes to remaining members', async () => {
    mockCreateGroupState.mockResolvedValueOnce({});
    mockPostMasterKeyDist.mockResolvedValueOnce({ delivered: ['bob', 'carol'] });
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob', 'carol'] });
    const deps = makeDeps(fakeSession());
    await createNormalGroup({ groupId: 'g_abcdef12', memberIds: ['bob', 'carol'] }, deps);
    // Simulate that peers had installed our seed.
    const before = await deps.sessionStore.loadSenderChain('g_abcdef12');
    if (before !== null) {
      before.otherChains.set('bob', {
        chainKey: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      });
      before.otherChains.set('carol', {
        chainKey: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      });
      await deps.sessionStore.saveSenderChain('g_abcdef12', before);
    }

    mockPostDist.mockReset();
    mockFetchMembers.mockResolvedValueOnce(['alice', 'carol']);
    mockPostDist.mockResolvedValueOnce({ delivered: ['carol'] });

    const result = await rekeyOnPeerLeft({ groupId: 'g_abcdef12', leavingMemberId: 'bob' }, deps);
    expect(result).not.toBeNull();
    expect(result?.remainingMemberIds.sort()).toEqual(['alice', 'carol'].sort());
    expect(result?.delivered).toEqual(['carol']);
    const after = await deps.sessionStore.loadSenderChain('g_abcdef12');
    expect(after).not.toBeNull();
    expect(after?.otherChains.has('bob')).toBe(false);
  });
});

describe('joinNormalGroup', () => {
  it('mints an own sender chain (preserving otherChains) and posts the distribution', async () => {
    const deps = makeDeps(fakeSession());
    await deps.sessionStore.saveSenderChain('g_invited1', {
      ownChain: {
        chainKey: new Uint8Array(0),
        signingPriv: new Uint8Array(0),
        signingPub: new Uint8Array(0),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32).fill(0x77),
            signingPub: new Uint8Array(32).fill(0x88),
            messageNumber: 0,
          },
        ],
      ]),
    });

    mockPostDist.mockResolvedValueOnce({ delivered: ['bob', 'carol'] });
    const result = await joinNormalGroup(
      { groupId: 'g_invited1', otherMemberIds: ['bob', 'carol'] },
      deps,
    );

    expect(result.delivered).toEqual(['bob', 'carol']);
    const state = await deps.sessionStore.loadSenderChain('g_invited1');
    expect(state).not.toBeNull();
    expect(state?.ownChain.chainKey.length).toBe(32);
    expect(state?.ownChain.signingPub.length).toBe(32);
    expect(state?.otherChains.get('bob')?.chainKey[0]).toBe(0x77);
    expect(mockPostDist).toHaveBeenCalledTimes(1);
    const [gid, envs] = mockPostDist.mock.calls[0];
    expect(gid).toBe('g_invited1');
    expect(envs.map((e: { recipientId: string }) => e.recipientId)).toEqual(['bob', 'carol']);
  });

  it('filters out self from otherMemberIds', async () => {
    const deps = makeDeps(fakeSession());
    mockPostDist.mockResolvedValueOnce({ delivered: ['bob'] });
    await joinNormalGroup({ groupId: 'g_solo1', otherMemberIds: ['alice', 'bob'] }, deps);
    const [, envs] = mockPostDist.mock.calls[0];
    expect(envs.map((e: { recipientId: string }) => e.recipientId)).toEqual(['bob']);
  });

  it('skips SKDM POST when there are no other members', async () => {
    const deps = makeDeps(fakeSession());
    const result = await joinNormalGroup({ groupId: 'g_alone1', otherMemberIds: [] }, deps);
    expect(result.delivered).toEqual([]);
    expect(mockPostDist).not.toHaveBeenCalled();
    const state = await deps.sessionStore.loadSenderChain('g_alone1');
    expect(state?.ownChain.chainKey.length).toBe(32);
  });
});
