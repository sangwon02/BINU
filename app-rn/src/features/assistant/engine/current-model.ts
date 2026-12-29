import { useSyncExternalStore } from 'react';
import { createMMKV } from 'react-native-mmkv';

import { ApiRequestError, apiClient, getAuthToken } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { POLICY_TAU } from '@/features/policy/retrieval/retrieve';

import {
  MODELS,
  embeddingModelSpec,
  modelSpec,
  runtimeModelsVersion,
  setRuntimeModels,
  subscribeRuntimeModels,
  type ModelSpec,
  type RuntimeModels,
} from './model-registry';
import {
  AI_MANIFEST_KEYS,
  MANIFEST_MODEL_ID_PATTERN,
  verifySignedManifest,
  type ManifestKeys,
  type ManifestPolicy,
  type VerifiedManifest,
} from './signed-manifest';

/**
 * 지금 AI 모델 — 서버 `GET /ai/model/current` 의 서명된 매니페스트를 확인해 받아들이고 기기에 남긴다(공유 규격 5절).
 *
 * - 남기는 곳: MMKV `binu.ai-manifest`(암호화 없음 — 공개된 서명 값이다). 로그아웃 · 전체 삭제에도 남는다(받은 모델
 *   파일도 남으므로). 켤 때 이 파일을 불러올 때 **다시 다 확인한다** — 확인되지 않은 값으로 넘어가지 않는다.
 * - 받아들이기: 확인되고 `seq` 가 지금까지 받은 것보다 크면 바꾼다(지금 모델은 앞서 쓰던 모델로). 같은 `seq` 에 같은
 *   payload 면 그대로. 그 밖(옛 `seq` · 같은 `seq` 다른 내용 · 서명 오류) · 404 · 망 오류는 가진 것을 지킨다 — 404
 *   라고 지우지 않는다. 앱 안 바닥(`MANIFEST_MIN_SEQ`)보다 옛 seq 는 처음 설치한 기기에서도 받지 않는다. 아는 매니페스트
 *   모델(지금 · 앞서 쓰던 것)의 id 를 다른 파일(크기 · md5 · sha256)로 다시 쓴 것도 거절한다.
 * - 묻기: 로그인했을 때만, 10분에 한 번(`force` 면 바로). 방 열기를 기다리게 하지 않는다.
 * - 앞서 쓰던 다른 모델 2개까지 — 새 모델을 받는 동안 형식이 같은 옛 모델로 계속 판정하게(`knownModelSpecs`).
 * - 첫 seq(`firstSeq`): 매니페스트 모델 id 마다 처음 지금 모델이 된 seq 만 남긴다 — 되돌리기 뒤에도 모델의 나이가
 *   그대로라 새 모델이 옛 모델 대신 쓰이지 않는다(`isOlderModel`). 깨졌으면 버린다(모르는 id 는 옛 모델로 치지 않는다).
 */

const MMKV_ID = 'binu.ai-manifest';
const STORAGE_KEY = 'manifests';
const FIRST_SEQ_KEY = 'firstSeq';

/**
 * 받을 수 있는 가장 옛 seq — 서버가 옛 서명 매니페스트를 다시 내밀어도 처음 설치한 기기가 받지 않게. 빌드마다 그때
 * 아는 가장 새 매니페스트의 seq 로 올린다(2026-11-15T15:00:00Z).
 */
export const MANIFEST_MIN_SEQ = 1794754800;

/** 앞서 쓰던 다른 모델을 몇 개까지 기억하나. */
export const MANIFEST_PREVIOUS_MAX = 2;
/** 저절로 묻는 간격 — 설정의 라임이 구역을 열면 기다리지 않고 묻는다. */
export const MANIFEST_SYNC_INTERVAL_MS = 10 * 60 * 1000;
/** 망이 반쯤 끊겨도 기다리지 않게(`RequestOptions.timeoutMs`). */
export const MANIFEST_SYNC_TIMEOUT_MS = 10_000;

/** MMKV 에서 쓰는 것만. */
export interface ManifestStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
}

/** 받은 봉투 하나 — 받아들임 · 같음 · 거절(가진 것을 지킨다). */
export type ManifestAcceptResult = 'applied' | 'same' | 'rejected';

/** 묻기 결과 — 받은 것을 받아들였나, 서버에 없나(404), 망 오류, 아직 때가 아님, 로그인 전. */
export type ManifestSyncResult =
  | ManifestAcceptResult
  | 'missing'
  | 'failed'
  | 'throttled'
  | 'signed-out';

export interface CurrentModelDeps {
  /** null — 저장소를 열지 못했다(기억하지 않고 돈다). */
  storage: ManifestStorage | null;
  keys?: ManifestKeys;
  compiled?: Readonly<Record<string, ModelSpec>>;
  /** 받을 수 있는 가장 옛 seq — 기본 `MANIFEST_MIN_SEQ`(시험의 골든 seq 는 그보다 옛것이라 낮춰 끼운다). */
  minSeq?: number;
  /** 서버의 봉투 — 없으면(404) null. 기본은 `GET /ai/model/current`. */
  fetchManifest?: () => Promise<unknown>;
  loggedIn?: () => boolean;
  now?: () => number;
  /** 지금 · 앞서 쓰던 모델이 바뀌었다(켤 때 한 번 포함) — 기본 싱글톤은 레지스트리에 넣는다. */
  onChange?: (models: RuntimeModels) => void;
}

/** 서버의 지금 매니페스트 — 없으면(404, 옛 서버) null. 그 밖의 실패는 던진다. */
export async function fetchCurrentManifest(): Promise<unknown> {
  try {
    return await apiClient.request<unknown>(endpoints.aiModelCurrent, {
      timeoutMs: MANIFEST_SYNC_TIMEOUT_MS,
      // 만료된 토큰이어도 여기서 로그아웃시키지 않는다 — 다음에 다시 묻는다.
      skipUnauthorizedHandler: true,
    });
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 같은 파일인가 — 크기 · md5 · sha256. */
function sameFile(a: ModelSpec, b: ModelSpec): boolean {
  return a.bytes === b.bytes && a.md5 === b.md5 && a.sha256 === b.sha256;
}

export class CurrentModel {
  private current: VerifiedManifest | null = null;
  /** 앞서 쓰던 다른 모델 — 새것부터. */
  private previous: VerifiedManifest[] = [];
  /** 매니페스트 모델 id → 처음 지금 모델이 된 seq(앱 안 id 는 남기지 않는다). */
  private readonly firstSeq = new Map<string, number>();
  private lastSyncAt: number | null = null;
  private syncing: Promise<ManifestSyncResult> | null = null;

  constructor(private readonly deps: CurrentModelDeps) {
    this.loadFirstSeq();
    this.load();
    this.publish();
  }

  /** 지금 매니페스트 — 받은 것이 없으면 null(앱 안 기본 모델). */
  manifest(): VerifiedManifest | null {
    return this.current;
  }

  models(): RuntimeModels {
    return {
      current: this.current?.spec ?? null,
      previous: this.previous.map((m) => m.spec),
      seq: this.current?.seq ?? null,
      firstSeq: Object.fromEntries(this.firstSeq),
    };
  }

  policy(): ManifestPolicy | null {
    return this.current?.policy ?? null;
  }

  /**
   * 보안 파일 검사의 τ — 매니페스트의 τ 는 그 τ 를 정한 카드 검색 모델이 앱의 것과 같을 때만. 아니면 앱 안 값.
   */
  policyTau(): number {
    const policy = this.policy();
    return policy !== null && policy.embedding === embeddingModelSpec().id
      ? policy.tau
      : POLICY_TAU;
  }

  /** 받은 봉투를 확인하고 규칙대로 받아들인다. */
  accept(raw: unknown): ManifestAcceptResult {
    const next = this.verify(raw);
    if (next === null || next.seq < (this.deps.minSeq ?? MANIFEST_MIN_SEQ)) return 'rejected';
    const current = this.current;
    if (current !== null && next.seq === current.seq) {
      return next.envelope.payload === current.envelope.payload ? 'same' : 'rejected';
    }
    if (next.seq <= this.maxSeq()) return 'rejected';
    // 아는 매니페스트 모델의 id 를 다른 파일로 다시 쓰지 못하게(앱 안 id 는 확인할 때 막는다).
    const known = [current, ...this.previous].find((m) => m?.spec.id === next.spec.id);
    if (known && !sameFile(known.spec, next.spec)) return 'rejected';
    this.recordFirstSeq(next);
    const previous: VerifiedManifest[] = [];
    for (const m of current ? [current, ...this.previous] : this.previous) {
      if (m.spec.id === next.spec.id || previous.some((p) => p.spec.id === m.spec.id)) continue;
      previous.push(m);
    }
    this.current = next;
    this.previous = previous.slice(0, MANIFEST_PREVIOUS_MAX);
    this.save();
    this.publish();
    return 'applied';
  }

  /** 서버에 묻는다 — 로그인했을 때만, 10분에 한 번(`force` 면 바로). 던지지 않는다. */
  sync({ force = false }: { force?: boolean } = {}): Promise<ManifestSyncResult> {
    if (this.syncing) return this.syncing;
    if (!(this.deps.loggedIn ?? (() => Boolean(getAuthToken())))()) {
      return Promise.resolve('signed-out');
    }
    const now = (this.deps.now ?? Date.now)();
    if (!force && this.lastSyncAt !== null && now - this.lastSyncAt < MANIFEST_SYNC_INTERVAL_MS) {
      return Promise.resolve('throttled');
    }
    this.lastSyncAt = now;
    const run = (async (): Promise<ManifestSyncResult> => {
      let raw: unknown;
      try {
        raw = await (this.deps.fetchManifest ?? fetchCurrentManifest)();
      } catch {
        return 'failed';
      }
      if (raw === null || raw === undefined) return 'missing';
      return this.accept(raw);
    })().finally(() => {
      if (this.syncing === run) this.syncing = null;
    });
    this.syncing = run;
    return run;
  }

  private verify(raw: unknown): VerifiedManifest | null {
    return verifySignedManifest(
      raw,
      this.deps.keys ?? AI_MANIFEST_KEYS,
      this.deps.compiled ?? MODELS,
    );
  }

  private maxSeq(): number {
    return Math.max(0, ...[this.current, ...this.previous].map((m) => m?.seq ?? 0));
  }

  /**
   * 매니페스트 모델이 처음 지금 모델이 된 seq 를 남긴다 — 이미 있으면 그대로(되돌리기로 다시 내보내도 나이가 같다).
   * 매니페스트보다 먼저 쓴다 — 그 사이 앱이 죽어도 다음에 같은 매니페스트를 받으면 같은 값이다.
   */
  private recordFirstSeq(next: VerifiedManifest): void {
    const id = next.spec.id;
    if (hasOwn(this.deps.compiled ?? MODELS, id) || this.firstSeq.has(id)) return;
    this.firstSeq.set(id, next.seq);
    try {
      this.deps.storage?.set(FIRST_SEQ_KEY, JSON.stringify(Object.fromEntries(this.firstSeq)));
    } catch {
      // 남기지 못해도 이번 실행 동안은 쓴다.
    }
  }

  /** 남긴 첫 seq — 깨졌으면 버린다(모르는 id 는 옛 모델로 치지 않는다). 이상한 값은 하나씩 건너뛴다. */
  private loadFirstSeq(): void {
    let stored: unknown;
    try {
      const text = this.deps.storage?.getString(FIRST_SEQ_KEY);
      if (text === undefined) return;
      stored = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(stored)) return;
    for (const [id, seq] of Object.entries(stored)) {
      if (!MANIFEST_MODEL_ID_PATTERN.test(id)) continue;
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) continue;
      this.firstSeq.set(id, seq);
    }
  }

  /** 남긴 것을 불러와 다시 확인한다 — 깨졌거나 확인되지 않는 것은 버린다. */
  private load(): void {
    let stored: unknown;
    try {
      const text = this.deps.storage?.getString(STORAGE_KEY);
      if (text === undefined) return;
      stored = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(stored)) return;
    const current = this.verify(stored.current);
    const list = Array.isArray(stored.previous) ? stored.previous : [];
    const previous: VerifiedManifest[] = [];
    // 남기는 것은 2개뿐이다 — 깨진 저장 값이 길어도 몇 개만 확인한다.
    for (const raw of list.slice(0, 8)) {
      const m = this.verify(raw);
      if (m === null) continue;
      if (current !== null && (m.seq >= current.seq || m.spec.id === current.spec.id)) continue;
      if (previous.some((p) => p.spec.id === m.spec.id)) continue;
      previous.push(m);
    }
    previous.sort((a, b) => b.seq - a.seq);
    this.current = current;
    this.previous = previous.slice(0, MANIFEST_PREVIOUS_MAX);
  }

  private save(): void {
    try {
      this.deps.storage?.set(
        STORAGE_KEY,
        JSON.stringify({
          current: this.current?.envelope ?? null,
          previous: this.previous.map((m) => m.envelope),
        }),
      );
    } catch {
      // 남기지 못해도 이번 실행 동안은 쓴다 — 다음에 켜면 다시 묻는다.
    }
  }

  private publish(): void {
    this.deps.onChange?.(this.models());
  }
}

function openStorage(): ManifestStorage | null {
  try {
    return createMMKV({ id: MMKV_ID });
  } catch {
    return null;
  }
}

/** 앱에 하나 — 이 파일을 불러올 때(라임이 서비스보다 먼저) 남긴 것을 읽어 레지스트리에 넣는다. */
export const currentModel = new CurrentModel({
  storage: openStorage(),
  keys: AI_MANIFEST_KEYS,
  onChange: setRuntimeModels,
});

/** 서버에 지금 모델을 묻는다(`CurrentModel.sync`). */
export function syncCurrentModel(opts: { force?: boolean } = {}): Promise<ManifestSyncResult> {
  return currentModel.sync(opts);
}

/** 보안 파일 검사의 τ — 검사할 때마다 읽는다. */
export function policyTau(): number {
  return currentModel.policyTau();
}

/** 지금 모델 — 매니페스트로 바뀌면 다시 그린다. */
export function useCurrentModelSpec(): ModelSpec {
  useSyncExternalStore(subscribeRuntimeModels, runtimeModelsVersion);
  return modelSpec();
}
