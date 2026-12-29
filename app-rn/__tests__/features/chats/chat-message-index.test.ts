import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { buildChatMessageIndex } from '@/features/chats/chat-message-index';
import { matchConversations } from '@/features/chats/chat-search-model';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { useRoomLockStore } from '@/features/chats/room-lock-store';

/**
 * 채팅 검색의 내용 색인 — 스펙 "채팅 내용 기반 검색".
 *
 * ⚠️ 여기서 지키는 핵심은 **무엇을 안 읽는가**다. 비밀방과 비밀번호가 걸린 방의 본문이
 * 색인에 들어가면 검색 결과로 새어 나오고, 그 방들이 요구하는 게이트(모듈 · 비밀번호)가
 * 무의미해진다. 미리보기 시트와 **같은 판정**을 쓰는지까지 본다.
 */

// `mock` 접두가 필수다 — jest.mock 팩토리는 그 이름만 밖에서 끌어다 쓸 수 있다.
const mockLoadPreviewSource = jest.fn();

jest.mock('@/features/chats/use-chat-preview', () => ({
  ...jest.requireActual('@/features/chats/use-chat-preview'),
  loadPreviewSource: (row: unknown) => mockLoadPreviewSource(row),
}));

function row(over: Partial<ChatRow> = {}): ChatRow {
  const base = {
    id: 'r_1',
    title: '방',
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: 'bob',
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  };
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

function messages(...bodies: (string | null)[]) {
  return bodies.map((bodyText, i) => ({
    messageId: `m${i}`,
    senderId: 'bob',
    bodyText,
    timestamp: i,
  }));
}

beforeEach(() => {
  mockLoadPreviewSource.mockReset();
  useRoomLockStore.setState({ locked: {}, hydrated: true });
});

describe('buildChatMessageIndex', () => {
  it('보호 글(모듈 보호)은 색인하지 않고, 보호 수정본이 가린 평문 원본도 빼 버린다 (2026-11-01)', async () => {
    const seal = (_id: string, kind: 'msg' | 'edit', target = '') =>
      sealNormalBody({
        authorId: 'bob',
        kind,
        targetId: target,
        quoteSenderId: 'bob',
        inner: '비밀',
      });
    mockLoadPreviewSource.mockResolvedValue([
      { messageId: 'p', senderId: 'bob', bodyText: '고치기 전 평문', timestamp: 1 },
      { messageId: 'q', senderId: 'bob', bodyText: '다른 평문', timestamp: 2 },
      { messageId: 's', senderId: 'bob', bodyText: seal('s', 'msg'), timestamp: 3 },
      { messageId: 'e', senderId: 'bob', bodyText: seal('e', 'edit', 'p'), timestamp: 4 },
    ]);
    const index = await buildChatMessageIndex([row()]);
    expect(index.r_1?.map((m) => m.bodyText)).toEqual(['다른 평문']);
  });

  it('일반방의 로컬 대화를 방 id 로 담는다', async () => {
    mockLoadPreviewSource.mockResolvedValue(messages('안녕', '반가워'));

    const index = await buildChatMessageIndex([row()]);

    expect(index.r_1?.map((m) => m.bodyText)).toEqual(['안녕', '반가워']);
  });

  it('비밀방은 **읽지도 않는다** (fail-closed)', async () => {
    await buildChatMessageIndex([row({ id: 'sd_1', isSecret: true })]);

    expect(mockLoadPreviewSource).not.toHaveBeenCalled();
  });

  it('비밀번호가 걸린 방도 읽지 않는다', async () => {
    useRoomLockStore.getState().setLocked('r_1', true);

    await buildChatMessageIndex([row()]);

    expect(mockLoadPreviewSource).not.toHaveBeenCalled();
  });

  it('본문 없는 미디어 메시지는 담지 않는다 — 훑을 글자가 없다', async () => {
    mockLoadPreviewSource.mockResolvedValue(messages(null, '사진 봤어'));

    const index = await buildChatMessageIndex([row()]);

    expect(index.r_1?.map((m) => m.bodyText)).toEqual(['사진 봤어']);
  });

  it('방당 상한을 넘기면 **최근** 쪽을 남긴다', async () => {
    mockLoadPreviewSource.mockResolvedValue(messages('a', 'b', 'c'));

    const index = await buildChatMessageIndex([row()], 2);

    expect(index.r_1?.map((m) => m.bodyText)).toEqual(['b', 'c']);
  });

  it('한 방을 못 읽어도 나머지 방은 색인된다', async () => {
    mockLoadPreviewSource.mockImplementation((target: ChatRow) =>
      target.id === 'bad' ? Promise.reject(new Error('db')) : Promise.resolve(messages('멀쩡')),
    );

    const index = await buildChatMessageIndex([row({ id: 'bad' }), row({ id: 'ok' })]);

    expect(index.bad).toBeUndefined();
    expect(index.ok?.map((m) => m.bodyText)).toEqual(['멀쩡']);
  });

  it('고친 메시지는 지금 글만 담는다 — 고치기 전 글로는 안 걸린다 (2026-10-31)', async () => {
    mockLoadPreviewSource.mockResolvedValue([
      { messageId: 'm1', senderId: 'bob', bodyText: 'helo', timestamp: 1 },
      {
        messageId: 'e1',
        senderId: 'bob',
        bodyText: encodeEditBodyText({ messageId: 'm1', senderId: 'bob' }, 'helo', 'hello'),
        timestamp: 2,
      },
    ]);

    const index = await buildChatMessageIndex([row()]);

    expect(index.r_1?.map((m) => m.bodyText)).toEqual(['hello']);
    const summary = {
      conversation_id: 'r_1',
      title: '방',
      type: 'normal',
    } as unknown as Parameters<typeof matchConversations>[0][number];
    expect(matchConversations([summary], 'helo', { includeSecret: false, index })).toEqual([]);
    expect(
      matchConversations([summary], 'hello', { includeSecret: false, index }).map((m) => m.snippet),
    ).toEqual(['hello']);
  });
});
