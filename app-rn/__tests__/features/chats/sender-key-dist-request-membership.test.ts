/**
 * SKDM 재배급 요청의 **멤버십 검증**.
 *
 * ⚠️ 회귀 (2026-08-16 감사): 이 핸들러는 원격 signal 로 트리거되는데 요청자가
 * 누구인지 전혀 확인하지 않고 자기 Sender Chain 을 다시 봉인해 보냈다.
 *
 * 그래서 **강퇴당하거나 스스로 나간 사람이 `sender_key_dist_request` 한 장만
 * 보내면 남은 사람들이 자기 키를 다시 쥐여 줬다.** 강퇴가 사실상 되돌려졌고,
 * 나간 사람은 계속 방의 새 메시지를 읽을 수 있었다. 서버도 멤버십을 안 본다
 * (`normal_e2ee/groups.py:41-46` — "서버는 멤버십 확인 하지 않는다").
 *
 * 정본은 서버 대화 요약의 참가자 목록이고, 모르면 거부(fail-closed)다.
 */

const mockOnFrame = jest.fn();
jest.mock('@/api/ws/kauthor-relay-socket', () => ({
  kauthorRelaySocket: { onFrame: (...args: unknown[]) => mockOnFrame(...args) },
}));

const mockSeal = jest.fn(async (..._args: unknown[]) => ({
  recipientId: 'x',
  envelope: new Uint8Array([1]),
}));
jest.mock('@/features/chats/normal-group-lifecycle-client', () => ({
  sealSenderKeyDistributionFor: (...args: unknown[]) => mockSeal(...args),
}));

const mockPostSkdm = jest.fn(async (..._args: unknown[]) => ({ delivered: [] as string[] }));
jest.mock('@/features/chats/normal-group-api', () => ({
  postSenderKeyDist: (...args: unknown[]) => mockPostSkdm(...args),
}));

jest.mock('@/crypto/normal/sender-keys', () => ({
  inviteMember: () => ({ distribution: { groupId: 'g', senderId: 'alice' } }),
}));

import { conversationsQueryKey } from '@/api/hooks/useConversations';
import {
  SenderKeyDistRequestHandler,
  __testing,
  forgetKeyRequestDedupFor,
} from '@/features/chats/sender-key-dist-request-handler';
import { queryClient } from '@/lib/query-client';

const GROUP = `sg_${'a'.repeat(64)}`;

/** 자기 chain 이 이미 있는 상태 — 재배급 가능 조건. */
function readyDeps() {
  return {
    currentUserId: 'alice',
    identityProvider: {} as never,
    identityPub: new Uint8Array(32),
    prekeyStore: {} as never,
    now: () => 1_700_000_000_000,
    sessionStore: {
      loadSenderChain: async () => ({
        ownChain: {
          chainKey: new Uint8Array(32).fill(1),
          signingPriv: new Uint8Array(32),
          signingPub: new Uint8Array(32),
          messageNumber: 0,
        },
        otherChains: new Map(),
      }),
    } as never,
  };
}

const mockResend = jest.fn(async (..._args: unknown[]) => 0);

/** 소켓 구독 콜백을 붙잡아 프레임을 직접 흘려 넣는다. */
async function deliver(requesterId: string): Promise<void> {
  let handler: ((frame: unknown) => void) | null = null;
  mockOnFrame.mockImplementation((cb: (frame: unknown) => void) => {
    handler = cb;
    return () => undefined;
  });
  const h = new SenderKeyDistRequestHandler(() => ({ ...readyDeps(), resendRecent: mockResend }));
  h.mount();
  (handler as unknown as (frame: unknown) => void)({
    kind: 'sender_key_dist_request',
    group_id: GROUP,
    requester_id: requesterId,
  });
  // handle() 은 fire-and-forget async 다.
  await new Promise((r) => setTimeout(r, 0));
  h.unmount();
}

function setConversations(rows: unknown[]): void {
  queryClient.setQueryData(conversationsQueryKey(), rows);
}

let warn: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  __testing.resetDedup();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  // dedup 창(10초)이 모듈 전역이라 요청자를 매 테스트 다르게 쓴다.
});
afterEach(() => {
  warn.mockRestore();
  // ⚠️ **캐시를 여기서도 비운다** (2026-09-27 · CI `jest --ci --runInBand` 복구).
  //
  // `setQueryData` 는 Query 를 만들면서 gcTime(기본 5분) 타이머를 건다. beforeEach
  // 에만 `clear()` 가 있어서 **마지막 테스트가 끝난 뒤 그 타이머가 남았고**, 그것이
  // jest 프로세스를 붙잡아 "Jest did not exit ..." 로 exit 1 이 됐다.
  //
  // 로컬 `npx jest` 는 워커에서 돌아 강제 종료로 가려지지만, CI 는 `--runInBand` 라
  // 본 프로세스가 그대로 매달린다. 그래서 로컬만 보고는 안 보였다.
  queryClient.clear();
});

describe('SKDM 재배급 · 멤버십 게이트', () => {
  it('아직 멤버인 요청자에게는 재배급한다', async () => {
    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice', 'bob_member'] }]);

    await deliver('bob_member');

    expect(mockPostSkdm).toHaveBeenCalledTimes(1);
  });

  /** 회귀 (2026-10-21): 키만 다시 주면 그 사이 못 연 내 메시지는 영영 못 연다. */
  it('키를 다시 준 뒤 그 사람에게 최근 내 메시지를 다시 보낸다', async () => {
    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice', 'bob_resend'] }]);

    await deliver('bob_resend');

    expect(mockResend).toHaveBeenCalledWith(GROUP, 'bob_resend');
    expect(mockPostSkdm.mock.invocationCallOrder[0]).toBeLessThan(
      mockResend.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('강퇴/나간 사람의 요청은 거부한다 — 강퇴가 되돌려지면 안 된다', async () => {
    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice'] }]);

    await deliver('bob_kicked');

    expect(mockPostSkdm).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
    expect(mockResend).not.toHaveBeenCalled();
  });

  it('대화 목록을 아직 못 받았으면 바로 주지 않는다 (fail-closed · 콜드 스타트)', async () => {
    await deliver('bob_unknown');

    expect(mockPostSkdm).not.toHaveBeenCalled();
  });

  // 2026-11-11: 서버가 보관해 둔 요청은 접속하자마자 오는데, 그때는 목록이 비어 예전엔 버려졌다.
  it('목록이 늦게 들어오면 그때 다시 보고, 멤버면 재배급한다', async () => {
    await deliver('bob_late');
    expect(mockPostSkdm).not.toHaveBeenCalled();

    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice', 'bob_late'] }]);
    await new Promise((r) => setTimeout(r, 0));

    expect(mockPostSkdm).toHaveBeenCalledTimes(1);
  });

  it('목록이 늦게 들어와도 멤버가 아니면 주지 않는다', async () => {
    await deliver('bob_late_kicked');
    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice'] }]);
    await new Promise((r) => setTimeout(r, 0));

    expect(mockPostSkdm).not.toHaveBeenCalled();
  });

  it('내 목록에 없는 방이면 거부한다', async () => {
    setConversations([
      { conversation_id: 'other_room', participant_user_ids: ['alice', 'bob_other'] },
    ]);

    await deliver('bob_other');

    expect(mockPostSkdm).not.toHaveBeenCalled();
  });

  it('username 대소문자는 무시한다 — 서버 표기가 흔들려도 멤버 판정은 같다', async () => {
    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice', 'Bob_Case'] }]);

    await deliver('bob_case');

    expect(mockPostSkdm).toHaveBeenCalledTimes(1);
  });
});

describe('SKDM 재배급 · 세션을 새로 맺은 뒤', () => {
  // 2026-11-11: 옛 세션으로 키를 보낸 직후 상대가 세션을 새로 맺고 다시 요청하면, 10초 중복 억제가
  // 그 요청을 막아 새 세션으로 키가 가지 않았다.
  it('중복 억제를 지우면 같은 사람의 다음 요청을 바로 처리한다', async () => {
    setConversations([{ conversation_id: GROUP, participant_user_ids: ['alice', 'bob_reset'] }]);

    await deliver('bob_reset');
    await deliver('bob_reset');
    expect(mockPostSkdm).toHaveBeenCalledTimes(1);

    forgetKeyRequestDedupFor('bob_reset');
    await deliver('bob_reset');
    expect(mockPostSkdm).toHaveBeenCalledTimes(2);
  });
});
