/**
 * 서버가 한쪽 추가 · 비공개 · 차단을 아는가 — `GET /me` 에 `is_private` 칸이 있는가 (2026-10-27).
 * 값이 false 여도(공개 계정) 칸이 있으면 새 서버다.
 */
import {
  isContactSyncCapable,
  isGroupInvitePublicCapable,
  isSocialCapable,
} from '@/features/friends/use-social-capability';

describe('isSocialCapable', () => {
  it('is_private 칸이 있으면 새 서버 — 값과 상관없다', () => {
    expect(isSocialCapable({ is_private: false })).toBe(true);
    expect(isSocialCapable({ is_private: true })).toBe(true);
  });

  it('칸이 없거나 /me 를 아직 못 받았으면 옛 서버로 친다', () => {
    expect(isSocialCapable({})).toBe(false);
    expect(isSocialCapable(undefined)).toBe(false);
  });
});

describe('isContactSyncCapable (2026-10-31)', () => {
  it('/me 의 features 에 contacts_sync 가 있어야 연락처 자동 추가를 켠다', () => {
    expect(isContactSyncCapable({ features: ['contacts_sync'] })).toBe(true);
    expect(isContactSyncCapable({ features: ['other'] })).toBe(false);
  });

  it('칸이 없는 서버(한쪽 추가만 아는 서버 포함) · /me 를 아직 못 받음 → 없음', () => {
    expect(isContactSyncCapable({})).toBe(false);
    expect(isContactSyncCapable(undefined)).toBe(false);
  });
});

describe('isGroupInvitePublicCapable (2026-11-05)', () => {
  it('/me 의 features 에 group_invite_public 이 있어야 켠다', () => {
    expect(isGroupInvitePublicCapable({ features: ['group_invite_public'] })).toBe(true);
    expect(isGroupInvitePublicCapable({ features: ['contacts_sync'] })).toBe(false);
  });

  it('칸이 없는 서버 · /me 를 아직 못 받음 → 없음(서로 추가한 친구만 초대)', () => {
    expect(isGroupInvitePublicCapable({})).toBe(false);
    expect(isGroupInvitePublicCapable(undefined)).toBe(false);
  });
});
