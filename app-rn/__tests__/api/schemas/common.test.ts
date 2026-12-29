import { apiErrorSchema, isoDateTime } from '@/api/schemas/common';

import apiErrorFixture from '../fixtures/rest/api_error.json';

/**
 * common.ts — shared wire primitives. ApiError mirrors FastAPI's
 * HTTPException body `{"detail": "..."}`. isoDateTime keeps Python .isoformat()
 * strings as strings (no Date coercion at the wire boundary).
 */
describe('apiErrorSchema', () => {
  it('parses the FastAPI {detail} error body', () => {
    const parsed = apiErrorSchema.parse(apiErrorFixture);
    expect(parsed.detail).toBe('Room access denied');
  });

  it('tolerates and strips unknown keys', () => {
    const parsed = apiErrorSchema.parse({ detail: 'nope', status_code: 403 });
    expect(parsed.detail).toBe('nope');
    expect(parsed).not.toHaveProperty('status_code');
  });

  it('rejects a body missing the required detail field', () => {
    expect(() => apiErrorSchema.parse({})).toThrow();
  });
});

describe('isoDateTime', () => {
  it('accepts a Python isoformat string with offset', () => {
    expect(isoDateTime.parse('2026-06-24T10:00:00+00:00')).toBe('2026-06-24T10:00:00+00:00');
  });

  it('rejects a non-string', () => {
    expect(() => isoDateTime.parse(1234)).toThrow();
  });
});
