/**
 * 비밀방으로 초안 넘기기 — 메모리 1회용 전달함(설계서 v1.8 9절).
 */
import { chatDraftKey, useChatDraftStore } from '@/features/chats/chat-draft-store';
import {
  clearDraftHandoffs,
  DRAFT_HANDOFF_TTL_MS,
  finishDraftHandoff,
  putDraftHandoff,
  removeDraftHandoff,
  takeDraftHandoff,
} from '@/features/policy/send/draft-handoff';

const SOURCE = chatDraftKey('normal', 'bob');

beforeEach(() => {
  clearDraftHandoffs();
  useChatDraftStore.getState().clearAll();
});

function put(now = 1_000, text = '넘길 글') {
  putDraftHandoff({ peer: 'Bob', text, sourceKey: SOURCE, sourceSnapshot: text }, now);
}

it('한 번만 꺼낸다', () => {
  put();
  expect(takeDraftHandoff('bob', 2_000)).toMatchObject({ peer: 'Bob', text: '넘길 글' });
  expect(takeDraftHandoff('bob', 2_000)).toBeNull();
});

it('상대 id 대소문자는 가리지 않는다', () => {
  put();
  expect(takeDraftHandoff('BOB', 2_000)?.text).toBe('넘길 글');
});

it('2분이 지나면 버린다', () => {
  put(1_000);
  expect(takeDraftHandoff('bob', 1_000 + DRAFT_HANDOFF_TTL_MS + 1)).toBeNull();
  put(1_000);
  expect(takeDraftHandoff('bob', 1_000 + DRAFT_HANDOFF_TTL_MS)).not.toBeNull();
});

it('remove · clear 는 비운다', () => {
  put();
  removeDraftHandoff('BOB');
  expect(takeDraftHandoff('bob', 2_000)).toBeNull();
  put();
  clearDraftHandoffs();
  expect(takeDraftHandoff('bob', 2_000)).toBeNull();
});

it('번호를 주면 그 번호로 넣은 것만 거둔다 — 늦게 끝난 옛 시도가 새로 넣은 글을 지우지 않게', () => {
  const old = putDraftHandoff({
    peer: 'bob',
    text: '옛 글',
    sourceKey: SOURCE,
    sourceSnapshot: '',
  });
  // 같은 밀리초에 다시 넣어도 번호는 다르다.
  const next = putDraftHandoff({
    peer: 'Bob',
    text: '새 글',
    sourceKey: SOURCE,
    sourceSnapshot: '',
  });
  expect(next).not.toBe(old);
  removeDraftHandoff('bob', old);
  expect(takeDraftHandoff('bob')?.text).toBe('새 글');
  const again = putDraftHandoff({ peer: 'bob', text: '또', sourceKey: SOURCE, sourceSnapshot: '' });
  removeDraftHandoff('BOB', again);
  expect(takeDraftHandoff('bob')).toBeNull();
});

describe('finishDraftHandoff', () => {
  it('원래 방 초안이 그대로면 지운다', () => {
    useChatDraftStore.getState().setDraft(SOURCE, '넘길 글');
    put();
    finishDraftHandoff(takeDraftHandoff('bob', 2_000)!);
    expect(useChatDraftStore.getState().drafts[SOURCE]).toBeUndefined();
  });

  it('그사이 고쳤으면 남긴다', () => {
    useChatDraftStore.getState().setDraft(SOURCE, '넘길 글');
    put();
    useChatDraftStore.getState().setDraft(SOURCE, '넘길 글 그리고 더');
    finishDraftHandoff(takeDraftHandoff('bob', 2_000)!);
    expect(useChatDraftStore.getState().drafts[SOURCE]).toBe('넘길 글 그리고 더');
  });
});
