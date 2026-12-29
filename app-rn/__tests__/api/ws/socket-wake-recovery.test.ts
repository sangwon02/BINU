/**
 * 메시지 · K_author 소켓 — 안드로이드 수신 지연 대응 (2026-11-26).
 *
 *   - 밀린 하트비트가 건 긴 마감이 "앞으로 나옴" 확인의 짧은 마감을 덮지 않는다.
 *   - 원격 알림이 왔는데 소켓이 조용했으면 ping 을 기다리지 않고 바로 새로 붙는다.
 *   - 서버가 1008 로 닫은 소켓은 토큰이 바뀌면 다시 붙는다 (같은 토큰 · 로그아웃은 그대로).
 */
import { KAuthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { NormalMessageSocket } from '@/api/ws/normal-message-socket';
import {
  __resetHeartbeatServerSupportForTest,
  type CheckAliveOptions,
} from '@/api/ws/socket-heartbeat';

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
  emitOpen() {
    this.onopen?.();
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  emitClose(code: number) {
    this.onclose?.({ code });
  }
}

const PING = JSON.stringify({ type: 'ping' });

interface Timing {
  heartbeatIntervalMs?: number;
  pongTimeoutMs?: number;
  backoffMs?: number[];
}

/** 두 소켓이 함께 가진 부분 — 여기서 확인하는 동작만 본다. */
interface WakeableSocket {
  connect(): boolean;
  checkAlive(options?: CheckAliveOptions): void;
  readonly connected: boolean;
}

type SocketOptions = ConstructorParameters<typeof NormalMessageSocket>[0];

interface Kind {
  name: string;
  make: (options: SocketOptions) => { socket: WakeableSocket; shut: () => void };
}

const KINDS: Kind[] = [
  {
    name: 'NormalMessageSocket',
    make: (options) => {
      const socket = new NormalMessageSocket(options);
      return { socket, shut: () => socket.disconnect() };
    },
  },
  {
    name: 'KAuthorRelaySocket',
    make: (options) => {
      const socket = new KAuthorRelaySocket(options);
      return { socket, shut: () => socket.close() };
    },
  },
];

function setup(kind: Kind, timing: Timing = {}) {
  const sockets: MockWebSocket[] = [];
  const auth = { token: 'TOK-1' as string | null };
  const { socket, shut } = kind.make({
    url: 'ws://x',
    getToken: () => auth.token,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      sockets.push(ws);
      return ws;
    },
    backoffMs: timing.backoffMs ?? [60_000],
    heartbeatIntervalMs: timing.heartbeatIntervalMs ?? 60_000,
    pongTimeoutMs: timing.pongTimeoutMs ?? 10_000,
  });
  return { socket, sockets, auth, shut };
}

beforeEach(() => {
  jest.useFakeTimers();
  __resetHeartbeatServerSupportForTest();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe.each(KINDS)('$name · 앞으로 나옴 확인은 밀린 하트비트보다 먼저 끝난다', (kind) => {
  it('하트비트가 10초 마감으로 기다리는 중이어도 앞으로 나옴 확인(5초)이 이긴다', () => {
    const { socket, sockets, shut } = setup(kind, {
      heartbeatIntervalMs: 1000,
      pongTimeoutMs: 10_000,
    });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ type: 'pong' }); // 서버가 ping 에 답한다는 걸 배운다.

    jest.advanceTimersByTime(1000); // 밀린 하트비트 — 10초 마감이 걸린다.
    socket.checkAlive(); // 바로 뒤의 앞으로 나옴 확인 — 5초.

    jest.advanceTimersByTime(4999);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    shut();
  });

  it('더 긴 마감은 이미 걸린 짧은 마감을 늦추지 않는다', () => {
    const { socket, sockets, shut } = setup(kind, {
      heartbeatIntervalMs: 1000,
      pongTimeoutMs: 10_000,
    });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ type: 'pong' });

    socket.checkAlive(); // 5초 마감.
    jest.advanceTimersByTime(1000); // 하트비트 — 10초 마감은 무시된다.
    jest.advanceTimersByTime(4000);
    expect(sockets).toHaveLength(2);
    shut();
  });

  it('답이 오면 마감이 풀린다', () => {
    const { socket, sockets, shut } = setup(kind);
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ type: 'pong' });

    socket.checkAlive();
    jest.advanceTimersByTime(1000);
    sockets[0].emit({ type: 'pong' });
    jest.advanceTimersByTime(20_000);
    expect(sockets).toHaveLength(1);
    shut();
  });
});

describe.each(KINDS)('$name · 원격 알림이 왔을 때 (suspectDead)', (kind) => {
  it('소켓이 조용했으면 ping 을 기다리지 않고 바로 새로 붙는다', () => {
    const { socket, sockets, shut } = setup(kind);
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ type: 'pong' });
    jest.advanceTimersByTime(6000);

    socket.checkAlive({ suspectDead: true });
    expect(sockets).toHaveLength(2);
    expect(sockets[0].closed).toBe(1000);
    shut();
  });

  it('방금 무엇이든 들었으면 ping 확인만 한다 (수신 처리가 밀려 ACK 가 늦은 경우)', () => {
    const { socket, sockets, shut } = setup(kind);
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ type: 'pong' });
    jest.advanceTimersByTime(6000);
    sockets[0].emit({ type: 'ack_result', delivery_receipt_id: 'r', ok: true });
    jest.advanceTimersByTime(1000);

    sockets[0].sent.length = 0;
    socket.checkAlive({ suspectDead: true });
    expect(sockets).toHaveLength(1);
    expect(sockets[0].sent).toEqual([PING]);
    shut();
  });

  it('막 열린 소켓은 조용해도 새로 붙지 않는다', () => {
    const { socket, sockets, shut } = setup(kind);
    socket.connect();
    sockets[0].emitOpen();
    jest.advanceTimersByTime(1000);

    socket.checkAlive({ suspectDead: true });
    expect(sockets).toHaveLength(1);
    shut();
  });

  it('옵션이 없으면 예전처럼 ping 확인만 한다', () => {
    const { socket, sockets, shut } = setup(kind);
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ type: 'pong' });
    jest.advanceTimersByTime(6000);

    sockets[0].sent.length = 0;
    socket.checkAlive();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].sent).toEqual([PING]);
    shut();
  });

  it('연결 중이면 그대로 둔다', () => {
    const { socket, sockets, shut } = setup(kind);
    socket.connect();
    socket.checkAlive({ suspectDead: true });
    expect(sockets).toHaveLength(1);
    shut();
  });
});

describe.each(KINDS)('$name · 1008 뒤 복구', (kind) => {
  it('같은 토큰이면 다시 붙지 않는다', () => {
    const { socket, sockets, shut } = setup(kind, { backoffMs: [50] });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);
    jest.advanceTimersByTime(5000);
    socket.checkAlive();
    expect(sockets).toHaveLength(1);
    shut();
  });

  it('토큰이 바뀌면 앞으로 나옴 확인에서 다시 붙는다', () => {
    const { socket, sockets, auth, shut } = setup(kind, { backoffMs: [50] });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);
    auth.token = 'TOK-2';

    socket.checkAlive();
    expect(sockets).toHaveLength(2);
    sockets[1].emitOpen();
    expect(socket.connected).toBe(true);
    shut();
  });

  it('새 토큰도 1008 이면 또 멈추고, 그 토큰으로는 다시 시도하지 않는다', () => {
    const { socket, sockets, auth, shut } = setup(kind, { backoffMs: [50] });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);
    auth.token = 'TOK-2';
    socket.checkAlive();
    sockets[1].emitClose(1008);

    socket.checkAlive();
    jest.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(2);
    shut();
  });

  it('토큰이 없으면 다시 붙지 않는다', () => {
    const { socket, sockets, auth, shut } = setup(kind, { backoffMs: [50] });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);
    auth.token = null;
    socket.checkAlive();
    expect(sockets).toHaveLength(1);
    shut();
  });

  it('로그아웃으로 닫은 소켓은 토큰이 바뀌어도 되살아나지 않는다', () => {
    const { socket, sockets, auth, shut } = setup(kind, { backoffMs: [50] });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);
    shut();
    auth.token = 'TOK-2';
    socket.checkAlive();
    expect(sockets).toHaveLength(1);
  });

  it('1008 이 아닌 로그아웃도 그대로다', () => {
    const { socket, sockets, auth, shut } = setup(kind);
    socket.connect();
    sockets[0].emitOpen();
    shut();
    auth.token = 'TOK-2';
    socket.checkAlive();
    expect(sockets).toHaveLength(1);
  });
});
