/**
 * normal-message-api · REST client 계약 테스트 (PROTOCOL_SPEC § 13.2).
 *
 * 커버리지:
 *   1. fetchPrekeyBundle · 서버 wire → X3DH bundle 로 변환 (base64 → Uint8Array)
 *   2. fetchPrekeyBundle · 404 → null
 *   3. fetchIdentityPub · 서버 응답 → 32B Uint8Array
 *   4. fetchIdentityPub · 404 → null
 *   5. sendMessage · wire base64 body · delivery_token optional · messageId 반환
 *   6. sendMessage · 5xx · throw (retry 는 상위)
 *   7. issueDeliveryToken · body { for_user } · token 반환
 *   8. revokeDeliveryToken · body { token } · void
 */

import { ApiRequestError } from '@/api/client';
import { bytesToBase64, base64ToBytes } from '@/crypto/normal/prekeys';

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
    apiClient: {
      request: (...args: unknown[]) => mockRequest(...args),
    },
    ApiRequestError,
    setAuthTokenGetter: jest.fn(),
    setUnauthorizedHandler: jest.fn(),
    getAuthToken: jest.fn(),
    serverBaseUrl: 'http://mock',
    createApiClient: jest.fn(),
  };
});

// Import AFTER mocking so apiClient reference is our fake.
// eslint-disable-next-line import/first
import {
  fetchIdentityPub,
  fetchPrekeyBundle,
  issueDeliveryToken,
  revokeDeliveryToken,
  sendMessage,
} from '@/features/chats/normal-message-api';

beforeEach(() => {
  mockRequest.mockReset();
});

// ─── fixtures ──────────────────────────────────────────────────────
const identityPubBytes = new Uint8Array(32).fill(0x11);
const spkPubBytes = new Uint8Array(32).fill(0x22);
const spkSigBytes = new Uint8Array(64).fill(0x33);
const otpPubBytes = new Uint8Array(32).fill(0x44);

function bundleWire(withOtp: boolean) {
  return {
    identity_pub_base64: bytesToBase64(identityPubBytes),
    signed_prekey: {
      key_id: 7,
      public_key_base64: bytesToBase64(spkPubBytes),
      signature_base64: bytesToBase64(spkSigBytes),
      timestamp_ms: 1_700_000_000_000,
    },
    one_time_prekey: withOtp ? { key_id: 42, public_key_base64: bytesToBase64(otpPubBytes) } : null,
  };
}

// ─── fetchPrekeyBundle ────────────────────────────────────────────
describe('fetchPrekeyBundle', () => {
  it('decodes wire response → X3DH-shaped bundle (with OTP)', async () => {
    mockRequest.mockResolvedValueOnce(bundleWire(true));
    const bundle = await fetchPrekeyBundle('user-bob');
    expect(bundle).not.toBeNull();
    expect(bundle!.userId).toBe('user-bob');
    expect(Array.from(bundle!.identityPub)).toEqual(Array.from(identityPubBytes));
    expect(Array.from(bundle!.signedPrekeyPub)).toEqual(Array.from(spkPubBytes));
    expect(Array.from(bundle!.signedPrekeySignature)).toEqual(Array.from(spkSigBytes));
    expect(bundle!.signedPrekeyTimestamp).toBe(1_700_000_000_000);
    expect(Array.from(bundle!.oneTimePrekeyPub!)).toEqual(Array.from(otpPubBytes));
    expect(bundle!.oneTimePrekeyId).toBe(42);
  });

  it('decodes wire response without OTP (재고 소진)', async () => {
    mockRequest.mockResolvedValueOnce(bundleWire(false));
    const bundle = await fetchPrekeyBundle('user-bob');
    expect(bundle).not.toBeNull();
    expect(bundle!.oneTimePrekeyPub).toBeNull();
    expect(bundle!.oneTimePrekeyId).toBeNull();
  });

  it('404 → null (prekey-api 계약)', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'not found'));
    const bundle = await fetchPrekeyBundle('user-nowhere');
    expect(bundle).toBeNull();
  });

  it('5xx propagates', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(500, 'oops'));
    await expect(fetchPrekeyBundle('user-x')).rejects.toBeInstanceOf(ApiRequestError);
  });
});

// ─── fetchIdentityPub ─────────────────────────────────────────────
describe('fetchIdentityPub', () => {
  it('decodes base64 identity_pub_base64 → 32B Uint8Array', async () => {
    const pub = new Uint8Array(32).fill(0x55);
    mockRequest.mockResolvedValueOnce({
      identity_pub_base64: bytesToBase64(pub),
      user_id: 'user-a',
    });
    const out = await fetchIdentityPub('user-a');
    expect(out).not.toBeNull();
    expect(Array.from(out!)).toEqual(Array.from(pub));
  });

  it('404 → null', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'gone'));
    const out = await fetchIdentityPub('user-x');
    expect(out).toBeNull();
  });
});

// ─── sendMessage ──────────────────────────────────────────────────
describe('sendMessage', () => {
  it('POSTs { recipient_id, envelope_base64 } · returns deliveryReceiptId', async () => {
    mockRequest.mockResolvedValueOnce({ status: 'ok', delivery_receipt_id: 'rcpt-1' });
    const wire = new Uint8Array([1, 2, 3, 4, 5]);
    const result = await sendMessage({ recipientId: 'user-bob', wire });
    expect(result.deliveryReceiptId).toBe('rcpt-1');
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [path, opts] = mockRequest.mock.calls[0] as [string, { method: string; body: unknown }];
    expect(path).toBe('/messages/send');
    expect(opts.method).toBe('POST');
    const body = opts.body as {
      recipient_id: string;
      envelope_base64: string;
      delivery_token?: string;
    };
    expect(body.recipient_id).toBe('user-bob');
    expect(body.envelope_base64).toBe(bytesToBase64(wire));
    expect(body.delivery_token).toBeUndefined();
  });

  it('optional delivery_token included when provided', async () => {
    mockRequest.mockResolvedValueOnce({ status: 'ok', delivery_receipt_id: 'x' });
    const wire = new Uint8Array([9, 9]);
    const token = new Uint8Array(32).fill(0xaa);
    await sendMessage({ recipientId: 'user-bob', wire, deliveryToken: token });
    const opts = mockRequest.mock.calls[0]![1] as { body: { delivery_token?: string } };
    expect(opts.body.delivery_token).toBe(bytesToBase64(token));
  });

  it('5xx propagates (상위 layer 가 retry)', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(503, 'down'));
    await expect(
      sendMessage({ recipientId: 'user-bob', wire: new Uint8Array([0]) }),
    ).rejects.toBeInstanceOf(ApiRequestError);
  });

  it('수정본은 silent: true 를 싣고, 보통 메시지 본문에는 그 칸이 없다 (2026-10-31)', async () => {
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'x' });
    await sendMessage({ recipientId: 'user-bob', wire: new Uint8Array([1]), silent: true });
    await sendMessage({ recipientId: 'user-bob', wire: new Uint8Array([2]) });
    await sendMessage({ recipientId: 'user-bob', wire: new Uint8Array([3]), silent: false });
    const bodies = mockRequest.mock.calls.map(
      (call) => (call[1] as { body: Record<string, unknown> }).body,
    );
    expect(bodies[0]?.silent).toBe(true);
    expect('silent' in (bodies[1] ?? {})).toBe(false);
    expect('silent' in (bodies[2] ?? {})).toBe(false);
  });
});

// ─── delivery_tokens ──────────────────────────────────────────────
describe('delivery_tokens', () => {
  it('issueDeliveryToken · body { for_user } · returns 32B random token', async () => {
    const token = new Uint8Array(32).fill(0xbb);
    mockRequest.mockResolvedValueOnce({ token: bytesToBase64(token) });
    const result = await issueDeliveryToken({ forUser: 'user-alice' });
    expect(mockRequest).toHaveBeenCalledWith('/delivery_tokens/issue', {
      method: 'POST',
      body: { for_user: 'user-alice' },
    });
    expect(Array.from(result.token)).toEqual(Array.from(token));
  });

  it('revokeDeliveryToken · body { token: base64 }', async () => {
    mockRequest.mockResolvedValueOnce(undefined);
    const token = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    await revokeDeliveryToken(token);
    expect(mockRequest).toHaveBeenCalledWith('/delivery_tokens/revoke', {
      method: 'POST',
      body: { token: bytesToBase64(token) },
    });
    // Round-trip sanity.
    const sentBody = (mockRequest.mock.calls[0]![1] as { body: { token: string } }).body;
    expect(Array.from(base64ToBytes(sentBody.token))).toEqual(Array.from(token));
  });
});
