import { assistantService } from '@/features/assistant/assistant-service';
import { JudgeAbortedError } from '@/features/assistant/engine/agent-engine';
import { policyTau } from '@/features/assistant/engine/current-model';

import { policyEmbeddingService } from '../embedding/embedding-service';
import { EmbedAbortedError, type Embedder } from '../embedding/embedder';
import type { PolicyJudge } from '../judge/policy-judge';
import { getPolicySnapshot } from '../policy-store';
import { pyStrip } from '../normalize';
import { ensurePolicyVectors, type PolicyVectors } from '../policy-vectors';
import { vectorsFit } from '../retrieval/card-vectors';
import { quantizeInt8 } from '../retrieval/quantize';
import { buildEmbeddingQuery, scoreCards, topCards, type CardPool } from '../retrieval/retrieve';
import { POLICY_HIT_KIND, type PolicyHit, type PolicySnapshot, type PrevMessage } from '../types';
import type { RuleStageResult } from './rule-stage';

/**
 * 2단계(카드 검색 + AI 판정) — 규격 5 · 6절, 제안서 2절 ②③.
 *
 * 1단계(`runRuleStage`)는 이미 돈 뒤에 부른다. 걸린 카드 하나(`kind: 'card'`)를 돌려주거나 null. 어떤
 * 실패도 null 로 — 보내기를 막지 않는다. `signal` 이 끊기면(초안이 바뀜) 더 하지 않고 결과는 버려진다.
 * 모델을 내려 끊긴 검사(백그라운드 · 메모리 경고 — 판정 · 임베딩이 멈춤 오류를 낸다)는 `interrupted` 로 따로
 * 알린다 — 끝난 검사가 아니므로 호출부가 SEND 때 다시 한다.
 *
 * - 판정 모델(`tasks` 에 `pol`) · 카드 검색 모델 중 하나라도 없으면 아무것도 하지 않는다 — 검색만으로는 알리지
 *   않으니 계산할 까닭이 없다. 그동안 `AI 확인` 항목은 아무 일도 일으키지 않는다.
 * - 최고 점수가 τ 아래여도 `AI 확인` 항목이 걸렸으면 판정한다(규격 5절).
 */

export interface DeepCheckInput {
  draft: string;
  prev: PrevMessage | null;
  rules: RuleStageResult;
}

export interface DeepCheckResult {
  hit: PolicyHit | null;
  /** 판정 모델이 실제로 답했는가 — 모델이 없거나 τ 아래 · 답이 깨졌으면 false. */
  judged: boolean;
  /** 모델이 내려가 판정 · 임베딩이 중간에 멈췄다 — 확인하지 못했다(깨끗하다는 뜻이 아니다). */
  interrupted?: boolean;
}

export type DeepCheck = (input: DeepCheckInput, signal: AbortSignal) => Promise<DeepCheckResult>;

export interface DeepCheckDeps {
  snapshot: () => PolicySnapshot;
  /** 받아 둔 카드 검색 모델 — 없으면 null. */
  embedder: () => Promise<Embedder | null>;
  /** 지금 판정할 수 있는 모델 — 없으면 null(모델 없음 · 저전력 · `pol` 을 배우지 않음). */
  judge: () => PolicyJudge | null;
  /** τ — 함수면 검사할 때마다 읽는다(매니페스트로 바뀔 수 있다). */
  tau: number | (() => number);
  /** 카드 벡터 — 없거나 모델이 바뀌었으면 계산해 둔다. 부르기 직전의 `snapshot()` 과 같은 정책을 본다. */
  ensureVectors: (embedder: Embedder, signal: AbortSignal) => Promise<PolicyVectors>;
}

const NONE: DeepCheckResult = { hit: null, judged: false };
const INTERRUPTED: DeepCheckResult = { hit: null, judged: false, interrupted: true };

export function createDeepCheck(deps: DeepCheckDeps): DeepCheck {
  return async (input, signal) => {
    try {
      return await runDeepCheck(deps, input, signal);
    } catch (err) {
      // 모델을 내려 멈췄다 — 확인하지 못한 것이다(호출부가 다시 한다).
      if (err instanceof JudgeAbortedError || err instanceof EmbedAbortedError) return INTERRUPTED;
      // 모델 오류 · 벡터 차원 불일치 — "걸린 것 없음".
      return NONE;
    }
  };
}

async function runDeepCheck(
  deps: DeepCheckDeps,
  input: DeepCheckInput,
  signal: AbortSignal,
): Promise<DeepCheckResult> {
  const { rules } = input;
  // 학습 초안 · 직전 메시지는 앞뒤 공백을 지운 것이다(gen.py `strip`) — 입력창 글은 띄어쓰기 뒤에 멈추기 쉽다.
  const draft = pyStrip(input.draft);
  if (draft === '') return NONE;
  const prevText = input.prev === null ? '' : pyStrip(input.prev.text);
  const prev = input.prev === null || prevText === '' ? null : { ...input.prev, text: prevText };
  const judge = deps.judge();
  if (judge === null || signal.aborted) return NONE;
  const embedder = await deps.embedder();
  if (embedder === null || signal.aborted) return NONE;

  // ② 검색 — 스냅숏과 벡터 확인은 같은 틱에서(그사이 정책이 바뀌어도 옛 카드와 새 벡터를 섞지 않게).
  const snap = deps.snapshot();
  const vectors = await deps.ensureVectors(embedder, signal);
  if (signal.aborted) return NONE;
  const pools = cardPools(snap, vectors, embedder.modelId);
  if (pools.length === 0) return NONE;
  const query = await embedder.embed(buildEmbeddingQuery(draft, prev?.text ?? null), signal);
  if (signal.aborted) return NONE;
  const top = topCards(scoreCards(quantizeInt8(query), pools));
  const best = top[0];
  if (best === undefined) return NONE;
  const tau = typeof deps.tau === 'function' ? deps.tau() : deps.tau;
  if (best.score < tau && rules.needsJudge.length === 0) return NONE;

  // ③ 판정 — 점수 순 카드 규칙 1~3개.
  const verdict = await judge.judge({ rules: top.map((c) => c.card.rule), prev, draft }, signal);
  if (signal.aborted) return NONE;
  if (verdict.kind === 'invalid') return NONE;
  const card = verdict.kind === 'violation' ? top[verdict.index]?.card : undefined;
  if (card === undefined) return { hit: null, judged: true };
  return {
    hit: {
      key: `card:${card.id}`,
      kind: POLICY_HIT_KIND.card,
      label: card.title,
      origin: card.origin,
    },
    judged: true,
  };
}

/** 사용자 카드 먼저, 기본 카드 뒤(retrieve.py 순서). 지금 카드와 맞지 않는 벡터 묶음은 뺀다. */
function cardPools(snap: PolicySnapshot, vectors: PolicyVectors, modelId: string): CardPool[] {
  const pools: CardPool[] = [];
  const user = snap.user;
  if (user !== null && user.cards.length > 0 && vectorsFit(vectors.user, user.cards, modelId)) {
    pools.push({ cards: user.cards, vectors: vectors.user });
  }
  if (snap.base.length > 0 && vectorsFit(vectors.base, snap.base, modelId)) {
    pools.push({ cards: snap.base, vectors: vectors.base });
  }
  return pools;
}

let realDeepCheck: DeepCheck | null = null;

/**
 * 쓸 수 있는 2단계 — 카드 검색 모델을 쓸 수 없는 판(레지스트리 자리표시 · `pol` 을 배운 판정 모델 없음)이거나 지금
 * 판정 모델이 없으면 null(1단계만 돈다 — SEND 가 2단계를 기다리지 않는다). 렌더마다 불리므로 만든 것은 하나를 계속
 * 쓴다.
 */
export function resolveDeepCheck(): DeepCheck | null {
  if (!policyEmbeddingService.isAvailable() || currentJudge() === null) return null;
  realDeepCheck ??= createDeepCheck({
    snapshot: getPolicySnapshot,
    embedder: () => policyEmbeddingService.embedder(),
    judge: currentJudge,
    // 매니페스트의 τ(카드 검색 모델이 같을 때) · 아니면 앱 안 값 — 만든 뒤에도 검사마다 읽는다.
    tau: policyTau,
    ensureVectors: ensurePolicyVectors,
  });
  return realDeepCheck;
}

/** 판정 모델 — 모드 · 저전력 · 받은 모델에 따라 바뀌어 검사마다 다시 묻는다. */
function currentJudge(): PolicyJudge | null {
  try {
    return assistantService.policyJudge();
  } catch {
    return null;
  }
}
