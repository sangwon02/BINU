/**
 * 앱이 뒤에 오래 있을 때 소켓을 쉰다 (2026-12-11) — 모듈을 확인하느라 앱이 깨어 있어도 접속 중으로 보이지
 * 않고, 앞으로 오면 로그인 · 보낼 것 그대로 다시 붙는다.
 */
import { NormalMessageSocket } from '@/api/ws/normal-message-socket';
import { ChatSocket } from '@/api/ws/socket';

jest.mock('@/store/auth-store', () => ({
  useAuthStore: { getState: () => ({ token: null }) },
}));

class MockWebSocket {
  sent: string[] = [];
  closed: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closed = code ?? 1000;
  }
}

let made: MockWebSocket[];
const options = () => ({
  url: 'ws://x',
  getToken: () => 'tok',
  createWebSocket: () => {
    const ws = new MockWebSocket();
    made.push(ws);
    return ws;
  },
});

beforeEach(() => {
  jest.useFakeTimers();
  made = [];
});
afterEach(() => jest.useRealTimers());

const KINDS = [
  {
    name: 'ChatSocket',
    make: () => {
      const s = new ChatSocket({ ...options(), heartbeatMs: 5_000 });
      return { s, wake: () => s.reconnectNow(), logout: () => s.disconnect() };
    },
  },
  {
    name: 'NormalMessageSocket',
    make: () => {
      const s = new NormalMessageSocket(options());
      return { s, wake: () => s.checkAlive(), logout: () => s.disconnect() };
    },
  },
];

describe.each(KINDS)('$name', ({ make }) => {
  it('closes, stays closed while parked, and reconnects once after unpark', () => {
    const { s, wake } = make();
    s.connect();
    made[0]!.onopen?.();
    if (s instanceof ChatSocket) s.quiet();
    jest.advanceTimersByTime(25_000);
    s.park();
    expect(made[0]!.closed).toBe(1000);
    expect(s.connected).toBe(false);
    // 알림 탭 · 로그인 셸 · 백오프가 깨워도 붙지 않는다
    wake();
    s.connect();
    jest.advanceTimersByTime(60_000);
    expect(made).toHaveLength(1);
    s.unpark();
    wake();
    expect(made).toHaveLength(2);
    made[1]!.onopen?.();
    expect(s.connected).toBe(true);
  });

  it('drops a pending reconnect and a half-open connection', () => {
    const { s } = make();
    s.connect();
    made[0]!.onerror?.(); // 백오프 대기 중
    s.park();
    jest.advanceTimersByTime(60_000);
    expect(made).toHaveLength(1);

    const other = make();
    other.s.connect(); // 아직 연결 중
    other.s.park();
    expect(made[1]!.closed).toBe(1000);
    expect(made[1]!.onopen).toBeNull();
  });

  it('does not come back after sign-out', () => {
    const { s, wake, logout } = make();
    s.connect();
    s.park();
    logout();
    s.unpark();
    wake();
    expect(made).toHaveLength(1);
  });

  it('connects right away at the next sign-in when the sign-out happened in the background', () => {
    const { s, logout } = make();
    s.connect();
    s.park();
    logout();
    s.connect();
    expect(made).toHaveLength(2);
  });
});

it('stops the alive signal in the background and resumes it on the same connection', () => {
  const s = new ChatSocket({ ...options(), heartbeatMs: 5_000 });
  s.connect();
  made[0]!.onopen?.();
  const beats = () => made[0]!.sent.filter((x) => x.includes('"hb"')).length;
  expect(beats()).toBe(1);
  s.quiet();
  jest.advanceTimersByTime(20_000);
  expect(beats()).toBe(1);
  s.unpark(); // 25초 안에 돌아옴 — 끊지 않았다
  expect(beats()).toBe(2);
  jest.advanceTimersByTime(5_000);
  expect(beats()).toBe(3);
  expect(made).toHaveLength(1);
});

it('opens no new connection in the background, but one that just opened says hb once', () => {
  const s = new ChatSocket({ ...options(), heartbeatMs: 5_000 });
  s.connect();
  s.quiet(); // 붙는 중에 뒤로 갔다
  made[0]!.onopen?.();
  jest.advanceTimersByTime(20_000);
  expect(made[0]!.sent.filter((x) => x.includes('"hb"'))).toHaveLength(1);
  made[0]!.onclose?.({ code: 1006 });
  jest.advanceTimersByTime(60_000);
  expect(made).toHaveLength(1);
  s.unpark();
  s.reconnectNow();
  expect(made).toHaveLength(2);
});

it('waits before closing a connection that just said hb, so it does not read as an app exit', () => {
  const s = new ChatSocket({ ...options(), heartbeatMs: 5_000 });
  s.connect();
  s.quiet();
  jest.advanceTimersByTime(20_000);
  made[0]!.onopen?.(); // 늦게 붙어 hb 를 한 번 보냈다
  jest.advanceTimersByTime(5_000);
  s.park();
  expect(made[0]!.closed).toBeNull();
  jest.advanceTimersByTime(16_000);
  expect(made[0]!.closed).toBe(1000);
});

it('keeps acks for later', () => {
  const normal = new NormalMessageSocket(options());
  normal.connect();
  normal.park();
  normal.ack('r1');
  normal.unpark();
  normal.checkAlive();
  made.at(-1)!.onopen?.();
  expect(made.at(-1)!.sent).toEqual([JSON.stringify({ delivery_receipt_id: 'r1' })]);
});
