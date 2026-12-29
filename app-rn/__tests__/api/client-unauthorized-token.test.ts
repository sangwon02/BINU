/**
 * 401 핸들러에 "그 요청에 붙였던 토큰" 을 함께 넘긴다 (2026-10-27).
 *
 * 응답이 오는 사이 토큰이 갱신됐으면 그 401 은 옛 토큰의 것이다. 핸들러(`auth.ts`)가 지금
 * 토큰과 비교해 걸러 내려면 토큰을 붙이는 모든 경로가 같은 값을 넘겨야 한다.
 */
import { createApiClient } from '@/api/client';

const unauthorized = (): Response =>
  ({
    ok: false,
    status: 401,
    statusText: 'Unauthorized',
    json: async () => ({ detail: 'Token expired' }),
  }) as unknown as Response;

function setup() {
  const onUnauthorized = jest.fn();
  global.fetch = jest.fn().mockResolvedValue(unauthorized()) as unknown as typeof fetch;
  let token: string | null = 'tok-attached';
  const client = createApiClient({
    baseUrl: 'https://example.test',
    getToken: () => token,
    onUnauthorized,
  });
  // 요청을 보낸 뒤에 토큰이 바뀌어도 넘기는 것은 **붙였던** 값이어야 한다.
  const swapAfterSend = () => {
    (global.fetch as jest.Mock).mockImplementationOnce(async () => {
      token = 'tok-new';
      return unauthorized();
    });
  };
  return { client, onUnauthorized, swapAfterSend };
}

describe('onUnauthorized(detail, attachedToken)', () => {
  it('request()', async () => {
    const { client, onUnauthorized, swapAfterSend } = setup();
    swapAfterSend();
    await expect(client.request('/friends')).rejects.toThrow('API 401');
    expect(onUnauthorized).toHaveBeenCalledWith('Token expired', 'tok-attached');
  });

  it('upload()', async () => {
    const { client, onUnauthorized, swapAfterSend } = setup();
    swapAfterSend();
    await expect(client.upload('/me/profile-image', new FormData())).rejects.toThrow('API 401');
    expect(onUnauthorized).toHaveBeenCalledWith('Token expired', 'tok-attached');
  });

  it('requestBinary()', async () => {
    const { client, onUnauthorized, swapAfterSend } = setup();
    swapAfterSend();
    await expect(client.requestBinary('/media/blob/x')).rejects.toThrow('API 401');
    expect(onUnauthorized).toHaveBeenCalledWith('Token expired', 'tok-attached');
  });

  it('토큰을 안 붙인 요청의 401 은 예전처럼 핸들러를 부르지 않는다', async () => {
    const { client, onUnauthorized } = setup();
    await expect(client.request('/login', { method: 'POST', auth: false })).rejects.toThrow(
      'API 401',
    );
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
