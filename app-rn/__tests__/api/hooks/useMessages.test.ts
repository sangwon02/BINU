import { act, renderHook, waitFor } from '@testing-library/react-native';

import {
  messagesKeys,
  useMessageHistory,
  useSendMediaMessage,
  useSendMessage,
} from '@/api/hooks/useMessages';

import { createQueryWrapper, okJson } from './test-query-client';

const validMessage = {
  message_id: '42',
  conversation_id: 'r_1a2b3c4d',
  kind: 'text',
  sender_user_id: 'alice',
  sender_display_name: 'Alice',
  text: 'hello',
  created_at: '2026-06-24T10:00:00+00:00',
};

describe('messagesKeys', () => {
  it('namespaces the history key by room', () => {
    expect(messagesKeys.history('r_1a2b3c4d')).toEqual(['messages', 'history', 'r_1a2b3c4d']);
  });
});

describe('useMessageHistory', () => {
  it('fetches the room history and drops malformed rows (per-item safeParse)', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(okJson([validMessage, { message_id: 99 /* wrong type, no required */ }]));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useMessageHistory('r_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toHaveLength(1);
    expect(result.current.data?.[0].message_id).toBe('42');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/conversations/r_1a2b3c4d/messages');
  });
});

describe('useSendMessage', () => {
  it('POSTs a text message with conversation_id, kind, text and local_id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(validMessage));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useSendMessage('r_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({ body: 'hello', localId: 'local-r_1a2b3c4d-1' });
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/messages');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({
      conversation_id: 'r_1a2b3c4d',
      kind: 'text',
      text: 'hello',
      local_id: 'local-r_1a2b3c4d-1',
    });
  });
});

describe('useSendMediaMessage', () => {
  it('POSTs a kind="media" message referencing media_url (이슈 #10)', async () => {
    const mediaMessage = { ...validMessage, kind: 'media', text: null, media_url: '/media/m1' };
    const fetchMock = jest.fn().mockResolvedValue(okJson(mediaMessage));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useSendMediaMessage('r_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({
        mediaUrl: '/media/m1',
        mimeType: 'image/jpeg',
        fileSize: 1234,
        localId: 'local-r_1a2b3c4d-1',
      });
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/messages');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({
      conversation_id: 'r_1a2b3c4d',
      kind: 'media',
      media_url: '/media/m1',
      mime_type: 'image/jpeg',
      file_size: 1234,
      local_id: 'local-r_1a2b3c4d-1',
    });
  });
});
