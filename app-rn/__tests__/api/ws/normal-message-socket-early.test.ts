/**
 * normalMessageSocket — 구독자가 붙기 전에 온 봉투 (2026-11-26 · `early`).
 *
 * 로그인한 셸이 뜨자마자 소켓을 열고, 암호 저장소가 준비돼 1:1 · 그룹 구독이 붙을 때까지 온
 * 봉투를 들고 있다가 넘긴다. 하나라도 잃으면 다음 접속까지 메시지가 안 보인다.
 */
import { NormalMessageSocket, type NormalDeliveryFrame } from '@/api/ws/normal-message-socket';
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

function setup(token: { value: string | null } = { value: 'TOK' }) {
  const sockets: MockWebSocket[] = [];
  const socket = new NormalMessageSocket({
    url: 'ws://x/messages/subscribe',
    getToken: () => token.value,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      sockets.push(ws);
      return ws;
    },
    backoffMs: [50],
    heartbeatIntervalMs: 60_000,
    pongTimeoutMs: 10_000,
  });
  return { socket, sockets, token };
}

const frame = (id: string, conversationId?: string) => ({
  delivery_receipt_id: id,
  envelope_base64: `ENV-${id}`,
  ...(conversationId !== undefined && { conversation_id: conversationId }),
});

const ids = (frames: NormalDeliveryFrame[]) => frames.map((f) => f.delivery_receipt_id);

beforeEach(() => {
  jest.useFakeTimers();
  __resetHeartbeatServerSupportForTest();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('NormalMessageSocket · 구독자가 붙기 전에 온 봉투', () => {
  it('들고 있다가 구독자가 붙는 즉시 도착 순서대로 넘긴다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit(frame('r1'));
    sockets[0].emit(frame('r2', 'g_abc'));
    sockets[0].emit(frame('r3'));

    const got: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => got.push(f));
    expect(ids(got)).toEqual(['r1', 'r2', 'r3']);
    expect(got[1].conversation_id).toBe('g_abc');
    socket.disconnect();
  });

  it('나중에 붙는 구독자도 아직 ACK 안 된 것을 모두 받는다 (1:1 · 그룹이 따로 붙어도 잃지 않는다)', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit(frame('d1')); // 1:1 몫
    sockets[0].emit(frame('g1', 'g_abc')); // 그룹 몫

    const direct: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => {
      direct.push(f);
      if (f.conversation_id === undefined) socket.ack(f.delivery_receipt_id); // 자기 몫만 처리 · ACK
    });
    const group: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => group.push(f));

    expect(ids(direct)).toEqual(['d1', 'g1']);
    // 1:1 이 이미 ACK 한 d1 은 빠지고, 그룹 몫 g1 은 그대로 넘어온다.
    expect(ids(group)).toEqual(['g1']);
    socket.disconnect();
  });

  it('구독자가 있으면 들고 있지 않는다 — 늦게 붙은 구독자에게 다시 넘기지 않는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    const first: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => first.push(f));
    sockets[0].emit(frame('live1'));

    const late: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => late.push(f));
    expect(ids(first)).toEqual(['live1']);
    expect(late).toEqual([]);
    socket.disconnect();
  });

  it('같은 영수증이 두 번 와도(큐 비우기 + 실시간) 한 번만 들고 있는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit(frame('dup'));
    sockets[0].emit(frame('dup'));
    const got: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => got.push(f));
    expect(ids(got)).toEqual(['dup']);
    socket.disconnect();
  });

  it('다시 접속하면 비운다 — 서버가 ACK 안 된 봉투를 처음부터 다시 보낸다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit(frame('old'));
    sockets[0].emitClose(1006);
    jest.advanceTimersByTime(50);
    sockets[1].emitOpen();
    sockets[1].emit(frame('old')); // 서버 재전송
    sockets[1].emit(frame('new'));

    const got: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => got.push(f));
    expect(ids(got)).toEqual(['old', 'new']);
    socket.disconnect();
  });

  it('로그아웃(disconnect)하면 버린다 — 다음 계정에 넘기지 않는다', () => {
    const { socket, sockets, token } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit(frame('prev-account'));
    socket.disconnect();

    token.value = 'TOK-OTHER';
    socket.connect();
    const got: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => got.push(f));
    expect(got).toEqual([]);
    socket.disconnect();
  });

  it('ACK 한 것은 들고 있지 않는다', () => {
    const { socket, sockets } = setup();
    socket.connect();
    sockets[0].emitOpen();
    sockets[0].emit(frame('a'));
    sockets[0].emit(frame('b'));
    socket.ack('a');
    const got: NormalDeliveryFrame[] = [];
    socket.onDelivery((f) => got.push(f));
    expect(ids(got)).toEqual(['b']);
    socket.disconnect();
  });
});
