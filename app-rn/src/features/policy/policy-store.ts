import { create } from 'zustand';

import { baseCards, compilePolicy } from './compile';
import { saltId } from './normalize';
import { parsePolicyText } from './parse';
import { compiledPolicySchema } from './policy-schema';
import { deletePolicySalt, getOrCreatePolicySalt, loadPolicySalt } from './policy-salt';
import {
  clearPolicyStorage,
  readPolicyJson,
  removePolicyJson,
  writePolicyJson,
} from './policy-storage';
import { POLICY_PRESETS } from './presets/presets';
import {
  POLICY_FILE_KEY,
  POLICY_SECTION,
  type CardVectorSet,
  type CompiledPolicy,
  type PolicyError,
  type PolicySection,
  type PolicySnapshot,
  type PolicySource,
  type PresetJob,
} from './types';

/**
 * 보안 파일 상태 — 계정마다 한 건(새로 올리면 바꿔 쓴다). 메모리 + 암호화 MMKV(`policy-storage`).
 *
 * - 로그아웃(`reset`)은 메모리만 비운다 — 라임이 설정처럼, 같은 계정이 다시 들어오면 이어 쓴다.
 * - 전체 삭제(`clearAllPolicyData`)는 저장분 · 솔트까지 지운다.
 * - 저장분은 믿지 않는다: 모양이 다르거나 솔트 지문이 다르면(솔트를 지웠다 · 다른 기기 백업) 버린다.
 */

/** 실패면 이유 하나(`errors[0]`) — 파일이 막혔거나 저장하지 못했다. */
export type PolicyImportResult =
  | { ok: true; policy: CompiledPolicy }
  | { ok: false; errors: PolicyError[] };

interface PolicyStoreState {
  /** 아래 정책이 누구 것인가 — null 이면 아직 계정을 모른다(저장도 안 한다). */
  account: string | null;
  hydrated: boolean;
  policy: CompiledPolicy | null;
  salt: Uint8Array | null;
  /** 기본 항목 벡터 — 메모리만(앱에 든 항목이라 언제든 다시 계산한다). */
  baseVectors: CardVectorSet | null;
  /** 이 계정의 저장분을 읽는다. 같은 계정이면 한 번만. */
  hydrate(account: string): Promise<void>;
  /** 파일 글을 읽어 지금 정책을 바꾼다. 막힌 파일이면 아무것도 바꾸지 않는다(지금 정책은 그대로). */
  importText(text: string, source: PolicySource): Promise<PolicyImportResult>;
  /** 예시 파일을 그대로 쓴다(`usePreset` 이면 훅 규칙 린트에 걸린다). */
  applyPreset(job: PresetJob): Promise<PolicyImportResult>;
  remove(): Promise<void>;
  /** 내 항목 벡터 — 정책과 함께 저장한다. */
  setUserVectors(vectors: CardVectorSet | null): void;
  setBaseVectors(vectors: CardVectorSet | null): void;
  /** 로그아웃 — 메모리만. */
  reset(): void;
}

/** 가져오지 못한 이유로 화면에 한 문장으로 보인다(다른 이유들처럼 마침표). */
export const POLICY_SAVE_FAILED = '저장하지 못했어요. 잠시 후 다시 해 주세요.';

const INITIAL = {
  account: null,
  hydrated: false,
  policy: null,
  salt: null,
  baseVectors: null,
} as const;

/** reset · 전체 삭제 전에 시작한 읽기가 늦게 끝나 이전 계정 정책을 되살리지 않게. */
let generation = 0;
let hydrating: { account: string; generation: number; promise: Promise<void> } | null = null;
/** 정책이 바뀐 횟수 — 벡터 저장이 그 사이 바뀐 정책을 옛것으로 덮지 않게. */
let revision = 0;
/** 디스크 쓰기는 한 줄로 — 늦게 시작한 쓰기가 먼저 끝나 옛 정책이 남지 않게. */
let writeTail: Promise<void> = Promise.resolve();

function enqueueWrite(work: () => Promise<void>): Promise<void> {
  const run = writeTail.then(work, work);
  writeTail = run.catch(() => undefined);
  return run;
}

function saveFailed(): PolicyImportResult {
  return { ok: false, errors: [{ line: 0, message: POLICY_SAVE_FAILED }] };
}

/** 저장분 → 정책. 모양이 틀리거나 솔트가 맞지 않으면 null(호출부가 지운다). */
function decodePolicy(raw: string, salt: Uint8Array | null): CompiledPolicy | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = compiledPolicySchema.safeParse(value);
  if (!parsed.success) return null;
  if (salt === null || saltId(salt) !== parsed.data.saltId) return null;
  return parsed.data;
}

export const usePolicyStore = create<PolicyStoreState>((set, get) => ({
  ...INITIAL,

  hydrate: (account) => {
    if (account === '') return Promise.resolve();
    const state = get();
    if (state.account === account && state.hydrated) return Promise.resolve();
    if (hydrating?.account === account && hydrating.generation === generation) {
      return hydrating.promise;
    }
    const gen = generation;
    if (state.account !== account) set({ ...INITIAL, account });
    const promise: Promise<void> = (async () => {
      let salt: Uint8Array | null = null;
      let policy: CompiledPolicy | null = null;
      try {
        salt = await loadPolicySalt();
        const raw = await readPolicyJson(account);
        if (raw !== null) {
          policy = decodePolicy(raw, salt);
          if (policy === null) await removePolicyJson(account);
        }
      } catch {
        // 못 읽으면 기본 항목만으로 — 다음 실행에서 다시 읽는다.
      }
      if (gen !== generation || get().account !== account) return;
      set({ salt, policy, hydrated: true });
    })().finally(() => {
      if (hydrating?.promise === promise) hydrating = null;
    });
    hydrating = { account, generation: gen, promise };
    return promise;
  },

  importText: async (text, source) => {
    const fileName = source.kind === 'file' ? source.fileName : null;
    const parsed = parsePolicyText(text, POLICY_FILE_KEY.my, fileName);
    if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
    const account = get().account;
    if (account === null) return saveFailed();
    // 도는 중인 읽기가 끝난 뒤에 바꾼다 — 늦게 끝난 읽기가 새 정책을 옛것으로 덮지 않게.
    await get().hydrate(account);
    const gen = generation;
    try {
      const salt = await getOrCreatePolicySalt();
      const policy = compilePolicy(parsed, { salt, source, now: Date.now() });
      revision += 1;
      await enqueueWrite(() => writePolicyJson(account, JSON.stringify(policy)));
      if (gen === generation && get().account === account) set({ policy, salt });
      return { ok: true, policy };
    } catch {
      return saveFailed();
    }
  },

  applyPreset: (job) => get().importText(POLICY_PRESETS[job].text, { kind: 'preset', job }),

  remove: async () => {
    const account = get().account;
    if (account === null) return;
    await get().hydrate(account);
    revision += 1;
    // 디스크를 먼저 — 실패하면 화면에도 남겨 둔다(다음에 켜면 되살아나는 "지운 척" 이 없게).
    await enqueueWrite(() => removePolicyJson(account));
    if (get().account === account) set({ policy: null });
  },

  setUserVectors: (vectors) => {
    const { account, policy } = get();
    if (account === null || policy === null) return;
    const next: CompiledPolicy = { ...policy, vectors };
    const rev = revision;
    set({ policy: next });
    void enqueueWrite(async () => {
      if (rev !== revision) return;
      await writePolicyJson(account, JSON.stringify(next));
    }).catch(() => undefined);
  },

  setBaseVectors: (baseVectors) => set({ baseVectors }),

  reset: () => {
    generation += 1;
    hydrating = null;
    set({ ...INITIAL });
  },
}));

/** 검사 한 번에 쓰는 사본 — React 밖(입력 멈춤 검사)에서. */
export function getPolicySnapshot(): PolicySnapshot {
  const { policy, salt, baseVectors } = usePolicyStore.getState();
  return { base: baseCards(), user: policy, salt, baseVectors };
}

/** 전체 삭제(다른 계정 로그인 · 계정 없음) — 모든 계정의 저장분 · 솔트 · 메모리. */
export async function clearAllPolicyData(): Promise<void> {
  usePolicyStore.getState().reset();
  revision += 1;
  const results = await Promise.allSettled([
    enqueueWrite(() => clearPolicyStorage()),
    deletePolicySalt(),
  ]);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}

export interface PolicySummary {
  name: string | null;
  cards: number;
  /** `바로 경고` 용어 · 형식 수(같은 용어는 하나로 센다). */
  nowItems: number;
  checkItems: number;
}

export function summarizePolicy(policy: CompiledPolicy | null): PolicySummary {
  if (policy === null) return { name: null, cards: 0, nowItems: 0, checkItems: 0 };
  const count = (section: PolicySection) =>
    policy.terms[section].hashes.length +
    policy.patterns.filter((p) => p.section === section).length;
  return {
    name: policy.name,
    cards: policy.cards.length,
    nowItems: count(POLICY_SECTION.now),
    checkItems: count(POLICY_SECTION.check),
  };
}
