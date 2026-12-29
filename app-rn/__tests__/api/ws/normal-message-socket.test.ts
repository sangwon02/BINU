/**
 * normalMessageSocket · kauthorRelaySocket — 죽은 소켓 감지와 재연결 (2026-10-20).
 *
 * 망이 바뀌거나 기기가 잠들었다 깨면 소켓이 "열림" 인 채로 끊길 수 있다. 그동안 앱은
 * 다시 붙지 않아 메시지가 앱을 껐다 켤 때까지 안 들어왔다.
 */
import { KAuthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { NormalMessageSocket } from '@/api/ws/normal-message-socket';
import { __resetHeartbeatServerSupportForTest } from '@/api/ws/socket-heartbeat';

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

function setupMessageSocket() {
  const sockets: MockWebSocket[] = [];
  const socket = new NormalMessageSocket({
    url: 'ws://x/messages/subscribe',
    getToken: () => 'TOK',
    createWebSocket: () => {
      const ws = new MockWebSocket();
      sockets.push(ws);
      return ws;
    },
    backoffMs: [50],
    heartbeatIntervalMs: 1000,
    pongTimeoutMs: 300,
  });
  return { socket, sockets };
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

describe('NormalMessageSocket · 하트비트', () => {
  it('열려 있으면 주기적으로 ping 을 보내고, 답이 끊기면 새로 붙는다', () => {
    const { socket, sockets } = setupMessageSocket();
    socket.connect();
    sockets[0].emitOpen();

    jest.advanceTimersByTime(1000);
    expect(sockets[0].sent).toContain(PING);
    sockets[0].emit({ type: 'pong' }); // 서버가 ping 에 답한다는 걸 배운다.

    jest.advanceTimersByTime(1000); // 다음 ping — 이번엔 답이 없다 (half-open).
    jest.advanceTimersByTime(300);
    expect(sockets).toHaveLength(2);
    expect(sockets[0].closed).toBe(1000);
    socket.disconnect();
  });

  it('pong 이 아니어도 무엇이든 오면 살아 있는 것으로 본다', () => {
    const { socket, sockets } = setupMessageSocket();
    socket.connect();
    sockets[0].emitOpen();
    jest.advanceTimersByTime(1000);
    sockets[0].emit({ type: 'pong' });

    jest.advanceTimersByTime(1000);
    sockets[0].emit({ type: 'ack_result', delivery_receipt_id: 'r', ok: true });
    jest.advanceTimersByTime(300);
    expect(sockets).toHaveLength(1);
    socket.disconnect();
  });

  it('ping 에 답하지 않는 옛 서버에서는 무응답을 죽음으로 보지 않는다', () => {
    const { socket, sockets } = setupMessageSocket();
    socket.connect();
    sockets[0].emitOpen();
    jest.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].closed).toBeNull();
    socket.disconnect();
  });

  it('서버가 1000 으로 닫아도 다시 붙는다', () => {
    const { socket, sockets } = setupMessageSocket();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1000);
    jest.advanceTimersByTime(50);
    expect(sockets).toHaveLength(2);
    socket.disconnect();
  });

  it('토큰 만료(1008)면 다시 붙지 않는다', () => {
    const { socket, sockets } = setupMessageSocket();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);
    jest.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(1);
  });

  it('앱이 앞으로 나오면: 닫혀 있으면 백오프를 기다리지 않고 바로 붙는다', () => {
    const sockets: MockWebSocket[] = [];
    const socket = new NormalMessageSocket({
      url: 'ws://x',
      getToken: () => 'TOK',
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      backoffMs: [60_000],
    });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1006);
    socket.checkAlive();
    expect(sockets).toHaveLength(2);
    socket.disconnect();
  });

  it('앱이 앞으로 나오면: 열려 있으면 ping 으로 확인하고 답이 없으면 새로 붙는다', () => {
    const { socket, sockets } = setupMessageSocket();
    socket.connect();
    sockets[0].emitOpen();
    jest.advanceTimersByTime(1000);
    sockets[0].emit({ type: 'pong' });

    sockets[0].sent.length = 0;
    socket.checkAlive();
    expect(sockets[0].sent).toEqual([PING]);
    jest.advanceTimersByTime(5000);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    socket.disconnect();
  });
});

describe('NormalMessageSocket · 이미 ACK 한 메시지가 다시 오면', () => {
  it('열지 않고 ACK 만 다시 보낸다 — 죽은 소켓으로 나간 ACK 가 서버에 안 닿은 경우', () => {
    const { socket, sockets } = setupMessageSocket();
    const delivered: string[] = [];
    socket.onDelivery((frame) => delivered.push(frame.delivery_receipt_id));
    socket.connect();
    sockets[0].emitOpen();

    sockets[0].emit({ delivery_receipt_id: 'r-1', envelope_base64: 'AAAA' });
    socket.ack('r-1');
    // 다시 붙은 뒤 서버가 같은 메시지를 또 보낸다.
    sockets[0].emitClose(1006);
    jest.advanceTimersByTime(50);
    sockets[1].emitOpen();
    sockets[1].emit({ delivery_receipt_id: 'r-1', envelope_base64: 'AAAA' });

    expect(delivered).toEqual(['r-1']);
    expect(sockets[1].sent).toContain(JSON.stringify({ delivery_receipt_id: 'r-1' }));
    socket.disconnect();
  });

  it('wasAcked — ACK 한 영수증만 참이다 (처리 직전 중복 걸러내기에 쓴다)', () => {
    const { socket } = setupMessageSocket();
    socket.connect();
    expect(socket.wasAcked('r-9')).toBe(false);
    socket.ack('r-9');
    expect(socket.wasAcked('r-9')).toBe(true);
    socket.disconnect();
    expect(socket.wasAcked('r-9')).toBe(false);
  });

  it('ACK 하지 못한(실패한) 메시지는 다시 오면 다시 연다', () => {
    const { socket, sockets } = setupMessageSocket();
    const delivered: string[] = [];
    socket.onDelivery((frame) => delivered.push(frame.delivery_receipt_id));
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({ delivery_receipt_id: 'r-2', envelope_base64: 'AAAA' });
    sockets[0].emit({ delivery_receipt_id: 'r-2', envelope_base64: 'AAAA' });
    expect(delivered).toEqual(['r-2', 'r-2']);
    socket.disconnect();
  });
});

describe('NormalMessageSocket · 다이내믹 아일랜드로 알린 봉투 표시 (2026-10-27)', () => {
  it('서버가 live_activity_alerted 를 실었을 때만 넘긴다', () => {
    const { socket, sockets } = setupMessageSocket();
    const frames: { id: string; alerted: boolean | undefined }[] = [];
    socket.onDelivery((frame) =>
      frames.push({ id: frame.delivery_receipt_id, alerted: frame.live_activity_alerted }),
    );
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit({
      delivery_receipt_id: 'q-1',
      envelope_base64: 'AAAA',
      live_activity_alerted: true,
    });
    sockets[0].emit({ delivery_receipt_id: 'l-1', envelope_base64: 'AAAA' });
    // 이상한 값은 표시로 치지 않는다.
    sockets[0].emit({
      delivery_receipt_id: 'x-1',
      envelope_base64: 'AAAA',
      live_activity_alerted: 'yes',
    });
    expect(frames).toEqual([
      { id: 'q-1', alerted: true },
      { id: 'l-1', alerted: undefined },
      { id: 'x-1', alerted: undefined },
    ]);
    socket.disconnect();
  });
});

describe('KAuthorRelaySocket · 하트비트', () => {
  it('pong 은 K_author 프레임으로 넘기지 않고, 무응답이면 새로 붙는다', () => {
    const sockets: MockWebSocket[] = [];
    const socket = new KAuthorRelaySocket({
      url: 'ws://x/kauthor/relay',
      getToken: () => 'TOK',
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      backoffMs: [50],
      heartbeatIntervalMs: 1000,
      pongTimeoutMs: 300,
    });
    const frames: unknown[] = [];
    socket.onFrame((f) => frames.push(f));
    socket.connect();
    sockets[0].emitOpen();
    jest.advanceTimersByTime(1000);
    expect(sockets[0].sent).toContain(PING);
    sockets[0].emit({ type: 'pong' });
    expect(frames).toEqual([]);

    jest.advanceTimersByTime(1300);
    expect(sockets).toHaveLength(2);
    socket.close();
  });

  it('서버가 1000 으로 닫아도 다시 붙는다', () => {
    const sockets: MockWebSocket[] = [];
    const socket = new KAuthorRelaySocket({
      url: 'ws://x/kauthor/relay',
      getToken: () => 'TOK',
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      backoffMs: [50],
    });
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1000);
    jest.advanceTimersByTime(50);
    expect(sockets).toHaveLength(2);
    socket.close();
  });
});
