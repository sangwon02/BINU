/**
 * 세션을 잃은 쪽이 **상대에게 알린다** — 요청을 실제로 쏘는지.
 *
 * ⚠️ 회귀 방어 (2026-08-16):
 * 내 세션이 없는데 상대가 ek_pub 없는 continuation 봉투를 보냈다 = 상대는 세션이 살아
 * 있다고 믿는다. 예전엔 이 상태에서 프레임을 조용히 버리기만 했고, 상대는 자기 봉투가
 * 버려지는 걸 알 방법이 없어 **영구 단방향 불통**이었다.
 *
 * 밀려 있던 프레임 수만큼 요청이 나가면 안 된다 — 세션이 끊기면 프레임이 여러 개
 * 쌓여 있어서, 프레임마다 쏘면 같은 signal 이 무더기로 나간다.
 */

import {
  __resetSessionResetRequestDedup,
  buildNormalMessageWsConfig,
} from '@/features/chats/normal-message-subscription';
import * as api from '@/features/chats/normal-message-api';

jest.mock('@/features/chats/normal-message-api', () => ({
  ...jest.requireActual('@/features/chats/normal-message-api'),
  requestSessionReset: jest.fn(async () => {}),
  fetchIdentityPub: jest.fn(async () => null),
}));

function buildConfig() {
  return buildNormalMessageWsConfig({
    currentUserId: 'alice',
    identityProvider: {} as never,
    identityPub: new Uint8Array(32),
    sessionStore: {} as never,
    prekeyStore: {} as never,
    onDecodedMessage: () => {},
    respondPrekeyMaterial: {} as never,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetSessionResetRequestDedup();
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-08-16T00:00:00Z'));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('onPeerSessionLost', () => {
  it('상대에게 세션 재수립을 요청한다', () => {
    buildConfig().onPeerSessionLost?.('bob');
    expect(api.requestSessionReset).toHaveBeenCalledWith('bob');
  });

  it('짧은 창 안의 반복은 한 번만 — 밀려 있던 프레임마다 쏘지 않는다', () => {
    const config = buildConfig();
    config.onPeerSessionLost?.('bob');
    config.onPeerSessionLost?.('bob');
    config.onPeerSessionLost?.('bob');
    expect(api.requestSessionReset).toHaveBeenCalledTimes(1);
  });

  it('상대가 다르면 각각 쏜다', () => {
    const config = buildConfig();
    config.onPeerSessionLost?.('bob');
    config.onPeerSessionLost?.('carol');
    expect(api.requestSessionReset).toHaveBeenCalledTimes(2);
  });

  it('창이 지나면 다시 쏜다 — 한 번 실패로 끝나면 안 된다', () => {
    const config = buildConfig();
    config.onPeerSessionLost?.('bob');
    jest.advanceTimersByTime(31_000);
    config.onPeerSessionLost?.('bob');
    expect(api.requestSessionReset).toHaveBeenCalledTimes(2);
  });

  it('요청이 실패해도 던지지 않는다 — 수신 파이프라인을 멈추면 안 된다', () => {
    (api.requestSessionReset as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    expect(() => buildConfig().onPeerSessionLost?.('bob')).not.toThrow();
  });
});
