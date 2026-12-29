import { norm } from '../normalize';
import {
  POLICY_FILE_KEY,
  POLICY_HIT_KIND,
  POLICY_SECTION,
  type CompiledPolicy,
  type PolicyHit,
  type PolicySection,
  type PolicySnapshot,
} from '../types';
import { detectSensitive } from './builtin-rules';
import { matchesAnyTerm, matchingPatterns } from './term-match';

/**
 * 1단계(규칙) — 기본 형식 · 보안 파일 형식 · 용어. ms 단위라 입력 멈춤과 SEND 때 바로 돈다.
 *
 * - `immediate`: 바로 알릴 것 — 기본 형식 > `바로 경고` 형식 > `바로 경고` 용어 순.
 * - `needsJudge`: `AI 확인` 형식 · 용어 — 이것만으로는 알리지도 진동하지도 않는다. 판정 단계(카드 검색 +
 *   AI)가 "판정할 까닭" 으로만 쓴다. 판정할 모델이 없으면 아무 일도 없다.
 */

export interface RuleStageResult {
  immediate: PolicyHit[];
  needsJudge: PolicyHit[];
}

export function runRuleStage(
  draft: string,
  snap: Pick<PolicySnapshot, 'user' | 'salt'>,
): RuleStageResult {
  const immediate = detectSensitive(draft);
  const needsJudge: PolicyHit[] = [];
  const user = snap.user;
  if (user === null || draft === '') return { immediate, needsJudge };
  // 정규화는 한 번만 — 두 구역 용어가 같이 쓴다. 해시할 용어가 없으면 하지 않는다.
  let normalized: string | null = null;
  const normalizedDraft = () => (normalized ??= norm(draft));
  for (const section of [POLICY_SECTION.now, POLICY_SECTION.check] as const) {
    const out = section === POLICY_SECTION.now ? immediate : needsJudge;
    for (const hit of patternHits(draft, user, section)) {
      if (!out.some((h) => h.key === hit.key)) out.push(hit);
    }
    const terms = user.terms[section];
    if (snap.salt !== null && terms.hashes.length > 0) {
      if (matchesAnyTerm(normalizedDraft(), terms, snap.salt)) out.push(termHit(section));
    }
  }
  return { immediate, needsJudge };
}

function patternHits(draft: string, user: CompiledPolicy, section: PolicySection): PolicyHit[] {
  return matchingPatterns(draft, user.patterns, section).map((p) => ({
    key: `pattern:${section}:${p.name}`,
    kind: POLICY_HIT_KIND.pattern,
    label: p.name,
    origin: POLICY_FILE_KEY.my,
    section,
  }));
}

/** 용어는 어느 말이 걸렸는지 모른다(해시만 있다) — 구역 하나에 한 줄. */
function termHit(section: PolicySection): PolicyHit {
  return {
    key: `term:${section}`,
    kind: POLICY_HIT_KIND.term,
    label: section === POLICY_SECTION.now ? '바로 경고' : 'AI 확인',
    origin: POLICY_FILE_KEY.my,
    section,
  };
}
