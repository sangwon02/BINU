/**
 * 키를 다시 달라는 멤버에게 최근 내 메시지를 다시 보낸다 (2026-10-21 · 에뮬 실측).
 *
 * 멤버가 키를 잃은 뒤(다른 계정에 다녀옴 · 재설치) 내가 키 없이 보낸 첫 단톡 메시지는, 그 사람이
 * 키를 다시 받아도 체인이 이미 앞서 있어 영영 못 열었다(`Replay`) — 한 통이 누락됐다.
 */

import { encodeEditBodyText } from '@/features/chats/message-edit';
import { openNormalSealed } from '@/features/chats/normal-sealed-envelope';

const mockGatedRooms = new Set<string>();
// 방별 '모듈 없으면 가리기' 설정(2026-11-03) — 켠 방 id 집합.
jest.mock('@/features/chats/module-gate-room-store', () => ({
  isModuleGateRoom: async (id: string) => mockGatedRooms.has(id),
}));

const mockSend = jest.fn(async (..._args: unknown[]) => ({}));
jest.mock('@/features/chats/normal-message-api', () => ({
  sendMessage: (...args: unknown[]) => mockSend(...args),
  fetchIdentityPub: async () => new Uint8Array(32).fill(9),
}));

const mockSealInputs: Record<string, unknown>[] = [];
const mockCtDouble = jest.fn((_k: Uint8Array, _a: string, inner: Uint8Array) => ({
  ctDouble: new Uint8Array([0xcd, ...inner]),
}));
jest.mock('@/crypto/normal/envelope', () => ({
  GroupEnvelopeCodec: class {
    async encodeGroup(
      _g: string,
      plaintext: Uint8Array,
      state: { ownChain: { messageNumber: number } },
    ) {
      return {
        wire: plaintext,
        stateNext: {
          ...state,
          ownChain: { ...state.ownChain, messageNumber: state.ownChain.messageNumber + 1 },
        },
      };
    }
  },
  sealGroupEnvelopeForRecipientViaProvider: async (input: { innerEnvelopeBytes: Uint8Array }) => {
    mockSealInputs.push(input);
    return input.innerEnvelopeBytes;
  },
  encodeCtDouble: (k: Uint8Array, a: string, inner: Uint8Array) => mockCtDouble(k, a, inner),
}));

import {
  __resetGroupResendDedup,
  forgetResendFor,
  GROUP_RESEND_WINDOW_MS,
  pickMessagesToResend,
  resendRecentGroupMessagesTo,
  type GroupResendDeps,
} from '@/features/chats/group-resend-on-key-request';
import type { NormalGroupMessage } from '@/features/chats/normal-group-message-db';

const G = `g_${'a'.repeat(64)}`;
const SG = `sg_${'b'.repeat(64)}`;
const NOW = 1_800_000_000_000;
const JOINED = NOW - 5 * 60_000;
const hexId = (n: number) => n.toString(16).padStart(32, '0');

function row(n: number, over: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: hexId(n),
    groupId: G,
    senderId: 'me',
    bodyText: `m${n}`,
    timestamp: NOW - 60_000 + n,
    status: 'sent',
    ...over,
  };
}

function deps(rows: NormalGroupMessage[], over: Partial<GroupResendDeps> = {}) {
  let chain = {
    ownChain: { chainKey: new Uint8Array(32).fill(1), messageNumber: 7 },
    otherChains: new Map(),
  };
  const saved: number[] = [];
  const d: GroupResendDeps = {
    currentUserId: 'me',
    identityProvider: { sign: async () => new Uint8Array(64) } as never,
    identityPub: new Uint8Array(32),
    sessionStore: {
      loadSenderChain: async () => chain,
      saveSenderChain: async (_g: string, next: typeof chain) => {
        chain = next;
        saved.push(next.ownChain.messageNumber);
      },
    } as never,
    now: () => NOW,
    loadRows: async () => rows,
    myGroupKAuthorBytes: () => null,
    joinedAtOf: async () => JOINED,
    ...over,
  };
  return { d, saved };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSealInputs.length = 0;
  __resetGroupResendDedup();
});

describe('pickMessagesToResend', () => {
  it('내가 보낸 · 나간 · 최근 · 들어온 뒤의 메시지만, 오래된 것부터', () => {
    const rows = [
      row(3),
      row(1),
      row(2, { senderId: 'other' }), // 남의 것
      row(4, { status: 'failed' }), // 실패 — 원래 재시도가 맡는다
      row(5, { lockedByAuthorId: 'me' }), // 내 키가 없어 못 여는 행
      row(6, { timestamp: JOINED - 1 }), // 들어오기 전
      row(7, { timestamp: NOW - GROUP_RESEND_WINDOW_MS - 1 }), // 너무 옛날
      row(8, { messageId: 'local-1-abc' }), // 옛 앱의 행 — 공유 id 가 없다
    ];
    const picked = pickMessagesToResend(rows, { currentUserId: 'me', now: NOW, joinedAt: JOINED });
    expect(picked.map((r) => r.bodyText)).toEqual(['m1', 'm3']);
  });
});

describe('resendRecentGroupMessagesTo', () => {
  it('요청한 사람에게만, 원래 id · 시각으로, 새 체인 칸에 봉인해 보낸다', async () => {
    const { d, saved } = deps([row(1), row(2)]);

    expect(await resendRecentGroupMessagesTo(G, 'bob', d)).toBe(2);

    expect(mockSend).toHaveBeenCalledTimes(2);
    for (const call of mockSend.mock.calls) {
      expect(call[0]).toMatchObject({ recipientId: 'bob', conversationId: G });
    }
    const bodies = mockSend.mock.calls.map((c) =>
      new TextDecoder().decode((c[0] as { wire: Uint8Array }).wire),
    );
    expect(bodies).toEqual(['m1', 'm2']);
    expect(mockSealInputs.map((i) => [i.recipientId, i.timestamp])).toEqual([
      ['bob', row(1).timestamp],
      ['bob', row(2).timestamp],
    ]);
    expect(Buffer.from(mockSealInputs[0]?.messageId as Uint8Array).toString('hex')).toBe(hexId(1));
    expect(saved).toEqual([8, 9]); // 한 통마다 내 체인이 한 칸씩
  });

  it('들어온 시각을 모르면 아무것도 안 보낸다 — 들어오기 전 대화가 새면 안 된다', async () => {
    const { d } = deps([row(1)], { joinedAtOf: async () => null });
    expect(await resendRecentGroupMessagesTo(G, 'bob', d)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('비밀 단톡은 내 K_author 로 겉봉투를 씌운다 — 없으면 안 보낸다', async () => {
    const rows = [row(1, { groupId: SG })];
    const none = deps(rows);
    expect(await resendRecentGroupMessagesTo(SG, 'bob', none.d)).toBe(0);

    const withKey = deps(rows, { myGroupKAuthorBytes: () => new Uint8Array(32).fill(5) });
    expect(await resendRecentGroupMessagesTo(SG, 'carol', withKey.d)).toBe(1);
    expect(mockCtDouble).toHaveBeenCalledTimes(1);
    const sent = mockSend.mock.calls[0]?.[0] as { wire: Uint8Array };
    expect(sent.wire[0]).toBe(0xcd);
  });

  it('다시 보내는 수정본은 원격 알림 없이 — 보통 메시지는 예전처럼 (2026-10-31)', async () => {
    const edit = encodeEditBodyText({ messageId: hexId(1), senderId: 'me' }, 'm1', 'm1 고침');
    const { d } = deps([row(1), row(2, { bodyText: edit })]);
    expect(await resendRecentGroupMessagesTo(G, 'bob', d)).toBe(2);
    const sent = mockSend.mock.calls.map((c) => c[0] as { silent?: boolean });
    // 보통 메시지의 봉투는 예전과 같다(키 자체가 없다) — 옛 서버도 그대로 받는다.
    expect('silent' in (sent[0] ?? {})).toBe(false);
    expect(sent[1]?.silent).toBe(true);
  });

  it('가리기를 켠 방이면 다시 보내는 일반 단톡 글도 보호 표시로 싼다 — 비밀 단톡은 그대로 (2026-11-02)', async () => {
    mockGatedRooms.add(G);
    mockGatedRooms.add(SG);
    try {
      const { d } = deps([row(1)]);
      expect(await resendRecentGroupMessagesTo(G, 'bob', d)).toBe(1);
      const body = new TextDecoder().decode(
        (mockSend.mock.calls[0]?.[0] as { wire: Uint8Array }).wire,
      );
      expect(openNormalSealed(body, { senderId: 'me' })).toMatchObject({
        kind: 'open',
        body: 'm1',
      });

      const secret = deps([row(2, { groupId: SG })], {
        myGroupKAuthorBytes: () => new Uint8Array(32).fill(5),
      });
      expect(await resendRecentGroupMessagesTo(SG, 'carol', secret.d)).toBe(1);
      const wire = (mockSend.mock.calls[1]?.[0] as { wire: Uint8Array }).wire;
      expect(new TextDecoder().decode(wire.slice(1))).toBe('m2');
    } finally {
      mockGatedRooms.clear();
    }
  });

  it('같은 사람의 요청이 겹쳐 와도 한 번만 다시 보낸다', async () => {
    const { d } = deps([row(1)]);
    await resendRecentGroupMessagesTo(G, 'bob', d);
    await resendRecentGroupMessagesTo(G, 'bob', d);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  /** 회귀 (2026-10-21 · 운영 시험): 새로 설치한 기기는 옛 세션으로 보낸 첫 키를 못 열었다. */
  it('세션을 새로 맺자고 한 사람에게는 다음 요청에 다시 보낸다', async () => {
    const { d } = deps([row(1)]);
    await resendRecentGroupMessagesTo(G, 'bob', d);
    forgetResendFor('bob');
    await resendRecentGroupMessagesTo(G, 'bob', d);
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('한 통이 실패해도 나머지는 보낸다', async () => {
    mockSend.mockRejectedValueOnce(new Error('network'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { d } = deps([row(1), row(2)]);
    expect(await resendRecentGroupMessagesTo(G, 'bob', d)).toBe(1);
    warn.mockRestore();
  });
});
