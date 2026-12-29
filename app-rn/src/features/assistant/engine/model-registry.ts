import type { SessionFormat } from '../session/room-flow';
import type { EngineStage } from './agent-engine';

/**
 * 모델 목록 — 학습한 모델로 바꿀 때 고치는 곳은 여기 한 곳이다(설계 v1.8 · 구현 계획 13단계). 앱을 다시 빌드하지
 * 않고 바꿀 때는 B200 에서 서명한 매니페스트를 서버에 올린다(`signed-manifest.ts` · `current-model.ts`) — 여기
 * 기본 모델은 받은 매니페스트가 없을 때 쓴다.
 *
 * - `template`: 입력을 모델에 넣는 모양. 사전학습 모델은 교사 프롬프트 전문(판정 규칙 + 예시)이 시스템으로
 *   필요하고(`teacher-fewshot-v1`), 학습한 모델은 판정 입력만 받는다(`student-v1`). `student-ep` 는 약속 에피소드
 *   입력(`[task] judge-ep …`)을 student-v1 처럼 사용자 차례 하나로 받는다 — 템플릿이 분석기의 입력 형식도 정한다
 *   (`sessionFormat`).
 * - `bytes` · `md5`: 내려받은 파일 확인용. 서버 정보(`GET /ai/model`)와 다르면 받지 않는다.
 * - `theta`: 개입 확률 임계값 — 아직 보정 전이라 0.5(사실상 끔).
 *
 * 사전학습 파일: B200 `outputs/gguf/pretrained/qwen3.5-0.8b-q8_0.gguf`(Q8_0 — 32개 묶음 int8,
 * 2026-10-30 연기 시험에서 Q4_K_M 보다 판정이 덜 무너졌다).
 *
 * 학습한 파일: B200 `outputs/gguf/student/student-v1-q3-0.6b-lr5e-5-q8_0.gguf`(2026-11-06 빌드 — 문법을 건
 * validation 에서 개입 P .851 · R .538 · F1 .659).
 *
 * 기본 모델(2026-11-13): B200 `outputs/gguf/student/student-ep3-q35-0.8b-f32-seed1-q8_0.gguf` — 약속 에피소드
 * 입력(규칙 0.3.2)으로 학습한 0.8B. 문법을 건 validation(5,658개)에서 개입 P .815 · R .685 · F1 .744, 합의
 * P .774 · R .717(HF 원본 F1 .746 과 5,648개가 같은 판정). 서버 id 는 짧게 `student-ep3-q35-0.8b-s1-q8_0`.
 *
 * pol1(2026-11-14, 기본 아님): B200 `outputs/gguf/student/student-pol1-q35-0.8b-q8_0.gguf` — ep3 0.8B 시드1 에서 일정 6만 개 +
 * 보안 파일 판정(`[task] judge-pol`)을 섞어 이어 학습한 한 모델(일정 · 보안 둘 다). GGUF 확인(job 2529): 일정 validation
 * 개입 F1 .739(ep3 .744), 세 직군 예시 파일 위반 P .978 · R .831, 일반 대화 오발 1,000개당 0.76 — HF 원본과 476/479 ·
 * 2,627/2,627 같은 판정. 일정 합의 F1 이 ep3 보다 2.8pt 낮아(목표 1pt 이내) 기본으로 두지 않는다 — 일정 데이터를 고친
 * ep4 위에서 다시 학습한 pol2 가 기준을 넘고 개발 서버에 올라가면 기본으로 바꾼다. 그때까지 보안 파일 판정의 AI 단계는
 * 꺼져 있고(`modelSupports(…, 'pol')`), 바로 경고(모델 없음)만 돈다.
 */

export type PromptTemplate = 'teacher-fewshot-v1' | 'student-v1' | 'student-ep';

/** 템플릿 → 분석기의 입력 형식. 에피소드 입력을 고정 창 모델에 넣거나 그 반대가 되지 않게 한 곳에서 정한다. */
export function sessionFormat(template: PromptTemplate): SessionFormat {
  return template === 'student-ep' ? 'ep' : 'v1';
}

export interface ModelSpec {
  id: string;
  stage: Exclude<EngineStage, 'none'>;
  template: PromptTemplate;
  /** 파일 이름(앱 데이터 폴더 `models/` 아래). */
  file: string;
  bytes: number;
  md5: string;
  sha256: string;
  theta: { confirm: number; context: number };
  /**
   * 컨텍스트 길이 — 프롬프트 전체 + 출력이 들어가야 한다. 사전학습 모델은 교사 프롬프트(약 1,950토큰)가 더 붙는다.
   * 학습한 모델은 입력만 받는다(student-v1 학습 입력 최대 534토큰, student-ep 는 최대 1536토큰(build_sft MAX_LEN_EP)
   * + 출력 160 — 앱 입력이 nCtx 를 넘으면 llama.rn 이 던지고 규칙 엔진으로 판정한다).
   */
  nCtx: number;
  /** 이 모델이 배운 판정(`modelTasks`) — 없으면 `['v1']`. 보안 파일 판정은 `pol` 이 있는 모델만 한다(규격 6절). */
  tasks?: readonly ModelTask[];
}

export const MODELS: Record<string, ModelSpec> = {
  'qwen3.5-0.8b-q8_0': {
    id: 'qwen3.5-0.8b-q8_0',
    stage: 'pretrained',
    template: 'teacher-fewshot-v1',
    tasks: ['v1'],
    file: 'qwen3.5-0.8b-q8_0.gguf',
    bytes: 833592320,
    // B200 outputs/gguf/pretrained 의 md5sum · SHA256SUMS 값(2026-11-03 확인).
    md5: '4c165069d979c4ba95aa6e433b09e6b1',
    sha256: '0343e76a145d37b60c0f893b71ab65cc6bf7655bb2481816fee84e93040dd5ad',
    theta: { confirm: 0.5, context: 0.5 },
    nCtx: 4096,
  },
  'student-v1-q3-0.6b-lr5e-5-q8_0': {
    id: 'student-v1-q3-0.6b-lr5e-5-q8_0',
    stage: 'sft',
    template: 'student-v1',
    tasks: ['v1'],
    file: 'student-v1-q3-0.6b-lr5e-5-q8_0.gguf',
    bytes: 639446944,
    md5: 'd2c78e07cea6ba18486414972c7f2cac',
    sha256: 'fda5d8ad4804405e88a9204ede1f8efa50281bfa0399bc64dd7cba4c5c47cede',
    theta: { confirm: 0.5, context: 0.5 },
    nCtx: 2048,
  },
  'student-ep3-q35-0.8b-s1-q8_0': {
    id: 'student-ep3-q35-0.8b-s1-q8_0',
    stage: 'sft',
    template: 'student-ep',
    tasks: ['ep'],
    file: 'student-ep3-q35-0.8b-s1-q8_0.gguf',
    bytes: 811843232,
    // B200 outputs/gguf/student 의 MD5SUMS · SHA256SUMS 값 — 개발 서버 ai_models 의 크기 · md5 와 같다(2026-11-13 확인).
    md5: '9714b44fafdf48fcda366dcefc4c71c6',
    sha256: 'b6bacd8901b14e8c7360c287a81e00462f50b40273b62b61b30077216e895fe8',
    theta: { confirm: 0.5, context: 0.5 },
    nCtx: 2048,
  },
  'student-pol1-q35-0.8b-q8_0': {
    id: 'student-pol1-q35-0.8b-q8_0',
    stage: 'sft',
    template: 'student-ep',
    tasks: ['ep', 'pol'],
    file: 'student-pol1-q35-0.8b-q8_0.gguf',
    bytes: 811843168,
    // B200 outputs/gguf/student 의 MD5SUMS · SHA256SUMS 값(2026-11-14, job 2529).
    md5: '62dfa9c5d268714fd740692cc0729ff4',
    sha256: '03da2a7f8f9e33a1323512ccb5b011bd1069b14f7bd0f90930f79c7b11ea8f35',
    theta: { confirm: 0.5, context: 0.5 },
    nCtx: 2048,
  },
};

/** 앱 안 기본 모델 — 서명된 매니페스트를 받기 전 · 받은 것이 없을 때 쓴다. */
export const DEFAULT_MODEL_ID = 'student-ep3-q35-0.8b-s1-q8_0';

/** 아직 파일 정보(크기 · 해시)를 채우지 않은 항목 — 받을 수 없다. */
export function isPlaceholder(spec: ModelSpec): boolean {
  return spec.bytes <= 0 || spec.sha256 === '';
}

/**
 * 서명된 매니페스트로 받은 모델(`current-model.ts` 가 확인하고 채운다) — 앱을 다시 빌드하지 않고 지금 모델을 바꾼다.
 * 이 파일은 값만 들고 있다(저장 · 네트워크 없음).
 */
export interface RuntimeModels {
  /** 지금 모델 — null 이면 앱 안 기본(`DEFAULT_MODEL_ID`). */
  current: ModelSpec | null;
  /** 앞서 쓰던 다른 모델(새것부터, 최대 2개) — 옛 모델 대신 쓰기 · `modelSpec(id)` 용. */
  previous: readonly ModelSpec[];
  /** 지금 매니페스트의 seq — 새 모델 제안의 답을 매니페스트마다 따로 남긴다(`modelOfferKey`). 없으면 null. */
  seq?: number | null;
  /**
   * 매니페스트로 알게 된 id → 그 id 가 처음 지금 모델이 된 매니페스트의 seq — 모델의 나이(`isOlderModel`). 같은 id 를
   * 더 큰 seq 로 다시 내보내도(되돌리기) 바뀌지 않는다.
   */
  firstSeq?: Readonly<Record<string, number>>;
}

let runtime: RuntimeModels = { current: null, previous: [], seq: null, firstSeq: {} };
let runtimeVersion = 0;
const runtimeListeners = new Set<() => void>();

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 확인을 마친 매니페스트 모델로 바꾼다 — 화면은 `subscribeRuntimeModels` 로 다시 그린다. */
export function setRuntimeModels(next: RuntimeModels): void {
  runtime = {
    current: next.current,
    previous: [...next.previous],
    seq: next.seq ?? null,
    firstSeq: { ...next.firstSeq },
  };
  runtimeVersion += 1;
  for (const listener of [...runtimeListeners]) listener();
}

/** 바뀔 때마다 오르는 수 — `useSyncExternalStore` 의 스냅숏. */
export function runtimeModelsVersion(): number {
  return runtimeVersion;
}

export function subscribeRuntimeModels(listener: () => void): () => void {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

/**
 * 판정 모델 — id 없이 부르면 **지금 모델**(받은 매니페스트의 모델, 없으면 앱 안 기본). id 를 주면 앱 안 목록, 없으면
 * 매니페스트로 알게 된 모델(지금 · 앞서 쓰던 것). 둘 다 아니면 던진다.
 */
export function modelSpec(id?: string): ModelSpec {
  if (id === undefined) return runtime.current ?? MODELS[DEFAULT_MODEL_ID];
  if (hasOwn(MODELS, id)) return MODELS[id];
  const remote = [runtime.current, ...runtime.previous].find((s) => s?.id === id);
  if (!remote) throw new Error(`unknown model: ${id}`);
  return remote;
}

/**
 * 아는 판정 모델 전부 — 앱 안 목록(적은 순서) 다음 매니페스트로 알게 된 것(옛것부터, 지금 것이 끝). 옛 모델 대신
 * 쓰기 후보는 여기서 고른다. 같은 id 는 한 번만.
 */
export function knownModelSpecs(): ModelSpec[] {
  const out = Object.values(MODELS);
  const remote = [...runtime.previous].reverse();
  if (runtime.current) remote.push(runtime.current);
  for (const spec of remote) {
    if (!out.some((s) => s.id === spec.id)) out.push(spec);
  }
  return out;
}

/**
 * 모델의 나이 — (첫 seq, 앱 안 순서). 앱 안 항목은 (0, 적은 순서), 매니페스트로 알게 된 id 는 (그 id 가 처음 지금
 * 모델이 된 매니페스트의 seq, 0). 첫 seq 를 모르는 매니페스트 모델은 null.
 */
function modelAge(id: string): readonly [number, number] | null {
  const index = Object.keys(MODELS).indexOf(id);
  if (index >= 0) return [0, index];
  const firstSeq = runtime.firstSeq ?? {};
  return hasOwn(firstSeq, id) ? [firstSeq[id], 0] : null;
}

/**
 * 지금 모델 대신 쓸 수 있는 옛 모델인가 — 나이(`modelAge`)가 지금 모델보다 적을 때만(앞 칸부터 견준다). 옛 모델을 더
 * 큰 seq 로 다시 지금 모델로 내보내도(되돌리기) 그보다 새 모델은 대신 쓰지 않는다. 첫 seq 를 모르는 매니페스트 모델은
 * 옛 모델로 치지 않는다 — 지금 모델의 첫 seq 를 모르면 앱 안 항목만(매니페스트 seq 는 1 이상이라 늘 더 새것이다).
 */
export function isOlderModel(
  candidate: Pick<ModelSpec, 'id'>,
  current: Pick<ModelSpec, 'id'> = modelSpec(),
): boolean {
  if (candidate.id === current.id) return false;
  const a = modelAge(candidate.id);
  if (a === null) return false;
  const b = modelAge(current.id);
  if (b === null) return a[0] === 0;
  return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
}

/**
 * 새 모델 제안에 답한 표(`modelOfferAnswered`) — 매니페스트가 정한 지금 모델이면 `id@seq`(같은 모델이어도 새 seq 로
 * 다시 내보내거나 되돌리면 한 번 더 묻는다), 매니페스트가 없으면(앱 안 기본) id 만(앞서 남긴 값과 같다).
 */
export function modelOfferKey(): string {
  const id = modelSpec().id;
  return runtime.current !== null && typeof runtime.seq === 'number' ? `${id}@${runtime.seq}` : id;
}

/** 판정 종류 — `v1` 일정 판정(고정 창), `ep` 약속 에피소드, `pol` 보안 파일 판정(규격 6절). */
export type ModelTask = 'v1' | 'ep' | 'pol';

const DEFAULT_TASKS: readonly ModelTask[] = ['v1'];

/** 모델이 하는 판정 — 적지 않은 항목은 일정 판정(`v1`)만 한다. */
export function modelTasks(spec: Pick<ModelSpec, 'tasks'>): readonly ModelTask[] {
  return spec.tasks ?? DEFAULT_TASKS;
}

export function modelSupports(spec: Pick<ModelSpec, 'tasks'>, task: ModelTask): boolean {
  return modelTasks(spec).includes(task);
}

/**
 * 카드 검색용 임베딩 모델(규격 5절) — 판정 모델과 따로 받고 따로 올린다. `MODELS` 에 넣지 않는다: 그 목록은 판정
 * 모델만 담고(컨텍스트 2048 이상), 받는 폴더도 다르다(`models-embedding/`).
 */
export interface EmbeddingModelSpec {
  id: string;
  kind: 'embedding';
  file: string;
  bytes: number;
  md5: string;
  sha256: string;
  /** 출력 차원 — multilingual-e5-small 은 384. */
  dims: 384;
  /** B200 llama.cpp 대조(`e5_parity.py` 의 `-c 512 -b 512 -ub 512`)와 같은 컨텍스트. */
  nCtx: 512;
  /** 평균 풀링 + L2 정규화(e5 방식). */
  pooling: 'mean';
}

export const EMBEDDING_MODELS: Record<string, EmbeddingModelSpec> = {
  'multilingual-e5-small-q8_0': {
    id: 'multilingual-e5-small-q8_0',
    kind: 'embedding',
    file: 'multilingual-e5-small-q8_0.gguf',
    // B200 outputs/gguf/embed 의 SHA256SUMS · MD5SUMS 값 — 개발 서버 ai_models 와 같다(2026-11-13 확인).
    // 앱이 쓰는 판정 모델이 `pol` 을 배우기 전에는 받지도 쓰지도 않는다(`PolicyEmbeddingService.isAvailable`).
    bytes: 132440576,
    md5: '7dc598bb7a4e0a51ea5fc64bcb7c60f8',
    sha256: 'ce1cad0c319d6e3949379fa7bcf86a0f66ef205ba888aaa9cd1a83ecf1760ce8',
    dims: 384,
    nCtx: 512,
    pooling: 'mean',
  },
};

export const DEFAULT_EMBEDDING_MODEL_ID = 'multilingual-e5-small-q8_0';

export function embeddingModelSpec(id: string = DEFAULT_EMBEDDING_MODEL_ID): EmbeddingModelSpec {
  const spec = EMBEDDING_MODELS[id];
  if (!spec) throw new Error(`unknown embedding model: ${id}`);
  return spec;
}

/** 파일 정보를 채운 항목인가 — 자리표시(크기 0 · md5 없음)면 받지도 쓰지도 않는다. */
export function embeddingModelAvailable(spec: Pick<EmbeddingModelSpec, 'bytes' | 'md5'>): boolean {
  return spec.bytes > 0 && spec.md5 !== '';
}
