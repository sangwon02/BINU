/**
 * 기본 형식 규칙(규격 4절 · 설계서 v1.8 9절 ①) — 모두 지어낸 값이다(실제 번호 · 키 아님).
 * 카드 번호는 공개된 시험용 번호(4111…)와 Luhn 을 맞춘 가짜 번호만 쓴다.
 */
import {
  BUILTIN_FORMAT_LABEL,
  builtinFormatOf,
  detectSensitive,
  luhnValid,
} from '@/features/policy/check/builtin-rules';

const keys = (text: string) => detectSensitive(text).map((h) => h.key);

describe('주민 · 외국인등록번호', () => {
  it('앞 6자리가 있는 날짜이고 성별 자리가 1~4 이면 주민등록번호', () => {
    expect(keys('내 번호 900101-1234567 이야')).toEqual(['format:rrn']);
    expect(keys('주민번호 9001012234567')).toEqual(['format:rrn']);
    expect(keys('번호는 900101 3234567')).toEqual(['format:rrn']);
  });

  it('끊김 없는 13자리는 주민번호 · 등록번호 · 생년월일 · 외국인 이라는 말이 가까이 있을 때만(계좌번호가 많다)', () => {
    expect(keys('9001012234567')).toEqual([]);
    expect(keys('등록번호 9001012234567 이야')).toEqual(['format:rrn']);
    expect(keys('생년월일 포함 9001012234567')).toEqual(['format:rrn']);
    expect(keys('외국인 9001015234567')).toEqual(['format:frn']);
    expect(keys('주민등록번호는 9001012234567')).toEqual(['format:rrn']);
    expect(keys('외국인등록번호 9001015234567')).toEqual(['format:frn']);
    // 뒤에 와도 가까우면 본다.
    expect(keys('9001012234567 이게 내 주민번호')).toEqual(['format:rrn']);
  });

  it.each([
    '주민센터 들렀다 갈게. 우리 1002123456789 로 보내줘',
    '아파트 주민 단톡방 회비 계좌 1002123456789',
    '사업자등록번호 123-45-67890, 입금 계좌 우리 1002123456789',
    '차량 등록번호 확인했고 계좌 1002123456789',
    '외국인 관광객 많더라 ㅋㅋ 아 그리고 우리 1002123456789 입금 부탁',
    '생년월일 6자리랑 계좌 1002123456789 알려줄게',
    '법인등록번호 1101114138560',
    '법인등록번호 110111-4138560 입니다',
    '사업자등록번호 9001011234567',
    '생년월일 알려주고 계좌는 우리 1002123456789',
    // 제 숫자를 단 단서는 늘어놓은 단서가 아니다.
    '생년월일 900101 이고 계좌 1002123456789 3333012345678',
  ])('글 어딘가의 말 · 사람 번호가 아닌 등록번호로는 잡지 않는다: %s', (text) => {
    expect(keys(text)).toEqual([]);
  });

  // 사업자 · 차량 등록번호는 6-7 모양이 아니다 — 그 말 옆의 나눈 번호는 주민등록번호다.
  it.each([
    '사업자등록번호가 없어서 900101-1234567 로 대신 드릴게요',
    '프리랜서라 사업자등록번호 없어요 900101-1234567',
    '사업자등록번호 말고 900101-1234567 이거 주민번호',
    '차량등록번호 아니고 900101-1234567',
  ])('사업자 · 차량 등록번호 옆이라도 나눈 6-7 은 잡는다: %s', (text) => {
    expect(keys(text)).toEqual(['format:rrn']);
  });

  // 단서를 먼저 늘어놓고 숫자를 늘어놓는다 — 가장 가까운 "계좌" · "주민번호" 가 앞의 단서를 가리지 않는다.
  it.each([
    ['주민번호랑 계좌번호 보낼게\n9001011234567\n1002123456789', ['format:rrn']],
    ['급여 지급용 주민번호, 계좌 보내드려요 9001011234567 / 1002123456789', ['format:rrn']],
    ['카드번호랑 주민번호 4111111111111111 9001011234567', ['format:rrn', 'format:card']],
    ['카드번호, 주민번호 순서\n4111111111111111\n9001011234567', ['format:rrn', 'format:card']],
    ['카드랑 계좌 4111111111111111 1002123456789', ['format:card']],
    ['주민번호 9001011234567 8501012345678', ['format:rrn']],
    // 숫자가 단서보다 많다 — 남는 앞쪽 숫자는 첫 단서와.
    [
      '주민번호랑 카드 두 장 9001011234567 4111111111111111 5555555555554444',
      ['format:rrn', 'format:card'],
    ],
    [
      '카드랑 주민번호 4111111111111111, 9001011234567, 8501012345678',
      ['format:rrn', 'format:card'],
    ],
  ])('늘어놓은 단서는 늘어놓은 숫자와 뒤에서부터 짝짓는다: %s', (text, want) => {
    expect(keys(text)).toEqual(want);
  });

  it('성별 자리 5~8 이면 외국인등록번호', () => {
    expect(keys('외국인 번호 900101-5234567')).toEqual(['format:frn']);
    expect(keys('020229-8123456')).toEqual(['format:frn']);
  });

  it('2월 29일은 받고 없는 날짜는 받지 않는다', () => {
    expect(keys('000229-3123456')).toEqual(['format:rrn']);
    expect(keys('000230-3123456')).toEqual([]);
    expect(keys('901332-1234567')).toEqual([]);
    expect(keys('900001-1234567')).toEqual([]);
    expect(keys('900431-1234567')).toEqual([]);
  });

  it('13자리라도 날짜가 아니면(그리고 Luhn 도 아니면) 잡지 않는다', () => {
    expect(luhnValid('9013321234567')).toBe(false);
    expect(keys('9013321234567')).toEqual([]);
  });

  it('성별 자리가 0 · 9 이거나 더 긴 숫자 안에 든 것은 잡지 않는다', () => {
    expect(keys('900101-9234567')).toEqual([]);
    expect(keys('900101-0234567')).toEqual([]);
    expect(keys('19001011234567')).toEqual([]);
    expect(keys('90010112345678')).toEqual([]);
  });

  it('검증번호는 보지 않는다 — Luhn 이 맞아도 카드번호로 또 잡지 않는다', () => {
    // 9001011234563 은 Luhn 도 맞는다 — 주민등록번호 자리는 카드 검사가 건너뛴다.
    expect(luhnValid('9001011234563')).toBe(true);
    expect(keys('주민번호 9001011234563 카드 말고')).toEqual(['format:rrn']);
  });

  it('종류마다 한 번만 알린다', () => {
    expect(keys('900101-1234567 그리고 850505-2345678')).toEqual(['format:rrn']);
    expect(keys('900101-1234567, 900101-5234567')).toEqual(['format:rrn', 'format:frn']);
  });
});

describe('카드번호 (13~19자리 + Luhn)', () => {
  it('빈칸 · 하이픈으로 나눈 16자리 — Luhn 이 맞을 때만', () => {
    expect(keys('카드 4111 1111 1111 1111 로 결제해')).toEqual(['format:card']);
    expect(keys('4111-1111-1111-1111')).toEqual(['format:card']);
    expect(keys('카드 4111 1111 1111 1112 로 결제해')).toEqual([]);
    expect(keys('4111-1111-1111-1112')).toEqual([]);
  });

  it('끊김 없는 숫자는 카드라는 말이 가까이 있을 때만(계좌번호 · 주문번호가 많다)', () => {
    expect(keys('4111111111111111')).toEqual([]);
    expect(keys('카드번호 4111111111111111')).toEqual(['format:card']);
    expect(keys('card no 4111111111111111')).toEqual(['format:card']);
    expect(keys('신한카드 4111111111111111')).toEqual(['format:card']);
    expect(keys('4111111111111111 이 카드번호야')).toEqual(['format:card']);
  });

  it('카드값 · 계좌 이야기 옆의 끊김 없는 계좌번호는 카드가 아니다', () => {
    // Luhn 이 맞는 14자리 계좌번호(무작위 숫자의 10%).
    expect(luhnValid('12345678901237')).toBe(true);
    expect(keys('카드값 보내줄게 국민 12345678901237')).toEqual([]);
    expect(keys('카드 얘기는 나중에 하고 오늘 저녁 메뉴부터 정하자 국민 12345678901237')).toEqual(
      [],
    );
  });

  it('아멕스 4-6-5 모양도 받는다', () => {
    expect(keys('3782 822463 10005')).toEqual(['format:card']);
  });

  it('앞에 다른 숫자가 붙어 있어도 카드 모양 묶음은 찾는다', () => {
    expect(keys('번호 12 4111-1111-1111-1111')).toEqual(['format:card']);
  });

  it('같은 숫자만 늘어선 것은 카드가 아니다(Luhn 은 맞는다)', () => {
    expect(luhnValid('0000000000000000')).toBe(true);
    expect(keys('0000 0000 0000 0000')).toEqual([]);
  });

  it('전화번호 두 개가 이어져도 카드로 보지 않는다(묶음 모양이 다르다)', () => {
    // 이어 붙이면 Luhn 이 맞는 조각이 생기는 예 — 4-4-3-4 는 카드 모양이 아니다.
    expect(luhnValid('123456780100000')).toBe(true);
    expect(keys('010-1234-5678 010-0000-1111')).toEqual([]);
  });
});

describe('비밀번호 · 인증번호', () => {
  it.each([
    '방금 온 인증번호 불러 줄게, 482913',
    '비번 abcd1234',
    '비밀번호는 Sunflower 야',
    'OTP 583920 입력해',
    'otp:583920',
    '공동현관 1234* 누르면 돼',
    'pw: hunter2x',
    '와이파이 PW qwer1234',
    '인증번호 1234-5678 이야',
    '비번 wifi1234',
    // 영숫자 토큰 안의 전화번호 모양은 비밀번호 한 덩어리다.
    '비번 kim01012345678',
    '비번은 a01012345678!',
    '비밀번호 01012345678abc',
    '비번 ab010-1234-5678',
    // 대표번호 앞자리가 아닌 4-4 코드.
    '인증번호 1634-5678 이야',
    '공동현관 1580-2580',
    // 한 칸 뒤 낱말이 단위로 끝나지 않으면 단위가 아니다.
    '인증번호 482913 일단 넣어 봐',
    '비번 qwer1234 분명히 말했다',
    '비번 1234 원래 그거야',
    // 한 칸 뒤의 단위는 돈만 — 일 · 개 · 시 · 분 · 호 는 띄어 쓰면 그냥 말이다.
    '와이파이 비번 12345678 개 길다 ㅋㅋ',
    '비번 4821 일 끝나고 바꿀게',
    '비밀번호 1004 일이 많아서 못 바꿈',
    '공동현관 1203 호 누르고 5678',
    '인증번호 482913 분이 알려준 거',
    '비번 7788 시 나서 바꿈',
  ])('잡는다: %s', (text) => {
    expect(keys(text)).toEqual(['format:secret']);
  });

  it.each([
    '인증번호가 안 와',
    '비밀번호 바꾸라는 문자 왔는데 피싱이야?',
    '비번 2025년부터 바뀐대',
    '비번 바꾸고 30000원 냈어',
    '인증번호 3분 안에 입력해야 돼',
    'pw reset 해 줘',
    'upward 1234 거야',
    '비밀번호 바꾸라는 문자가 와서 확인해 보니까 ABCD1234',
    '비밀번호 변경 링크 https://abc.com',
    '비번 wifi 이름이랑 같아',
    'otp test 해봐',
    // 날짜 · 해 · 돈.
    '비밀번호 만료일 2025-12-31 이래',
    '비번 유효기간 2025.12.31까지',
    '인증번호 2025-11-13 발송분',
    '비번 2023에 바꾼 거 그대로야',
    '비번 바꾸는데 1000만원 들었대',
    '비번 바꾸고 30000 원 냈어',
    '비번 30000 원 냈어',
    '비번 바꾸는데 1000 만원 들었대',
  ])('잡지 않는다: %s', (text) => {
    expect(keys(text)).toEqual([]);
  });
});

describe('비밀키', () => {
  it.each([
    'AKIAABCDEFGHIJKLMNOP',
    `토큰 ghp_${'a1B2'.repeat(9)}`,
    `키는 sk-${'x'.repeat(24)}`,
    '-----BEGIN RSA PRIVATE KEY-----',
    '-----BEGIN PRIVATE KEY-----',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
  ])('잡는다: %s', (text) => {
    expect(keys(text)).toEqual(['format:key']);
  });

  it('비슷하지만 아닌 것', () => {
    expect(keys('AKIA1234')).toEqual([]);
    expect(keys(`ghp_${'a'.repeat(10)}`)).toEqual([]);
    expect(keys('risk-assessment-document-2024-final')).toEqual([]);
    expect(keys('-----BEGIN PUBLIC KEY-----')).toEqual([]);
  });
});

describe('공유 링크', () => {
  it.each([
    'https://docs.google.com/document/d/abc/edit',
    'drive.google.com/file/d/xyz',
    'https://team.notion.site/page-123',
    'https://www.dropbox.com/s/abc/plan.pdf',
    'https://1drv.ms/w/s!abc',
    'HTTPS://DOCS.GOOGLE.COM/x',
  ])('잡는다: %s', (text) => {
    expect(keys(text)).toEqual(['format:link']);
  });

  it('다른 주소는 잡지 않는다', () => {
    expect(keys('https://google.com 에서 찾아 봐')).toEqual([]);
    expect(keys('https://www.dropbox.com/home')).toEqual([]);
  });
});

describe('잡지 않는 것 (9절 ④)', () => {
  it.each([
    '내 번호 010-1234-5678',
    '01012345678 로 전화해',
    '계좌 110-123-456789 로 보내 줘',
    '계좌 110-003-1234567 이야',
    '메일은 someone@example.com',
    '오늘 3시에 보자',
    // 끊김 없는 계좌번호(우리 1002 + 9자리는 앞 6자리가 날짜처럼 보인다) · 주문번호.
    'Woori 1002123456789 홍길동 으로 보내줘',
    '우리 1002123456789',
    '1002123456789',
    '국민 12345678901234 으로 입금해 줘',
    '주문번호 2024111312345678',
    // 인증번호 이야기 뒤의 전화번호.
    '인증번호가 안 와요 010-1234-5678로 보내주세요',
    '인증번호 010-1234-5678',
    '인증번호 01012345678로 보내줘',
    'OTP 문의는 1588-1234',
    '인증번호 안 오면 02 1234 5678 로 연락',
    '인증번호 문의 1544 1234',
    '인증번호 안 와서 0507-1234-5678 로 전화했어',
    '인증번호 070 1234 5678',
    '인증번호 02.123.4567',
    '인증번호 +82 10-1234-5678 로 왔어',
  ])('%s', (text) => {
    expect(keys(text)).toEqual([]);
  });
});

it('걸린 것은 기본 형식 · 한국어 이름 · 순서가 정해져 있다', () => {
  const hits = detectSensitive(
    'https://docs.google.com/x 비번 qwer1234 4111 1111 1111 1111 900101-1234567',
  );
  expect(hits.map((h) => h.key)).toEqual([
    'format:rrn',
    'format:card',
    'format:secret',
    'format:link',
  ]);
  expect(hits[0]).toEqual({
    key: 'format:rrn',
    kind: 'format',
    label: '주민등록번호',
    origin: 'builtin',
  });
  expect(builtinFormatOf(hits[3]!)).toBe('link');
  expect(BUILTIN_FORMAT_LABEL.link.ko).toBe('공유 링크');
});
