/**
 * 방별 입력창 임시 저장 — 보내지 않은 글을 방을 나갔다 들어와도 이어 쓴다.
 *
 * 화면(스레드)은 나갈 때 unmount 되므로, 글이 남으려면 화면 밖 저장소에 있어야 한다.
 * 방마다 · 방 종류마다 따로 저장되고, 나가기 · 폭파 · 로그아웃 때 지워진다.
 */

import { act, renderHook } from '@testing-library/react-native';

import { chatDraftKey, useChatDraft, useChatDraftStore } from '@/features/chats/chat-draft-store';

const ROOM_A = 'u7k2m9p4q1x8z';
const ROOM_B = `g_${'b'.repeat(32)}`;

beforeEach(() => useChatDraftStore.getState().clearAll());

describe('useChatDraftStore', () => {
  it('방마다 따로 저장한다', () => {
    const { setDraft } = useChatDraftStore.getState();
    setDraft(chatDraftKey('normal', ROOM_A), '안녕');
    setDraft(chatDraftKey('group', ROOM_B), '회의는 3시');

    const { drafts } = useChatDraftStore.getState();
    expect(drafts[chatDraftKey('normal', ROOM_A)]).toBe('안녕');
    expect(drafts[chatDraftKey('group', ROOM_B)]).toBe('회의는 3시');
  });

  it('같은 id 라도 방 종류가 다르면 섞이지 않는다', () => {
    useChatDraftStore.getState().setDraft(chatDraftKey('normal', ROOM_A), '일반방 글');

    expect(useChatDraftStore.getState().drafts[chatDraftKey('secret', ROOM_A)]).toBeUndefined();
  });

  it('빈 글이 되면 저장에서 뺀다', () => {
    const key = chatDraftKey('normal', ROOM_A);
    const { setDraft } = useChatDraftStore.getState();
    setDraft(key, '보낼 글');
    setDraft(key, '');

    expect(key in useChatDraftStore.getState().drafts).toBe(false);
  });

  it('clearRoom 은 그 방의 글만 종류와 상관없이 지운다', () => {
    const { setDraft, clearRoom } = useChatDraftStore.getState();
    setDraft(chatDraftKey('normal', ROOM_A), '일반');
    setDraft(chatDraftKey('secret', ROOM_A), '비밀');
    setDraft(chatDraftKey('group', ROOM_B), '그룹');

    clearRoom(ROOM_A);

    expect(useChatDraftStore.getState().drafts).toEqual({
      [chatDraftKey('group', ROOM_B)]: '그룹',
    });
  });

  it('clearAll 은 전부 지운다 (로그아웃)', () => {
    const { setDraft, clearAll } = useChatDraftStore.getState();
    setDraft(chatDraftKey('normal', ROOM_A), '일반');
    setDraft(chatDraftKey('secret-group', ROOM_B), '비밀 그룹');

    clearAll();

    expect(useChatDraftStore.getState().drafts).toEqual({});
  });
});

describe('useChatDraft', () => {
  it('화면이 내려갔다 다시 올라와도 쓰던 글이 남아 있다', async () => {
    const key = chatDraftKey('secret', ROOM_A);
    const first = await renderHook(() => useChatDraft(key));
    await act(async () => {
      first.result.current[1]('쓰다 만 글');
    });
    await first.unmount();

    const second = await renderHook(() => useChatDraft(key));
    expect(second.result.current[0]).toBe('쓰다 만 글');
  });

  it('다른 방은 빈 입력창으로 시작한다', async () => {
    useChatDraftStore.getState().setDraft(chatDraftKey('normal', ROOM_A), '다른 방 글');

    const { result } = await renderHook(() => useChatDraft(chatDraftKey('normal', ROOM_B)));
    expect(result.current[0]).toBe('');
  });

  it('setter 는 리렌더해도 같은 함수다', async () => {
    const { result, rerender } = await renderHook(() =>
      useChatDraft(chatDraftKey('group', ROOM_B)),
    );
    const before = result.current[1];
    await act(async () => {
      result.current[1]('a');
    });
    await rerender({});
    expect(result.current[1]).toBe(before);
  });
});
