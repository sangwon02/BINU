/**
 * 비밀방 입력창이 넘겨받은 초안을 채운다 — 채우기만(보내지 않음), 받은 뒤에야 원래 방 초안을 지운다.
 */
import { act, renderHook } from '@testing-library/react-native';

import { chatDraftKey, useChatDraft, useChatDraftStore } from '@/features/chats/chat-draft-store';
import { clearDraftHandoffs, putDraftHandoff } from '@/features/policy/send/draft-handoff';
import { useDraftHandoff } from '@/features/policy/send/use-draft-handoff';

const SOURCE = chatDraftKey('normal', 'bob');
const TARGET = chatDraftKey('secret', 'sd_room');

function useSecretComposer(peer: string) {
  const [text, setText] = useChatDraft(TARGET);
  useDraftHandoff(peer, text, setText);
  return text;
}

beforeEach(() => {
  clearDraftHandoffs();
  useChatDraftStore.getState().clearAll();
});

it('빈 입력창이면 넘긴 글로 채우고, 그다음 원래 방 초안을 지운다', async () => {
  useChatDraftStore.getState().setDraft(SOURCE, '비번 qwer1234');
  putDraftHandoff({
    peer: 'bob',
    text: '비번 qwer1234',
    sourceKey: SOURCE,
    sourceSnapshot: '비번 qwer1234',
  });
  const { result } = await renderHook(() => useSecretComposer('bob'));
  expect(result.current).toBe('비번 qwer1234');
  expect(useChatDraftStore.getState().drafts[SOURCE]).toBeUndefined();
});

it('쓰던 글이 있으면 줄을 바꿔 뒤에 붙인다', async () => {
  useChatDraftStore.getState().setDraft(TARGET, '먼저 쓴 글');
  putDraftHandoff({ peer: 'bob', text: '넘긴 글', sourceKey: SOURCE, sourceSnapshot: '' });
  const { result } = await renderHook(() => useSecretComposer('bob'));
  expect(result.current).toBe('먼저 쓴 글\n넘긴 글');
});

it('상대를 아직 모르면 기다렸다가 알게 되면 받는다 — 한 번만', async () => {
  putDraftHandoff({ peer: 'bob', text: '넘긴 글', sourceKey: SOURCE, sourceSnapshot: '' });
  const { result, rerender } = await renderHook(
    ({ peer }: { peer: string }) => useSecretComposer(peer),
    { initialProps: { peer: '' } },
  );
  expect(result.current).toBe('');
  await rerender({ peer: 'bob' });
  expect(result.current).toBe('넘긴 글');
  await act(async () => useChatDraftStore.getState().setDraft(TARGET, ''));
  await rerender({ peer: 'bob' });
  expect(result.current).toBe('');
});

it('넘긴 게 없으면 아무것도 하지 않는다', async () => {
  useChatDraftStore.getState().setDraft(SOURCE, '원래 글');
  const { result } = await renderHook(() => useSecretComposer('bob'));
  expect(result.current).toBe('');
  expect(useChatDraftStore.getState().drafts[SOURCE]).toBe('원래 글');
});
