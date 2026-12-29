import {
  InteractionDirector,
  matchInteraction,
  sceneRoles,
  type InteractionGuards,
  type InteractionRow,
} from '../interaction-rules';
import { CHAR } from '../scene-frame';

describe('matchInteraction', () => {
  it.each([
    ['안녕', 'wave', '안녕'],
    ['안녕하세요!', 'wave', '안녕'],
    ['너 안녕?', 'wave', '안녕'],
    ['\n안녕 반가워', 'wave', '안녕'],
    ['고민이야', 'think', '고민'],
    ['저녁 뭐 먹지? 고민이야', 'think', '고민'],
    ['고민이 있어', 'think', '고민'],
    ['고민거리야', 'think', '고민'],
    ['합격', 'cheer', '합격'],
    ['나 합격했어!!!', 'cheer', '합격'],
    ['대박 축하해!', 'cheer', '축하'],
    ['힘들어', 'pat', '힘들'],
    ['오늘 좀 힘들었어...', 'pat', '힘들'],
    ['야', 'call', '야'],
    ['야!!', 'call', '야'],
    ['야아아?!', 'call', '야아아'],
    ['  야아…  ', 'call', '야아'],
    ['야~', 'call', '야'],
    // 감사 · 고마워 (2026-11-10)
    ['고마워', 'thanks', '고마워'],
    ['정말 감사합니다', 'thanks', '감사'],
    ['고맙습니다!', 'thanks', '고맙'],
  ] as const)('%s → %s', (text, kind, word) => {
    const match = matchInteraction(text);
    expect(match).toEqual({
      kind,
      start: text.indexOf(word),
      end: text.indexOf(word) + word.length,
    });
  });

  it.each([
    null,
    '',
    ' ',
    '안녕히 가세요',
    '안녕히',
    '불안녕',
    '모두안녕',
    '고민없어',
    '고민 없어',
    '고민은 없어요',
    '고민이 끝났어',
    '고민 끝',
    '고민거리 해결',
    '고민거리 안 만들래',
    '고민거리없어',
    '고민정',
    '고민 안 해',
    '불합격',
    '미합격',
    '탈합격',
    '합격 못',
    '합격안됨',
    '합격 실패',
    '합격취소',
    '합격 여부',
    '합격발표',
    '합격할까',
    '합격이 안 됐어',
    '축하 안 해',
    '축하?',
    '합격？',
    '안 힘들어',
    '안힘들어',
    '힘들지 않아',
    '힘들지않아',
    '힘들게 번 돈',
    '많이 힘들어?',
    '힘들어？',
    '야 야 야',
    '야야',
    '야 아',
    '야 나와',
  ])('오탐 %p 는 제외한다', (text) => {
    expect(matchInteraction(text)).toBeNull();
  });

  it('축하 > 위로 > 고민 > 인사 순이며 첫 유효 단어 하나만 돌려준다', () => {
    expect(matchInteraction('안녕 고민 힘들어 축하')?.kind).toBe('cheer');
    expect(matchInteraction('안녕 고민 힘들어')?.kind).toBe('pat');
    expect(matchInteraction('안녕 고민이야')?.kind).toBe('think');
    expect(matchInteraction('불합격 축하')).toEqual({ kind: 'cheer', start: 4, end: 6 });
    expect(matchInteraction('안녕히 가세요 안녕')).toEqual({ kind: 'wave', start: 8, end: 10 });
    expect(matchInteraction('축하해 합격')).toEqual({ kind: 'cheer', start: 0, end: 2 });
  });

  it('물음표는 축하와 위로만 제외한다', () => {
    expect(matchInteraction('힘들어? 고민이야')?.kind).toBe('think');
    expect(matchInteraction('합격? 안녕')?.kind).toBe('wave');
    expect(matchInteraction('야?')?.kind).toBe('call');
  });

  it('40자를 넘으면 제외한다', () => {
    expect(matchInteraction('안녕' + ' '.repeat(38))?.kind).toBe('wave');
    expect(matchInteraction('안녕' + ' '.repeat(39))).toBeNull();
    expect(matchInteraction('야' + '!'.repeat(40))).toBeNull();
  });
});

const NOW = 1_700_000_000_000;
const GUARDS: InteractionGuards = {
  enabled: true,
  viewing: true,
  searching: false,
  tapToReveal: false,
  limeBusy: false,
  nearBottom: true,
  selfId: 'me',
};

function row(messageId: string, text: string | null = '안녕', timestamp = NOW): InteractionRow {
  return { messageId, text, timestamp, senderId: 'peer' };
}

function director(): InteractionDirector {
  const d = new InteractionDirector();
  d.observe([row('baseline', 'earlier', NOW - 1_000)], GUARDS, NOW);
  return d;
}

// 2026-11-13 — 줄임말 · 새 인터랙션(잘자 · 뭐해?).
describe('matchInteraction — 더한 말', () => {
  it.each([
    ['ㄱㅅㄱㅅ', 'thanks'],
    ['ㄳ', 'thanks'],
    ['땡큐!', 'thanks'],
    ['ㅎㅇ', 'wave'],
    ['하이~', 'wave'],
    ['반가워', 'wave'],
    ['ㅊㅋㅊㅋ', 'cheer'],
    ['오늘 너무 피곤해', 'pat'],
    ['지쳤어..', 'pat'],
    ['완전 지쳐', 'pat'],
    ['잘자', 'sleep'],
    ['잘 자~', 'sleep'],
    ['굿밤', 'sleep'],
    ['좋은 꿈 꿔', 'sleep'],
    ['뭐해?', 'what'],
    ['머해', 'what'],
    ['뭐하고 있어?', 'what'],
  ])('%s → %s', (text, kind) => {
    expect(matchInteraction(text)?.kind ?? null).toBe(kind);
  });

  it.each([
    '하이라이트 봤어?',
    '하이볼 마시자',
    '애가 잘 자랐네',
    '잘 자라라',
    '이거 뭐해야 돼?',
    '뭐해도 안 돼',
    '안 피곤해',
    '피곤하지 않아',
  ])('%s 는 새 인터랙션이 아니다', (text) => {
    const kind = matchInteraction(text)?.kind ?? null;
    expect(['wave', 'sleep', 'what', 'pat']).not.toContain(kind);
  });

  it.each([
    ['사랑해', 'love'],
    ['ㅅㄹㅎ', 'love'],
    ['오늘도 ❤️', 'love'],
    ['화이팅!!', 'fight'],
    ['내일 시험 힘내', 'fight'],
    ['보고싶다', 'miss'],
    ['너무 보고 싶어', 'miss'],
    ['배고파', 'food'],
    ['밥 먹었어?', 'food'],
    ['생일 축하해!', 'bday'],
    ['생축🎉', 'bday'],
    ['ㅋㅋㅋㅋㅋ', 'laugh'],
    ['ㅋㅋㅋㅋㅋㅋㅋ!!', 'laugh'],
    ['ㅇㅋ', 'ok'],
    ['오케이~', 'ok'],
    ['OK', 'ok'],
    ['좋아', 'ok'],
    ['좋아요!', 'ok'],
    ['좋아~', 'ok'],
  ])('%s → %s', (text, kind) => {
    expect(matchInteraction(text)?.kind ?? null).toBe(kind);
  });

  it.each([
    ['ㅋㅋㅋ', null],
    ['ㅋㅋㅋㅋㅋ 진짜 웃기다', null],
    ['ㅇㅋ 그럼 내일 봐', null],
    ['좋아 그때 보자!', null],
    ['좋아해', null],
    ['이 영화 보고 싶어', null],
    ['안 보고 싶어', null],
    ['안 배고파', null],
    ['배고프지 않아', null],
    ['합격 축하해!', 'cheer'],
  ])('%s → %s (막는 경우)', (text, kind) => {
    expect(matchInteraction(text)?.kind ?? null).toBe(kind);
  });

  it('잘자는 감사 · 인사보다 먼저, 뭐해는 인사보다 먼저 고른다', () => {
    expect(matchInteraction('고마워 잘자')?.kind).toBe('sleep');
    expect(matchInteraction('안녕 뭐해?')?.kind).toBe('what');
  });
});

describe('InteractionDirector', () => {
  it('빈 목록은 기다리고 첫 최신 행은 기준점으로만 쓴다', () => {
    const d = new InteractionDirector();
    expect(d.observe([], GUARDS, NOW)).toBeNull();
    expect(d.observe([row('first')], GUARDS, NOW)).toBeNull();
    expect(d.observe([row('next')], GUARDS, NOW)).toMatchObject({
      messageId: 'next',
      kind: 'wave',
    });
  });

  it('메시지 하나는 수정·상태 변경·재전송 뒤에도 다시 발동하지 않는다', () => {
    const d = director();
    const message = row('m');
    expect(d.observe([message], GUARDS, NOW)).not.toBeNull();
    expect(d.observe([message], GUARDS, NOW + 30_000)).toBeNull();
    expect(d.observe([{ ...message, text: '축하' }], GUARDS, NOW + 30_000)).toBeNull();
    expect(d.observe([{ ...message, timestamp: NOW + 30_000 }], GUARDS, NOW + 30_000)).toBeNull();
    expect(d.observe([{ ...message, failed: true }], GUARDS, NOW + 30_000)).toBeNull();
  });

  it('처음에는 매치가 없던 글을 수정해도 발동하지 않는다', () => {
    const d = director();
    expect(d.observe([row('m', 'hello')], GUARDS, NOW)).toBeNull();
    expect(d.observe([row('m', '안녕')], GUARDS, NOW + 1_000)).toBeNull();
  });

  it('과거 로딩과 최신 행 삭제, 같은 시각의 옛 행을 새 도착으로 보지 않는다', () => {
    const d = new InteractionDirector();
    const current = row('current');
    const tiedHistory = row('tied-history');
    d.observe([current, tiedHistory], GUARDS, NOW);
    expect(
      d.observe([current, tiedHistory, row('page', '안녕', NOW - 1_000)], GUARDS, NOW),
    ).toBeNull();
    expect(d.observe([tiedHistory], GUARDS, NOW)).toBeNull();
    expect(d.observe([row('old', '안녕', NOW - 2_000)], GUARDS, NOW)).toBeNull();
    expect(d.observe([row('new', '안녕', NOW)], GUARDS, NOW)).toMatchObject({ messageId: 'new' });
  });

  it('묶음 도착에서는 최신 행만 재생하고 나머지는 나중에 드러나도 재생하지 않는다', () => {
    const d = director();
    expect(d.observe([row('newest'), row('second')], GUARDS, NOW)?.messageId).toBe('newest');
    expect(d.observe([row('second', '축하')], GUARDS, NOW + 30_000)).toBeNull();
  });

  it('최신 행보다 시각이 작은 새 글도 목록 중간에서 찾아 재생한다', () => {
    const d = director();
    const old = row('old', 'earlier', NOW - 1_000);
    const first = row('first', '안녕', NOW + 2_000);
    expect(d.observe([first, old], GUARDS, NOW)?.kind).toBe('wave');
    const later = row('later', '축하', NOW);
    expect(d.observe([first, later, old], GUARDS, NOW)).toMatchObject({
      messageId: 'later',
      kind: 'cheer',
    });
    expect(d.observe([first, later, old], GUARDS, NOW)).toBeNull();
  });

  it('같은 시각의 과거 페이지는 기존 목록 아래에 붙어도 재생하지 않는다', () => {
    const d = new InteractionDirector();
    const current = row('current');
    d.observe([current], GUARDS, NOW);
    expect(d.observe([current, row('history')], GUARDS, NOW)).toBeNull();
    expect(d.observe([row('history')], GUARDS, NOW)).toBeNull();
  });

  it.each([
    ['enabled', false],
    ['viewing', false],
    ['searching', true],
    ['tapToReveal', true],
    ['limeBusy', true],
    ['selfId', ''],
  ] as const)('가드 %s=%p 동안 버린 글은 나중에 큐에서 나오지 않는다', (key, value) => {
    const d = director();
    const message = row('m');
    expect(d.observe([message], { ...GUARDS, [key]: value }, NOW)).toBeNull();
    expect(d.observe([message], GUARDS, NOW + 1_000)).toBeNull();
    expect(d.observe([row('next')], GUARDS, NOW + 1_000)?.kind).toBe('wave');
  });

  it('받은 글은 맨 아래 근처에서만, 내 전송은 읽던 위치와 관계없이 발동한다', () => {
    const d = director();
    expect(d.observe([row('peer')], { ...GUARDS, nearBottom: false }, NOW)).toBeNull();
    expect(
      d.observe([{ ...row('mine'), senderId: 'me' }], { ...GUARDS, nearBottom: false }, NOW)?.kind,
    ).toBe('wave');
  });

  it('내 전송 판정은 다른 채팅 코드처럼 대소문자와 바깥 공백을 무시한다', () => {
    const d = director();
    expect(
      d.observe([{ ...row('mine'), senderId: ' ME ' }], { ...GUARDS, nearBottom: false }, NOW)
        ?.kind,
    ).toBe('wave');
  });

  it.each([{ hidden: true }, { failed: true }, { text: null }])(
    '숨김·실패·분석 불가 행 %p 는 제외한다',
    (change) => {
      const d = director();
      expect(d.observe([{ ...row('m'), ...change }], GUARDS, NOW)).toBeNull();
      expect(d.observe([row('m')], GUARDS, NOW + 1_000)).toBeNull();
    },
  );

  it.each([-30_001, 30_001, NaN, Infinity])('최근 30초 범위 밖 시각 %p 는 버린다', (offset) => {
    const d = director();
    expect(d.observe([row('m', '안녕', NOW + offset)], GUARDS, NOW)).toBeNull();
  });

  it.each([-30_000, 30_000])('시각 차이 %p ms 경계는 허용한다', (offset) => {
    const d = new InteractionDirector();
    d.observe([row('baseline', 'old', NOW - 40_000)], GUARDS, NOW);
    expect(d.observe([row('m', '안녕', NOW + offset)], GUARDS, NOW)?.kind).toBe('wave');
  });

  it('같은 종류와 다른 종류 모두 간격 없이 연속 재생한다', () => {
    const d = director();
    expect(d.observe([row('wave')], GUARDS, NOW)?.kind).toBe('wave');
    expect(d.observe([row('wave-again')], GUARDS, NOW)?.kind).toBe('wave');
    expect(d.observe([row('think', '고민')], GUARDS, NOW)?.kind).toBe('think');
  });

  it('다시 입장하면 기준점만 초기화하고 소비한 id는 유지한다', () => {
    const d = director();
    expect(d.observe([row('played')], GUARDS, NOW)).not.toBeNull();
    d.resetBaseline();
    expect(d.observe([row('backlog', '축하', NOW + 2_000)], GUARDS, NOW + 2_000)).toBeNull();
    expect(d.observe([row('new-kind', '축하', NOW + 3_000)], GUARDS, NOW + 3_000)?.kind).toBe(
      'cheer',
    );
    expect(d.observe([row('played', '안녕', NOW + 40_000)], GUARDS, NOW + 40_000)).toBeNull();
  });

  it('밑줄 재생은 글의 나이와 읽던 위치를 면제하고 나머지 가드는 지킨다', () => {
    const d = director();
    expect(d.observe([row('m')], GUARDS, NOW)?.kind).toBe('wave');
    expect(d.replay(GUARDS)).toBe(true);
    expect(d.replay({ ...GUARDS, viewing: false })).toBe(false);
    expect(d.replay({ ...GUARDS, nearBottom: false })).toBe(true);
    expect(d.observe([row('auto-after-replay', '축하', NOW + 1)], GUARDS, NOW + 1)?.kind).toBe(
      'cheer',
    );
  });
});

// 2026-11-12 — 다른 곳에 있다 들어오면 그 사이 온 인터랙션 중 맨 마지막만 재생, 나머지는 눌러서.
describe('InteractionDirector.enter — 들어올 때 고르기', () => {
  const SEEN = NOW - 60 * 60_000;

  it('이 방을 처음 보면(마지막으로 본 시각 없음) 고르지 않는다', () => {
    const d = new InteractionDirector();
    expect(d.enter([row('a', '안녕', NOW - 10 * 60_000)], GUARDS, null)).toEqual({
      event: null,
      extra: [],
    });
  });

  it('마지막으로 본 뒤 상대가 보낸 인터랙션 중 맨 마지막만 재생하고 나머지는 돌려준다 — 시간 제한 없음', () => {
    const d = new InteractionDirector();
    const rows = [
      row('mine', '안녕', NOW - 1_000),
      row('c', '고마워', NOW - 5 * 60_000),
      row('plain', '그냥 글', NOW - 6 * 60_000),
      row('b', '축하해', NOW - 7 * 60_000),
      row('hidden', '안녕', NOW - 8 * 60_000),
      row('old', '안녕', SEEN - 1),
    ].map((r) =>
      r.messageId === 'mine'
        ? { ...r, senderId: 'me' }
        : r.messageId === 'hidden'
          ? { ...r, hidden: true }
          : r,
    );
    const { event, extra } = d.enter(rows, GUARDS, SEEN);
    expect(event).toMatchObject({ messageId: 'c', kind: 'thanks' });
    expect(extra.map((e) => e.messageId)).toEqual(['b']);
    // 들어올 때 본 글은 다음 관찰에서 다시 나오지 않는다.
    expect(d.observe(rows, GUARDS, NOW)).toBeNull();
  });

  it('막혀 있으면(검색 중 · 읽던 자리가 위) 재생하지 않고 모두 눌러서 볼 수 있게 돌려준다', () => {
    const rows = [row('b', '안녕', NOW - 60_000), row('a', '축하', NOW - 120_000)];
    expect(
      new InteractionDirector().enter(rows, { ...GUARDS, searching: true }, SEEN),
    ).toMatchObject({ event: null, extra: [{ messageId: 'b' }, { messageId: 'a' }] });
    expect(
      new InteractionDirector().enter(rows, { ...GUARDS, nearBottom: false }, SEEN),
    ).toMatchObject({ event: null, extra: [{ messageId: 'b' }, { messageId: 'a' }] });
  });

  it("'야!' 단독 호출은 고르고, 느낌표 없는 호출 한 줄은 고르지 않는다", () => {
    const d = new InteractionDirector();
    expect(d.enter([row('call', '야!', NOW - 60_000)], GUARDS, SEEN).event).toMatchObject({
      kind: 'call',
    });
    expect(
      new InteractionDirector().enter([row('ya', '야', NOW - 60_000)], GUARDS, SEEN).event,
    ).toBeNull();
  });

  it('들어온 뒤 늦게 도착한 글(앱을 켜며 밀린 글)은 30초가 지났어도 마지막으로 본 뒤 것이면 재생한다', () => {
    const d = new InteractionDirector();
    d.enter([row('a', '그냥 글', NOW - 10 * 60_000)], GUARDS, SEEN);
    const late = row('late', '안녕', NOW - 5 * 60_000);
    expect(d.observe([late, row('a', '그냥 글', NOW - 10 * 60_000)], GUARDS, NOW)).toMatchObject({
      messageId: 'late',
    });
    // 마지막으로 본 시각보다 옛날 글은 예전처럼 30초 규칙을 따른다.
    const d2 = new InteractionDirector();
    d2.enter([row('a', '그냥 글', SEEN - 10)], GUARDS, SEEN);
    expect(
      d2.observe([row('older', '안녕', SEEN - 5), row('a', '그냥 글', SEEN - 10)], GUARDS, NOW),
    ).toBeNull();
  });
});

describe('느낌표 호출의 단독 재생', () => {
  it.each(['야!', '야!!', '야아!', '야?!', '야！'])('%s 는 한 행만으로 호출한다', (text) => {
    expect(director().observe([row('call', text)], GUARDS, NOW)).toMatchObject({
      kind: 'call',
      messageId: 'call',
      ids: ['call'],
    });
  });

  it.each(['야', '야아', '야~', '야?', '야…'])(
    '%s 는 같은 발신자의 세 행이 5초 안에 모여야 호출한다',
    (text) => {
      const d = director();
      const first = row('1', text);
      const second = row('2', text, NOW + 1_000);
      const third = row('3', text, NOW + 5_000);
      expect(d.observe([first], GUARDS, NOW)).toBeNull();
      expect(d.observe([second, first], GUARDS, NOW + 1_000)).toBeNull();
      expect(d.observe([third, second, first], GUARDS, NOW + 5_000)).toMatchObject({
        kind: 'call',
        messageId: '3',
        ids: ['3', '2', '1'],
      });
    },
  );

  it('새 id의 야!는 연속해서 매번 호출하고 같은 id는 다시 호출하지 않는다', () => {
    const d = director();
    const rows: InteractionRow[] = [];
    for (const id of ['1', '2', '3', '4']) {
      rows.unshift(row(id, '야!'));
      expect(d.observe(rows, GUARDS, NOW)).toMatchObject({
        kind: 'call',
        messageId: id,
        ids: [id],
      });
      expect(d.observe(rows, GUARDS, NOW)).toBeNull();
    }
  });

  it('단독 재생한 야!는 뒤의 두 야와 합치지 않고 새 야 세 행은 허용한다', () => {
    const d = director();
    const bang = row('bang', '야!');
    const first = row('1', '야', NOW + 1_000);
    const second = row('2', '야', NOW + 2_000);
    const third = row('3', '야', NOW + 3_000);
    expect(d.observe([bang], GUARDS, NOW)?.kind).toBe('call');
    expect(d.observe([first, bang], GUARDS, NOW + 1_000)).toBeNull();
    expect(d.observe([second, first, bang], GUARDS, NOW + 2_000)).toBeNull();
    expect(d.observe([third, second, first, bang], GUARDS, NOW + 3_000)).toMatchObject({
      kind: 'call',
      ids: ['3', '2', '1'],
    });
  });

  it('야 두 행 뒤의 야!는 한 번 호출하고 세 행을 모두 소비한다', () => {
    const d = director();
    const first = row('1', '야');
    const second = row('2', '야', NOW + 1_000);
    const bang = row('3', '야!', NOW + 2_000);
    expect(d.observe([first], GUARDS, NOW)).toBeNull();
    expect(d.observe([second, first], GUARDS, NOW + 1_000)).toBeNull();
    expect(d.observe([bang, second, first], GUARDS, NOW + 2_000)).toMatchObject({
      kind: 'call',
      messageId: '3',
      ids: ['3', '2', '1'],
    });
    expect(d.observe([bang, second, first], GUARDS, NOW + 2_000)).toBeNull();
    expect(
      d.observe([row('4', '야', NOW + 3_000), bang, second, first], GUARDS, NOW + 3_000),
    ).toBeNull();
  });

  it('묶음 도착에서 최신 도착이 아닌 야!는 재생하지 않는다', () => {
    const d = director();
    const older = row('older', '야!');
    expect(d.observe([row('newest', '야'), older], GUARDS, NOW)).toBeNull();
    expect(d.observe([older], GUARDS, NOW)).toBeNull();
  });

  it.each([
    ['enabled', false],
    ['viewing', false],
    ['searching', true],
    ['tapToReveal', true],
    ['limeBusy', true],
    ['nearBottom', false],
    ['selfId', ''],
  ] as const)('가드 %s=%p 로 버린 단독 호출도 소비한다', (key, value) => {
    const d = director();
    const bang = row('bang', '야!');
    const first = row('1', '야', NOW + 1_000);
    const second = row('2', '야', NOW + 2_000);
    expect(d.observe([bang], { ...GUARDS, [key]: value }, NOW)).toBeNull();
    expect(d.observe([bang], GUARDS, NOW)).toBeNull();
    expect(d.observe([first, bang], GUARDS, NOW + 1_000)).toBeNull();
    expect(d.observe([second, first, bang], GUARDS, NOW + 2_000)).toBeNull();
  });
});

describe('호출의 세 행 소비', () => {
  function three(now = NOW): InteractionRow[] {
    return [row('3', '야', now), row('2', '야아', now - 2_000), row('1', '야', now - 5_000)];
  }

  it('최신 세 행이 같은 발신자의 야이고 전체 5초 이내일 때만 호출한다', () => {
    const d = director();
    const rows = three();
    expect(d.observe(rows, GUARDS, NOW)).toMatchObject({
      kind: 'call',
      ids: ['3', '2', '1'],
      messageId: '3',
    });
  });

  it('발신자 표기의 대소문자와 바깥 공백이 달라도 같은 사람이다', () => {
    const rows = three().map((r, i) => ({ ...r, senderId: ['peer', 'PEER', ' peer '][i] }));
    expect(director().observe(rows, GUARDS, NOW)?.kind).toBe('call');
  });

  it.each([
    (rows: InteractionRow[]) => rows.slice(0, 2),
    (rows: InteractionRow[]) => [rows[0], { ...rows[1], senderId: 'other' }, rows[2]],
    (rows: InteractionRow[]) => [rows[0], { ...rows[1], text: '어디야' }, rows[2]],
    (rows: InteractionRow[]) => [rows[0], rows[1], { ...rows[2], timestamp: NOW - 5_001 }],
    (rows: InteractionRow[]) => [rows[0], rows[1], { ...rows[2], hidden: true }],
    (rows: InteractionRow[]) => [rows[0], rows[1], { ...rows[2], failed: true }],
    (rows: InteractionRow[]) => [rows[0], rows[1], { ...rows[2], text: null }],
    (rows: InteractionRow[]) => [rows[0], rows[1], rows[1]],
  ])('연속 조건이 깨진 세 행은 제외한다 (%#)', (change) => {
    expect(director().observe(change(three()), GUARDS, NOW)).toBeNull();
  });

  it('넷째 야는 시간이 지난 뒤에도 이미 쓴 두 id 때문에 다시 호출하지 않는다', () => {
    const d = director();
    const rows = three();
    expect(d.observe(rows, GUARDS, NOW)?.kind).toBe('call');
    expect(d.observe([row('4', '야'), ...rows.slice(0, 2)], GUARDS, NOW + 30_000)).toBeNull();
    d.resetBaseline();
    d.observe([row('backlog', 'hello', NOW + 1)], GUARDS, NOW + 30_000);
    expect(
      d.observe([row('5', '야', NOW + 2), ...rows.slice(0, 2)], GUARDS, NOW + 30_000),
    ).toBeNull();
  });

  it('가드로 버린 호출도 소비해 가드 해제 뒤 넷째 야에 나오지 않는다', () => {
    for (const guards of [
      { ...GUARDS, limeBusy: true },
      { ...GUARDS, nearBottom: false },
    ]) {
      const d = director();
      const rows = three();
      expect(d.observe(rows, guards, NOW)).toBeNull();
      expect(d.observe([row('4', '야', NOW + 1), ...rows.slice(0, 2)], GUARDS, NOW + 1)).toBeNull();
    }
  });

  it('직전 재생이 있어도 새 세 호출은 즉시 재생하고 소비한다', () => {
    const d = director();
    expect(d.observe([row('wave', '안녕', NOW - 1)], GUARDS, NOW - 1)?.kind).toBe('wave');
    const rows = three();
    expect(d.observe(rows, GUARDS, NOW)?.kind).toBe('call');
    expect(d.observe([row('4', '야', NOW + 1), ...rows.slice(0, 2)], GUARDS, NOW + 1)).toBeNull();
  });

  it('처음 목록에 있던 세 호출도 기준점에서 소비한다', () => {
    const d = new InteractionDirector();
    const rows = three();
    expect(d.observe(rows, GUARDS, NOW)).toBeNull();
    expect(d.observe([row('4', '야', NOW + 1), ...rows.slice(0, 2)], GUARDS, NOW + 1)).toBeNull();
  });
});

describe('sceneRoles', () => {
  it.each(['wave', 'think', 'cheer'] as const)('%s 는 상대가 왼쪽 a, 내가 오른쪽 b다', (kind) => {
    for (const authorIsMe of [true, false]) {
      expect(sceneRoles(kind, authorIsMe, CHAR.b, CHAR.a)).toEqual({
        sceneId: kind,
        look: { a: CHAR.a, b: CHAR.b },
      });
    }
  });

  it('힘들다고 쓴 사람이 a로 쓰다듬김을 받는다', () => {
    expect(sceneRoles('pat', true, CHAR.b, CHAR.a)).toEqual({
      sceneId: 'pat',
      look: { a: CHAR.b, b: CHAR.a },
    });
    expect(sceneRoles('pat', false, CHAR.b, CHAR.a)).toEqual({
      sceneId: 'pat',
      look: { a: CHAR.a, b: CHAR.b },
    });
  });

  it('호출한 내 화면은 callOut, 상대 화면은 발신자 모습의 callIn이다', () => {
    expect(sceneRoles('call', true, CHAR.b, CHAR.a)).toMatchObject({
      sceneId: 'callOut',
      look: { b: CHAR.b },
    });
    expect(sceneRoles('call', false, CHAR.b, CHAR.a)).toMatchObject({
      sceneId: 'callIn',
      look: { b: CHAR.a },
    });
  });
});

it('감사원 · 감사관 같은 기관 이름은 감사 모션이 아니다', () => {
  expect(matchInteraction('감사원 발표 봤어')).toBeNull();
  expect(matchInteraction('감사관이 왔대')).toBeNull();
});
