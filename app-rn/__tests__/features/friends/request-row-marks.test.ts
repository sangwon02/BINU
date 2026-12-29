/**
 * 받은 줄에 다는 "이미 봤다" 표시 (2026-10-27) — `new-follower-seen` · `contact-request-seen` 이 같이 쓴다.
 *
 * 요청 id 는 두 사람마다 고정(`follow-{from}-{to}`)이다. 표시를 id 에 달면 거절 · 삭제 · 상대의 추가
 * 취소로 줄이 지워진 뒤 같은 사람이 다시 보낸 진짜 새 요청까지 삼킨다. 그래서 표시는 그 줄(id + 만든
 * 시각)에 단다. 다시 만든 줄은 시각이 달라 예전 표시와 맞지 않는다.
 */
import {
  EMPTY_ROW_MARKS,
  EXISTING_ROW_CLOCK_SLACK_MS,
  existingRowMark,
  existingRowMarkId,
  hasRowMark,
  reconcileRowMarks,
  requestRowKey,
  toRowMarks,
  type RequestRowRef,
} from '@/features/friends/request-row-marks';

const ID = 'follow-bob-me';
const T_OLD = '2026-10-01T00:00:00.123456+00:00';
const T_NEW = '2026-10-27T12:00:00.654321+00:00';
const MARKED_AT = Date.parse('2026-10-27T09:00:00+00:00');

function row(createdAt: string | null, id = ID): RequestRowRef {
  return { request_id: id, created_at: createdAt };
}

describe('requestRowKey', () => {
  it('같은 id 라도 다시 만든 줄(새 시각)은 다른 값이다', () => {
    expect(requestRowKey(row(T_OLD))).not.toBe(requestRowKey(row(T_NEW)));
    expect(requestRowKey(row(T_OLD))).toBe(requestRowKey(row(T_OLD)));
  });

  it('시각이 없는 옛 줄도 다시 만든 줄(시각 있음)과 다르다', () => {
    expect(requestRowKey(row(null))).not.toBe(requestRowKey(row(T_NEW)));
    expect(requestRowKey({ request_id: ID })).toBe(requestRowKey(row(null)));
  });
});

describe('hasRowMark', () => {
  it('줄 표시는 그 줄에만 — 같은 사람이 다시 보낸 줄은 아니다', () => {
    const marks = toRowMarks([requestRowKey(row(T_OLD))]);
    expect(hasRowMark(marks, row(T_OLD))).toBe(true);
    expect(hasRowMark(marks, row(T_NEW))).toBe(false);
    expect(hasRowMark(EMPTY_ROW_MARKS, row(T_OLD))).toBe(false);
  });

  it('미리 단 표시는 적은 그때 이미 있던 줄만 — 그 뒤에 만든 줄은 아니다', () => {
    const marks = toRowMarks([existingRowMark(ID, MARKED_AT)]);
    expect(hasRowMark(marks, row(T_OLD))).toBe(true);
    expect(hasRowMark(marks, row(T_NEW))).toBe(false);
    // 다른 사람의 줄은 상관없다.
    expect(hasRowMark(marks, row(T_OLD, 'follow-eve-me'))).toBe(false);
  });

  it('미리 단 표시는 기기 시계가 몇 분 늦어도 그때 있던 줄을 놓치지 않는다', () => {
    const marks = toRowMarks([existingRowMark(ID, MARKED_AT)]);
    const justAfter = new Date(MARKED_AT + EXISTING_ROW_CLOCK_SLACK_MS - 1000).toISOString();
    const wellAfter = new Date(MARKED_AT + EXISTING_ROW_CLOCK_SLACK_MS + 1000).toISOString();
    expect(hasRowMark(marks, row(justAfter))).toBe(true);
    expect(hasRowMark(marks, row(wellAfter))).toBe(false);
  });

  it('시각을 모르는 줄은 미리 단 표시가 가리킨다(다시 만든 줄은 늘 시각이 있다)', () => {
    const marks = toRowMarks([existingRowMark(ID, MARKED_AT)]);
    expect(hasRowMark(marks, row(null))).toBe(true);
  });

  it('옛 앱이 적은 id 만의 표시는 그 id 의 줄을 가리킨다 — 업데이트해도 이미 띄운 요청이 다시 안 뜬다', () => {
    const marks = toRowMarks([ID]);
    expect(hasRowMark(marks, row(T_OLD))).toBe(true);
  });
});

describe('reconcileRowMarks — 받은 목록을 새로 받은 뒤', () => {
  it('목록에 있는 줄의 표시는 그대로 — 바뀐 게 없으면 null(쓰지 않는다)', () => {
    const entries = [requestRowKey(row(T_OLD))];
    expect(reconcileRowMarks(entries, [row(T_OLD)])).toBeNull();
    expect(reconcileRowMarks([], [row(T_OLD)])).toBeNull();
  });

  it('같은 사람이 다시 보낸 줄(새 시각)이 보이면 예전 줄의 표시는 지운다 — 새 줄에 옮겨 달지 않는다', () => {
    const old = requestRowKey(row(T_OLD));
    expect(reconcileRowMarks([old], [row(T_NEW)])).toEqual([]);
    expect(hasRowMark(toRowMarks([old]), row(T_NEW))).toBe(false);
  });

  it('목록에서 빠진 줄 표시는 둔다 — 서로 추가로 숨은 줄이 같은 시각으로 돌아오면 다시 안 뜬다', () => {
    const hidden = requestRowKey(row(T_OLD));
    const other = requestRowKey(row(T_OLD, 'follow-eve-me'));
    // 서로 추가가 돼 bob 의 줄이 목록에서 빠졌다 — 지우지 않고 목록에 있는 줄 뒤로만 간다.
    expect(reconcileRowMarks([hidden, other], [row(T_OLD, 'follow-eve-me')])).toEqual([
      other,
      hidden,
    ]);
    expect(reconcileRowMarks([other, hidden], [row(T_OLD, 'follow-eve-me')])).toBeNull();
    expect(reconcileRowMarks([hidden], [])).toBeNull();
    // 다른 기기에서 친구 삭제 — 같은 줄(같은 시각)이 돌아오면 표시가 그대로 가린다.
    expect(hasRowMark(toRowMarks([hidden]), row(T_OLD))).toBe(true);
  });

  it('미리 단 표시는 아직 목록에 없으면 둔다 — 친구 삭제 직후 목록이 다시 오기 전', () => {
    const entries = [existingRowMark(ID, MARKED_AT)];
    expect(reconcileRowMarks(entries, [])).toBeNull();
    expect(reconcileRowMarks(entries, [row(T_OLD, 'follow-eve-me')])).toBeNull();
  });

  it('미리 단 표시는 그 줄이 처음 보이면 그 줄 표시로 바뀐다', () => {
    const bound = reconcileRowMarks([existingRowMark(ID, MARKED_AT)], [row(T_OLD)]) ?? [];
    expect(bound).toEqual([requestRowKey(row(T_OLD))]);
    // 묶인 뒤에는 같은 사람이 다시 보낸 줄을 가리키지 않는다.
    expect(hasRowMark(toRowMarks(bound), row(T_NEW))).toBe(false);
    expect(reconcileRowMarks(bound, [row(T_NEW)])).toEqual([]);
  });

  it('미리 단 표시는 그 뒤에 만든 줄만 보이면 지운다 — 가리키던 줄은 이미 없다', () => {
    expect(reconcileRowMarks([existingRowMark(ID, MARKED_AT)], [row(T_NEW)])).toEqual([]);
  });

  it('옛 id 표시는 줄이 있으면 그 줄에 묶고, 없으면 지운다', () => {
    expect(reconcileRowMarks([ID], [row(T_OLD)])).toEqual([requestRowKey(row(T_OLD))]);
    expect(reconcileRowMarks([ID], [])).toEqual([]);
  });

  it('목록에 있는 줄끼리는 순서(최근이 앞) 그대로, 같은 줄로 묶인 표시는 하나만 남긴다', () => {
    const other = requestRowKey(row(T_OLD, 'follow-eve-me'));
    const bound = requestRowKey(row(T_OLD));
    const next = reconcileRowMarks(
      [existingRowMark(ID, MARKED_AT), other, ID],
      [row(T_OLD), row(T_OLD, 'follow-eve-me')],
    );
    expect(next).toEqual([bound, other]);
  });
});

/**
 * 저장 개수 상한을 넘으면 뒤부터 빠진다 — 리뷰 지적(2026-10-29). 예전에는 적은 순서 그대로라, 오래전에
 * 본 나를 추가한 사람(아직 목록에 있다)의 표시가 숨은 줄 · 없는 줄의 표시보다 먼저 빠져 그 사람이 새
 * 사람처럼 다시 떴다.
 */
describe('reconcileRowMarks — 빠질 순서', () => {
  const live = (name: string) => row(T_OLD, `follow-${name}-me`);

  it('지금 목록에 있는 줄 → 아직 못 본 미리 단 표시 → 목록에 없는 줄 순서로 모은다', () => {
    const hiddenA = requestRowKey(live('a'));
    const preB = existingRowMark('follow-b-me', MARKED_AT);
    const liveC = requestRowKey(live('c'));
    const hiddenD = requestRowKey(live('d'));
    const liveE = requestRowKey(live('e'));
    // 묶일 미리 단 표시 · 옛 id 표시도 목록에 있는 줄 묶음으로 간다.
    const preF = existingRowMark('follow-f-me', MARKED_AT);
    const oldG = 'follow-g-me';

    const next = reconcileRowMarks(
      [hiddenA, preB, liveC, hiddenD, preF, liveE, oldG],
      [live('c'), live('e'), live('f'), live('g')],
    );
    expect(next).toEqual([
      liveC,
      requestRowKey(live('f')),
      liveE,
      requestRowKey(live('g')),
      preB,
      hiddenA,
      hiddenD,
    ]);
    // 같은 목록으로 다시 맞추면 바뀌는 게 없다 — 쓰지 않는다.
    expect(reconcileRowMarks(next ?? [], [live('c'), live('e'), live('f'), live('g')])).toBeNull();
  });

  it('숨은 줄이 목록에 돌아오면 앞으로 온다', () => {
    const a = requestRowKey(live('a'));
    const b = requestRowKey(live('b'));
    expect(reconcileRowMarks([b, a], [live('b')])).toBeNull();
    expect(reconcileRowMarks([b, a], [live('a')])).toEqual([a, b]);
  });
});

describe('existingRowMark', () => {
  it('미리 단 표시에서 id 를 다시 읽는다 — id 에 쌍점이 있어도', () => {
    expect(existingRowMarkId(existingRowMark(ID, MARKED_AT))).toBe(ID);
    expect(existingRowMarkId(existingRowMark('follow-a:b-me', 1))).toBe('follow-a:b-me');
    expect(existingRowMarkId(requestRowKey(row(T_OLD)))).toBeNull();
    expect(existingRowMarkId(ID)).toBeNull();
  });
});
