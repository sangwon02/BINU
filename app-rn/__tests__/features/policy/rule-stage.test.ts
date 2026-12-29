/**
 * 1단계(규칙) — 기본 형식 · `바로 경고` 는 바로 알리고, `AI 확인` 은 판정할 까닭으로만 넘긴다.
 * 보안 파일은 지어낸 것과 앱에 든 예시 파일(변호사 · 공무원)을 쓴다.
 */
import { runRuleStage } from '@/features/policy/check/rule-stage';
import { compilePolicy } from '@/features/policy/compile';
import { parsePolicyText } from '@/features/policy/parse';
import { POLICY_PRESETS } from '@/features/policy/presets/presets';
import type { CompiledPolicy } from '@/features/policy/types';

const SALT = new Uint8Array(16).map((_, i) => 200 - i);

const TEST_FILE = [
  '# 보안 파일',
  '이름: 시험 파일',
  '직군: 회사원',
  '',
  '## 카드: 시험 카드',
  '규칙: 시험 규칙을 알리지 않는다',
  '위반: 시험 위반 예시',
  '',
  '## 바로 경고',
  '- 용어: 블루문',
  '- 형식: 사번 = EMP-\\d{5}',
  '',
  '## AI 확인',
  '- 용어: 합병',
  '- 형식: 견적번호 = Q\\d{6}',
  '',
].join('\n');

function compiled(text: string): CompiledPolicy {
  const parsed = parsePolicyText(text.replace(/\r\n/g, '\n'), 'my');
  expect(parsed.errors).toEqual([]);
  return compilePolicy(parsed, { salt: SALT, source: { kind: 'file', fileName: 't.md' }, now: 1 });
}

const keys = (hits: readonly { key: string }[]) => hits.map((h) => h.key);

describe('runRuleStage', () => {
  const user = compiled(TEST_FILE);

  it('보안 파일이 없어도 기본 형식은 바로 알린다', () => {
    const r = runRuleStage('900101-1234567', { user: null, salt: null });
    expect(keys(r.immediate)).toEqual(['format:rrn']);
    expect(r.needsJudge).toEqual([]);
  });

  it('바로 경고 — 형식 · 용어는 바로 알린다(기본 형식 > 형식 > 용어 순)', () => {
    const r = runRuleStage('블루문 건 EMP-12345 비번 qwer1234', { user, salt: SALT });
    expect(keys(r.immediate)).toEqual(['format:secret', 'pattern:now:사번', 'term:now']);
    expect(r.immediate[1]).toEqual({
      key: 'pattern:now:사번',
      kind: 'pattern',
      label: '사번',
      origin: 'my',
      section: 'now',
    });
    expect(r.immediate[2]).toMatchObject({ kind: 'term', label: '바로 경고', origin: 'my' });
    expect(r.needsJudge).toEqual([]);
  });

  it('AI 확인 — 판정할 까닭으로만 넘긴다', () => {
    const r = runRuleStage('합병 건 Q123456 견적 왔어', { user, salt: SALT });
    expect(r.immediate).toEqual([]);
    expect(keys(r.needsJudge)).toEqual(['pattern:check:견적번호', 'term:check']);
    expect(r.needsJudge[1]).toMatchObject({ section: 'check', label: 'AI 확인' });
  });

  it('형식은 정규화 전 원문에 돈다 — 용어는 정규화한 글에서 찾는다', () => {
    expect(keys(runRuleStage('emp-12345', { user, salt: SALT }).immediate)).toEqual([]);
    expect(keys(runRuleStage('블 루 문', { user, salt: SALT }).immediate)).toEqual(['term:now']);
  });

  it('솔트가 없으면 용어는 건너뛴다(형식은 돈다)', () => {
    const r = runRuleStage('블루문 EMP-12345', { user, salt: null });
    expect(keys(r.immediate)).toEqual(['pattern:now:사번']);
  });

  it('변호사 예시 — 사건번호는 AI 확인으로 넘어간다', () => {
    const lawyer = compiled(POLICY_PRESETS['변호사'].text);
    const r = runRuleStage('2024가합12345 기일 언제야?', { user: lawyer, salt: SALT });
    expect(r.immediate).toEqual([]);
    expect(keys(r.needsJudge)).toEqual(['pattern:check:사건번호']);
  });

  it('공무원 예시 — 공문 문서번호도 AI 확인으로 넘어간다', () => {
    const servant = compiled(POLICY_PRESETS['공무원'].text);
    const r = runRuleStage('세무과-1234 문서 확인 부탁해요', { user: servant, salt: SALT });
    expect(r.immediate).toEqual([]);
    expect(keys(r.needsJudge)).toEqual(['pattern:check:공문 문서번호']);
  });

  it('빈 초안은 아무것도 없다', () => {
    expect(runRuleStage('', { user, salt: SALT })).toEqual({ immediate: [], needsJudge: [] });
  });
});
