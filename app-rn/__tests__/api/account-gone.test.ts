/**
 * 서버에 계정이 없을 때 로컬을 지우고 로그아웃한다 (2026-09-13).
 *
 * 운영 DB 초기화나 계정 삭제로 계정 행이 사라져도, 서버는 **401 을 내지 않는다** —
 * 인증 단계에서 계정 유무로 401 을 가르면 토큰 하나로 "이 아이디가 존재하는가" 를
 * 캐낼 수 있는 신탁이 되기 때문이다. 그래서 앱은 아무 일 없다는 듯 로그인 상태로
 * 남고, 화면만 텅 빈 채 돈다 — 그동안 폰에는 이전 계정의 평문이 그대로 있다.
 *
 * 판정은 **경로**로 한다. 404 의 detail 문구(`"User not found"`)는 남의 프로필 ·
 * 그룹 초대 대상 조회에도 쓰여서, 문구로 가르면 **상대 한 명이 탈퇴한 것만으로 내가
 * 로그아웃된다.** 아래 마지막 두 테스트가 그걸 못 박는다.
 */

import { createApiClient } from '@/api/client';

const okJson = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => body,
  }) as unknown as Response;

const errJson = (status: number, detail: string): Response =>
  ({
    ok: false,
    status,
    statusText: 'error',
    json: async () => ({ detail }),
  }) as unknown as Response;

function setup(response: Response, token: string | null = 'tok') {
  const onAccountGone = jest.fn();
  const onUnauthorized = jest.fn();
  global.fetch = jest.fn().mockResolvedValue(response) as unknown as typeof fetch;
  const client = createApiClient({
    baseUrl: 'https://example.test',
    getToken: () => token,
    onAccountGone,
    onUnauthorized,
  });
  return { client, onAccountGone, onUnauthorized };
}

describe('서버에 계정이 없는 경우', () => {
  it('GET /me 가 404 면 전면 삭제 + 로그아웃을 발화한다', async () => {
    const { client, onAccountGone } = setup(errJson(404, 'User not found'));

    await expect(client.request('/me')).rejects.toThrow('API 404');

    expect(onAccountGone).toHaveBeenCalledTimes(1);
  });

  it('토큰을 안 붙인 요청이면 발화하지 않는다 — 지울 세션 자체가 없다', async () => {
    const { client, onAccountGone } = setup(errJson(404, 'User not found'), null);

    await expect(client.request('/me')).rejects.toThrow('API 404');

    expect(onAccountGone).not.toHaveBeenCalled();
  });

  it('/me 가 정상이면 발화하지 않는다', async () => {
    const { client, onAccountGone } = setup(okJson({ username: 'a' }));

    await expect(client.request('/me')).resolves.toEqual({ username: 'a' });

    expect(onAccountGone).not.toHaveBeenCalled();
  });

  it('⚠️ 남의 프로필이 404 여도 내가 로그아웃되면 안 된다', async () => {
    // 서버는 여기에도 똑같이 `"User not found"` 를 싣는다. 문구로 판단했다면
    // 상대가 탈퇴한 것만으로 내 폰의 데이터가 통째로 지워진다.
    const { client, onAccountGone } = setup(errJson(404, 'User not found'));

    await expect(client.request('/profile/someone-else')).rejects.toThrow('API 404');

    expect(onAccountGone).not.toHaveBeenCalled();
  });

  it('⚠️ 그룹 초대 대상이 없다는 404 도 마찬가지다', async () => {
    const { client, onAccountGone } = setup(errJson(404, 'User not found: bob'));

    await expect(client.request('/conversations/group', { method: 'POST' })).rejects.toThrow(
      'API 404',
    );

    expect(onAccountGone).not.toHaveBeenCalled();
  });

  it('/me 의 다른 오류(500)는 계정 없음으로 보지 않는다', async () => {
    const { client, onAccountGone } = setup(errJson(500, 'boom'));

    await expect(client.request('/me')).rejects.toThrow('API 500');

    expect(onAccountGone).not.toHaveBeenCalled();
  });

  it('/me 의 401 은 기존 경로(세션 만료)로 간다 — 계정 없음이 아니다', async () => {
    const { client, onAccountGone, onUnauthorized } = setup(errJson(401, 'Token expired'));

    await expect(client.request('/me')).rejects.toThrow('API 401');

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onAccountGone).not.toHaveBeenCalled();
  });
});
