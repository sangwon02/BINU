/**
 * 일반 채팅 메시지 수정(2026-10-31) — 수정 봉투 코덱 · 고칠 수 있는 본문 판정 · 1:1/단톡 store 의
 * `editMessageText`(작성자 · 방 · 미디어 검증).
 */

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(),
  deleteDatabaseAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

import {
  decodeEditBodyText,
  encodeEditBodyText,
  isEditBodyText,
} from '@/features/chats/normal-edit-body-codec';
import { isEditableNormalBody } from '@/features/chats/normal-message-editable';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { createNormalGroupStore } from '@/features/chats/normal-group-store';
import { InMemoryNormalMessageDao } from '@/features/chats/normal-message-db';
import { createNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { buildStickerBody } from '@/features/stickers/sticker-body';

describe('수정 봉투 코덱', () => {
  it('원래 메시지 id 와 새 본문을 그대로 돌려준다', () => {
    const wire = encodeEditBodyText('abc123', '고친 글');
    expect(isEditBodyText(wire)).toBe(true);
    expect(decodeEditBodyText(wire)).toEqual({ targetId: 'abc123', text: '고친 글' });
  });

  it('평범한 글 · 깨진 봉투 · 빈 본문은 null', () => {
    expect(decodeEditBodyText('그냥 글')).toBeNull();
    expect(decodeEditBodyText('\x1EEDIT\x1E{oops')).toBeNull();
    expect(decodeEditBodyText(encodeEditBodyText('abc', '   '))).toBeNull();
    expect(decodeEditBodyText(encodeEditBodyText('', '글'))).toBeNull();
  });
});

describe('isEditableNormalBody', () => {
  it('평범한 글만 고칠 수 있다', () => {
    expect(isEditableNormalBody('안녕')).toBe(true);
    expect(isEditableNormalBody('')).toBe(false);
    expect(isEditableNormalBody(null)).toBe(false);
    expect(
      isEditableNormalBody(
        encodeReplyBodyText({ messageId: 'm', senderId: 'a', snippet: 's' }, '답장'),
      ),
    ).toBe(false);
    expect(isEditableNormalBody(encodeEditBodyText('m', '글'))).toBe(false);
    // 미디어 봉투는 접두로만 가린다(`isMediaBodyText`) — 본문 내용은 상관없다.
    expect(isEditableNormalBody('\x1EMEDIA\x1E{}')).toBe(false);
    expect(
      isEditableNormalBody(
        buildStickerBody({ pack: 'masticon', id: 'lime-1', tint: 'lime' }, '라임'),
      ),
    ).toBe(false);
    expect(isEditableNormalBody('🙂')).toBe(true);
  });
});

describe('1:1 store · editMessageText', () => {
  async function setup() {
    const dao = new InMemoryNormalMessageDao();
    await dao.open();
    const store = createNormalSignalMessageStore({ now: () => 1 });
    store.getState().bind(dao);
    await store.getState().appendMessage({
      messageId: 'm1',
      conversationId: 'peer',
      senderId: 'me',
      recipientId: 'peer',
      bodyText: '처음 글',
      timestamp: 1,
      status: 'sent',
    });
    await store.getState().loadConversation('peer');
    return store;
  }

  it('작성자가 고치면 화면 본문이 바뀐다', async () => {
    const store = await setup();
    await expect(store.getState().editMessageText('m1', 'me', '고친 글')).resolves.toBe(true);
    expect(store.getState().messagesByConversation.get('peer')?.[0]?.bodyText).toBe('고친 글');
  });

  it('남이 보낸 수정 봉투는 내 메시지를 못 바꾼다', async () => {
    const store = await setup();
    await expect(store.getState().editMessageText('m1', 'peer', '가짜')).resolves.toBe(false);
    expect(store.getState().messagesByConversation.get('peer')?.[0]?.bodyText).toBe('처음 글');
  });

  it('없는 메시지는 false', async () => {
    const store = await setup();
    await expect(store.getState().editMessageText('nope', 'me', '글')).resolves.toBe(false);
  });
});

describe('단톡 store · editMessageText', () => {
  async function setup() {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    const store = createNormalGroupStore({ now: () => 1 });
    store.getState().bind(dao);
    await store.getState().appendMessage({
      messageId: 'g1',
      groupId: 'g_a',
      senderId: 'me',
      bodyText: '처음 글',
      timestamp: 1,
      status: 'sent',
    });
    await store.getState().loadGroup('g_a');
    return store;
  }

  it('같은 방 · 같은 작성자면 바뀐다', async () => {
    const store = await setup();
    await expect(store.getState().editMessageText('g_a', 'g1', 'me', '고친 글')).resolves.toBe(
      true,
    );
    expect(store.getState().messagesByGroup.get('g_a')?.[0]?.bodyText).toBe('고친 글');
  });

  it('다른 방 id · 다른 작성자로는 못 바꾼다', async () => {
    const store = await setup();
    await expect(store.getState().editMessageText('g_b', 'g1', 'me', '가짜')).resolves.toBe(false);
    await expect(store.getState().editMessageText('g_a', 'g1', 'bob', '가짜')).resolves.toBe(false);
    expect(store.getState().messagesByGroup.get('g_a')?.[0]?.bodyText).toBe('처음 글');
  });
});
