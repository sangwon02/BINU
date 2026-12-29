/**
 * 보안 파일 읽기(규격 1절) — B200 `src/policy/parse.py --dump` 결과와 글자까지 같은가.
 *
 * - golden/: 예시 파일 4개의 기준값(`ai/docs/policy_files/golden/*.json` 복사본).
 * - cases/: 너그럽게 읽기 · 빼고 가져오기 · 막기 규칙마다 한 파일 + parse.py 로 읽은 JSON
 *   (`ai/docs/policy_files/golden/cases/` 복사본, 손으로 쓰지 않았다). 이름 줄이 없으면 파일 이름을 쓴다.
 * - generated/: 시험 안에서 만드는 입력(크기 한도 · BOM · 빈 파일 · 파일 이름 · 제목 없이 쓴 규칙)의 parse.py 결과.
 *
 * 체크아웃이 CRLF 로 바꿔 놓을 수 있어 .md 는 읽은 뒤 LF 로 되돌리고, 다른 줄바꿈은 여기서 만든다.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  defaultPolicyName,
  parsePolicyText,
  POLICY_DEFAULT_NAME,
  POLICY_NO_RULE,
  POLICY_SKIP,
  POLICY_TOO_BIG,
} from '@/features/policy/parse';
import { BASE_POLICY_TEXT } from '@/features/policy/presets/presets';
import { PRESET_LAWYER_TEXT } from '@/features/policy/presets/preset-lawyer';
import { PRESET_OFFICE_WORKER_TEXT } from '@/features/policy/presets/preset-office-worker';
import { PRESET_PUBLIC_SERVANT_TEXT } from '@/features/policy/presets/preset-public-servant';
import type { ParsedPolicyFile, PolicyFileKey } from '@/features/policy/types';

const FIX = join(__dirname, 'fixtures');
const BOM = String.fromCodePoint(0xfeff);

const lf = (s: string) => s.replace(/\r\n/g, '\n');
const readText = (...parts: string[]) => lf(readFileSync(join(FIX, ...parts), 'utf8'));
const readExpected = (...parts: string[]): ParsedPolicyFile => {
  const { meta, cards, items, skipped, errors } = JSON.parse(
    readFileSync(join(FIX, ...parts), 'utf8'),
  );
  return { meta, cards, items, skipped, errors };
};

const CASES = readdirSync(join(FIX, 'cases'))
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.slice(0, -3))
  .sort();

describe('예시 파일 4개 = B200 golden', () => {
  it.each<[string, string, PolicyFileKey]>([
    ['base', BASE_POLICY_TEXT, 'base'],
    ['public-servant', PRESET_PUBLIC_SERVANT_TEXT, 'my'],
    ['office-worker', PRESET_OFFICE_WORKER_TEXT, 'my'],
    ['lawyer', PRESET_LAWYER_TEXT, 'my'],
  ])('%s', (name, text, key) => {
    expect(parsePolicyText(lf(text), key)).toEqual(readExpected('golden', `${name}.json`));
  });

  it('막힘 · 뺀 곳 0 · 항목 수 · 정규식의 \\d 가 살아 있다', () => {
    const servant = parsePolicyText(PRESET_PUBLIC_SERVANT_TEXT);
    expect(servant.errors).toEqual([]);
    expect(servant.skipped).toEqual([]);
    expect(servant.cards).toHaveLength(8);
    expect(servant.items).toEqual([
      expect.objectContaining({
        section: 'check',
        kind: 'pattern',
        name: '공문 문서번호',
        line: 67,
      }),
    ]);
    expect(PRESET_PUBLIC_SERVANT_TEXT).toContain('-\\d{2,6}');
    expect(parsePolicyText(PRESET_OFFICE_WORKER_TEXT).cards).toHaveLength(9);
    expect(parsePolicyText(PRESET_LAWYER_TEXT).cards).toHaveLength(7);
    expect(parsePolicyText(BASE_POLICY_TEXT, 'base').cards.map((c) => c.id)).toEqual([
      'base-01',
      'base-02',
      'base-03',
    ]);
  });

  it('예시 파일은 새 양식(`## 제목`)이고 보이는 글에 "카드" 가 없다(카드번호는 된다)', () => {
    for (const text of [
      BASE_POLICY_TEXT,
      PRESET_PUBLIC_SERVANT_TEXT,
      PRESET_OFFICE_WORKER_TEXT,
      PRESET_LAWYER_TEXT,
    ]) {
      expect(text).not.toMatch(/^## 카드:/m);
      expect(text.replace(/카드번호/g, '')).not.toContain('카드');
    }
  });

  // "괄호 안을 바꾸면" 을 그대로 따르면 '(블루문 계획)' 처럼 괄호가 남고, 그 용어는 초안에 걸리지 않는다.
  it('예시 파일의 켜는 법은 괄호까지 지우라고 한다', () => {
    for (const text of [
      PRESET_PUBLIC_SERVANT_TEXT,
      PRESET_OFFICE_WORKER_TEXT,
      PRESET_LAWYER_TEXT,
    ]) {
      expect(text).toContain("> 줄 앞의 '>'와 괄호를 지우고 내 것으로 바꾸면 켜져요.");
      expect(text).not.toContain('괄호 안을');
    }
  });
});

describe('규칙마다 한 파일 = parse.py --dump', () => {
  it('합성 파일이 충분하다', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(15);
  });

  it.each(CASES)('%s', (name) => {
    expect(parsePolicyText(readText('cases', `${name}.md`), 'my', `${name}.md`)).toEqual(
      readExpected('cases', `${name}.json`),
    );
  });

  it('뺀 곳 이유 · 막는 이유가 모두 어느 파일엔가 나온다', () => {
    const all = CASES.map((name) => readExpected('cases', `${name}.json`));
    const skipped = new Set(all.flatMap((r) => r.skipped.map((e) => e.message)));
    for (const message of Object.values(POLICY_SKIP)) expect(skipped).toContain(message);
    expect(all.some((r) => r.errors[0]?.message === POLICY_NO_RULE)).toBe(true);
  });
});

describe('너그럽게 읽기', () => {
  const read = (text: string, fileName?: string) => parsePolicyText(text, 'my', fileName);

  it("'# 보안 파일' · 이름 · 직군 · 버전 · 위반 예가 없어도 가져온다", () => {
    const r = read('## 고객 정보\n규칙: 고객 명단을 보내지 않는다\n', '우리팀.md');
    expect(r.errors).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.meta).toEqual({ 이름: '우리팀', 직군: '기타', 버전: 1 });
    expect(r.cards).toEqual([
      {
        id: 'my-01',
        title: '고객 정보',
        rule: '고객 명단을 보내지 않는다',
        violate: [],
        allow: [],
        line: 1,
      },
    ]);
  });

  it('`## 카드: X` · `## 항목: X` · `## X` 는 모두 항목, `## 바로 경고` · `## AI 확인` 은 구역', () => {
    const r = read(
      '## 카드: 가\n규칙: ㄱ\n## 항목: 나\n규칙: ㄴ\n## 다\n규칙: ㄷ\n## AI 확인\n- 용어: 홍가\n',
    );
    expect(r.cards.map((c) => c.title)).toEqual(['가', '나', '다']);
    expect(r.items).toEqual([{ section: 'check', kind: 'term', term: '홍가', line: 8 }]);
  });

  it('제목이 객체 속성 이름이어도 그냥 항목이다', () => {
    const r = read('## constructor\n규칙: 하지 않는다\n## toString\n');
    expect(r.cards.map((c) => c.title)).toEqual(['constructor']);
    expect(r.skipped).toEqual([{ line: 3, message: POLICY_SKIP.noRule }]);
  });

  it('앱에서만 더 엄격한 정규식(JS RegExp u 모드)은 빼고 가져온다', () => {
    const r = read('## 가\n규칙: ㄱ\n## AI 확인\n- 형식: 하나 = a\\-b\n- 형식: 둘 = (?i)abc\n');
    expect(r.errors).toEqual([]);
    expect(r.items).toEqual([]);
    expect(r.skipped).toEqual([
      { line: 4, message: POLICY_SKIP.badPattern },
      { line: 5, message: POLICY_SKIP.badPattern },
    ]);
  });

  it('뺀 곳에는 원문 글이 없다(용어 평문이 남지 않게)', () => {
    const r = read('## 가\n규칙: ㄱ\n## 바로 경고\n- 용어: 극비\n- 형식: 비밀식 = (?<=a)b\n');
    const json = JSON.stringify(r.skipped);
    expect(json).not.toContain('극비');
    expect(json).not.toContain('비밀식');
  });
});

describe('제목 없이 쓴 규칙(11/14)', () => {
  const read = (text: string, fileName?: string) => parsePolicyText(text, 'my', fileName);
  const titleOf = (rule: string) => read(`규칙: ${rule}\n`).cards[0]?.title;
  const nfd = '고객 명단을 보내지 않는다'.normalize('NFD');

  it("'## 제목' 이 없어도 가져오고, 연달아 쓴 규칙은 따로 항목이다", () => {
    const r = read(
      '이름: 우리팀\n위반: 앞 예문\n규칙: 고객 명단을 보내지 않는다\n위반: 명단 보내 줄게\n허용: 명단 어디 있어?\n' +
        '규칙: 공시 전 실적을 알리지 않는다\n',
    );
    expect(r.errors).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.cards).toEqual([
      {
        id: 'my-01',
        title: '고객 명단을 보내지 않는다',
        rule: '고객 명단을 보내지 않는다',
        violate: ['명단 보내 줄게'],
        allow: ['명단 어디 있어?'],
        line: 3,
      },
      {
        id: 'my-02',
        title: '공시 전 실적을 알리지 않는다',
        rule: '공시 전 실적을 알리지 않는다',
        violate: [],
        allow: [],
        line: 6,
      },
    ]);
  });

  // parse.py 시험(test_parse.py)과 같은 표 — 길이는 코드 포인트, 자른 끝 공백은 지운다.
  it.each<[string, string]>([
    ['가'.repeat(20), '가'.repeat(20)],
    ['가'.repeat(21), `${'가'.repeat(20)}…`],
    [`${'가'.repeat(19)} 나다`, `${'가'.repeat(19)}…`],
    [`비번 ${'🔒'.repeat(17)}`, `비번 ${'🔒'.repeat(17)}`],
    [`비번 ${'🔒'.repeat(18)}`, `비번 ${'🔒'.repeat(17)}…`],
    [nfd, '고객 명단을 보내지 않는다'],
  ])('제목 = NFC 규칙 앞 20자, 잘랐으면 … (%s)', (rule, title) => {
    expect(titleOf(rule)).toBe(title);
  });

  it('규칙 글은 NFC 로 바꾸지 않는다', () => {
    expect(read(`규칙: ${nfd}\n`).cards[0]?.rule).toBe(nfd);
  });

  it('NFD 규칙 = parse.py', () => {
    const text = `규칙: ${'고객 명단을 회사 밖으로 보내지 않는다'.normalize('NFD')}\n규칙: ${nfd}\n`;
    expect(read(text, 'nfd.md')).toEqual(readExpected('generated', 'implicit-nfd.json'));
  });

  it('제목 없는 항목도 100개 한도에 들고, 뺀 곳은 그 규칙 줄 = parse.py', () => {
    const text = Array.from({ length: 101 }, (_, i) => `규칙: 규칙 ${i + 1}\n`).join('');
    const r = read(text, 'limit.md');
    expect(r).toEqual(readExpected('generated', 'implicit-limit.json'));
    expect(r.cards).toHaveLength(100);
    expect(r.skipped).toEqual([{ line: 101, message: POLICY_SKIP.manyCards }]);
  });

  it('구역 안 규칙은 항목이 되고 용어는 구역에 남는다 · 제목이 나오면 항목이 끝난다', () => {
    const r = read(
      '## 바로 경고\n- 용어: 블루문 계획\n규칙: 구역 안 규칙\n- 용어: 다음 용어\n허용: 붙는 예문\n' +
        '## AI 확인\n위반: 버리는 예문\n- 용어: 홍가\n',
    );
    expect(
      r.cards.map(({ title, violate, allow, line }) => ({ title, violate, allow, line })),
    ).toEqual([{ title: '구역 안 규칙', violate: [], allow: ['붙는 예문'], line: 3 }]);
    expect(r.items.map((i) => (i.kind === 'term' ? i.term : i.name))).toEqual([
      '블루문계획',
      '다음용어',
      '홍가',
    ]);
  });

  it('제목 아래 두 번째 규칙은 예전처럼 버린다', () => {
    expect(read('## 가\n규칙: 하나\n규칙: 둘\n').cards.map((c) => c.rule)).toEqual(['하나']);
  });
});

describe('막는 경우', () => {
  it("값 있는 '규칙:' 줄이 어디에도 없으면 이유 하나", () => {
    expect(parsePolicyText('그냥 메모\n## 바로 경고\n- 용어: 블루문 계획\n').errors).toEqual([
      { line: 0, message: POLICY_NO_RULE },
    ]);
  });

  it("메모('>') 줄 · 빈 '규칙:' 은 규칙이 아니다", () => {
    const r = parsePolicyText('> 규칙: 메모\n규칙:\n## 바로 경고\n- 용어: 블루문 계획\n');
    expect(r.cards).toEqual([]);
    expect(r.errors).toEqual([{ line: 0, message: POLICY_NO_RULE }]);
  });

  it("제목 없이 '규칙:' 한 줄만 있어도 막지 않는다", () => {
    expect(parsePolicyText('규칙: 고객 명단을 보내지 않는다').errors).toEqual([]);
  });
});

describe('이름 줄이 없을 때 파일 이름', () => {
  it.each<[string | undefined, string]>([
    ['보안파일_우리팀.md', '보안파일_우리팀'],
    ['notes.TXT', 'notes'],
    ['a.md.md', 'a.md'],
    ['  .md', POLICY_DEFAULT_NAME],
    [undefined, POLICY_DEFAULT_NAME],
    ['가'.repeat(40) + '.md', '가'.repeat(30)],
  ])('%s → %s', (fileName, expected) => {
    expect(defaultPolicyName(fileName)).toBe(expected);
  });

  it.each<[string, string]>([
    ['name-nfd', '보안파일_우리팀.md'.normalize('NFD')],
    ['name-upper-ext', '  Team Rules 2026 (final version, do not share).TXT'],
    ['name-only-ext', '.md'],
  ])('%s = parse.py', (name, fileName) => {
    expect(parsePolicyText('## 항목\n규칙: 하지 않는다\n', 'my', fileName)).toEqual(
      readExpected('generated', `${name}.json`),
    );
  });

  it('이름 줄이 있으면 파일 이름은 쓰지 않는다', () => {
    expect(parsePolicyText(PRESET_LAWYER_TEXT, 'my', 'x.md').meta['이름']).toBe('변호사 예시');
  });
});

describe('줄바꿈 · BOM', () => {
  const base = readText('cases', 'eol-variants.md');
  const expected = readExpected('cases', 'eol-variants.json');
  const lines = base.split('\n');
  const mixed =
    lines
      .slice(0, -1)
      .map((l, i) => l + ['\r\n', '\r', '\n'][i % 3])
      .join('') + lines[lines.length - 1];
  const read = (text: string) => parsePolicyText(text, 'my', 'eol-variants.md');

  it.each([
    ['BOM', BOM + base],
    ['CRLF', base.replace(/\n/g, '\r\n')],
    ['CR', base.replace(/\n/g, '\r')],
    ['섞임', mixed],
    ['BOM + CRLF', BOM + base.replace(/\n/g, '\r\n')],
  ])('%s 도 LF 와 같은 결과', (_label, text) => {
    expect(read(text)).toEqual(expected);
  });

  it('BOM 은 하나만 뗀다', () => {
    expect(parsePolicyText(BOM + BOM + base)).toEqual(readExpected('generated', 'double-bom.json'));
  });

  it('빈 파일', () => {
    expect(parsePolicyText('')).toEqual(readExpected('generated', 'empty.json'));
  });
});

describe('크기 한도 200KB(BOM 을 떼기 전 바이트)', () => {
  const PREFIX = '# 보안 파일\n이름: 큰 파일\n> ';
  const padTo = (bytes: number) => PREFIX + 'x'.repeat(bytes - Buffer.byteLength(PREFIX, 'utf8'));

  it('딱 204,800바이트는 읽는다', () => {
    expect(parsePolicyText(padTo(204800))).toEqual(readExpected('generated', 'size-at-limit.json'));
  });

  it('1바이트 넘으면 막는다(머리말 기본값도 없다)', () => {
    const r = parsePolicyText(padTo(204801));
    expect(r).toEqual(readExpected('generated', 'size-over.json'));
    expect(r.errors).toEqual([{ line: 0, message: POLICY_TOO_BIG }]);
  });

  it('BOM 3바이트도 센다', () => {
    expect(parsePolicyText(BOM + padTo(204800))).toEqual(
      readExpected('generated', 'size-at-limit-bom.json'),
    );
  });
});
