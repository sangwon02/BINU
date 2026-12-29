import { baseCards } from './compile';
import { EmbedAbortedError, type Embedder } from './embedding/embedder';
import { policyEmbeddingService } from './embedding/embedding-service';
import { usePolicyStore } from './policy-store';
import { computeCardVectors, vectorsFit } from './retrieval/card-vectors';
import type { CardVectorSet, CompiledPolicy } from './types';

/**
 * 카드 검색 벡터 채우기 — 가져올 때 한 번(설정 화면), 그 뒤엔 검사 때 없거나 모델이 바뀌었으면 다시 계산한다.
 *
 * - 기본 카드 벡터는 메모리만(`setBaseVectors`), 내 카드 벡터는 정책과 함께 저장한다(`setUserVectors`).
 * - 같은 대상 · 같은 모델의 계산은 하나만 돈다. 부른 쪽이 그만둬도(초안이 바뀜) 계산은 끝까지 해 둔다 — 입력
 *   멈춤마다 끊겨 영영 못 채우는 일이 없게. 모델을 내리면(백그라운드 · 로그아웃) 계산도 멈춘다.
 * - 계산하는 사이 정책이 바뀌었으면(새로 올림 · 지움 · 로그아웃) 옛 카드 벡터를 새 정책에 붙이지 않는다.
 */

export interface PolicyVectors {
  /** 내 카드 벡터 — 올린 파일이 없거나 카드가 없으면 null. */
  user: CardVectorSet | null;
  base: CardVectorSet;
}

const flights = new Map<string, Promise<CardVectorSet>>();

/**
 * 지금 정책의 카드 벡터를 돌려준다(없으면 계산해 저장). 정책은 **부른 그 자리에서** 읽는다 — 부르기 직전에 뜬
 * 스냅숏과 같은 정책이다.
 */
export async function ensurePolicyVectors(
  embedder: Embedder,
  signal?: AbortSignal,
): Promise<PolicyVectors> {
  const { account, policy } = usePolicyStore.getState();
  const base = await untilAborted(ensureBase(embedder), signal);
  const user =
    account === null || policy === null || policy.cards.length === 0
      ? null
      : await untilAborted(ensureUser(embedder, account, policy), signal);
  return { user, base };
}

/** 카드 검색 모델을 받아 두었을 때만 채운다 — 없으면 아무것도 하지 않는다. 실패는 다음 검사 때 다시. */
export async function ensurePolicyVectorsIfReady(
  getEmbedder: () => Promise<Embedder | null> = () => policyEmbeddingService.embedder(),
): Promise<void> {
  try {
    const embedder = await getEmbedder();
    if (embedder === null) return;
    await ensurePolicyVectors(embedder);
  } catch {
    // 검사 때 다시 계산한다.
  }
}

/** 시험용 — 도는 계산 기록을 비운다(계산 자체는 끊지 않는다). */
export function __resetPolicyVectorFlightsForTests(): void {
  flights.clear();
}

function ensureBase(embedder: Embedder): Promise<CardVectorSet> {
  const cards = baseCards();
  const current = usePolicyStore.getState().baseVectors;
  if (vectorsFit(current, cards, embedder.modelId)) return Promise.resolve(current);
  return singleFlight(`base|${embedder.modelId}`, async () => {
    const vectors = await computeCardVectors(cards, embedder);
    usePolicyStore.getState().setBaseVectors(vectors);
    return vectors;
  });
}

function ensureUser(
  embedder: Embedder,
  account: string,
  policy: CompiledPolicy,
): Promise<CardVectorSet> {
  const modelId = embedder.modelId;
  if (vectorsFit(policy.vectors, policy.cards, modelId)) return Promise.resolve(policy.vectors);
  const key = `user|${modelId}|${account}|${policy.saltId}|${policy.importedAt}`;
  return singleFlight(key, async () => {
    const vectors = await computeCardVectors(policy.cards, embedder);
    const now = usePolicyStore.getState();
    if (now.account === account && samePolicy(now.policy, policy, vectors, modelId)) {
      now.setUserVectors(vectors);
    }
    return vectors;
  });
}

/** 같은 가져오기의 정책인가 — 다시 읽어(로그인) 객체가 달라도 같은 파일이면 같다. */
function samePolicy(
  current: CompiledPolicy | null,
  computedFor: CompiledPolicy,
  vectors: CardVectorSet,
  modelId: string,
): boolean {
  return (
    current !== null &&
    current.saltId === computedFor.saltId &&
    current.importedAt === computedFor.importedAt &&
    vectorsFit(vectors, current.cards, modelId)
  );
}

function singleFlight(key: string, work: () => Promise<CardVectorSet>): Promise<CardVectorSet> {
  const running = flights.get(key);
  if (running) return running;
  const promise = work().finally(() => {
    if (flights.get(key) === promise) flights.delete(key);
  });
  // 부른 쪽이 모두 그만둔 계산의 실패가 처리 안 된 거절로 남지 않게.
  promise.catch(() => undefined);
  flights.set(key, promise);
  return promise;
}

/** 계산은 그대로 두고 기다림만 끊는다. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(new EmbedAbortedError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new EmbedAbortedError());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
