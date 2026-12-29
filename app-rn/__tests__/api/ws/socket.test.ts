import { ChatSocket } from '@/api/ws/socket';
import { wsMsg } from '@/api/ws/outbound';

/** Minimal scriptable WebSocket double — drives the on* handlers by hand. */
class MockWebSocket {
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;

  constructor(
    public url: string,
    public token: string,
  ) {}

  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }

  emitOpen() {
    this.onopen?.();
  }
  emitMessage(data: unknown) {
    this.onmessage?.({ data });
  }
  emitClose(code: number, reason?: string) {
    this.onclose?.({ code, reason });
  }
  emitError() {
    this.onerror?.({});
  }
}

function setup(getToken: () => string | null = () => 'TOK', heartbeatMs?: number) {
  const sockets: MockWebSocket[] = [];
  const socket = new ChatSocket({
    url: 'ws://x/ws',
    getToken,
    heartbeatMs,
    createWebSocket: (url, token) => {
      const ws = new MockWebSocket(url, token);
      sockets.push(ws);
      return ws;
    },
  });
  return { socket, sockets };
}

describe('ChatSocket connect / handshake', () => {
  it('passes the Bearer token to the socket factory', () => {
    const { socket, sockets } = setup();
    expect(socket.connect()).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].token).toBe('TOK');
    expect(sockets[0].url).toBe('ws://x/ws');
  });

  it('returns false and opens nothing when there is no token', () => {
    const { socket, sockets } = setup(() => null);
    expect(socket.connect()).toBe(false);
    expect(sockets).toHaveLength(0);
  });

  it('closes the previous socket when replacing it (token change), and stops dispatching its events', () => {
    let token = 'TOK1';
    const { socket, sockets } = setup(() => token);
    socket.connect();
    sockets[0].emitOpen();

    token = 'TOK2';
    expect(socket.connect()).toBe(true);
    expect(sockets).toHaveLength(2);
    // old socket was closed cleanly, not orphaned
    expect(sockets[0].closed?.code).toBe(1000);
    expect(sockets[1].token).toBe('TOK2');

    // a late frame on the old socket must no longer reach subscribers
    const seen: string[] = [];
    socket.onEvent((e) => seen.push(e.type));
    sockets[0].emitMessage(JSON.stringify({ type: 'message', text: 'ghost' }));
    expect(seen).toHaveLength(0);
  });
});

describe('ChatSocket pending-queue flush', () => {
  it('queues sends while closed and flushes them on open', () => {
    const { socket, sockets } = setup();
    socket.connect();
    socket.send(wsMsg('r_1a2b3c4d', 'hi'));
    expect(sockets[0].sent).toEqual([]);

    sockets[0].emitOpen();
    expect(sockets[0].sent).toEqual([
      JSON.stringify({ type: 'msg', room_id: 'r_1a2b3c4d', text: 'hi' }),
    ]);
  });

  it('sends immediately when already open', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    socket.send(wsMsg('r_1a2b3c4d', 'yo'));
    expect(sockets[0].sent).toHaveLength(1);
  });
});

describe('ChatSocket inbound dispatch', () => {
  it('parses frames via the permissive envelope and dispatches by type', () => {
    const { socket, sockets } = setup();
    const messages: unknown[] = [];
    const all: string[] = [];
    socket.onType('message', (e) => messages.push(e));
    socket.onEvent((e) => all.push(e.type));

    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitMessage(
      JSON.stringify({
        type: 'message',
        ts: 't',
        room_id: 'r_1a2b3c4d',
        message_id: 1,
        text: 'hi',
      }),
    );

    expect(messages).toHaveLength(1);
    expect((messages[0] as { text: string }).text).toBe('hi');
    // ws_open is synthesized on open, then the message
    expect(all).toEqual(['ws_open', 'message']);
  });

  it('ignores unparseable / type-less frames without throwing', () => {
    const { socket, sockets } = setup();
    const all: string[] = [];
    socket.onEvent((e) => all.push(e.type));
    socket.connect();
    sockets[0].emitOpen();
    expect(() => sockets[0].emitMessage('}{ not json')).not.toThrow();
    expect(() => sockets[0].emitMessage(JSON.stringify({ no: 'type' }))).not.toThrow();
    expect(all).toEqual(['ws_open']);
  });

  it('unsubscribes a handler via the returned disposer', () => {
    const { socket, sockets } = setup();
    const seen: unknown[] = [];
    const off = socket.onType('dm', (e) => seen.push(e));
    socket.connect();
    sockets[0].emitOpen();
    off();
    sockets[0].emitMessage(JSON.stringify({ type: 'dm', text: 'x' }));
    expect(seen).toHaveLength(0);
  });
});

describe('ChatSocket reconnect backoff', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('reconnects on abnormal close with an exponential 1→2→4 (sec) backoff', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitClose(1006);

    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2); // +1000ms

    sockets[1].emitClose(1006);
    jest.advanceTimersByTime(2000);
    expect(sockets).toHaveLength(3); // +2000ms

    sockets[2].emitClose(1006);
    jest.advanceTimersByTime(4000);
    expect(sockets).toHaveLength(4); // +4000ms
  });

  it('resets the backoff after a successful open', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1006);
    jest.advanceTimersByTime(1000); // back to schedule[0]
    expect(sockets).toHaveLength(2);
  });

  it('does NOT reconnect on a clean 1000 close', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1000);
    jest.advanceTimersByTime(60000);
    expect(sockets).toHaveLength(1);
  });

  it('surfaces a 1008 policy violation as unauthorized and stops reconnecting', () => {
    const { socket, sockets } = setup();
    const types: string[] = [];
    socket.onEvent((e) => types.push(e.type));
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1008);

    jest.advanceTimersByTime(60000);
    expect(sockets).toHaveLength(1);
    expect(types).toContain('unauthorized');
  });
});

describe('ChatSocket disconnect', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('stops reconnection and clears the pending queue', () => {
    const { socket, sockets } = setup();
    socket.connect();
    socket.send(wsMsg('r_1a2b3c4d', 'queued'));
    socket.disconnect();

    expect(sockets[0].closed?.code).toBe(1000);
    sockets[0].emitClose(1000);
    jest.advanceTimersByTime(60000);
    expect(sockets).toHaveLength(1);

    // a fresh connect must not replay the cleared queue
    socket.connect();
    sockets[1].emitOpen();
    expect(sockets[1].sent).toEqual([]);
  });
});

/**
 * 네트워크가 돌아왔을 때의 즉시 재연결.
 *
 * ⚠️ 회귀 (2026-08-22): 이 앱에는 네트워크 상태를 아는 수단이 없다(NetInfo 도,
 * expo-network 도 안 쓴다). 끊긴 뒤 복구는 오직 지수 백오프 타이머에만 의존했고,
 * 상한이 30초라 인터넷을 고쳐도 앱은 최대 30초를 더 끊긴 채였다 — 제보: "다시
 * 연결했는데 앱은 연결된 걸 인식 못 한다".
 *
 * 백오프는 "서버가 죽었을 때 몰려가지 않기" 위한 것이다. 원인이 내 쪽 네트워크였다가
 * 복구된 순간엔 기다릴 이유가 사라지므로, 쌓인 시도 횟수를 버리고 지금 붙는다.
 */
describe('ChatSocket.reconnectNow', () => {
  it('대기 중인 백오프를 버리고 즉시 새 소켓을 연다', () => {
    jest.useFakeTimers();
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();

    // 네트워크가 끊긴다 — 비정상 종료라 재연결이 예약된다.
    sockets[0]!.emitClose(1006);
    expect(sockets).toHaveLength(1);

    // 타이머를 기다리지 않고 지금 붙는다.
    expect(socket.reconnectNow()).toBe(true);
    expect(sockets).toHaveLength(2);

    jest.useRealTimers();
  });

  it('쌓인 시도 횟수를 0으로 되돌린다 — 다음 실패가 다시 1초부터 센다', () => {
    jest.useFakeTimers();
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();

    // 오프라인 동안 시도가 쌓여 간격이 상한까지 올라간 상태를 만든다.
    for (let i = 0; i < 5; i += 1) {
      sockets[sockets.length - 1]!.emitClose(1006);
      jest.advanceTimersByTime(10_000);
    }
    const beforeCount = sockets.length;

    socket.reconnectNow();
    const afterNow = sockets.length;
    expect(afterNow).toBe(beforeCount + 1);

    // 되돌아왔으므로 다음 실패는 **1초** 뒤에 다시 시도해야 한다.
    sockets[sockets.length - 1]!.emitClose(1006);
    jest.advanceTimersByTime(1_000);
    expect(sockets.length).toBe(afterNow + 1);

    jest.useRealTimers();
  });

  it('이미 열려 있으면 소켓을 새로 만들지 않는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();

    expect(socket.reconnectNow()).toBe(true);
    expect(sockets).toHaveLength(1);
  });

  it('의도적으로 끊은 상태(로그아웃)는 되살리지 않는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    socket.disconnect();

    // 회귀 지점: 여기서 되살아나면 로그아웃 후에도 소켓이 붙는다.
    expect(socket.reconnectNow()).toBe(false);
    expect(sockets).toHaveLength(1);
  });

  it('반쯤 죽은 소켓이 남아 있어도 새로 연다', () => {
    // 네트워크가 끊기면 ws 가 null 이 아닌 채로 살아 있을 수 있다. 그대로 두면
    // connect() 가 "이미 있음" 으로 판단해 아무것도 안 한다.
    jest.useFakeTimers();
    const { socket, sockets } = setup();
    socket.connect();
    // onopen 을 안 부른다 — 연결 중이거나 반쯤 죽은 상태.
    expect(sockets).toHaveLength(1);

    socket.reconnectNow();

    expect(sockets).toHaveLength(2);
    expect(sockets[0]!.closed).not.toBeNull();
    jest.useRealTimers();
  });
});

/**
 * 생존 신호 (2026-10-21). 서버는 마지막 소켓이 끊길 때 이 신호가 최근이었는지로 "앱 종료"
 * 와 "백그라운드 정지 · 네트워크" 를 가른다 — 상대 앱은 앞의 경우에만 비밀 메시지를 잠근다.
 */
describe('ChatSocket heartbeat', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const HB = JSON.stringify({ type: 'hb' });

  it('열리자마자 한 번, 이후 주기마다 보낸다', () => {
    const { socket, sockets } = setup(() => 'TOK', 5000);
    socket.connect();
    sockets[0].emitOpen();
    expect(sockets[0].sent).toEqual([HB]);
    jest.advanceTimersByTime(5000);
    expect(sockets[0].sent).toEqual([HB, HB]);
  });

  it('닫히면 멈춘다 — 다시 열린 소켓에서 새로 시작한다', () => {
    const { socket, sockets } = setup(() => 'TOK', 5000);
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(1006);
    jest.advanceTimersByTime(5000);
    expect(sockets[0].sent).toEqual([HB]);
    // 백오프 1초 뒤 재연결
    jest.advanceTimersByTime(1000);
    sockets[1].emitOpen();
    expect(sockets[1].sent).toEqual([HB]);
  });

  it('의도적으로 끊으면 더 보내지 않는다', () => {
    const { socket, sockets } = setup(() => 'TOK', 5000);
    socket.connect();
    sockets[0].emitOpen();
    socket.disconnect();
    jest.advanceTimersByTime(20000);
    expect(sockets[0].sent).toEqual([HB]);
  });

  it('간격을 안 주면 보내지 않는다 (기본은 꺼짐)', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    jest.advanceTimersByTime(20000);
    expect(sockets[0].sent).toEqual([]);
  });
});
