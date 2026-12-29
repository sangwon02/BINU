/**
 * `useTransferOwner` · 서버 실물 응답으로 성공 처리되는지 고정한다.
 *
 * 서버 `transfer_group_owner` 는 `{ status: 'transferred', owner_username }` 만 돌려준다.
 * 예전 훅은 이 응답을 방 요약(`conversationSummarySchema`)으로 파싱해서, 서버에서 위임이
 * 끝났는데도 ZodError 로 실패 처리했다 — 호출부 onSuccess(그룹 상태 신호 · 대화로 복귀)가
 * 하나도 안 돌고 목록 · 왕관이 옛 방장 그대로 남았다.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { useTransferOwner } from '@/api/hooks/useGroups';
import type { ConversationSummary } from '@/api/schemas/conversations';

import { createQueryWrapper, createTestQueryClient, okJson } from './test-query-client';

const room: ConversationSummary = {
  conversation_id: 'g_room',
  type: 'group',
  participant_user_ids: ['alice', 'bob'],
  unread_count: 0,
  owner_username: 'alice',
  my_role: 'owner',
};

it('treats the server transfer response as success and updates the list cache', async () => {
  const fetchMock = jest
    .fn()
    .mockResolvedValue(okJson({ status: 'transferred', owner_username: 'bob' }));
  global.fetch = fetchMock as unknown as typeof fetch;
  const client = createTestQueryClient();
  client.setQueryData<ConversationSummary[]>(['conversations', 'all'], [room]);
  const onSuccess = jest.fn();

  const { result } = await renderHook(() => useTransferOwner('g_room'), {
    wrapper: createQueryWrapper(client),
  });
  await act(async () => result.current.mutate({ newOwnerUsername: 'bob' }, { onSuccess }));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toContain('/conversations/g_room/owner');
  const cached = client.getQueryData<ConversationSummary[]>(['conversations', 'all']);
  expect(cached?.[0]).toMatchObject({ owner_username: 'bob', my_role: 'member' });
});
