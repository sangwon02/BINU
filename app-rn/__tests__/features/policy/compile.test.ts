/**
 * 읽은 파일 → 저장할 정책(규격 2절) — 용어는 해시만, 원본 · 평문 용어는 남지 않는다.
 */
import {
  baseCards,
  compilePolicy,
  POLICY_SKIP_KEEP,
  toPolicyCards,
} from '@/features/policy/compile';
import { norm, saltId, termHasher } from '@/features/policy/normalize';
import { parsePolicyText, POLICY_SKIP } from '@/features/policy/parse';
import { PRESET_LAWYER_TEXT } from '@/features/policy/presets/preset-lawyer';

const SALT = Uint8Array.from({ length: 16 }, (_, i) => i);
const IDEOGRAPHIC_SPACE = String.fromCodePoint(0x3000);

const FILE = `# 보안 파일
이름: 합성 시험
직군: 회사원
버전: 3
> 이 주석 줄은 저장하지 않는다

## 카드: 예문 하나
규칙: 하나만 있는 카드
위반: 위반 하나

## 카드: 예문 많음
규칙: 많은 카드
위반: 위반 가
위반: 위반 나
위반: 위반 다
허용: 허용 가

## 바로 경고
- 용어: 비밀 코드
- 용어: 비밀코드
- 용어: ＢＩＮＵ${IDEOGRAPHIC_SPACE}프로젝트
- 용어: 사업명
- 형식: 사번 = E\\d{6}

## AI 확인
- 용어: 홍가
- 형식: 문서번호 = DOC-\\d{4}
`;

const PLAINTEXT = ['비밀 코드', '비밀코드', 'binu프로젝트', 'ＢＩＮＵ', '사업명', '홍가'];

function compiled() {
  const parsed = parsePolicyText(FILE);
  expect(parsed.errors).toEqual([]);
  return compilePolicy(parsed, {
    salt: SALT,
    source: { kind: 'file', fileName: 'mine.md' },
    now: 1_700_000_000_000,
  });
}

describe('compilePolicy', () => {
  it('머리말 · 출처 · 솔트 지문', () => {
    const p = compiled();
    expect(p).toMatchObject({
      v: 1,
      name: '합성 시험',
      job: '회사원',
      version: 3,
      source: { kind: 'file', fileName: 'mine.md' },
      importedAt: 1_700_000_000_000,
      saltId: saltId(SALT),
      vectors: null,
    });
  });

  it('용어 해시는 64자 16진 · 같은 말은 하나 · 정렬', () => {
    const p = compiled();
    const hash = termHasher(SALT);
    expect(p.terms.now.hashes).toEqual(
      [hash('비밀코드'), hash(norm(`ＢＩＮＵ${IDEOGRAPHIC_SPACE}프로젝트`)), hash('사업명')].sort(),
    );
    for (const h of [...p.terms.now.hashes, ...p.terms.check.hashes]) {
      expect(h).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(p.terms.check.hashes).toEqual([hash('홍가')]);
  });

  it('용어 길이는 중복 없이 오름차순(코드 포인트)', () => {
    const p = compiled();
    // 비밀코드 4 · binu프로젝트 8 · 사업명 3
    expect(p.terms.now.lengths).toEqual([3, 4, 8]);
    expect(p.terms.check.lengths).toEqual([2]);
  });

  it('평문 용어 · 주석 줄 · 허용 예는 저장 모양에 없다', () => {
    const json = JSON.stringify(compiled());
    for (const word of PLAINTEXT) expect(json).not.toContain(word);
    expect(json).not.toContain('이 주석 줄은');
    expect(json).not.toContain('허용 가');
  });

  it('형식은 정규식 원문 그대로', () => {
    expect(compiled().patterns).toEqual([
      { section: 'now', name: '사번', regex: 'E\\d{6}' },
      { section: 'check', name: '문서번호', regex: 'DOC-\\d{4}' },
    ]);
  });

  it('카드 검색 글은 규칙 + 위반 앞 두 개까지(최대 3)', () => {
    const p = compiled();
    expect(p.cards.map((c) => c.passages)).toEqual([
      ['하나만 있는 카드', '위반 하나'],
      ['많은 카드', '위반 가', '위반 나'],
    ]);
    expect(p.cards.every((c) => c.origin === 'my' && c.passages.length <= 3)).toBe(true);
    expect(p.cards.map((c) => c.id)).toEqual(['my-01', 'my-02']);
  });

  it('막힌 파일은 컴파일하지 않는다', () => {
    const parsed = parsePolicyText('# 보안 파일\n');
    expect(() =>
      compilePolicy(parsed, { salt: SALT, source: { kind: 'file', fileName: 'x.md' }, now: 0 }),
    ).toThrow();
  });

  it('뺀 곳은 모두 몇 곳인지와 앞 몇 줄만 남긴다', () => {
    const shortTerms = Array.from({ length: 7 }, (_, i) => `- 용어: 짧${i}`).join('\n');
    const parsed = parsePolicyText(`## 가\n규칙: ㄱ\n## 바로 경고\n${shortTerms}\n`);
    expect(parsed.skipped).toHaveLength(7);
    const p = compilePolicy(parsed, {
      salt: SALT,
      source: { kind: 'file', fileName: 'x.md' },
      now: 0,
    });
    expect(p.skipped?.total).toBe(7);
    expect(p.skipped?.first).toHaveLength(POLICY_SKIP_KEEP);
    expect(p.skipped?.first[0]).toEqual({ line: 4, message: POLICY_SKIP.shortTerm });
    expect(JSON.stringify(p)).not.toContain('짧0');
  });

  it('위반 예가 없는 항목은 규칙 하나로 찾는다', () => {
    const p = compilePolicy(parsePolicyText('## 가\n규칙: 하지 않는다\n'), {
      salt: SALT,
      source: { kind: 'file', fileName: 'x.md' },
      now: 0,
    });
    expect(p.cards[0].passages).toEqual(['하지 않는다']);
    expect(p.skipped).toEqual({ total: 0, first: [] });
  });

  it('변호사 예시 — 항목 7개 · AI 확인 형식 1개 · 용어 없음', () => {
    const p = compilePolicy(parsePolicyText(PRESET_LAWYER_TEXT), {
      salt: SALT,
      source: { kind: 'preset', job: '변호사' },
      now: 0,
    });
    expect(p.cards).toHaveLength(7);
    expect(p.patterns).toEqual([expect.objectContaining({ section: 'check', name: '사건번호' })]);
    expect(p.terms.now).toEqual({ hashes: [], lengths: [] });
  });
});

describe('baseCards', () => {
  it('BINU 기본 항목 3개 · base-01..03 · 한 번만 만든다', () => {
    const cards = baseCards();
    expect(cards.map((c) => c.id)).toEqual(['base-01', 'base-02', 'base-03']);
    expect(cards.map((c) => c.title)).toEqual([
      '계정·인증 정보',
      '다른 사람의 민감한 사실',
      '다른 사람의 개인정보 목록',
    ]);
    expect(cards.every((c) => c.origin === 'base')).toBe(true);
    expect(cards[2].passages).toHaveLength(2);
    expect(baseCards()).toBe(cards);
  });

  it('toPolicyCards 는 origin 을 붙인다', () => {
    const parsed = parsePolicyText(FILE, 'base');
    expect(toPolicyCards(parsed, 'base')[0]).toMatchObject({ id: 'base-01', origin: 'base' });
  });
});
