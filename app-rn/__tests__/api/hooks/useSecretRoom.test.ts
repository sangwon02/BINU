import { act, renderHook, waitFor } from '@testing-library/react-native';

import { ApiRequestError } from '@/api/client';
import {
  secretRoomKeys,
  useBlastSecretRoom,
  useConversationPolicy,
  usePerSenderKey,
  useSecretKeyMeta,
  useUpdateConversationPolicy,
} from '@/api/hooks/useSecretRoom';

import { createQueryWrapper, errJson, okJson } from './test-query-client';

import policyFixture from '../fixtures/rest/conversation_policy.json';
import secretKeyFixture from '../fixtures/rest/secret_key_meta.json';
import perSenderKeyFixture from '../fixtures/rest/per_sender_key.json';
import blastFixture from '../fixtures/rest/blast.json';

describe('secretRoomKeys', () => {
  it('produces stable, namespaced keys', () => {
    expect(secretRoomKeys.policy('r_x')).toEqual(['conversations', 'policy', 'r_x']);
    expect(secretRoomKeys.secretKeyMeta('r_x')).toEqual([
      'conversations',
      'secret-key-meta',
      'r_x',
    ]);
    expect(secretRoomKeys.perSenderKey('r_x', 'alice')).toEqual([
      'conversations',
      'per-sender-key',
      'r_x',
      'alice',
    ]);
  });
});

describe('useConversationPolicy', () => {
  it('fetches and parses the policy', async () => {
    global.fetch = jest.fn().mockResolvedValue(okJson(policyFixture)) as unknown as typeof fetch;
    const { result } = await renderHook(() => useConversationPolicy('r_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.screen_lock_required).toBe(true);
  });
});

describe('useUpdateConversationPolicy', () => {
  it('PUTs the policy body to the policy path', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(policyFixture));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result } = await renderHook(() => useUpdateConversationPolicy('r_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({
        disappearing_enabled: true,
        default_disappear_after_sec: 3600,
        read_receipt_enabled: true,
        tap_to_reveal_enabled: false,
        screen_lock_required: true,
        block_capture: true,
        block_download: false,
      });
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/conversations/r_1a2b3c4d/policy');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body).disappearing_enabled).toBe(true);
  });
});

describe('useSecretKeyMeta', () => {
  it('fetches and parses secret-key metadata', async () => {
    global.fetch = jest.fn().mockResolvedValue(okJson(secretKeyFixture)) as unknown as typeof fetch;
    const { result } = await renderHook(() => useSecretKeyMeta('r_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.wrapped_room_key_for_me).toBe('V1JBUF9TRU5ERVI=');
  });
});

describe('usePerSenderKey (fail-closed context gate)', () => {
  it('returns the wrap on success', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(okJson(perSenderKeyFixture)) as unknown as typeof fetch;
    const { result } = await renderHook(() => usePerSenderKey('r_1a2b3c4d', 'alice'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.wrapped_for_me).toBe('V1JBUF9GT1JfTUU=');
  });

  it.each([
    [403, 'sender is module_off; wrap blocked'],
    [404, 'per-sender key not found'],
    [410, 'per-sender wrap unavailable for viewer'],
  ])('surfaces a %s as ApiRequestError with that status', async (status, detail) => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(errJson(status as number, detail as string)) as unknown as typeof fetch;
    const { result } = await renderHook(() => usePerSenderKey('r_1a2b3c4d', 'alice'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    const err = result.current.error as ApiRequestError;
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.status).toBe(status);
    expect(err.detail).toBe(detail);
  });
});

describe('useBlastSecretRoom', () => {
  it('DELETEs the blast path', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(blastFixture));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result } = await renderHook(() => useBlastSecretRoom(), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync('r_1a2b3c4d');
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/conversations/r_1a2b3c4d/blast');
    expect(init.method).toBe('DELETE');
  });
});
