/**
 * 일반 단톡 모듈 보호(2026-11-02 · UI 방식) — 작성자마다 모듈 상태를 따로 보고 가린다. 보내는 쪽(훅 수정본도
 * 수정으로 싼다), 받는 쪽 표시(작성자별), 목록 미리보기, 작성자 상태 받기(방 단위 한 번), 가린 글 메뉴
 * ('나에게서 삭제' 만).
 */

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));
jest.mock('@/features/chats/text-composition', () => ({
  canCommitTextComposition: () => false,
  commitTextComposition: async () => null,
}));

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';

import { overlayLocalGroupActivity } from '@/api/hooks/useConversations';
import type { ConversationSummary } from '@/api/schemas/conversations';
import { SignalMessageActionMenu } from '@/features/chats/components/signal-message-action-menu';
import { hiddenMessageLabel, listPreviewText } from '@/features/chats/list-preview-text';
import { decodeEditBodyText, encodeEditBodyText } from '@/features/chats/message-edit';
import { encodeEditBodyText as encodeEditSentinel } from '@/features/chats/normal-edit-body-codec';
import { protectOutgoingBody } from '@/features/chats/normal-gate-outgoing';
import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
import {
  isSealedBodyText,
  openNormalSealed,
  sealNormalBody,
} from '@/features/chats/normal-sealed-envelope';
import { presentSummaryPreview } from '@/features/chats/normal-sealed-present';
import { useAuthorsModuleAttached } from '@/features/chats/use-authors-module-attached';
import { presentGroupRows } from '@/features/chats/use-normal-group';
import {
  PEER_MODULE_SCOPE,
  usePeerModulePresenceStore,
} from '@/features/module/option-b/peer-module-presence';

const G = 'g_' + 'a'.repeat(64);

function sealed(author: string, inner: string): string {
  return sealNormalBody({
    authorId: author,
    kind: 'msg',
    targetId: '',
    quoteSenderId: author,
    inner,
  });
}

function groupRow(
  id: string,
  senderId: string,
  bodyText: string | null,
  ts = 1,
): NormalGroupMessage {
  return { messageId: id, groupId: G, senderId, bodyText, timestamp: ts, status: 'delivered' };
}

beforeEach(() => {
  mockRequest.mockReset();
  usePeerModulePresenceStore.getState().reset();
});

describe('보내는 쪽', () => {
  it('훅 수정본(\\x1EEDIT\\x1E)도 수정으로 싼다 — 받는 쪽에 새 말풍선이 생기지 않게', () => {
    const wire = protectOutgoingBody(encodeEditSentinel('m1', '고친 글'), 'alice');
    const opened = openNormalSealed(wire, { senderId: 'alice' });
    expect(opened).toMatchObject({ kind: 'open', sealed: { kind: 'edit', targetId: 'm1' } });
    if (opened.kind !== 'open') throw new Error('not opened');
    expect(decodeEditBodyText(opened.body)).toMatchObject({
      targetId: 'm1',
      authorId: 'alice',
      text: '고친 글',
    });
  });
});

describe('봉투에 원래 글을 읽히는 꼴로 담지 않는다 (2026-11-03)', () => {
  it('옛 앱이 저장 원문을 그대로 그려도(길게 누르기 미리보기) 원래 글이 보이지 않고, 새 앱은 그대로 연다', () => {
    const raw = sealed('bob', '안녕 비밀 hello');
    expect(raw).not.toContain('안녕 비밀');
    expect(raw).not.toContain('hello');
    const opened = openNormalSealed(raw, { senderId: 'bob' });
    expect(opened).toEqual(expect.objectContaining({ kind: 'open', body: '안녕 비밀 hello' }));
  });

  it('b 가 base64 가 아니면 깨진 글이다', () => {
    const raw = sealed('bob', 'x').replace(/"b":"[^"]*"/, '"b":"%%%"');
    expect(openNormalSealed(raw, { senderId: 'bob' }).kind).toBe('broken');
  });
});

describe('받는 쪽 — 작성자마다 따로', () => {
  it('모듈이 붙은 작성자 · 내 글만 보이고, 나머지 보호 글은 가린다', () => {
    const rows = [
      groupRow('b1', 'bob', sealed('bob', '밥 먹자')),
      groupRow('c1', 'carol', sealed('carol', '비밀')),
      groupRow('a1', 'alice', sealed('alice', '내 글')),
      groupRow('d1', 'dave', '보통 글'),
    ];
    const shown = presentGroupRows(rows, 'Alice', new Set(['bob']));
    expect(shown[0]).toMatchObject({
      bodyText: '밥 먹자',
      protectedAuthor: true,
      sealedKind: 'msg',
    });
    expect(shown[0]?.lockedByAuthorId).toBeUndefined();
    expect(shown[1]).toMatchObject({
      bodyText: null,
      lockedByAuthorId: 'carol',
      protectedAuthor: true,
    });
    expect(shown[2]).toMatchObject({ bodyText: '내 글', protectedAuthor: true });
    expect(shown[3]).toEqual(rows[3]);
    expect(shown[3]?.protectedAuthor).toBeUndefined();
  });

  it('남의 보호 글을 옮겨 붙이면(봉투 작성자 ≠ 보낸 사람) 깨진 글이다', () => {
    const [shown] = presentGroupRows(
      [groupRow('x1', 'carol', sealed('bob', '옮긴 글'))],
      'alice',
      new Set(['bob', 'carol']),
    );
    expect(shown).toMatchObject({ bodyText: null, sealedBroken: true, protectedAuthor: true });
  });
});

describe('목록 미리보기', () => {
  it('마지막 글이 보호 글이면 수정 글을 얹지 않고 원문 + 작성자를 넘긴다', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    await dao.upsertGroupMeta({
      groupId: G,
      groupName: 'x',
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    const raw = sealed('bob', '안녕');
    await dao.insertMessage(groupRow('m1', 'bob', raw, 10));
    const [summary] = await dao.loadAllGroupSummaries();
    expect(summary?.lastMessagePreview).toBe(raw);
    expect(summary?.sealedPreview?.last).toMatchObject({ messageId: 'm1', senderId: 'bob' });
    expect(presentSummaryPreview(summary!, () => false)).toBe(raw);
    expect(presentSummaryPreview(summary!, (a) => a === 'bob')).toBe('안녕');
  });

  it('보통 원본 + 보호 수정본 — 작성자 모듈이 떨어져 있으면 고친 글을 보이지 않는다', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    await dao.upsertGroupMeta({
      groupId: G,
      groupName: 'x',
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    await dao.insertMessage(groupRow('m1', 'bob', '옛 글', 10));
    const editWire = protectOutgoingBody(
      encodeEditBodyText({ messageId: 'm1', senderId: 'bob' }, '옛 글', '고친 글'),
      'bob',
    );
    await dao.insertMessage(groupRow('e1', 'bob', editWire, 11));
    const [summary] = await dao.loadAllGroupSummaries();
    expect(summary?.sealedPreview?.edit).not.toBeNull();
    expect(isSealedBodyText(presentSummaryPreview(summary!, () => false))).toBe(true);
    expect(presentSummaryPreview(summary!, (a) => a === 'bob')).toContain('고친 글');
  });

  it('목록 행 — 못 열면 "가려진 메시지", 열려도 검색에 쓰지 않게 표시한다', () => {
    const at = Date.parse('2026-11-02T10:00:00Z');
    const raw = sealed('bob', '안녕');
    const server: ConversationSummary[] = [
      {
        conversation_id: G,
        type: 'group',
        participant_user_ids: [],
        last_message_preview: '서버 미리보기',
        last_message_at: '2026-11-02T09:00:00Z',
        unread_count: 0,
      } as ConversationSummary,
    ];
    const local = [
      {
        groupId: G,
        lastMessagePreview: raw,
        lastMessageAt: at,
        sealedPreview: {
          last: { messageId: 'm1', senderId: 'bob', recipientId: '', bodyText: raw },
          edit: null,
        },
      },
    ];
    const locked = overlayLocalGroupActivity(server, local, [], () => false)[0];
    expect(listPreviewText(locked?.last_message_preview ?? null)).toBe(hiddenMessageLabel());
    expect(locked?.protected_preview).toBe(true);
    const open = overlayLocalGroupActivity(server, local, [], (a) => a === 'bob')[0];
    expect(open?.last_message_preview).toBe('안녕');
    expect(open?.protected_preview).toBe(true);
  });
});

describe('작성자 모듈 상태 — 방 단위로 한 번에', () => {
  const AUTHORS = ['bob', 'carol'] as const;

  it('서버의 방 멤버 상태로 붙은 작성자를 안다 (친구가 아니어도)', async () => {
    mockRequest.mockResolvedValue({ states: { bob: 'attached', carol: 'detached', alice: null } });
    const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
    await waitFor(() => expect(result.current.has('bob')).toBe(true));
    expect(result.current.has('carol')).toBe(false);
    // 방을 나간 작성자도 받도록 보호 글 작성자를 함께 넘긴다(2026-11-03).
    expect(mockRequest).toHaveBeenCalledWith(
      `/conversations/${G}/module-states`,
      expect.objectContaining({ query: { authors: 'bob,carol' } }),
    );
  });

  it('서버 값보다 나중에 온 실시간 뗌 신호가 이긴다', async () => {
    mockRequest.mockResolvedValue({ states: { bob: 'attached' } });
    const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
    await waitFor(() => expect(result.current.has('bob')).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      usePeerModulePresenceStore
        .getState()
        .apply({ authorId: 'bob', peerIds: [], attached: false, scope: PEER_MODULE_SCOPE.device });
    });
    expect(result.current.has('bob')).toBe(false);
  });

  it('못 받으면(옛 서버) 모른다 — 가린다', async () => {
    mockRequest.mockRejectedValue(new Error('404'));
    const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
    await waitFor(() => expect(mockRequest).toHaveBeenCalled());
    expect(result.current.size).toBe(0);
  });

  describe('실패 · 순서 뒤집힘 (2026-11-02 검토)', () => {
    const flush = async () => {
      await act(async () => {
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      });
    };
    function deferred<T>() {
      let resolve!: (v: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    const poll = async () => {
      await act(async () => {
        jest.advanceTimersByTime(5_000);
      });
      await flush();
    };

    it('조회가 한 번 실패해도 깜빡이지 않고, 계속 실패하면 가린다 (2026-12-11)', async () => {
      mockRequest.mockResolvedValueOnce({ states: { bob: 'attached' } });
      const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
      await flush();
      mockRequest.mockRejectedValue(new Error('network'));
      await poll();
      expect(result.current.has('bob')).toBe(true);
      for (let i = 0; i < 3; i += 1) await poll();
      expect(result.current.has('bob')).toBe(false);
    });

    it('실시간으로 붙음을 봤어도 서버가 모르거나 답에 없으면 가리고, 실패해도 되살리지 않는다 (2026-12-11)', async () => {
      for (const authorId of AUTHORS) {
        usePeerModulePresenceStore
          .getState()
          .apply({ authorId, peerIds: [], attached: true, scope: PEER_MODULE_SCOPE.device });
      }
      mockRequest.mockResolvedValueOnce({ states: { bob: 'attached', carol: 'attached' } });
      const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
      await flush();
      expect(result.current.size).toBe(2);
      mockRequest.mockResolvedValueOnce({ states: { bob: null } });
      await poll();
      expect(result.current.size).toBe(0);
      mockRequest.mockRejectedValue(new Error('network'));
      for (let i = 0; i < 5; i += 1) {
        await poll();
        expect(result.current.size).toBe(0);
      }
    });

    it('앞 요청이 안 끝났으면 다음 폴링에서 또 보내지 않는다 — 시간 제한을 걸어 보낸다 (2026-11-03)', async () => {
      const first = deferred<unknown>();
      mockRequest.mockReturnValueOnce(first.promise);
      mockRequest.mockResolvedValue({ states: { bob: 'detached' } });
      const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
      await flush();
      expect(mockRequest).toHaveBeenCalledTimes(1);
      expect(mockRequest).toHaveBeenCalledWith(
        `/conversations/${G}/module-states`,
        expect.objectContaining({ timeoutMs: 10_000 }),
      );
      first.resolve({ states: { bob: 'attached' } });
      await flush();
      expect(result.current.has('bob')).toBe(true);
      await act(async () => {
        jest.advanceTimersByTime(5_000);
      });
      await flush();
      expect(mockRequest).toHaveBeenCalledTimes(2);
      expect(result.current.has('bob')).toBe(false);
    });

    it('응답을 기다리는 사이 온 실시간 뗌 신호가 그 응답보다 이긴다', async () => {
      const pending = deferred<unknown>();
      mockRequest.mockReturnValueOnce(pending.promise);
      const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
      await act(async () => {
        jest.advanceTimersByTime(10);
        usePeerModulePresenceStore.getState().apply({
          authorId: 'bob',
          peerIds: [],
          attached: false,
          scope: PEER_MODULE_SCOPE.device,
        });
      });
      pending.resolve({ states: { bob: 'attached' } });
      await flush();
      expect(result.current.has('bob')).toBe(false);
    });

    it('폴링 · 실시간 신호에도 붙은 작성자가 그대로면 같은 Set 이다 — 단톡 줄을 다시 만들지 않게', async () => {
      mockRequest.mockResolvedValue({ states: { bob: 'attached', carol: 'detached' } });
      const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, true));
      await flush();
      const first = result.current;
      expect(first.has('bob')).toBe(true);
      await act(async () => {
        jest.advanceTimersByTime(5_000);
      });
      await flush();
      await act(async () => {
        usePeerModulePresenceStore.getState().apply({
          authorId: 'carol',
          peerIds: [],
          attached: false,
          scope: PEER_MODULE_SCOPE.device,
        });
      });
      expect(result.current).toBe(first);
    });
  });

  it('꺼져 있으면(남의 보호 글 없음 · 비밀 단톡) 묻지 않는다', async () => {
    const { result } = await renderHook(() => useAuthorsModuleAttached(G, AUTHORS, false));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
    const first = result.current;
    await act(async () => {
      usePeerModulePresenceStore
        .getState()
        .apply({ authorId: 'bob', peerIds: [], attached: true, scope: PEER_MODULE_SCOPE.device });
    });
    expect(result.current).toBe(first);
  });
});

describe("가린 글 메뉴 — '나에게서 삭제' 만", () => {
  it('공감 · 댓글 없이 나에게서 삭제만 뜨고, 누르면 그 글을 이 기기에서 지운다', async () => {
    const target = { messageId: 'c1', senderId: 'carol', bodyText: null };
    const onDeleteSelf = jest.fn();
    const view = await render(
      <SignalMessageActionMenu
        target={target}
        onClose={() => undefined}
        mine={false}
        myReaction={null}
        onPickReaction={() => undefined}
        onDeleteSelf={onDeleteSelf}
        onDeleteAll={() => undefined}
        onComment={() => undefined}
        veiled
        testIDPrefix="v"
      />,
    );
    expect(view.queryByText('Reactions')).toBeNull();
    expect(view.queryByTestId('v-comment')).toBeNull();
    expect(view.queryByTestId('v-delete-all')).toBeNull();
    await act(async () => {
      fireEvent.press(view.getByTestId('v-delete-self'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('v-delete-self-confirm'));
    });
    expect(onDeleteSelf).toHaveBeenCalledWith(target);
  });
});
