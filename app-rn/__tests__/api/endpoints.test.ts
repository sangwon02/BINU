import { endpoints, publicPaths } from '@/api/endpoints';

describe('endpoints', () => {
  it('exposes P1 auth/messaging paths (no /api prefix, no /auth prefix)', () => {
    expect(endpoints.login).toBe('/login');
    expect(endpoints.register).toBe('/register');
    expect(endpoints.health).toBe('/health');
    expect(endpoints.conversations).toBe('/conversations');
    expect(endpoints.messages).toBe('/messages');
  });

  it('builds parameterized paths', () => {
    expect(endpoints.conversationMessages('r_1a2b3c4d')).toBe('/conversations/r_1a2b3c4d/messages');
    expect(endpoints.messageRead('42')).toBe('/messages/42/read');
  });

  it('exposes profile paths (spec §3)', () => {
    expect(endpoints.me).toBe('/me');
    expect(endpoints.meHandle).toBe('/me/handle');
    expect(endpoints.meNickname).toBe('/me/nickname');
    expect(endpoints.meBio).toBe('/me/bio');
    expect(endpoints.meProfileImage).toBe('/me/profile-image');
    expect(endpoints.handleSuggest).toBe('/handle/suggest');
    expect(endpoints.usernameCheck).toBe('/username/check');
  });

  it('handle/suggest + username/check are PUBLIC (called from the signup form)', () => {
    // 인증 전 화면이 호출하므로 반드시 auth: false 대상 목록에 있어야 한다(spec §3.2).
    expect(publicPaths).toContain(endpoints.handleSuggest);
    expect(publicPaths).toContain(endpoints.usernameCheck);
  });

  it('휴대폰 번호 + 인증번호 로그인/가입 경로 (서버 라우터와 1:1)', () => {
    // 오타 하나면 404 다 — 그리고 발송 단계의 404 는 "구 서버" 안내로 읽힌다.
    expect(endpoints.phoneAuthRequest).toBe('/auth/phone/request');
    expect(endpoints.phoneAuthVerify).toBe('/auth/phone/verify');
    expect(endpoints.phoneAuthSignup).toBe('/auth/phone/signup');
  });

  it('휴대폰 인증 경로는 모두 PUBLIC (로그인 전 단계라 토큰이 없다)', () => {
    for (const path of [
      endpoints.phoneAuthRequest,
      endpoints.phoneAuthVerify,
      endpoints.phoneAuthSignup,
    ]) {
      expect(publicPaths).toContain(path);
    }
  });

  it('걷어낸 비밀번호 로그인 2단계 · ID 찾기 · 비밀번호 찾기 경로는 더 이상 없다', () => {
    // 화면과 함께 지웠다 — 남아 있으면 누군가 다시 부를 수 있는 것처럼 읽힌다.
    for (const key of [
      'smsRequest',
      'smsVerify',
      'loginSmsRequest',
      'loginVerify',
      'findIdRequest',
      'findIdVerify',
      'resetPasswordRequest',
      'resetPasswordVerify',
      'resetPasswordConfirm',
    ]) {
      expect(endpoints).not.toHaveProperty(key);
    }
  });
});
