/**
 * 저장 승인 요청 — **큐 재생 방어**.
 *
 * 2026-07-29 증상: "요청한 적 없는데 상대가 저장을 요청했다고 계속 뜬다."
 *
 * 원인: 서버는 WS push 로 신호를 보내면서 `delivered_at` 을 일부러 안 찍는다(확정
 * 배달은 `GET /pending`). 그런데 라이브 비밀 스레드는 그 따라잡기를 쓰지 않아 저장
 * 요청 신호가 큐에 미배달로 남고, WS 를 다시 붙일 때마다 재생된다. 신호 수명도
 * 30일이었다. 게다가 오늘 `_extra_signal_payload` 로 재생 신호의 `media_message_id`
 * 를 복구하면서, 예전엔 가드에 걸려 조용히 버려지던 재생분이 이제 **배너까지 뜬다**.
 *
 * 서버 수명을 3분으로 줄였고(`_EPHEMERAL_SIGNAL_TTL`), 그 안에서도 재접속마다
 * 반복되므로 스토어가 "한 번 처리한 요청 id" 를 기억해 다시 띄우지 않는다.
 */

import {
  SAVE_BANNER_TIMEOUT_MS,
  SAVE_DECISION,
  useSaveRequestStore,
} from '@/features/media/save-request-store';

const ROOM = 'r_secret';

function reset() {
  useSaveRequestStore.setState({
    incoming: new Map(),
    outgoing: new Map(),
    handledRequestIds: [],
  });
}

function arrive(requestId: string) {
  useSaveRequestStore.getState().addIncoming({
    requestId,
    conversationId: ROOM,
    mediaMessageId: 'm1',
    requester: 'bob',
  });
}

function incomingIds(): string[] {
  return [...useSaveRequestStore.getState().incoming.keys()];
}

describe('save-request 큐 재생 방어', () => {
  beforeEach(reset);

  it('답한 요청이 재생돼도 배너가 다시 뜨지 않는다', () => {
    arrive('req-1');
    expect(incomingIds()).toEqual(['req-1']);

    // 방장이 허용/거부 → consume.
    expect(useSaveRequestStore.getState().consumeIncoming('req-1')).not.toBeNull();
    expect(incomingIds()).toEqual([]);

    // WS 재연결 — 서버가 같은 신호를 다시 밀어 넣는다.
    arrive('req-1');
    expect(incomingIds()).toEqual([]);
  });

  it('아직 답하지 않은 요청이 재생돼도 30초 카운트다운이 처음으로 되돌아가지 않는다', () => {
    arrive('req-2');
    useSaveRequestStore.getState().markBannerShown(ROOM, 1_000);
    expect(useSaveRequestStore.getState().incoming.get('req-2')?.bannerShownAtMs).toBe(1_000);

    arrive('req-2');

    // 덮어썼다면 0 으로 돌아가 카운트다운이 재접속마다 리셋된다.
    expect(useSaveRequestStore.getState().incoming.get('req-2')?.bannerShownAtMs).toBe(1_000);
  });

  it('만료된 요청은 재생돼도 돌아오지 않는다', () => {
    arrive('req-3');
    // 0 은 "아직 안 띄움" 을 뜻하는 sentinel 이라 만료 대상이 아니다 — 실제 시각을 준다.
    useSaveRequestStore.getState().markBannerShown(ROOM, 1_000);

    const { expiredIncoming } = useSaveRequestStore
      .getState()
      .tick(1_000 + SAVE_BANNER_TIMEOUT_MS + 1);
    expect(expiredIncoming.map((r) => r.requestId)).toEqual(['req-3']);
    expect(incomingIds()).toEqual([]);

    arrive('req-3');
    expect(incomingIds()).toEqual([]);
  });

  it('방을 비우며 버린 요청도 돌아오지 않는다 (모듈 분리 · 방 나가기)', () => {
    arrive('req-4');
    useSaveRequestStore.getState().clearConversation(ROOM);
    expect(incomingIds()).toEqual([]);

    arrive('req-4');
    expect(incomingIds()).toEqual([]);
  });

  it('새 요청은 정상적으로 뜬다 — 방어가 전부를 막아 버리면 안 된다', () => {
    arrive('req-5');
    useSaveRequestStore.getState().consumeIncoming('req-5');

    arrive('req-6');
    expect(incomingIds()).toEqual(['req-6']);
  });

  it('요청자 쪽 상태는 그대로 — 응답 처리에는 영향이 없다', () => {
    useSaveRequestStore
      .getState()
      .createOutgoing({ requestId: 'req-7', conversationId: ROOM, mediaMessageId: 'm7', nowMs: 0 });
    useSaveRequestStore
      .getState()
      .applyResponse({ requestId: 'req-7', mediaMessageId: 'm7', decision: SAVE_DECISION.accept });

    expect(useSaveRequestStore.getState().outgoing.get('m7')?.state).toBe('APPROVED');
  });
});
