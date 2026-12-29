import {
  avatarPalette,
  initialsFromName,
  resolveProfileImageUri,
} from '@/features/profile/profile-utils';

describe('resolveProfileImageUri', () => {
  it('returns null for null/undefined/empty', () => {
    expect(resolveProfileImageUri(null)).toBeNull();
    expect(resolveProfileImageUri(undefined)).toBeNull();
    expect(resolveProfileImageUri('')).toBeNull();
  });

  it('passes absolute URLs through', () => {
    expect(resolveProfileImageUri('https://cdn.example.com/a.jpg')).toBe(
      'https://cdn.example.com/a.jpg',
    );
    expect(resolveProfileImageUri('http://example.com/x')).toBe('http://example.com/x');
  });

  it('prepends server base URL to relative paths', () => {
    const result = resolveProfileImageUri('/static/profiles/alice.jpg?v=1');
    expect(result).toMatch(/\/static\/profiles\/alice\.jpg\?v=1$/);
    // 어떤 base 든 절대 URL 이 되어야 한다.
    expect(result).toMatch(/^https?:\/\//);
  });

  it('handles missing leading slash', () => {
    const result = resolveProfileImageUri('static/profiles/x.jpg');
    expect(result).toMatch(/\/static\/profiles\/x\.jpg$/);
  });
});

describe('avatarPalette', () => {
  it('returns a stable hex color for a given seed', () => {
    const a = avatarPalette('yswooseok');
    const b = avatarPalette('yswooseok');
    expect(a).toBe(b);
    expect(a).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it('falls back for empty seed', () => {
    expect(avatarPalette('')).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe('initialsFromName', () => {
  it('takes first 2 chars uppercased', () => {
    expect(initialsFromName('alice')).toBe('AL');
    expect(initialsFromName('우석')).toBe('우석');
  });

  it('falls back on blank input', () => {
    expect(initialsFromName('')).toBe('ME');
    expect(initialsFromName('   ')).toBe('ME');
    expect(initialsFromName('', 'YO')).toBe('YO');
  });
});
