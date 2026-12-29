/**
 * 토큰 갱신이 소켓을 다시 붙이지 않는다 (2026-10-27).
 *
 * 갱신(`/auth/refresh`)은 같은 로그인에서 토큰 문자열만 바꾼다. 소켓은 접속할 때만 토큰을
 * 보이므로, 살아 있는 소켓은 아직 유효한 옛 토큰으로 그대로 두고 **다음 재접속 때** 지금
 * 토큰을 읽는다. 계정이 바뀌거나 다시 로그인한 토큰(세대가 다르다)은 예전처럼 갈아 끼운다.
 */
import { KAuthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { NormalMessageSocket } from '@/api/ws/normal-message-socket';
import { ChatSocket } from '@/api/ws/socket';
import { __resetHeartbeatServerSupportForTest } from '@/api/ws/socket-heartbeat';

jest.mock('@/store/auth-store', () => ({
  useAuthStore: { getState: () => ({ token: null }) },
}));

function b64url(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function jwt(sub: string, ses: number, iat: number): string {
  return `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub, ses, iat, exp: iat + 30 * 24 * 60 * 60 }))}.sig`;
}

class MockWebSocket {
  closed: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;

  constructor(public token: string) {}

  send() {}
  close(code?: number) {
    this.closed = code ?? 1000;
  }
  emitOpen() {
    this.onopen?.();
  }
  emitClose(code: number) {
    this.onclose?.({ code });
  }
}

interface Connectable {
  connect(): boolean;
}

type Factory = (getToken: () => string, sockets: MockWebSocket[]) => Connectable;

const createWebSocket = (sockets: MockWebSocket[]) => (_url: string, token: string) => {
  const ws = new MockWebSocket(token);
  sockets.push(ws);
  return ws;
};

const SOCKETS: [string, Factory][] = [
  [
    'ChatSocket (/ws)',
    (getToken, sockets) =>
      new ChatSocket({
        url: 'ws://x/ws',
        getToken,
        createWebSocket: createWebSocket(sockets),
        backoffMs: [50],
      }),
  ],
  [
    'NormalMessageSocket (/messages/subscribe)',
    (getToken, sockets) =>
      new NormalMessageSocket({
        url: 'ws://x/messages/subscribe',
        getToken,
        createWebSocket: createWebSocket(sockets),
        backoffMs: [50],
        heartbeatIntervalMs: 60_000,
        pongTimeoutMs: 10_000,
      }),
  ],
  [
    'KAuthorRelaySocket (/kauthor/relay)',
    (getToken, sockets) =>
      new KAuthorRelaySocket({
        url: 'ws://x/kauthor/relay',
        getToken,
        createWebSocket: createWebSocket(sockets),
        backoffMs: [50],
        heartbeatIntervalMs: 60_000,
        pongTimeoutMs: 10_000,
      }),
  ],
];

beforeEach(() => {
  jest.useFakeTimers();
  __resetHeartbeatServerSupportForTest();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe.each(SOCKETS)('%s', (_name, make) => {
  const original = jwt('alice', 3, 1_000);
  const refreshed = jwt('alice', 3, 90_000);

  it('같은 로그인의 갱신된 토큰으로는 살아 있는 소켓을 갈아 끼우지 않는다', () => {
    let token = original;
    const sockets: MockWebSocket[] = [];
    const socket = make(() => token, sockets);
    socket.connect();
    sockets[0].emitOpen();

    token = refreshed;
    expect(socket.connect()).toBe(true);

    expect(sockets).toHaveLength(1);
    expect(sockets[0].closed).toBeNull();
  });

  it('연결 중인 소켓도 그대로 둔다', () => {
    let token = original;
    const sockets: MockWebSocket[] = [];
    const socket = make(() => token, sockets);
    socket.connect(); // 아직 열리기 전

    token = refreshed;
    socket.connect();

    expect(sockets).toHaveLength(1);
    expect(sockets[0].closed).toBeNull();
  });

  it('끊겨서 다시 붙을 때는 지금(갱신된) 토큰을 쓴다', () => {
    let token = original;
    const sockets: MockWebSocket[] = [];
    const socket = make(() => token, sockets);
    socket.connect();
    sockets[0].emitOpen();
    token = refreshed;
    socket.connect();

    sockets[0].emitClose(1006);
    jest.advanceTimersByTime(60);

    expect(sockets).toHaveLength(2);
    expect(sockets[1].token).toBe(refreshed);
  });

  it('다시 로그인한 토큰(세대가 다르다)은 예전처럼 갈아 끼운다', () => {
    let token = original;
    const sockets: MockWebSocket[] = [];
    const socket = make(() => token, sockets);
    socket.connect();
    sockets[0].emitOpen();

    token = jwt('alice', 4, 90_000);
    socket.connect();

    expect(sockets).toHaveLength(2);
    expect(sockets[0].closed).toBe(1000);
    expect(sockets[1].token).toBe(token);
  });

  it('다른 계정의 토큰은 예전처럼 갈아 끼운다', () => {
    let token = original;
    const sockets: MockWebSocket[] = [];
    const socket = make(() => token, sockets);
    socket.connect();
    sockets[0].emitOpen();

    token = jwt('bob', 3, 90_000);
    socket.connect();

    expect(sockets).toHaveLength(2);
    expect(sockets[0].closed).toBe(1000);
  });
});
