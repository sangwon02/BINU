/**
 * 그룹 K_author · Relay-Only · REST 스키마 + 클라이언트 계약 테스트 (P2-E Step R1).
 *
 * 서버 저장 폐기 (커밋 61dc54b) · 순수 · in-memory relay push.
 *
 * 검증 포인트:
 *   - 3개 zod 스키마 · positive/negative parse.
 *   - 3개 클라이언트 함수 · apiClient.request 호출 인자 (path · method · body · schema).
 *   - relay ack 응답 · {status, pushed} · 서버 저장 없으므로 · wrap 재-echo 없음.
 */

const mockRequest = jest.fn();

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

import {
  gkekWrapRequestSchema,
  groupKAuthorRelayAckSchema,
  groupKAuthorRelayRequestSchema,
  groupKAuthorRevokeRelayRequestSchema,
  postGkekWrap,
  relayGroupAuthorKey,
  revokeGroupAuthorKey,
} from '@/api/schemas/group-author-key';

beforeEach(() => {
  mockRequest.mockReset();
});

// ---------------------------------------------------------------------------
// zod schemas · positive + negative
// ---------------------------------------------------------------------------

describe('groupKAuthorRelayRequestSchema', () => {
  it('1. parses a valid request with recipient_ids array', () => {
    const parsed = groupKAuthorRelayRequestSchema.parse({
      wrap_base64: 'V1JBUA==',
      signature_base64: 'U0lHTg==',
      recipient_ids: ['bob', 'carol'],
    });
    expect(parsed.wrap_base64).toBe('V1JBUA==');
    expect(parsed.signature_base64).toBe('U0lHTg==');
    expect(parsed.recipient_ids).toEqual(['bob', 'carol']);
  });

  it('2. accepts an empty recipient_ids array', () => {
    const parsed = groupKAuthorRelayRequestSchema.parse({
      wrap_base64: 'V1JBUA==',
      signature_base64: 'U0lHTg==',
      recipient_ids: [],
    });
    expect(parsed.recipient_ids).toEqual([]);
  });

  it('3. throws ZodError when a required field is missing', () => {
    expect(() =>
      groupKAuthorRelayRequestSchema.parse({
        wrap_base64: 'V1JBUA==',
        // signature_base64 누락
        recipient_ids: [],
      }),
    ).toThrow();
  });
});

describe('groupKAuthorRelayAckSchema', () => {
  it('4. parses a {status, pushed} ack', () => {
    const parsed = groupKAuthorRelayAckSchema.parse({ status: 'ok', pushed: 2 });
    expect(parsed.status).toBe('ok');
    expect(parsed.pushed).toBe(2);
  });

  it('5. accepts pushed=0', () => {
    const parsed = groupKAuthorRelayAckSchema.parse({ status: 'ok', pushed: 0 });
    expect(parsed.pushed).toBe(0);
  });

  it('6. rejects negative pushed', () => {
    expect(() => groupKAuthorRelayAckSchema.parse({ status: 'ok', pushed: -1 })).toThrow();
  });
});

describe('groupKAuthorRevokeRelayRequestSchema', () => {
  it('7. parses a revoke request with recipient_ids', () => {
    const parsed = groupKAuthorRevokeRelayRequestSchema.parse({
      recipient_ids: ['bob', 'carol'],
    });
    expect(parsed.recipient_ids).toEqual(['bob', 'carol']);
  });
});

describe('gkekWrapRequestSchema', () => {
  it('8. parses a {recipient_id, wrapped_gkek_base64} request', () => {
    const parsed = gkekWrapRequestSchema.parse({
      recipient_id: 'dave',
      wrapped_gkek_base64: 'V1JBUFBFRA==',
    });
    expect(parsed.recipient_id).toBe('dave');
    expect(parsed.wrapped_gkek_base64).toBe('V1JBUFBFRA==');
  });
});

// ---------------------------------------------------------------------------
// client fns · apiClient.request 호출 계약 검증
// ---------------------------------------------------------------------------

describe('relayGroupAuthorKey', () => {
  it('9. POSTs the correct relay endpoint + body and returns the parsed ack', async () => {
    mockRequest.mockResolvedValueOnce({ status: 'ok', pushed: 2 });
    const body = {
      wrap_base64: 'V1JBUA==',
      signature_base64: 'U0lHTg==',
      recipient_ids: ['bob', 'carol'],
    };
    const result = await relayGroupAuthorKey('g_abcdef12', body);
    expect(result).toEqual({ status: 'ok', pushed: 2 });

    const call = mockRequest.mock.calls[0] as [
      string,
      { method: string; body: unknown; schema: unknown },
    ];
    const [path, opts] = call;
    expect(path).toBe('/groups/g_abcdef12/author_key_relay');
    expect(opts.method).toBe('POST');
    expect(opts.body).toEqual(body);
    expect(opts.schema).toBeDefined();
  });
});

describe('revokeGroupAuthorKey', () => {
  it('10. POSTs the revoke endpoint + body and returns the parsed ack (no deleted field)', async () => {
    mockRequest.mockResolvedValueOnce({ status: 'ok', pushed: 2 });
    const body = { recipient_ids: ['bob', 'carol'] };
    const result = await revokeGroupAuthorKey('g_abcdef12', body);
    expect(result).toEqual({ status: 'ok', pushed: 2 });

    const call = mockRequest.mock.calls[0] as [
      string,
      { method: string; body: unknown; schema: unknown },
    ];
    const [path, opts] = call;
    expect(path).toBe('/groups/g_abcdef12/author_key/revoke');
    expect(opts.method).toBe('POST');
    expect(opts.body).toEqual(body);
    expect(opts.schema).toBeDefined();
  });
});

describe('postGkekWrap', () => {
  it('11. POSTs the gkek_wrap endpoint + body and returns the parsed ack', async () => {
    mockRequest.mockResolvedValueOnce({ status: 'ok', pushed: 1 });
    const body = { recipient_id: 'dave', wrapped_gkek_base64: 'V1JBUFBFRA==' };
    const result = await postGkekWrap('g_abcdef12', body);
    expect(result).toEqual({ status: 'ok', pushed: 1 });

    const call = mockRequest.mock.calls[0] as [
      string,
      { method: string; body: unknown; schema: unknown },
    ];
    const [path, opts] = call;
    expect(path).toBe('/groups/g_abcdef12/gkek_wrap');
    expect(opts.method).toBe('POST');
    expect(opts.body).toEqual(body);
    expect(opts.schema).toBeDefined();
  });
});
