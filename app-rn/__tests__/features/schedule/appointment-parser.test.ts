import {
  findAppointment,
  flipMeridiem,
  formatAppointment,
  type WallClock,
} from '@/features/schedule/appointment-parser';

// 기준 시각: 2026-10-22 (목) 01:50 — 벽시계 값이라 테스트 기계의 시간대와 무관하다.
const NOW: WallClock = { year: 2026, month: 10, day: 22, hour: 1, minute: 50 };

function at(text: string, now: WallClock = NOW) {
  const found = findAppointment(text, now);
  return found && { ...found.when, guessed: found.meridiemGuessed, dated: found.hasExplicitDate };
}

describe('findAppointment · 날짜', () => {
  it('N월 N일 + 오후 N시', () => {
    expect(at('10월 25일 오후 3시에 볼까?')).toMatchObject({
      month: 10,
      day: 25,
      hour: 15,
      minute: 0,
      guessed: false,
      dated: true,
    });
  });

  it('지난 달 · 날이면 내년', () => {
    expect(at('1월 3일 저녁 7시 약속')).toMatchObject({ year: 2027, month: 1, day: 3, hour: 19 });
  });

  it('M/D 표기', () => {
    expect(at('11/2 15:30 회의')).toMatchObject({ month: 11, day: 2, hour: 15, minute: 30 });
  });

  it('N일만 — 이번 달, 지났으면 다음 달', () => {
    expect(at('28일 2시에 보자')).toMatchObject({ month: 10, day: 28, hour: 14 });
    expect(at('5일 2시에 보자')).toMatchObject({ month: 11, day: 5, hour: 14 });
  });

  it('오늘 · 내일 · 모레', () => {
    expect(at('오늘 저녁 7시 어때')).toMatchObject({ day: 22, hour: 19 });
    expect(at('내일 점심 12시 반에 만나')).toMatchObject({ day: 23, hour: 12, minute: 30 });
    expect(at('모레 오전 10시')).toMatchObject({ day: 24, hour: 10 });
  });

  it('요일 — 가장 가까운 그날 · 이번 주 · 다음 주(월요일 시작)', () => {
    // 오늘은 목요일.
    expect(at('토요일 2시에 볼까')).toMatchObject({ day: 24, hour: 14 });
    expect(at('토욜 2시 ㄱ?')).toMatchObject({ day: 24, hour: 14 });
    expect(at('다음 주 월요일 오전 9시 미팅')).toMatchObject({ day: 26, hour: 9 });
    expect(at('다음주 토요일 6시')).toMatchObject({ month: 10, day: 31, hour: 18 });
    expect(at('이번 주 화요일 3시')).toBeNull(); // 이미 지났다
  });
});

describe('findAppointment · 시각', () => {
  it('오전/오후를 안 쓰면 짐작하고 표시한다', () => {
    expect(at('내일 3시')).toMatchObject({ hour: 15, guessed: true });
    expect(at('내일 10시')).toMatchObject({ hour: 10, guessed: true });
  });

  it('시간대 말로 정한다', () => {
    expect(at('내일 밤 11시')).toMatchObject({ hour: 23, guessed: false });
    expect(at('내일 새벽 5시')).toMatchObject({ hour: 5 });
    expect(at('내일 아침 8시 20분')).toMatchObject({ hour: 8, minute: 20 });
    expect(at('내일 정오에 보자')).toMatchObject({ hour: 12, minute: 0 });
  });

  it('24시간제', () => {
    expect(at('내일 17시')).toMatchObject({ hour: 17, guessed: false });
  });
});

describe('findAppointment · 잡지 않는 것', () => {
  it('시각이 없으면 아니다', () => {
    expect(at('10월 25일에 보자')).toBeNull();
  });

  it('날짜도 약속 말도 없으면 아니다', () => {
    expect(at('어제 3시에 일어났어')).toBeNull();
    expect(at('3시에 일어났어')).toBeNull();
  });

  it('N시간은 시각이 아니다', () => {
    expect(at('1시간 뒤에 보자')).toBeNull();
  });

  it('날짜 없이 약속 말만 — 오늘 그 시각, 지났으면 내일', () => {
    expect(at('3시에 볼까')).toMatchObject({ day: 22, hour: 15, dated: false });
    expect(at('1시에 볼까')).toMatchObject({ day: 22, hour: 13 });
    expect(at('오전 1시에 볼까')).toMatchObject({ day: 23, hour: 1 });
  });

  it('지난 시각은 아니다', () => {
    expect(at('오늘 오전 1시에 보자')).toBeNull();
  });

  it('없는 날짜는 아니다', () => {
    expect(at('2월 30일 3시')).toBeNull();
    expect(at('13월 1일 3시')).toBeNull();
  });

  it('빈 문자열', () => {
    expect(at('')).toBeNull();
  });
});

describe('formatAppointment · flipMeridiem', () => {
  it('요일 · 오전/오후 · 분을 붙인다', () => {
    expect(formatAppointment({ year: 2026, month: 10, day: 25, hour: 15, minute: 30 })).toBe(
      '10월 25일 (일) 오후 3시 30분',
    );
    expect(formatAppointment({ year: 2026, month: 10, day: 24, hour: 0, minute: 0 })).toBe(
      '10월 24일 (토) 오전 12시',
    );
  });

  it('오전 ↔ 오후', () => {
    const c = { year: 2026, month: 10, day: 24, hour: 3, minute: 0 };
    expect(flipMeridiem(c).hour).toBe(15);
    expect(flipMeridiem(flipMeridiem(c)).hour).toBe(3);
  });
});

describe('findAppointment · 장소 · 강조 자리', () => {
  const pick = (text: string) => {
    const found = findAppointment(text, NOW);
    return (
      found && {
        place: found.place,
        spans: found.spans.map((s) => `${s.kind}:${text.slice(s.start, s.end)}`),
      }
    );
  };

  it('목업 문장 — 역 출구를 풀어 쓰고, 날짜 · 시각은 한 덩어리로 강조한다', () => {
    expect(pick('토요일 2시에 강남역 4출에서 볼래?')).toEqual({
      place: '강남역 4번 출구',
      spans: ['when:토요일 2시', 'place:강남역 4출'],
    });
  });

  it('~에서 앞 단어 · 앞/근처는 앞 단어와 붙인다', () => {
    expect(pick('내일 3시에 스타벅스에서 보자')?.place).toBe('스타벅스');
    expect(pick('내일 3시 학교 앞에서 만나')?.place).toBe('학교 앞');
  });

  it('장소가 아닌 말은 버린다', () => {
    expect(pick('내일 3시에 어디에서 볼까')?.place).toBeUndefined();
    expect(pick('이 지역 내일 3시에 보자')?.place).toBeUndefined();
  });

  it('날짜와 시각이 떨어져 있으면 따로 강조한다', () => {
    expect(pick('10월 25일 저녁에 오후 7시 괜찮아?')?.spans).toEqual([
      'when:10월 25일',
      'when:오후 7시',
    ]);
  });
});
