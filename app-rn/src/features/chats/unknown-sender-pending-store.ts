/**
 * Sender Key 미도착 그룹 프레임 · 보류 큐 (RAM only).
 *
 * ## 왜 필요
 *
 * 그룹 봉투가 도착했는데 그 발신자의 Sender Chain 이 아직 없으면
 * (`UnknownGroup` / `UnknownSender`) 복호할 수 없다. 기존 구현은 ACK 없이 흘려
 * 보내고 **서버 재전송에 맡겼는데, 그 재전송을 촉발하는 트리거가 없었다** —
 * SKDM 이 1초 뒤에 설치돼도 이미 지나간 프레임은 아무도 다시 처리하지 않아
 * 앱을 껐다 켜기 전까지 메시지가 보이지 않았다 (2026-08-06 실기기 · 비밀 그룹
 * 첫 답장 유실).
 *
 * K_author 미도착에는 이미 같은 성격의 큐가 있다
 * (`ct-double-pending-store`). 이건 그 아래 층 (Signal Sender Keys) 용이다.
 *
 * ## 수명과 규율
 *
 * - **RAM 전용** — 봉투는 암호문이지만 굳이 디스크에 남기지 않는다. 앱 재시작
 *   시에는 WS 재연결이 서버 큐를 drain 하므로 이 큐가 없어도 복구된다.
 * - **(groupId, senderId) 축** — SKDM 설치 시점에 정확히 그 축만 꺼낸다.
 * - **상한** — 축당 최대 `MAX_PER_KEY`. 넘으면 가장 오래된 것부터 버린다
 *   (버려도 ACK 를 안 했으므로 서버 큐에 남아 재연결 시 복구된다).
 * - 로그아웃 시 `clear()` — 다음 사용자 세션에 이전 유저 프레임이 남지 않도록.
 */

export interface UnknownSenderPendingEntry {
  groupId: string;
  senderId: string;
  /** 원본 wire (base64) — 재처리 시 그대로 파이프라인에 다시 넣는다. */
  envelopeBase64: string;
  receiptId: string;
  enqueuedAt: number;
  /** 서버가 이 봉투를 다이내믹 아일랜드로 알렸나 — 재처리할 때 그대로 싣는다 (2026-10-27). */
  liveActivityAlerted?: boolean;
}

/** 축 하나당 보관 상한. 정상 흐름에서는 1~2 개면 충분하다. */
const MAX_PER_KEY = 32;

const queue = new Map<string, UnknownSenderPendingEntry[]>();

function keyOf(groupId: string, senderId: string): string {
  return `${groupId}::${senderId}`;
}

/** 보류 등록. 같은 receiptId 가 이미 있으면 중복 적재하지 않는다. */
export function enqueueUnknownSender(entry: UnknownSenderPendingEntry): void {
  const key = keyOf(entry.groupId, entry.senderId);
  const list = queue.get(key) ?? [];
  const existing = list.find((e) => e.receiptId === entry.receiptId);
  if (existing !== undefined) {
    // 같은 봉투가 다시 왔다 — 그 사이 서버가 다이내믹 아일랜드로 알렸으면 표시만 옮긴다.
    if (entry.liveActivityAlerted === true) existing.liveActivityAlerted = true;
    return;
  }
  list.push(entry);
  // 오래된 것부터 버린다 (ACK 안 했으므로 서버 큐에 남아 있다).
  while (list.length > MAX_PER_KEY) list.shift();
  queue.set(key, list);
}

/** 해당 축의 보류분을 꺼내고 큐에서 제거. 도착 순서 유지. */
export function drainUnknownSender(groupId: string, senderId: string): UnknownSenderPendingEntry[] {
  const key = keyOf(groupId, senderId);
  const list = queue.get(key);
  if (list === undefined || list.length === 0) return [];
  queue.delete(key);
  return list;
}

/** 로그아웃 · 테스트 격리. */
export function clearUnknownSenderPending(): void {
  queue.clear();
}

/** 진단용 · 현재 보류 총 개수. */
export function unknownSenderPendingSize(): number {
  let n = 0;
  for (const list of queue.values()) n += list.length;
  return n;
}
