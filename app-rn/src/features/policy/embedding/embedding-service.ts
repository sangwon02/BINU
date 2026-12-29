import { documentDirectory } from 'expo-file-system/legacy';
import { AppState, type NativeEventSubscription } from 'react-native';

import {
  embeddingModelAvailable,
  embeddingModelSpec,
  modelSpec,
  modelSupports,
  type EmbeddingModelSpec,
} from '@/features/assistant/engine/model-registry';
import { ModelStore } from '@/features/assistant/engine/model-store';

import type { Embedder } from './embedder';
import { LlamaEmbedder } from './llama-embedder';

/**
 * 카드 검색 모델 서비스 — 판정 모델과 같은 길(`ModelStore` · `GET /ai/model`)로 받되 **다른 폴더**에 둔다. 같은
 * 폴더에 두면 판정 모델을 받을 때(`removeOtherModels`) 이 파일이 지워진다.
 *
 * - 레지스트리 항목이 자리표시(크기 0 · md5 없음)이거나 앱이 쓰는 판정 모델이 `pol` 을 배우기 전에는 받지도 쓰지도
 *   않는다 — 검색 결과를 쓸 곳이 없다. 그동안 카드 검색 · 판정은 쉬고, 앱 기본 형식 규칙과 `바로 경고` 만 돈다.
 * - 모델은 처음 쓸 때 올리고, 앱이 백그라운드로 가거나 로그아웃하면 내린다. 백그라운드에서는 다시 올리지 않는다.
 */

export const EMBEDDING_MODEL_DIR = 'models-embedding/';

/** 받기 · 상태만 쓴다(시험에서 바꿔 끼운다). */
export type EmbeddingModelStore = Pick<ModelStore, 'path' | 'state' | 'download'>;

export type EmbeddingProgress = (received: number, total: number) => void;

export interface PolicyEmbeddingServiceDeps {
  spec?: EmbeddingModelSpec;
  store?: EmbeddingModelStore;
  createEmbedder?: (modelPath: string, spec: EmbeddingModelSpec) => Embedder;
  /** 앱이 쓰는 판정 모델이 보안 파일 판정(`pol`)을 배웠나 — 아니면 검색 모델은 쓸 곳이 없다. */
  judgeLearnedPol?: () => boolean;
}

function createLlamaEmbedder(modelPath: string, spec: EmbeddingModelSpec): Embedder {
  return new LlamaEmbedder({ modelPath, modelId: spec.id, dims: spec.dims, nCtx: spec.nCtx });
}

function defaultJudgeLearnedPol(): boolean {
  return modelSupports(modelSpec(), 'pol');
}

/** 백그라운드에서는 올리지 않는다 — 입력 멈춤 타이머가 내린 모델을 다시 올리지 않게. */
function inBackground(): boolean {
  return AppState.currentState === 'background';
}

export class PolicyEmbeddingService {
  readonly spec: EmbeddingModelSpec;
  readonly store: EmbeddingModelStore;
  private current: Embedder | null = null;
  /** 받아 둔 파일을 확인했다 — 확인은 한 번만(입력 멈춤마다 파일을 보지 않게). */
  private ready = false;
  private downloading: Promise<void> | null = null;
  /** 받는 중 진행을 듣는 쪽 — 나중에 들어온 화면도 같은 받기를 따라간다. */
  private readonly listeners = new Set<EmbeddingProgress>();
  private progress: { received: number; total: number } | null = null;
  private appState: NativeEventSubscription | null = null;
  /** `release` 마다 오른다 — 확인하는 사이 내렸으면 새로 올리지 않는다. */
  private generation = 0;

  constructor(private readonly deps: PolicyEmbeddingServiceDeps = {}) {
    this.spec = deps.spec ?? embeddingModelSpec();
    this.store =
      deps.store ??
      new ModelStore(this.spec, { dir: `${documentDirectory ?? ''}${EMBEDDING_MODEL_DIR}` });
  }

  /** 받을 수 있고 쓸 곳이 있나 — 레지스트리에 파일 정보가 있고, 판정 모델이 `pol` 을 배웠다. */
  isAvailable(): boolean {
    return (
      embeddingModelAvailable(this.spec) && (this.deps.judgeLearnedPol ?? defaultJudgeLearnedPol)()
    );
  }

  /** 받아 둔 모델이 있나. */
  async isReady(): Promise<boolean> {
    if (!this.isAvailable()) return false;
    if (!this.ready) this.ready = (await this.store.state()).kind === 'ready';
    return this.ready;
  }

  /** 쓸 수 있는 임베딩 — 모델을 받아 두지 않았거나 백그라운드면 null(카드 검색을 건너뛴다). */
  async embedder(): Promise<Embedder | null> {
    if (inBackground()) return null;
    const generation = this.generation;
    const ready = await this.isReady().catch(() => false);
    if (!ready || generation !== this.generation || inBackground()) return null;
    this.watchAppState();
    this.current ??= (this.deps.createEmbedder ?? createLlamaEmbedder)(
      this.store.path.replace(/^file:\/\//, ''),
      this.spec,
    );
    return this.current;
  }

  /** 받는 중이면 지금까지 받은 양 — 아니면 null. 설정 줄이 다시 그려질 때 이어서 보인다. */
  downloadProgress(): { received: number; total: number } | null {
    return this.downloading ? (this.progress ?? { received: 0, total: this.spec.bytes }) : null;
  }

  /**
   * 모델을 받는다 — 이미 받는 중이면 그 작업을 같이 기다리고, 진행도 같이 듣는다. 쓸 곳이 없으면(자리표시 ·
   * `pol` 없음) 바로 실패한다.
   */
  download(onProgress?: EmbeddingProgress): Promise<void> {
    if (!this.isAvailable()) {
      return Promise.reject(new Error(`embedding model ${this.spec.id} is not in use yet`));
    }
    if (onProgress) this.listeners.add(onProgress);
    if (this.downloading) return this.downloading;
    this.progress = null;
    this.downloading = this.store
      .download((received, total) => {
        this.progress = { received, total };
        this.listeners.forEach((fn) => fn(received, total));
      })
      .then(() => {
        this.ready = true;
      })
      .finally(() => {
        this.downloading = null;
        this.progress = null;
        this.listeners.clear();
      });
    return this.downloading;
  }

  /** 모델을 내린다 — 백그라운드 · 로그아웃. 다음에 쓸 때 다시 올린다. */
  async release(): Promise<void> {
    this.generation += 1;
    const current = this.current;
    this.current = null;
    this.appState?.remove();
    this.appState = null;
    await current?.release().catch(() => undefined);
  }

  private watchAppState(): void {
    if (this.appState) return;
    this.appState = AppState.addEventListener('change', (state) => {
      if (state === 'background') void this.release();
    });
  }
}

export const policyEmbeddingService = new PolicyEmbeddingService();
