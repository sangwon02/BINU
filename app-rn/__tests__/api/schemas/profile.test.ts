import {
  changeBioResponseSchema,
  changeHandleResponseSchema,
  changeNicknameResponseSchema,
  handleSuggestResponseSchema,
  meResponseSchema,
  privacyRequestSchema,
  privacyResponseSchema,
  profileImageResponseSchema,
  usernameCheckResponseSchema,
} from '@/api/schemas/profile';

/**
 * profile schemas — 서버 `services/profile.py::_serialize_me` 등 실제 응답 shape 을
 * zod 로 지킨다. 서버가 필드를 빼먹거나 이름을 바꾸면 UI 가 조용히 잘못된 값을 보이지
 * 않고 여기서 걸린다.
 */

describe('meResponseSchema', () => {
  it('parses a full server payload', () => {
    const parsed = meResponseSchema.parse({
      username: 'alice',
      handle: 'alice',
      nickname: 'Alice',
      bio: 'hi',
      phone: '01012345678',
      profile_image_url: '/static/profiles/alice.jpg?v=1',
      handle_changed_at: '2026-06-29T13:30:00Z',
    });
    expect(parsed.username).toBe('alice');
    expect(parsed.handle).toBe('alice');
  });

  it('accepts nulls where the server may return them', () => {
    const parsed = meResponseSchema.parse({
      username: 'legacy',
      handle: null,
      nickname: '',
      bio: '',
      phone: null,
      profile_image_url: null,
      handle_changed_at: null,
    });
    expect(parsed.handle).toBeNull();
    expect(parsed.profile_image_url).toBeNull();
  });

  it('supplies defaults for missing bio/nickname (legacy rows)', () => {
    const parsed = meResponseSchema.parse({ username: 'legacy' });
    expect(parsed.nickname).toBe('');
    expect(parsed.bio).toBe('');
  });

  it('features (2026-10-31) — 새 서버는 목록을 싣고, 옛 서버는 칸이 없다(기본값을 넣지 않는다)', () => {
    const fresh = meResponseSchema.parse({ username: 'a', features: ['contacts_sync', 'later'] });
    expect(fresh.features).toEqual(['contacts_sync', 'later']);
    expect(meResponseSchema.parse({ username: 'old' }).features).toBeUndefined();
  });
});

describe('changeHandleResponseSchema', () => {
  it('accepts null handle_changed_at (no-op path)', () => {
    const parsed = changeHandleResponseSchema.parse({
      handle: 'ok',
      handle_changed_at: null,
    });
    expect(parsed.handle).toBe('ok');
  });
});

describe('changeNicknameResponseSchema', () => {
  it('parses nickname', () => {
    expect(changeNicknameResponseSchema.parse({ nickname: '새' }).nickname).toBe('새');
  });
});

describe('changeBioResponseSchema', () => {
  it('parses bio', () => {
    expect(changeBioResponseSchema.parse({ bio: '' }).bio).toBe('');
  });
});

describe('profileImageResponseSchema', () => {
  it('accepts null on delete', () => {
    const parsed = profileImageResponseSchema.parse({ profile_image_url: null });
    expect(parsed.profile_image_url).toBeNull();
  });
  it('accepts a versioned relative URL on upload', () => {
    const parsed = profileImageResponseSchema.parse({
      profile_image_url: '/static/profiles/alice.jpg?v=1710000000',
    });
    expect(parsed.profile_image_url).toMatch(/\/static\/profiles\//);
  });
});

describe('handleSuggestResponseSchema', () => {
  it('parses random handle payload', () => {
    const parsed = handleSuggestResponseSchema.parse({ handle: 'user_a7b3k9' });
    expect(parsed.handle).toBe('user_a7b3k9');
  });
});

describe('usernameCheckResponseSchema', () => {
  it('accepts available:true with no reason', () => {
    const parsed = usernameCheckResponseSchema.parse({ available: true });
    expect(parsed.available).toBe(true);
  });

  it('accepts reason enum values', () => {
    for (const reason of ['EMPTY', 'TOO_SHORT', 'TAKEN', 'INVALID'] as const) {
      const parsed = usernameCheckResponseSchema.parse({ available: false, reason });
      expect(parsed.reason).toBe(reason);
    }
  });

  // 실서버(example.com)가 대문자/허용문자/길이 위반에 실제로 돌려주는 형태다.
  // 'INVALID' 가 enum 에 없던 시절 이 응답이 parse 에서 터져 중복확인이 죽었다.
  it('accepts INVALID with the server message', () => {
    const parsed = usernameCheckResponseSchema.parse({
      available: false,
      reason: 'INVALID',
      message: '아이디에 대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.',
    });
    expect(parsed.reason).toBe('INVALID');
    expect(parsed.message).toContain('대문자');
  });

  it('rejects unknown reasons', () => {
    expect(() =>
      usernameCheckResponseSchema.parse({ available: false, reason: 'RANDOM' }),
    ).toThrow();
  });
});

describe('비공개 계정 (2026-10-27)', () => {
  it('GET /me 의 is_private 는 기본값이 없다 — 칸이 없으면(옛 서버) undefined 로 남아야 탐지된다', () => {
    expect(meResponseSchema.parse({ username: 'u1' }).is_private).toBeUndefined();
    expect(meResponseSchema.parse({ username: 'u1', is_private: false }).is_private).toBe(false);
    expect(meResponseSchema.parse({ username: 'u1', is_private: true }).is_private).toBe(true);
  });

  it('PATCH /me/privacy body · 응답', () => {
    expect(privacyRequestSchema.parse({ is_private: true })).toEqual({ is_private: true });
    expect(() => privacyRequestSchema.parse({})).toThrow();
    expect(privacyResponseSchema.parse({ is_private: false })).toEqual({ is_private: false });
  });
});
