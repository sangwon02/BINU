import { endpoints, publicPaths } from '@/api/endpoints';

describe('endpoints (P2 friends + pending)', () => {
  it('exposes the friends paths', () => {
    expect(endpoints.friends).toBe('/friends');
    expect(endpoints.friendRequests).toBe('/friends/requests');
    expect(endpoints.friendProfile('bob')).toBe('/friends/bob');
    expect(endpoints.friendRequestAccept('follow-bob-alice')).toBe(
      '/friends/requests/follow-bob-alice/accept',
    );
    expect(endpoints.friendRequestReject('follow-bob-alice')).toBe(
      '/friends/requests/follow-bob-alice/reject',
    );
  });

  it('exposes the follow / block / privacy paths outside /friends/ (2026-10-27)', () => {
    // 옛 서버는 `/friends/<단어>` 를 사람 id 로 받는다 — DELETE 면 그 이름의 친구를 지운다.
    expect(endpoints.unfollow('u0bob00000bob')).toBe('/follows/u0bob00000bob');
    expect(endpoints.blocks).toBe('/blocks');
    expect(endpoints.unblock('u0bob00000bob')).toBe('/blocks/u0bob00000bob');
    // 정확히 `/me` 가 아니다 — 옛 서버의 404 가 "계정 없음" 으로 읽히지 않는다.
    expect(endpoints.mePrivacy).toBe('/me/privacy');
    for (const path of [
      endpoints.unfollow('x'),
      endpoints.blocks,
      endpoints.unblock('x'),
      endpoints.mePrivacy,
    ]) {
      expect(path.startsWith('/friends/')).toBe(false);
      expect(publicPaths as readonly string[]).not.toContain(path);
    }
  });

  it('exposes the pending path', () => {
    expect(endpoints.conversationPending('r_1a2b3c4d')).toBe('/conversations/r_1a2b3c4d/pending');
  });
});

describe('publicPaths (noAuth marker)', () => {
  it('marks login/register/health as token-free and excludes authed paths', () => {
    expect(publicPaths).toContain('/login');
    expect(publicPaths).toContain('/register');
    expect(publicPaths).toContain('/health');
    expect(publicPaths).not.toContain('/conversations');
  });
});
