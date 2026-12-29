/**
 * 메시지 + 시스템 알림을 한 행 배열로 엮는 규칙.
 *
 * ⚠️ 회귀 (2026-08-31 제보): 비밀 단톡방에서 "민재님이 나갔습니다" 가
 * "민재님이 초대되었습니다" **위**에 떴다 — 초대가 먼저 일어났는데도.
 *
 * 원인은 축이 둘인데 하나만 뒤집혀 있던 것이다:
 *   - 반환 배열은 `inverted` FlatList 로 간다 → **index 0 이 화면 맨 아래**
 *   - 알림 배열은 `add` 가 append 하므로 **앞쪽이 오래된 것**
 * 그래서 같은 앵커에 묶인 알림은 역순으로 넣어야 화면에서 오래된 것이 위에 온다.
 * 앵커 없는 미아 가지는 이미 `b.ts - a.ts` 내림차순으로 그 축을 반영하고 있었고,
 * **앵커가 있는 가지만** 빠져 있었다.
 *
 * 이 파일의 테스트는 전부 "화면 위→아래" 로 읽어서 확인한다 — 배열 index 로 읽으면
 * 뒤집기를 또 머리로 해야 해서, 바로 그 실수가 재발한다.
 */

import { buildThreadNoticeRows, type ThreadNoticeRow } from '@/features/chats/thread-notice-rows';
import type { SystemNotice } from '@/features/chats/system-notice-store';

interface Msg {
  messageId: string;
  timestamp: number;
}

const msg = (id: string, ts: number): Msg => ({ messageId: id, timestamp: ts });

/**
 * `sortTs` 가 자리를 정한다 — 알림이 생긴 순간의 **마지막 메시지 timestamp**.
 * `ts`(수신 시각)는 같은 자리에 둘 이상 있을 때의 순서에만 쓴다.
 */
const notice = (text: string, sortTs: number, ts = sortTs): SystemNotice => ({
  text,
  ts,
  sortTs,
  byUserId: null,
});

/**
 * 행 배열을 **화면에 보이는 순서(위 → 아래)** 로 편다.
 *
 * `inverted` 라 index 0 이 맨 아래이므로 뒤집는다. 이 한 겹이 이 테스트 파일의 핵심이다.
 */
function asScreen(rows: ThreadNoticeRow<Msg>[]): string[] {
  return [...rows].reverse().map((r) => (r.kind === 'msg' ? r.msg.messageId : r.notice.text));
}

describe('buildThreadNoticeRows', () => {
  it('알림이 없으면 메시지만 그대로 넘긴다', () => {
    const rows = buildThreadNoticeRows([msg('b', 20), msg('a', 10)], []);

    expect(asScreen(rows)).toEqual(['a', 'b']);
  });

  // 제보 화면 그대로의 재현. displayData 는 최신순이고 두 알림은 같은 말풍선에 묶였다.
  it('같은 말풍선에 묶인 알림은 일어난 순서대로 위→아래로 그린다', () => {
    const rows = buildThreadNoticeRows(
      [msg('Ddd', 30), msg('민재', 20)],
      [notice('민재님이 초대되었습니다.', 20, 11), notice('민재님이 나갔습니다.', 20, 12)],
    );

    // 초대가 먼저 → 위. 나감이 나중 → 아래. 둘 다 앵커 말풍선(민재) **아래**에 붙는다.
    expect(asScreen(rows)).toEqual([
      '민재',
      '민재님이 초대되었습니다.',
      '민재님이 나갔습니다.',
      'Ddd',
    ]);
  });

  // 뒤집기를 빠뜨리면 정확히 이 모양이 나온다 — 제보 스크린샷과 같다.
  it('뒤집기를 빠뜨린 모양(나감이 초대 위)이 나오지 않는다', () => {
    const rows = buildThreadNoticeRows(
      [msg('Ddd', 30), msg('민재', 20)],
      [notice('민재님이 초대되었습니다.', 20, 11), notice('민재님이 나갔습니다.', 20, 12)],
    );
    const screen = asScreen(rows);

    expect(screen.indexOf('민재님이 초대되었습니다.')).toBeLessThan(
      screen.indexOf('민재님이 나갔습니다.'),
    );
  });

  it('알림은 자기 시각 자리에 붙는다 (그 시각 이하의 마지막 말풍선 아래)', () => {
    const rows = buildThreadNoticeRows(
      [msg('c', 30), msg('b', 20), msg('a', 10)],
      [notice('알림', 21)],
    );

    expect(asScreen(rows)).toEqual(['a', 'b', '알림', 'c']);
  });

  // 무조건 맨 아래에 세우면 지난 나감 줄이 방금 일처럼 보인다 (제보 2026-08-20).
  it('지난 알림은 그 시각 자리에 끼워 넣는다', () => {
    const rows = buildThreadNoticeRows(
      [msg('c', 30), msg('b', 20), msg('a', 10)],
      [notice('지난 알림', 15)],
    );

    expect(asScreen(rows)).toEqual(['a', '지난 알림', 'b', 'c']);
  });

  // 앵커 메시지 id 를 쓰던 시절에는 그 메시지가 목록에 없으면 줄이 **미아**가 되어
  // 맨 아래로 떨어졌다. 정렬값은 숫자라 찾지 못할 대상이 없다 (2026-09-27).
  it('목록에 없는 메시지 사이 시각이어도 제자리에 남는다', () => {
    const rows = buildThreadNoticeRows([msg('b', 20), msg('a', 10)], [notice('알림', 15)]);

    expect(asScreen(rows)).toEqual(['a', '알림', 'b']);
  });

  it('어떤 메시지보다도 옛 알림은 맨 위로 간다', () => {
    const rows = buildThreadNoticeRows([msg('b', 20), msg('a', 10)], [notice('아주 옛 알림', 1)]);

    expect(asScreen(rows)[0]).toBe('아주 옛 알림');
  });

  it('메시지가 하나도 없어도 알림을 잃지 않는다', () => {
    const rows = buildThreadNoticeRows([], [notice('알림', 5)]);

    expect(asScreen(rows)).toEqual(['알림']);
  });
});
