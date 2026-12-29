/**
 * 보안 파일(정책) 공통 타입 — 규격 `ai/docs/policy_files/SPEC_policy_v1.md`.
 *
 * 읽은 결과(`Parsed*`)는 B200 `src/policy/parse.py --dump` 의 JSON 과 모양이 같다(머리말 키도 한국어
 * 그대로) — 두 쪽 결과를 그대로 견주려고. 저장하는 것(`CompiledPolicy`)에는 원본 파일과 평문 용어가
 * 없다(용어는 설치별 솔트로 해시만 남긴다).
 */

/** 파일 키 — 항목 id 앞머리. 앱에 든 기본 파일은 `base`, 사용자가 올린 파일은 `my`. */
export const POLICY_FILE_KEY = { base: 'base', my: 'my' } as const;
export type PolicyFileKey = (typeof POLICY_FILE_KEY)[keyof typeof POLICY_FILE_KEY];

/** 머리말 `직군:` 에 쓸 수 있는 값(규격 1절). 없거나 이 밖의 값이면 `기타`. */
export const POLICY_JOBS = ['공무원', '회사원', '변호사', '기본', '기타'] as const;
export type PolicyJob = (typeof POLICY_JOBS)[number];

/** 예시 파일이 있는 직군 — 설정의 "예시 선택" · "예시 파일 받기". */
export const PRESET_JOBS = ['공무원', '회사원', '변호사'] as const;
export type PresetJob = (typeof PRESET_JOBS)[number];

/** 항목 구역 — `## 바로 경고`(now) · `## AI 확인`(check). */
export const POLICY_SECTION = { now: 'now', check: 'check' } as const;
export type PolicySection = (typeof POLICY_SECTION)[keyof typeof POLICY_SECTION];

/** 막은 이유 · 뺀 곳 한 줄 — `line` 은 1부터 센 줄 번호, 0 이면 파일 전체. */
export interface PolicyError {
  line: number;
  message: string;
}

// ── 읽은 결과 (parse.py --dump 와 같은 모양) ─────────────────────────────

/** 읽은 결과에서는 셋 다 늘 있다(없으면 기본값). 크기 초과로 막혔을 때만 비어 있다. */
export interface ParsedMeta {
  이름?: string;
  직군?: string;
  버전?: number;
}

export interface ParsedCard {
  id: string;
  /** 제목이 비어 있으면 규칙 앞 30자. */
  title: string;
  /** 규칙 없는 항목은 빼고 돌려준다(`skipped`). */
  rule: string;
  violate: string[];
  allow: string[];
  /** 항목 제목(`## …`) 줄 번호. */
  line: number;
}

export interface ParsedTermItem {
  section: PolicySection;
  kind: 'term';
  /** 정규화(`norm`)한 말 — 저장 전에 해시로 바뀐다. */
  term: string;
  line: number;
}

export interface ParsedPatternItem {
  section: PolicySection;
  kind: 'pattern';
  name: string;
  regex: string;
  line: number;
}

export type ParsedItem = ParsedTermItem | ParsedPatternItem;

export interface ParsedPolicyFile {
  meta: ParsedMeta;
  cards: ParsedCard[];
  items: ParsedItem[];
  /** 빼고 가져온 곳 — 줄 번호 순. 원문 글은 없다. */
  skipped: PolicyError[];
  /** 막은 이유(하나) — 있으면 가져오지 않는다. 크기 초과 · `규칙:` 줄이 파일 어디에도 없음. */
  errors: PolicyError[];
}

// ── 저장하는 것 (원본 파일 · 평문 용어 없음) ─────────────────────────────

export interface PolicyCard {
  id: string;
  title: string;
  rule: string;
  origin: PolicyFileKey;
  /** 검색 벡터용 글(접두어 없음): [규칙, 위반[0], 위반[1]?] — 최대 3개. */
  passages: string[];
}

/** 한 구역의 용어 — 해시만. 초안에서 찾을 때 이 길이들의 부분 문자열만 해시한다(규격 2절). */
export interface CompiledTermSet {
  /** sha256(salt ‖ utf8(norm(용어))) 16진 소문자 — 중복 없이 정렬. */
  hashes: string[];
  /** 정규화한 용어의 코드 포인트 길이 — 중복 없이 오름차순. */
  lengths: number[];
}

export interface CompiledPattern {
  section: PolicySection;
  name: string;
  /** 원문 정규식(플래그 없음 — 앱은 `new RegExp(src, 'u')`). */
  regex: string;
}

/** 이 정책을 어디서 가져왔나 — 예시 파일 · 사용자가 고른 파일(이름만, 내용은 저장하지 않는다). */
export type PolicySource = { kind: 'preset'; job: PresetJob } | { kind: 'file'; fileName: string };

/** 항목 검색 벡터 묶음 — 항목마다 `counts[k]` 개(최대 3)씩 이어 붙인 int8. */
export interface CardVectorSet {
  modelId: string;
  dims: number;
  cardIds: string[];
  counts: number[];
  /** int8 이어 붙인 base64. */
  data: string;
}

export interface CompiledPolicy {
  v: 1;
  name: string;
  job: PolicyJob;
  version: number;
  source: PolicySource;
  /** 가져온 시각(ms). */
  importedAt: number;
  /** 해시에 쓴 솔트의 지문 — 솔트가 바뀌면(지움 · 재설치) 해시가 맞지 않으니 정책을 버린다. */
  saltId: string;
  cards: PolicyCard[];
  terms: Record<PolicySection, CompiledTermSet>;
  patterns: CompiledPattern[];
  /** 검색 벡터 — 모델이 없으면 null(가져온 뒤 따로 계산해 채운다). */
  vectors: CardVectorSet | null;
  /** 빼고 가져온 곳 — 설정 화면이 보인다. 11/14 전에 저장한 정책에는 없다. */
  skipped?: PolicySkipSummary;
}

/** 빼고 가져온 곳 요약 — 모두 몇 곳인지와 앞 몇 줄(줄 번호 · 이유)만. */
export interface PolicySkipSummary {
  total: number;
  first: PolicyError[];
}

// ── 검사 때 쓰는 것 ─────────────────────────────────────────────────────

/** 이 방의 직전 메시지 하나 — 판정 입력 `[prev]` 와 짧은 초안의 검색 질의에 붙인다. */
export interface PrevMessage {
  sender: 'peer' | 'me';
  text: string;
}

export const POLICY_HIT_KIND = {
  format: 'format',
  term: 'term',
  pattern: 'pattern',
  card: 'card',
} as const;
export type PolicyHitKind = (typeof POLICY_HIT_KIND)[keyof typeof POLICY_HIT_KIND];

/** 걸린 것 하나 — 메모리에서만 쓴다(감지 기록은 저장하지 않는다). */
export interface PolicyHit {
  /** 같은 방에서 이미 알린 것을 가리는 열쇠(`format:rrn` · `term:now` · `card:my-03` …). */
  key: string;
  kind: PolicyHitKind;
  /** 안내에 쓰는 이름 — 카드 제목 · 형식 이름 · 기본 형식 이름. */
  label: string;
  /** `builtin` = 앱 기본 형식 규칙(규격 4절). */
  origin: 'builtin' | PolicyFileKey;
  section?: PolicySection;
}

/** 검사 한 번에 쓰는 정책 사본 — React 밖(입력 멈춤 검사)에서 읽는다. */
export interface PolicySnapshot {
  /** 앱 기본 카드(항상 켜짐). */
  base: readonly PolicyCard[];
  /** 사용자가 올린 정책 — 없으면 null. */
  user: CompiledPolicy | null;
  /** 용어 해시 솔트 — 없으면 용어 검사를 건너뛴다. */
  salt: Uint8Array | null;
  /** 기본 카드 벡터(메모리만) — 모델이 바뀌면 다시 계산한다. */
  baseVectors: CardVectorSet | null;
}
