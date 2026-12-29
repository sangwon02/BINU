/**
 * 채팅 소켓(`/ws`) 생존 확인 (2026-10-27).
 *
 * ⚠️ 회귀 방어: 반쯤 끊긴(half-open) `/ws` 는 읽음 커서 같은 상대 신호를 몇 분씩 조용히
 * 버렸다. 메시지 · K_author 소켓의 규칙(`socket-heartbeat.ts`)을 그대로 쓰되, "서버가 ping 에
 * 답한다" 는 **이 연결에서 직접 받은 pong** 으로만 배운다 — `/ws` 의 pong 은 메시지 소켓보다
 * 늦게 배포되므로, 메시지 소켓이 배운 값을 빌리면 옛 서버에서 `/ws` 를 25초마다 끊고 붙인다.
 */

import { ChatSocket, RETIRE_GRACE_MS } from '@/api/ws/socket';
import {
  __resetHeartbeatServerSupportForTest,
  FOREGROUND_PONG_TIMEOUT_MS,
  PONG_SCOPE,
  SocketHeartbeat,
} from '@/api/ws/socket-heartbeat';

class MockWebSocket {
  sent: string[] = [];
  closed: { code?: number } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;

  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closed = { code };
  }
  emitOpen() {
    this.onopen?.();
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

const PING = JSON.stringify({ type: 'ping' });
const INTERVAL = 1_000;
const TIMEOUT = 300;

function setup(pingIntervalMs: number = INTERVAL) {
  const sockets: MockWebSocket[] = [];
  const socket = new ChatSocket({
    url: 'ws://x/ws',
    getToken: () => 'TOK',
    pingIntervalMs,
    pongTimeoutMs: TIMEOUT,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      sockets.push(ws);
      return ws;
    },
  });
  return { socket, sockets };
}

function pings(ws: MockWebSocket): number {
  return ws.sent.filter((t) => t === PING).length;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  __resetHeartbeatServerSupportForTest();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('ChatSocket 생존 확인', () => {
  it('열리자마자 한 번, 이후 주기마다 ping 을 보낸다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    expect(pings(sockets[0]!)).toBe(1);

    jest.advanceTimersByTime(INTERVAL);
    expect(pings(sockets[0]!)).toBe(2);
  });

  it('pong 을 한 번도 안 준 연결(옛 서버)은 무응답이어도 끊지 않는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();

    jest.advanceTimersByTime(INTERVAL * 10);

    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBeNull();
    expect(socket.connected).toBe(true);
  });

  it('이 연결에서 pong 을 받은 뒤 무응답이면 새로 붙는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });

    jest.advanceTimersByTime(INTERVAL); // 다음 ping — 이번엔 답이 없다 (half-open).
    jest.advanceTimersByTime(TIMEOUT);

    expect(sockets).toHaveLength(2);
    expect(socket.connected).toBe(false);
  });

  it('pong 이 아니어도 무엇이든 오면 살아 있는 것으로 본다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });

    jest.advanceTimersByTime(INTERVAL);
    sockets[0]!.emit({ type: 'signal', signal_type: 'read_cursor' });
    jest.advanceTimersByTime(TIMEOUT);

    expect(sockets).toHaveLength(1);
  });

  it('⚠️ 메시지 소켓이 배운 "서버가 답한다" 를 빌려 쓰지 않는다', () => {
    // 메시지 소켓(공유 축)이 pong 을 받았다 — 같은 서버라도 /ws 가 답한다는 뜻은 아니다.
    const shared = new SocketHeartbeat({ sendNow: () => {}, onDead: () => {} });
    shared.noteInbound({ type: 'pong' });

    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    jest.advanceTimersByTime(INTERVAL * 5);

    expect(sockets).toHaveLength(1);
  });

  it('다시 붙은 연결은 처음부터 다시 배운다', () => {
    const heartbeat = new SocketHeartbeat(
      { sendNow: () => {}, onDead: jest.fn() },
      INTERVAL,
      TIMEOUT,
      PONG_SCOPE.connection,
    );
    const onDead = (heartbeat as unknown as { host: { onDead: jest.Mock } }).host.onDead;
    heartbeat.start();
    heartbeat.noteInbound({ type: 'pong' });
    heartbeat.start(); // 새 연결.

    heartbeat.probe();
    jest.advanceTimersByTime(TIMEOUT);

    expect(onDead).not.toHaveBeenCalled();
    heartbeat.stop();
  });

  it('pong 은 구독자에게 넘기지 않는다', () => {
    const { socket, sockets } = setup();
    const seen: string[] = [];
    socket.onEvent((e) => seen.push(e.type));
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });

    expect(seen).toEqual(['ws_open']);
  });

  it('버린 소켓은 새 소켓이 열린 뒤에 닫는다 — 서버가 "마지막 소켓 끊김" 으로 보지 않게', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });
    jest.advanceTimersByTime(INTERVAL + TIMEOUT);

    expect(sockets).toHaveLength(2);
    expect(sockets[0]!.closed).toBeNull();
    // 버린 소켓으로 늦게 온 프레임은 구독자에게 가지 않는다.
    const seen: string[] = [];
    socket.onEvent((e) => seen.push(e.type));
    sockets[0]!.emit({ type: 'signal' });
    expect(seen).toEqual([]);

    sockets[1]!.emitOpen();
    expect(sockets[0]!.closed?.code).toBe(1000);
  });

  it('새 소켓이 끝내 안 열려도 버린 소켓은 결국 닫는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });
    jest.advanceTimersByTime(INTERVAL + TIMEOUT);
    expect(sockets[0]!.closed).toBeNull();

    jest.advanceTimersByTime(RETIRE_GRACE_MS - 1);
    expect(sockets[0]!.closed).toBeNull();
    jest.advanceTimersByTime(1);
    expect(sockets[0]!.closed?.code).toBe(1000);
  });

  it('⚠️ 강제로 닫는 유예는 서버의 앱 종료 판정 창(15초) + 하트비트 간격(5초)보다 길다', () => {
    // 서버 `WS_HB_ALIVE_WINDOW_S`(ws.py) · `chatSocket` 의 `heartbeatMs`(socket-client.ts).
    // 창 안에서 닫으면 서버가 'closed'(앱 종료)로 읽어 상대 화면이 내 비밀 메시지를 잠근다.
    const SERVER_HB_ALIVE_WINDOW_MS = 15_000;
    const CHAT_SOCKET_HEARTBEAT_MS = 5_000;
    expect(RETIRE_GRACE_MS).toBeGreaterThan(SERVER_HB_ALIVE_WINDOW_MS + CHAT_SOCKET_HEARTBEAT_MS);
  });

  it('앱이 앞으로 나오면(reconnectNow) 열린 소켓을 ping 으로 확인하고 답이 없으면 새로 붙는다', () => {
    const { socket, sockets } = setup(60_000);
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });
    const before = pings(sockets[0]!);

    expect(socket.reconnectNow()).toBe(true);
    expect(pings(sockets[0]!)).toBe(before + 1);

    jest.advanceTimersByTime(FOREGROUND_PONG_TIMEOUT_MS);
    expect(sockets).toHaveLength(2);
  });

  it('앞으로 나왔을 때 답이 오면 그대로 둔다', () => {
    const { socket, sockets } = setup(60_000);
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });

    socket.reconnectNow();
    sockets[0]!.emit({ type: 'pong' });
    jest.advanceTimersByTime(FOREGROUND_PONG_TIMEOUT_MS);

    expect(sockets).toHaveLength(1);
  });

  it('로그아웃(disconnect) 하면 ping 을 멈추고 다시 붙지 않는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0]!.emitOpen();
    sockets[0]!.emit({ type: 'pong' });
    socket.disconnect();
    const sent = sockets[0]!.sent.length;

    jest.advanceTimersByTime(INTERVAL * 5);

    expect(sockets[0]!.sent).toHaveLength(sent);
    expect(sockets).toHaveLength(1);
  });

  it('간격이 0 이면 ping 을 보내지 않는다 (기본은 꺼짐)', () => {
    const { socket, sockets } = setup(0);
    socket.connect();
    sockets[0]!.emitOpen();
    jest.advanceTimersByTime(60_000);
    expect(pings(sockets[0]!)).toBe(0);
    expect(socket.reconnectNow()).toBe(true);
    expect(pings(sockets[0]!)).toBe(0);
  });
});
