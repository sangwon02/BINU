/**
 * 안내 · SEND 카드 문구 — 제안서 §5 표 · 설계서 v1.8 9절. 모듈 상태 3가지 × 걸린 것 종류, 한국어 · 영어.
 */
import {
  orderPolicyHits,
  policyCheckTimeoutText,
  policyHintText,
  policySecretFailedText,
  policyLimeLine,
  policySendCardCopy,
  policySubjectText,
  subjectJosa,
  type PolicyLimeLine,
} from '@/features/policy/check/policy-copy';
import { pickLanguage, type Translate } from '@/features/i18n/language-store';
import type { PolicyHit } from '@/features/policy/types';

const ko: Translate = (en, k) => pickLanguage('ko', en, k);
const en: Translate = (e, k) => pickLanguage('en', e, k);

const myCard: PolicyHit = {
  key: 'card:my-02',
  kind: 'card',
  label: '의뢰인이 털어놓은 사실',
  origin: 'my',
};
const baseCard: PolicyHit = {
  key: 'card:base-01',
  kind: 'card',
  label: '건강 정보',
  origin: 'base',
};
const rrn: PolicyHit = {
  key: 'format:rrn',
  kind: 'format',
  label: '주민등록번호',
  origin: 'builtin',
};
const link: PolicyHit = {
  key: 'format:link',
  kind: 'format',
  label: '공유 링크',
  origin: 'builtin',
};
const pattern: PolicyHit = {
  key: 'pattern:now:사번',
  kind: 'pattern',
  label: '사번',
  origin: 'my',
  section: 'now',
};
const term: PolicyHit = {
  key: 'term:now',
  kind: 'term',
  label: '바로 경고',
  origin: 'my',
  section: 'now',
};

describe('policySubjectText', () => {
  it.each([
    [myCard, '보안 파일의 「의뢰인이 털어놓은 사실」에 해당할 수 있어요.'],
    [baseCard, '「건강 정보」에 해당할 수 있어요.'],
    [rrn, '「주민등록번호」 형식이 들어 있어요.'],
    [pattern, '「사번」 형식이 들어 있어요.'],
    [term, '보안 파일의 「바로 경고」 용어가 들어 있어요.'],
    [link, '「공유 링크」가 들어 있어요. 링크를 받은 사람도 열 수 있는 공유 설정일 수 있어요.'],
  ])('한국어 %#', (hit, text) => {
    expect(policySubjectText([hit], ko)).toBe(text);
  });

  it.each([
    [myCard, 'This may fall under "의뢰인이 털어놓은 사실" in your security file.'],
    [baseCard, 'This may fall under "건강 정보".'],
    [rrn, 'It contains something formatted like "resident registration number".'],
    [pattern, 'It contains something formatted like "사번".'],
    [term, 'It contains a "Warn now" term from your security file.'],
    [link, 'It contains a "share link". Anyone who gets the link may be able to open it.'],
  ])('영어 %#', (hit, text) => {
    expect(policySubjectText([hit], en)).toBe(text);
  });

  it('여럿이면 맨 앞(형식 > 파일 형식 > 용어 > 카드) 하나 + 외 N개', () => {
    expect(policySubjectText([myCard, term, rrn], ko)).toBe(
      '「주민등록번호」 형식 외 2개가 들어 있어요.',
    );
    expect(policySubjectText([myCard, term], ko)).toBe(
      '보안 파일의 「바로 경고」 용어 외 1개가 들어 있어요.',
    );
    expect(policySubjectText([baseCard, myCard], ko)).toBe(
      '「건강 정보」 외 1개에 해당할 수 있어요.',
    );
    expect(policySubjectText([myCard, term, rrn], en)).toBe(
      'It contains something formatted like "resident registration number" and 2 more.',
    );
  });

  it('같은 열쇠는 하나로 센다 · 없으면 null', () => {
    expect(orderPolicyHits([rrn, rrn, myCard]).map((h) => h.key)).toEqual([
      'format:rrn',
      'card:my-02',
    ]);
    expect(policySubjectText([], ko)).toBeNull();
  });
});

describe('policyHintText — 모듈 상태별 꼬리', () => {
  it('한국어', () => {
    expect(policyHintText([myCard], 'connected', ko)).toBe(
      '보안 파일의 「의뢰인이 털어놓은 사실」에 해당할 수 있어요. 비밀방으로 보내는 걸 권해요.',
    );
    expect(policyHintText([rrn], 'detached', ko)).toBe(
      '「주민등록번호」 형식이 들어 있어요. 모듈을 붙여 주세요.',
    );
    // 미등록에게는 모듈을 말하지 않는다.
    expect(policyHintText([rrn], 'none', ko)).toBe('「주민등록번호」 형식이 들어 있어요.');
  });

  it('영어', () => {
    expect(policyHintText([baseCard], 'connected', en)).toBe(
      'This may fall under "건강 정보". Sending it in a secret chat is recommended.',
    );
    expect(policyHintText([term], 'detached', en)).toBe(
      'It contains a "Warn now" term from your security file. Please attach your module.',
    );
    expect(policyHintText([link], 'none', en)).toBe(
      'It contains a "share link". Anyone who gets the link may be able to open it.',
    );
  });

  it('걸린 게 없으면 null', () => {
    expect(policyHintText([], 'connected', ko)).toBeNull();
  });
});

describe('policySendCardCopy', () => {
  it('한국어 — 연결 · 떨어짐 · 미등록', () => {
    expect(policySendCardCopy([rrn], 'connected', ko)).toEqual({
      title: '보내기 전에 확인해 주세요',
      body: '「주민등록번호」 형식이 들어 있어요. 비밀방으로 보낼까요?',
      checking: '보내기 전에 확인하고 있어요…',
      secretLabel: '비밀방으로',
      anywayLabel: '그대로 보내기',
    });
    expect(policySendCardCopy([rrn], 'detached', ko).body).toBe(
      '「주민등록번호」 형식이 들어 있어요. 모듈을 붙이면 비밀방으로 보낼 수 있어요.',
    );
    expect(policySendCardCopy([rrn], 'none', ko).body).toBe(
      '「주민등록번호」 형식이 들어 있어요. 그대로 보낼까요?',
    );
  });

  it('영어 — 연결 · 떨어짐 · 미등록', () => {
    expect(policySendCardCopy([myCard], 'connected', en)).toMatchObject({
      title: 'Check before sending',
      body: 'This may fall under "의뢰인이 털어놓은 사실" in your security file. Send it in a secret chat?',
      secretLabel: 'Secret chat',
      anywayLabel: 'Send anyway',
    });
    expect(policySendCardCopy([pattern], 'detached', en).body).toBe(
      'It contains something formatted like "사번". Attach your module to send it in a secret chat.',
    );
    expect(policySendCardCopy([pattern], 'none', en).body).toBe(
      'It contains something formatted like "사번". Send it anyway?',
    );
  });
});

it('알림 문구', () => {
  expect(policyCheckTimeoutText(ko)).toBe(
    '일부 항목을 확인하지 못했어요. 다시 보내면 그대로 보내요.',
  );
  expect(policySecretFailedText(ko)).toBe('비밀방을 열지 못했어요. 쓰던 글은 그대로 있어요.');
  expect(policyCheckTimeoutText(en)).toMatch(/Send again/);
  expect(policySecretFailedText(en)).toMatch(/secret chat/);
});

describe('policyLimeLine — 라임이 한 줄', () => {
  const join = (l: PolicyLimeLine | null) => (l === null ? null : l.lead + l.em + l.tail);

  it.each([
    [[myCard], '보안 파일의 「의뢰인이 털어놓은 사실」에 해당해요'],
    [[baseCard], '「건강 정보」에 해당해요'],
    [[rrn], '주민등록번호가 들어 있어요'],
    [[link], '공유 링크가 들어 있어요'],
    [[pattern], '사번이 들어 있어요'],
    [[term], '보안 파일의 용어가 들어 있어요'],
    [[rrn, myCard], '주민등록번호 외 1개가 들어 있어요'],
    [[myCard, baseCard], '보안 파일의 「의뢰인이 털어놓은 사실」 외 1개에 해당해요'],
  ] as const)('%j → %s', (hits, text) => {
    expect(join(policyLimeLine(hits, ko))).toBe(text);
  });

  it('굵게 할 이름은 따로 — 넘치면 이름만 줄이고 꼬리 말은 남긴다', () => {
    expect(policyLimeLine([myCard], ko)).toEqual({
      lead: '보안 파일의 「',
      em: '의뢰인이 털어놓은 사실',
      tail: '」에 해당해요',
      shortLead: '「',
      shortTail: '」에 해당해요',
    });
    expect(policyLimeLine([rrn], ko)).toEqual({
      lead: '',
      em: '주민등록번호',
      tail: '가 들어 있어요',
      shortTail: '가 들어 있어요',
    });
  });

  // 좁을 때(라임이가 오른쪽으로 걸어갔을 때 · 좁은 화면) — 앞말을 떼고, 그래도 모자라면 "외 N개" 를 뗀다.
  it.each([
    [
      [myCard, baseCard],
      '「의뢰인이 털어놓은 사실」 외 1개에 해당해요',
      '「의뢰인이 털어놓은 사실」에 해당해요',
    ],
    [[baseCard, myCard], '「건강 정보」 외 1개에 해당해요', '「건강 정보」에 해당해요'],
    [[term, myCard], '용어 외 1개가 들어 있어요', '용어가 들어 있어요'],
    [[rrn, myCard], '주민등록번호 외 1개가 들어 있어요', '주민등록번호가 들어 있어요'],
  ] as const)('좁을 때 %j → %s → %s', (hits, noLead, noMore) => {
    const l = policyLimeLine(hits, ko);
    if (l === null) throw new Error('line');
    const lead = l.shortLead ?? l.lead;
    expect(lead + l.em + l.tail).toBe(noLead);
    expect(lead + l.em + (l.shortTail ?? l.tail)).toBe(noMore);
  });

  it('비밀방 권유 · 모듈 안내 · "카드" 라는 말은 넣지 않는다', () => {
    for (const hits of [[myCard], [baseCard], [rrn], [term], [pattern, myCard]]) {
      const line = join(policyLimeLine(hits, ko)) ?? '';
      expect(line).not.toMatch(/비밀방|모듈|카드/);
      expect(line.endsWith('요')).toBe(true);
    }
  });

  it('걸린 게 없으면 null', () => {
    expect(policyLimeLine([], ko)).toBeNull();
  });

  it('영어', () => {
    expect(join(policyLimeLine([myCard], en))).toBe('Security file: "의뢰인이 털어놓은 사실"');
    expect(join(policyLimeLine([rrn, myCard], en))).toBe(
      'Contains resident registration number and 1 more',
    );
    expect(join(policyLimeLine([term], en))).toBe('Contains a security file term');
  });
});

describe('subjectJosa — ‘이/가’', () => {
  it.each([
    ['주민등록번호', '가'],
    ['사번', '이'],
    ['공유 링크', '가'],
    ['사건번호(형사)', '가'],
    ['계좌', '가'],
    ['URL', '이'],
    ['OTP', '가'],
    ['번호 7', '이'],
    ['번호 2', '가'],
    ['', '가'],
  ])('%s → %s', (word, josa) => {
    expect(subjectJosa(word)).toBe(josa);
  });
});
