import { cpLen, saltId, termHasher } from './normalize';
import { parsePolicyText } from './parse';
import { BASE_POLICY_TEXT } from './presets/presets';
import {
  POLICY_FILE_KEY,
  POLICY_JOBS,
  POLICY_SECTION,
  type CompiledPattern,
  type CompiledPolicy,
  type CompiledTermSet,
  type ParsedPolicyFile,
  type PolicyCard,
  type PolicyFileKey,
  type PolicyJob,
  type PolicySection,
  type PolicySkipSummary,
  type PolicySource,
} from './types';

/**
 * 읽은 보안 파일 → 저장할 정책. 원본 파일은 남기지 않고, 용어는 설치별 솔트로 해시만 남긴다(규격 2절).
 */

/**
 * 항목 → 저장 모양. 검색 벡터 글은 규칙 + 위반 예 앞 두 개(규격 5절, 학습 코드 `render.py` 와 같다).
 * 위반 예가 없는 항목은 규칙 하나로 찾는다.
 */
export function toPolicyCards(parsed: ParsedPolicyFile, origin: PolicyFileKey): PolicyCard[] {
  return parsed.cards.map((c) => ({
    id: c.id,
    title: c.title,
    rule: c.rule,
    origin,
    passages: [c.rule, ...c.violate.slice(0, 2)],
  }));
}

export interface CompilePolicyOptions {
  salt: Uint8Array;
  source: PolicySource;
  now: number;
}

/** 뺀 곳은 앞 몇 줄만 남긴다 — 화면은 그만큼만 펼친다. */
export const POLICY_SKIP_KEEP = 5;

/** 막힌 파일(`errors`)은 가져오지 않는다 — 호출부가 먼저 이유를 보여 줘야 한다. */
export function compilePolicy(
  parsed: ParsedPolicyFile,
  { salt, source, now }: CompilePolicyOptions,
): CompiledPolicy {
  if (parsed.errors.length > 0) throw new Error('compilePolicy: 막힌 파일');
  const hash = termHasher(salt);
  const termsBySection: Record<PolicySection, string[]> = {
    [POLICY_SECTION.now]: [],
    [POLICY_SECTION.check]: [],
  };
  const patterns: CompiledPattern[] = [];
  for (const item of parsed.items) {
    if (item.kind === 'term') termsBySection[item.section].push(item.term);
    else patterns.push({ section: item.section, name: item.name, regex: item.regex });
  }
  const job = parsed.meta['직군'] ?? '기타';
  return {
    v: 1,
    name: parsed.meta['이름'] ?? '',
    job: isPolicyJob(job) ? job : '기타',
    version: parsed.meta['버전'] ?? 1,
    source,
    importedAt: now,
    saltId: saltId(salt),
    cards: toPolicyCards(parsed, POLICY_FILE_KEY.my),
    terms: {
      [POLICY_SECTION.now]: compileTerms(termsBySection.now, hash),
      [POLICY_SECTION.check]: compileTerms(termsBySection.check, hash),
    },
    patterns,
    vectors: null,
    skipped: summarizeSkipped(parsed),
  };
}

function summarizeSkipped(parsed: ParsedPolicyFile): PolicySkipSummary {
  return { total: parsed.skipped.length, first: parsed.skipped.slice(0, POLICY_SKIP_KEEP) };
}

function compileTerms(terms: readonly string[], hash: (s: string) => string): CompiledTermSet {
  return {
    hashes: [...new Set(terms.map(hash))].sort(),
    lengths: [...new Set(terms.map(cpLen))].sort((a, b) => a - b),
  };
}

function isPolicyJob(v: string): v is PolicyJob {
  return (POLICY_JOBS as readonly string[]).includes(v);
}

let baseCardsMemo: readonly PolicyCard[] | null = null;

/** 앱에 든 BINU 기본 카드(항상 켜짐 · 고칠 수 없음). 한 번만 읽는다. */
export function baseCards(): readonly PolicyCard[] {
  baseCardsMemo ??= Object.freeze(
    toPolicyCards(parsePolicyText(BASE_POLICY_TEXT, POLICY_FILE_KEY.base), POLICY_FILE_KEY.base),
  );
  return baseCardsMemo;
}
