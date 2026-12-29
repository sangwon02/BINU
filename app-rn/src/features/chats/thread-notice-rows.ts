import type { SystemNotice } from './system-notice-store';

/**
 * 메시지와 시스템 알림을 **시간 한 축으로** 합쳐 하나의 행 배열로 만든다 (순수 함수).
 *
 * ## 왜 시간 하나로 정하는가 (2026-09-27)
 *
 * 예전에는 알림마다 "바로 아래에 붙을 메시지 id"(앵커)를 들고 다녔다. 그런데 그
 * 메시지가 목록에 없으면(페이지네이션 · 삭제 · 재진입) 줄이 **미아**가 되어 맨 아래로
 * 떨어졌고, 자리를 다시 잡아 주는 보조 로직이 재진입 때 오작동해 멀쩡한 줄까지
 * 끌어내렸다. 정렬값 숫자 하나로 두면 찾지 못할 대상이 없다.
 *
 * `SystemNotice.sortTs` 는 알림이 생긴 순간의 **마지막 메시지 timestamp** 라,
 * 메시지와 같은 출처의 값이다 — 기기 간 시계 차가 끼어들지 않는다.
 *
 * ## 축 방향
 *
 * - `messages`(= 화면의 `displayData`)는 **최신순**: index 0 이 가장 최신.
 * - 반환 배열은 `inverted` FlatList 로 들어간다: **index 0 이 화면 맨 아래**.
 *
 * 그래서 알림도 **최신순**으로 세워 같은 방향으로 끼워 넣는다. 같은 `sortTs` 끼리는
 * 늦게 들어온 것(`ts` 가 큰 것)이 화면에서 아래에 온다 — 초대·나감이 같은 자리에
 * 묶였을 때 실제 일어난 순서대로 보인다 (2026-08-31 제보).
 *
 * React 밖에 두는 이유: 이 정렬은 렌더와 상관이 없는데, 컴포넌트의 `useMemo` 안에
 * 있으면 검증하려고 스레드 화면을 통째로 띄워야 한다.
 */

/** 행 하나. `msg` 의 실제 타입은 스레드마다 달라 제네릭으로 받는다. */
export type ThreadNoticeRow<TMessage> =
  | { kind: 'msg'; msg: TMessage }
  | { kind: 'notice'; notice: SystemNotice };

/** 이 함수가 메시지에서 읽는 것은 id 와 시각뿐이다. */
export interface ThreadRowMessage {
  messageId: string;
  timestamp: number;
}

export function buildThreadNoticeRows<TMessage extends ThreadRowMessage>(
  /** 최신순(index 0 = 가장 최신). 화면의 `displayData` 를 그대로 넘긴다. */
  messages: readonly TMessage[],
  /** 순서 무관. `system-notice-store` 의 방 배열을 그대로 넘긴다. */
  notices: readonly SystemNotice[] | undefined,
): ThreadNoticeRow<TMessage>[] {
  const list = notices ?? [];
  if (list.length === 0) return messages.map((msg) => ({ kind: 'msg' as const, msg }));

  // 최신순. 동률이면 늦게 들어온 것을 앞(=화면 아래)에 둔다.
  const pending = [...list].sort((a, b) => b.sortTs - a.sortTs || b.ts - a.ts);

  const rows: ThreadNoticeRow<TMessage>[] = [];
  let pi = 0;
  /** `bound` 보다 최신인 알림을 먼저 흘려보낸다. `null` 이면 남은 것 전부. */
  const flushNewerThan = (bound: number | null) => {
    while (pi < pending.length && (bound === null || pending[pi]!.sortTs >= bound)) {
      rows.push({ kind: 'notice', notice: pending[pi]! });
      pi += 1;
    }
  };

  for (const msg of messages) {
    // `>=` 라 같은 시각이면 알림이 메시지보다 앞(=화면 아래)에 온다. 알림은 그
    // 메시지 **다음에** 일어난 사건이므로 이게 맞다.
    flushNewerThan(msg.timestamp);
    rows.push({ kind: 'msg', msg });
  }
  flushNewerThan(null); // 어떤 메시지보다도 옛것 — 맨 위(가장 오래된 쪽).
  return rows;
}
