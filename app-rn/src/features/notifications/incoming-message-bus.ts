/**
 * 수신 메시지 → 알림 사이의 얇은 pub/sub.
 *
 * ## WHY
 *
 * OS 알림과 인앱 배너는 `chat-notifications.ts` 의 `post()` 하나로 나간다. 그런데
 * 그 훅은 **레거시 `chatSocket`의 `'message'` 이벤트**만 구독한다.
 *
 * 일반채팅이 Signal 스택으로 컷오버되면서 수신 경로가
 * `/messages/subscribe`(`normal-message-subscription.ts`) 로 바뀌었고, 아무도 그
 * 이벤트를 알림으로 연결하지 않아 **OS 알림도 인앱 배너도 뜨지 않게 됐다.**
 *
 * 구독 훅이 파이프라인을 직접 import 하면 순환이 생기고, 반대로 파이프라인이
 * 알림 훅의 내부(post/activeRef/dedupe)를 알면 결합이 심해진다. 그래서 최소한의
 * 버스만 둔다 — 파이프라인은 "받았다" 만 알리고, **무엇을 띄울지·띄울지 말지는
 * 알림 훅이 결정**한다 (열려 있는 방은 제외, 자기 에코 제외 등).
 *
 * ## 알림과 배지는 다른 것이다
 *
 * 처음엔 비밀채팅을 아예 발행하지 않았다(제품 규율상 무알림이라서). 그 결과 **비밀방은
 * 목록 안읽음 배지도 영영 오르지 않았다** — 알림을 끄려다 카운트까지 같이 꺼진 것이다.
 * 지금은 비밀방도 발행하고 `isSecret` 로 표시만 한다: 배지·목록 갱신은 항상, OS 알림·
 * 인앱 배너는 일반방만. 무엇을 띄울지는 여전히 구독자가 정한다.
 */

export interface IncomingNormalMessage {
  /** 대화 식별자 — 일반/비밀 1:1 은 상대 userId · 그룹은 방 id(`g_`/`sg_`). */
  conversationId: string;
  /** 보낸 사람 userId. 자기 에코 판별에 쓴다. */
  senderId: string;
  /**
   * 이미 복호화된 본문. 첨부는 파일명이 포함된 미디어 봉투일 수 있으므로 알림에
   * 그대로 싣지 않고 표시용 파일명으로 변환한다. 본문이 비어 있어도 **도착은 도착**
   * 이라 배지는 올라가야 한다.
   */
  bodyText: string;
  /**
   * **비밀 1:1** 인가. 이름 그대로 1:1 축만 뜻한다 — 배지 버킷을 `secret:` 접두로
   * 가르는 데 쓰인다(`unread-store`). 비밀 **그룹**은 방 id 가 username 과 충돌할 수
   * 없어 접두 없는 방 id 버킷을 쓰므로 여기서는 false 다.
   */
  isSecret: boolean;
  /**
   * 본문을 OS 알림·인앱 배너에 **절대 노출하지 않는다**.
   *
   * ⚠️ 왜 `isSecret` 과 따로 두는가 (2026-08-17): 그 플래그 하나가 두 가지를 겸하고
   * 있었다 — (1) 배지 버킷 키 (2) 알림 억제. 비밀 1:1 은 둘 다 참이라 문제가 없었다.
   * 그런데 비밀 **그룹**은 버킷은 접두 없는 방 id 여야 하고(=isSecret false) 알림은
   * 막아야 한다. 겸용 플래그로는 이 조합을 표현할 수 없어서, 그대로 두면 비밀 그룹
   * 본문이 알림 표시줄에 그대로 뜬다.
   *
   * 미지정이면 `isSecret` 을 따른다 (기존 호출부 계약 유지).
   */
  suppressNotification?: boolean;
  /**
   * 서버가 이 메시지를 아이폰 다이내믹 아일랜드(편지 Live Activity)로 이미 알렸나 (2026-10-27).
   * 그런 메시지에서만 앱 배너를 거른다(`chat-notifications.ts`) — 나머지는 앱 배너가 유일한 알림일
   * 수 있다.
   */
  liveActivityAlerted?: boolean;
  /** 메시지를 보낸 시각(epoch ms) — 인앱 배너의 "1h ago". 없으면 방금 온 것으로 친다. */
  sentAt?: number;
  /**
   * 일반 1:1 모듈 보호(2026-11-01) — 보호된 작성자의 메시지. OS 알림 · 인앱 배너에 본문 대신 고정 문구
   * "새 메시지" 만 띄운다(본문을 열 수 있어도 — 알림은 키를 지운 뒤에도 남는다). 빈 문자열로 넘기면 알림
   * 자체가 안 뜨므로 따로 표시한다.
   */
  contentFree?: boolean;
}

type Listener = (message: IncomingNormalMessage) => void;

const listeners = new Set<Listener>();

/** 알림 훅이 구독. 반환값으로 해제. */
export function onIncomingNormalMessage(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 수신 파이프라인이 발행. 리스너가 없으면 조용히 no-op 이므로 파이프라인은
 * 알림 기능의 존재 여부를 신경 쓰지 않아도 된다.
 */
export function publishIncomingNormalMessage(message: IncomingNormalMessage): void {
  listeners.forEach((listener) => {
    try {
      listener(message);
    } catch {
      // 알림 실패가 메시지 수신을 깨뜨리면 안 된다.
    }
  });
}
