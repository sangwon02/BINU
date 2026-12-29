/**
 * normal-group-api · REST client 계약 테스트.
 *
 * P2-B Step 2 (2026-08-03) 재배선 후:
 *   - postCreateGroup · postInviteMember · postLeaveGroup · no-op stub (상위 계약 · 보존).
 *   - fetchGroupMembers · 봉인 GroupState fetch + 로컬 master key 로 · 복호 · members 반환.
 *   - postSenderKeyDist · SKDM · 그대로 유지 (서버 · sender_key_dist 활성).
 */

const mockRequest = jest.fn();
const mockStoreMap = new Map<string, string>();

jest.mock('@/api/client', () => {
  class ApiRequestError extends Error {
    status: number;
    detail: string;
    constructor(status: number, detail: string) {
      super(`API ${status}: ${detail}`);
      this.name = 'ApiRequestError';
      this.status = status;
      this.detail = detail;
    }
  }
  return {
    apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
    ApiRequestError,
  };
});

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  getItemAsync: (key: string) => Promise.resolve(mockStoreMap.get(key) ?? null),
  setItemAsync: (key: string, value: string) => {
    mockStoreMap.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    mockStoreMap.delete(key);
    return Promise.resolve();
  },
}));

import {
  fetchGroupMembers,
  postCreateGroup,
  postInviteMember,
  postLeaveGroup,
  postSenderKeyDist,
} from '@/features/chats/normal-group-api';
import { saveGroupMasterKey } from '@/features/chats/group-master-key-store';
import {
  generateGroupMasterKey,
  generateOwnerKeyPair,
  sealGroupState,
  signGroupState,
} from '@/features/chats/group-state-crypto';
import { bytesToBase64 } from '@/crypto/normal/prekeys';

beforeEach(() => {
  mockRequest.mockReset();
  mockStoreMap.clear();
});

describe('postCreateGroup (P2-B Step 2 · no-op stub)', () => {
  it('returns the caller-supplied groupId · no server call', async () => {
    const result = await postCreateGroup({
      ownerId: 'alice',
      initialMembers: ['bob'],
      groupId: 'g_abcdef12',
    });
    expect(result).toEqual({ groupId: 'g_abcdef12' });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('rejects when groupId missing', async () => {
    await expect(
      postCreateGroup({ ownerId: 'alice', initialMembers: [] } as never),
    ).rejects.toThrow(/groupId is required/);
  });
});

/**
 * ⚠️ 계약이 뒤집혔다 (2026-08-19). 예전엔 `postInviteMember` 가 **서버를 치지
 * 않는 것**이 계약이었다 — "봉인 GroupState 가 멤버의 정본이므로 서버 라우터가
 * 필요 없다" 는 전제였다.
 *
 * 그 전제가 반쪽이었다. 정본인 건 맞지만 **채팅 목록은 그 정본을 안 본다** —
 * `GET /conversations` 는 서버 `RoomMember` 행으로 만들어진다. 그래서 초대받은
 * 사람은 마스터키도 SKDM 도 다 받아 놓고 **방 자체가 목록에 안 떴다**(실기기
 * 확인 · 서버 멤버 조회로 확정). 제보: "초대 보내도 채팅방이 안 보여".
 *
 * 서버에는 `POST /conversations/{id}/members` 가 처음부터 있었다. 이제 부른다.
 */
describe('postInviteMember', () => {
  it('서버 방 멤버로 등록한다 — 이게 없으면 목록에 방이 안 뜬다', async () => {
    mockRequest.mockResolvedValueOnce({});
    await postInviteMember('g_abc', 'dave');

    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [path, options] = mockRequest.mock.calls[0] as [
      string,
      { method: string; body: unknown },
    ];
    expect(path).toBe('/conversations/g_abc/members');
    expect(options.method).toBe('POST');
    expect(options.body).toEqual({ usernames: ['dave'] });
  });
});

describe('postLeaveGroup (여전히 no-op stub)', () => {
  // 나가기는 `leave-conversation` 이 `DELETE /conversations/{id}/members/{me}` 로
  // 따로 처리한다(방장 승계 때문). 이 stub 은 상위 계약 보존용이다.
  it('does not hit the server', async () => {
    await postLeaveGroup('g_abc');
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe('postSenderKeyDist', () => {
  it('POSTs SKDM envelopes and returns delivered array', async () => {
    mockRequest.mockResolvedValueOnce({
      status: 'ok',
      fanout_count: 2,
      delivered: ['bob', 'carol'],
    });
    const envelopes = [
      { recipientId: 'bob', envelope: 'AAECAwQFBgcICQ==' },
      { recipientId: 'carol', envelope: 'CgsMDQ4PEBES' },
    ];
    const result = await postSenderKeyDist('g_abc', envelopes);
    expect(result.delivered).toEqual(['bob', 'carol']);
    const [path, opts] = mockRequest.mock.calls[0];
    expect(path).toBe('/groups/sender_key_dist');
    expect(opts.method).toBe('POST');
    expect(opts.body).toEqual({
      group_id: 'g_abc',
      envelopes: [
        { recipient_id: 'bob', envelope_base64: 'AAECAwQFBgcICQ==' },
        { recipient_id: 'carol', envelope_base64: 'CgsMDQ4PEBES' },
      ],
    });
  });
});

describe('fetchGroupMembers (P2-B Step 2 · 봉인 blob 복호)', () => {
  it('returns [] when server has no state', async () => {
    // getGroupState · instanceof ApiRequestError && status===404 → null 반환.
    // 우리 mock 한 · ApiRequestError · 클래스는 · getGroupState 가 · import 하는
    // · 것과 · 정확히 · 같은 · 인스턴스이므로 · 그대로 · new · 로 · 던진다.
    const { ApiRequestError: MockApiErr } = jest.requireMock('@/api/client');
    mockRequest.mockRejectedValueOnce(new MockApiErr(404, 'group not found'));
    const members = await fetchGroupMembers('g_abcdef12');
    expect(members).toEqual([]);
  });

  it('returns [] when local master key missing', async () => {
    const kp = generateOwnerKeyPair();
    mockRequest.mockResolvedValueOnce({
      id: 'g_abcdef12',
      room_type: 'group',
      pinned_owner_pub_key_base64: bytesToBase64(kp.pub),
      encrypted_state_blob_base64: 'AQIDBAU=', // opaque · 어차피 key 없어 skip
      state_signature_base64: 'AAAA',
      updated_at: '2026-08-03T00:00:00Z',
    });
    const members = await fetchGroupMembers('g_abcdef12');
    expect(members).toEqual([]);
  });

  it('returns members from sealed blob when master key present', async () => {
    const kp = generateOwnerKeyPair();
    const master = generateGroupMasterKey();
    const payload = {
      version: 1 as const,
      ownerId: 'alice',
      members: ['alice', 'bob', 'carol'],
      name: 'g',
      description: null,
      imageRef: null,
      epoch: 1,
      updatedAt: '2026-08-03T00:00:00Z',
    };
    const sealed = sealGroupState(payload, master, kp.pub);
    const sig = signGroupState(sealed.encryptedBlob, kp.priv);
    mockRequest.mockResolvedValueOnce({
      id: 'g_abcdef12',
      room_type: 'group',
      pinned_owner_pub_key_base64: bytesToBase64(kp.pub),
      encrypted_state_blob_base64: bytesToBase64(sealed.encryptedBlob),
      state_signature_base64: bytesToBase64(sig),
      updated_at: '2026-08-03T00:00:00Z',
    });
    await saveGroupMasterKey('g_abcdef12', master);

    const members = await fetchGroupMembers('g_abcdef12');
    expect(members.sort()).toEqual(['alice', 'bob', 'carol']);
  });
});
