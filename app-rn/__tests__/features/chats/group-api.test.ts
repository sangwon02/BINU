/**
 * group-api · POST /groups/create · PUT /groups/{gid}/state · GET · P2-B Step 2.
 */

const mockRequest = jest.fn();

jest.mock('@/api/client', () => {
  class ApiRequestError extends Error {
    status: number;
    detail: string;
    constructor(status: number, detail: string) {
      super(`API ${status}: ${detail}`);
      this.name = 'ApiRequestError';
      this.status = status;
      this.detail = detail;
    }
  }
  return {
    apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
    ApiRequestError,
  };
});

import { ApiRequestError } from '@/api/client';
import { createGroupState, getGroupState, updateGroupState } from '@/features/chats/group-api';

beforeEach(() => {
  mockRequest.mockReset();
});

function stubResp(overrides: Partial<Record<string, string>> = {}) {
  return {
    id: 'g_abcdef12',
    room_type: 'group',
    pinned_owner_pub_key_base64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    encrypted_state_blob_base64: 'AQIDBAUGBw==',
    state_signature_base64: 'CggJCgsMDQ4=',
    updated_at: '2026-08-03T12:00:00Z',
    ...overrides,
  };
}

describe('createGroupState', () => {
  it('POSTs base64 body + returns decoded Uint8Array fields', async () => {
    mockRequest.mockResolvedValueOnce(stubResp());
    const pub = new Uint8Array(32);
    const blob = new Uint8Array([1, 2, 3, 4, 5]);
    const sig = new Uint8Array(64);
    const result = await createGroupState({
      id: 'g_abcdef12',
      roomType: 'group',
      pinnedOwnerPubKey: pub,
      encryptedStateBlob: blob,
      stateSignature: sig,
    });
    const [path, opts] = mockRequest.mock.calls[0];
    expect(path).toBe('/groups/create');
    expect(opts.method).toBe('POST');
    expect(opts.body.id).toBe('g_abcdef12');
    expect(opts.body.room_type).toBe('group');
    // base64 of all-zero 32B.
    expect(opts.body.pinned_owner_pub_key_base64).toBe(
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    );
    // 5 bytes [1,2,3,4,5] → base64 "AQIDBAU=" (8 chars w/ padding).
    expect(opts.body.encrypted_state_blob_base64).toBe('AQIDBAU=');
    expect(result.id).toBe('g_abcdef12');
    expect(result.pinnedOwnerPubKey.length).toBe(32);
    // stubResp encrypted_state_blob_base64 = 'AQIDBAUGBw==' → 7 bytes.
    expect(result.encryptedStateBlob.length).toBe(7);
  });
});

describe('updateGroupState', () => {
  it('PUTs base64 body to /groups/{gid}/state', async () => {
    mockRequest.mockResolvedValueOnce(stubResp());
    await updateGroupState({
      groupId: 'g_abcdef12',
      encryptedStateBlob: new Uint8Array([9, 9, 9]),
      stateSignature: new Uint8Array(64),
    });
    const [path, opts] = mockRequest.mock.calls[0];
    expect(path).toBe('/groups/g_abcdef12/state');
    expect(opts.method).toBe('PUT');
    expect(opts.body.encrypted_state_blob_base64).toBe('CQkJ');
  });
});

describe('getGroupState', () => {
  it('returns decoded state on 200', async () => {
    mockRequest.mockResolvedValueOnce(stubResp());
    const result = await getGroupState('g_abcdef12');
    expect(result).not.toBeNull();
    expect(result?.id).toBe('g_abcdef12');
    expect(result?.roomType).toBe('group');
  });

  it('returns null on 404', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'group not found'));
    const result = await getGroupState('g_missing1');
    expect(result).toBeNull();
  });

  it('rethrows non-404 errors', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(500, 'boom'));
    await expect(getGroupState('g_abcdef12')).rejects.toThrow('boom');
  });
});
