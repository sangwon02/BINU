/**
 * 1:1 세션을 새로 맺자는 상대에게 최근 내 1:1 메시지를 다시 보낸다 (2026-10-21 · 운영 테스트플라이트).
 *
 * 상대가 앱을 새로 깔면, 그 사이 내가 옛 세션으로 보낸 메시지(첫 "ㅎㅇ")를 영영 못 열었다.
 * 상대 identity 가 바뀐 것을 알았을 때(Android 재설치)도 같은 함수로 다시 보낸다.
 */

import { encodeEditBodyText } from '@/features/chats/message-edit';
import { openNormalSealed } from '@/features/chats/normal-sealed-envelope';

const mockGatedRooms = new Set<string>();
// 방별 '모듈 없으면 가리기' 설정(2026-11-03) — 켠 방 id 집합.
jest.mock('@/features/chats/module-gate-room-store', () => ({
  isModuleGateRoom: async (id: string) => mockGatedRooms.has(id),
}));

const mockSeal = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/features/chats/direct-send', () => ({
  sealAndSendDirect: (...args: unknown[]) => mockSeal(...args),
}));

import {
  __resetDirectResendDedup,
  DIRECT_RESEND_WINDOW_MS,
  pickDirectMessagesToResend,
  resendRecentDirectMessagesTo,
  resendRecentDirectTo,
  setDirectResendDepsProvider,
  type DirectResendDeps,
} from '@/features/chats/direct-resend-on-session-reset';
import type { NormalMessage } from '@/features/chats/normal-message-db';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';

const NOW = 1_800_000_000_000;
const hexId = (n: number) => n.toString(16).padStart(32, '0');
const ROOM_MINE = secretDirectRoomId('me', 'bob');

function row(n: number, over: Partial<NormalMessage> = {}): NormalMessage {
  return {
    messageId: hexId(n),
    conversationId: 'bob',
    senderId: 'me',
    bodyText: `m${n}`,
    timestamp: NOW - 60_000 + n,
    status: 'sent',
    ...over,
  } as NormalMessage;
}

const normalStore = { tag: 'normal' } as never;
const secretStore = { tag: 'secret' } as never;

function deps(
  rows: Record<string, NormalMessage[]>,
  over: Partial<DirectResendDeps> = {},
): DirectResendDeps {
  return {
    currentUserId: 'me',
    identityProvider: {} as never,
    identityPub: new Uint8Array(32),
    sessionStore: normalStore,
    secretSessionStore: secretStore,
    identityLookup: async () => null,
    now: () => NOW,
    loadRows: async (conversationId) => rows[conversationId] ?? [],
    myKAuthorBytes: () => new Uint8Array(32).fill(7),
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetDirectResendDedup();
  setDirectResendDepsProvider(null);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

it('내가 보낸 · 나간 · 최근 메시지만, 오래된 것부터', () => {
  const picked = pickDirectMessagesToResend(
    [
      row(2),
      row(1),
      row(3, { senderId: 'bob' }),
      row(4, { status: 'failed' }),
      row(5, { timestamp: NOW - DIRECT_RESEND_WINDOW_MS - 1 }),
      row(6, { messageId: 'local-1' }),
    ],
    { currentUserId: 'me', now: NOW },
  );
  expect(picked.map((r) => r.bodyText)).toEqual(['m1', 'm2']);
});

it('일반 1:1 은 일반 세션으로, 원래 id · 시각 그대로 다시 보낸다', async () => {
  await expect(resendRecentDirectMessagesTo('bob', deps({ bob: [row(1), row(2)] }))).resolves.toBe(
    2,
  );
  expect(mockSeal).toHaveBeenCalledTimes(2);
  const [d, peer, plaintext, opts] = mockSeal.mock.calls[0] as [
    { sessionStore: unknown; secretConversationId?: string },
    string,
    Uint8Array,
    { externalMessageId: Uint8Array; sendTs: number },
  ];
  expect(peer).toBe('bob');
  expect(d.sessionStore).toBe(normalStore);
  expect(d.secretConversationId).toBeUndefined();
  expect(new TextDecoder().decode(plaintext)).toBe('m1');
  expect(Buffer.from(opts.externalMessageId).toString('hex')).toBe(hexId(1));
  expect(opts.sendTs).toBe(row(1).timestamp);
});

it('비밀 1:1 방은 비밀 세션 · 내 K_author 로 — K_author 가 없으면 그 방은 건너뛴다', async () => {
  const rows = { [ROOM_MINE]: [row(1, { conversationId: ROOM_MINE })] };
  await resendRecentDirectMessagesTo('bob', deps(rows));
  const [d] = mockSeal.mock.calls[0] as [{ sessionStore: unknown; secretConversationId?: string }];
  expect(d.sessionStore).toBe(secretStore);
  expect(d.secretConversationId).toBe(ROOM_MINE);

  jest.clearAllMocks();
  __resetDirectResendDedup();
  await resendRecentDirectMessagesTo('bob', deps(rows, { myKAuthorBytes: () => null }));
  expect(mockSeal).not.toHaveBeenCalled();
});

it('다시 보내는 수정본은 원격 알림 없이 — 보통 메시지는 예전처럼 (2026-10-31)', async () => {
  const edit = encodeEditBodyText({ messageId: hexId(1), senderId: 'me' }, 'm1', 'm1 고침');
  await resendRecentDirectMessagesTo('bob', deps({ bob: [row(1), row(2, { bodyText: edit })] }));
  expect(mockSeal).toHaveBeenCalledTimes(2);
  const optsOf = (i: number) => mockSeal.mock.calls[i]?.[3] as { silent?: boolean };
  // 보통 메시지의 요청은 예전과 같다(키 자체가 없다) — 옛 서버도 그대로 받는다.
  expect('silent' in optsOf(0)).toBe(false);
  expect(optsOf(1).silent).toBe(true);
});

it('가리기를 켠 방이면 다시 보내는 일반 1:1 글도 보호 표시로 싼다 — 비밀 방은 그대로 (2026-11-02)', async () => {
  mockGatedRooms.add('bob');
  mockGatedRooms.add(ROOM_MINE);
  try {
    const rows = { bob: [row(1)], [ROOM_MINE]: [row(2, { conversationId: ROOM_MINE })] };
    await resendRecentDirectMessagesTo('bob', deps(rows));
    const sent = mockSeal.mock.calls.map((c) => new TextDecoder().decode(c[2] as Uint8Array));
    expect(sent).toHaveLength(2);
    expect(openNormalSealed(sent[0] ?? '', { senderId: 'me' })).toMatchObject({
      kind: 'open',
      body: 'm1',
    });
    expect(sent[1]).toBe('m2');
  } finally {
    mockGatedRooms.clear();
  }
});

it('같은 상대의 요청이 겹쳐 와도 한 번만 다시 보낸다', async () => {
  const d = deps({ bob: [row(1)] });
  await resendRecentDirectMessagesTo('bob', d);
  await resendRecentDirectMessagesTo('bob', d);
  expect(mockSeal).toHaveBeenCalledTimes(1);
});

it('하나도 못 보냈으면(망 끊김) 접는 창을 풀어 다음 신호에 다시 해 본다', async () => {
  const d = deps({ bob: [row(1)] });
  mockSeal.mockRejectedValueOnce(new Error('network'));
  await expect(resendRecentDirectMessagesTo('bob', d)).resolves.toBe(0);
  await expect(resendRecentDirectMessagesTo('bob', d)).resolves.toBe(1);
  expect(mockSeal).toHaveBeenCalledTimes(2);
});

it('앱 루트가 주입한 재료로 다시 보낸다 — 재료가 없으면(로그인 전) 아무것도 안 한다', async () => {
  await expect(resendRecentDirectTo('bob')).resolves.toBe(0);
  setDirectResendDepsProvider(() => null);
  await expect(resendRecentDirectTo('bob')).resolves.toBe(0);
  expect(mockSeal).not.toHaveBeenCalled();

  setDirectResendDepsProvider(() => deps({ bob: [row(1)] }));
  await expect(resendRecentDirectTo('bob')).resolves.toBe(1);
  expect(mockSeal).toHaveBeenCalledTimes(1);
});
