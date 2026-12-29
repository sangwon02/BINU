import { AppState, Platform, type NativeEventSubscription } from 'react-native';

import { policyEmbeddingService } from '@/features/policy/embedding/embedding-service';
import { createPolicyJudge, type PolicyJudge } from '@/features/policy/judge/policy-judge';
import type { ScheduleEvent } from '@/features/schedule/schedule-model';
import { useScheduleStore } from '@/features/schedule/schedule-store';

import { isLowPowerNow, startPowerWatch, stopPowerWatch } from './analyzer/power';
import { AnalyzerClosedError, RoomAnalyzer, type RoomAnalyzerDeps } from './analyzer/room-analyzer';
import { buildApp1Output, type App1Output } from './app1/app1-output';
import { RecordOnlyBusAction, type BusAction, type BusActionResult } from './app1/bus-action';
import { useAssistantSettingsStore } from './assistant-settings-store';
import { useAssistantStore } from './assistant-store';
import {
  deleteAssistantDatabase,
  openAssistantDao,
  type AnalysisRecord,
  type AssistantDao,
  type RoomRecord,
  type SuggestionRecord,
} from './db/assistant-db';
import type { AgentEngine } from './engine/agent-engine';
// 남긴 매니페스트를 이 서비스(싱글톤)보다 먼저 읽는다 — 불러오는 것만으로 지금 모델이 정해진다.
import { syncCurrentModel as syncManifest, type ManifestSyncResult } from './engine/current-model';
import { DEMO_SCRIPT } from './engine/demo-script';
import { LlamaEngine } from './engine/llama-engine';
import {
  isOlderModel,
  isPlaceholder,
  knownModelSpecs,
  modelOfferKey,
  modelSpec,
  sessionFormat,
  type ModelSpec,
} from './engine/model-registry';
import { setModelDownload } from './engine/model-download-store';
import { ModelDownloadPausedError, ModelNoSpaceError, ModelStore } from './engine/model-store';
import { RulesFallbackEngine } from './engine/rules-fallback-engine';
import { ScriptedEngine } from './engine/scripted-engine';
import type { ScheduledLike } from './executor/conflict';
import { RoomMemory, type MemoryEdit, type RoomMemoryJSON } from './memory/room-memory';
import { createRoomFlow, type RoomFlow } from './session/room-flow';
import type { Suggestion, SuggestionStatus } from './suggestion';

/**
 * 라임이 서비스 — 저장소 · 엔진 · 방별 분석기 · 제안 스토어를 한곳에서 잇는다. 앱에 하나.
 *
 * 엔진 고르기(`engineMode`):
 *   - `scripted` 시연 대본 · `rules` 규칙 엔진 — 개발자 화면에서 고른다.
 *   - `llama` 모델 강제(받아 둔 모델이 없으면 규칙).
 *   - `auto`(기본) 모델이 있고 저전력이 아니면 모델, 아니면 규칙.
 * 쓰는 모델(`activeModelSpec`): 앱의 기본 모델을 받아 두었으면 그것, 아직이면 입력 형식(템플릿)이 같은 옛 모델을 받아
 * 두었을 때 그것(ep3 → ep4 처럼 — 새 모델을 받는 동안에도 모델로 판정한다), 둘 다 없으면 규칙. 옛 모델은 지금 모델보다
 * 나이가 적은 것만이다(`isOlderModel`) — 되돌린 뒤에는 더 새 모델이 남아 있어도 규칙으로 판정한다.
 * 모델은 첫 판정 때 메모리에 올리고, 방을 떠나 3분이 지나거나 앱이 백그라운드로 가면 내린다(설계 v1.8 4절).
 *
 * 로그아웃: 메모리 상태만 비운다(대화 · 키처럼 봉인 DB 는 기기에 남는다). 전체 삭제 · 계정 전환: DB 파일째 지운다.
 */

export type EngineMode = 'auto' | 'llama' | 'rules' | 'scripted';

/** 방을 떠난 뒤 모델을 내리기까지. */
export const RELEASE_AFTER_MS = 3 * 60 * 1000;

export interface AssistantServiceDeps {
  openDao?: () => Promise<AssistantDao>;
  events?: () => readonly ScheduledLike[];
  modelStore?: ModelStore;
  lowPower?: () => boolean;
  /** 설정의 제안 스위치 — 기본은 라임이 설정 스토어. */
  enabled?: () => { calendar: boolean; bus: boolean };
  /** 버스 열기 — 기본은 기록만(버스 화면을 붙이면 바꾼다). */
  busAction?: BusAction;
  /** 기본 모델이 없을 때 대신 쓸 수 있는 옛 모델 후보(템플릿이 같은 것, 새것부터) — 기본은 레지스트리에서 고른다. */
  olderModels?: () => readonly ModelSpec[];
  /** 옛 모델 파일 확인 — 기본은 같은 모델 폴더의 `ModelStore`. */
  modelStoreFor?: (spec: ModelSpec) => ModelStore;
  /** 서버에 지금 모델(서명된 매니페스트)을 묻는다 — 기본은 `current-model.ts`(로그인했을 때만 · 10분에 한 번). */
  syncCurrentModel?: (opts: { force?: boolean }) => Promise<ManifestSyncResult>;
}

/**
 * 지금 모델과 입력 형식이 같은 옛 모델 — 아는 모델(앱 안 목록 · 매니페스트로 알게 된 것)의 뒤(새것)부터. 지금 모델보다
 * 나이가 적은 것만(`isOlderModel`) — 되돌린 뒤 더 새 모델이 대신 쓰이지 않게.
 */
function compatibleOlderModels(): ModelSpec[] {
  const current = modelSpec();
  return knownModelSpecs()
    .filter((s) => s.template === current.template && !isPlaceholder(s) && isOlderModel(s, current))
    .reverse();
}

/** 쓰는 모델과 그 파일 — `pickedFor` 는 고를 때의 지금 모델 id. */
interface PickedModel {
  spec: ModelSpec;
  store: ModelStore;
  pickedFor: string;
}

function settingsSwitches(): { calendar: boolean; bus: boolean } {
  const s = useAssistantSettingsStore.getState();
  return { calendar: s.calendarSuggestions, bus: s.busSuggestions };
}

/** 저장한 일정 → 충돌 확인용 모양. */
function scheduledEvents(): ScheduledLike[] {
  return useScheduleStore.getState().events.map((e) => ({
    id: e.id,
    title: e.title,
    startAt: e.startAt,
    endAt: e.endAt,
    ...(e.conversationId !== undefined && { conversationId: e.conversationId }),
    ...(e.place !== undefined && { place: e.place }),
    ...(e.planKey !== undefined && { planKey: e.planKey }),
  }));
}

/** 닫힌 방의 저장된 기록 → 판정 흐름 — 기억 · 에피소드 상태를 열린 방과 같은 규칙으로 고친다. */
function storedFlow(record: RoomRecord): RoomFlow {
  return createRoomFlow(
    record.episode ? 'ep' : 'v1',
    RoomMemory.fromJSON(record.memory),
    record.episode ?? null,
    { group: false },
  );
}

function withFlow(record: RoomRecord, flow: RoomFlow): RoomRecord {
  return {
    ...record,
    memory: flow.memory.toJSON(),
    ...(record.episode !== undefined && { episode: flow.episodeState() }),
    updatedAt: Date.now(),
  };
}

function toRecord(s: Suggestion, updatedAt: number): SuggestionRecord {
  return {
    id: s.id,
    roomId: s.roomId,
    messageId: s.messageId,
    kind: s.kind,
    status: s.status,
    payload: s,
    createdAt: s.createdAt,
    updatedAt,
  };
}

export class AssistantService {
  engineMode: EngineMode = 'auto';
  readonly busAction: BusAction;
  /** 모델 파일 저장소 — 모델 id 마다 하나(지금 모델이 매니페스트로 바뀌면 그 모델의 것). */
  private readonly stores = new Map<string, ModelStore>();
  private daoPromise: Promise<AssistantDao> | null = null;
  private readonly analyzers = new Map<string, RoomAnalyzer>();
  private readonly rules = new RulesFallbackEngine();
  private readonly scripted = new ScriptedEngine(DEMO_SCRIPT);
  private llama: LlamaEngine | null = null;
  /** 올린 llama 엔진의 모델 — 쓰는 모델이 바뀌면(새 모델을 다 받음) 엔진을 바꾼다. */
  private llamaModelId: string | null = null;
  /** 받아 둔 지금 모델과 그 파일 — 확인한 그때의 모델이다(그 뒤 지금 모델이 바뀌면 옛 모델로 본다). */
  private ready: PickedModel | null = null;
  /** 기본 모델이 없을 때 대신 쓰는, 받아 둔 옛 모델(형식이 같다). */
  private older: PickedModel | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private appState: NativeEventSubscription | null = null;
  /** 여는 중인 방 — 같은 방을 두 번 열면 같은 분석기를 받는다. */
  private readonly opening = new Map<string, Promise<RoomAnalyzer>>();
  /** 닫는 중인 분석기가 줄을 다 비울 때까지 — 같은 방을 다시 열면 그 뒤에 연다. */
  private readonly closing = new Map<string, Promise<void>>();
  /** 닫힌 방의 저장된 기억 고치기(메시지 삭제 · 방 설정) — 방마다 한 줄로(같은 기록을 읽고 덮어쓰지 않게). */
  private readonly storedEdits = new Map<string, Promise<unknown>>();
  /** 방마다 닫을 때 오른다 — 여는 사이 닫혔으면 다 연 분석기를 버린다. */
  private readonly roomTokens = new Map<string, number>();
  private downloading: Promise<void> | null = null;
  /** 받는 중인 파일 저장소 — 받는 사이 지금 모델이 바뀌어도 그 받기를 멈출 수 있게. */
  private downloadStore: ModelStore | null = null;
  /** 받기 전 지금 모델을 묻는 사이 멈췄다 — 물은 뒤 받지 않고 멈춤으로 끝낸다. */
  private pauseBeforeStart = false;
  /** 백그라운드로 가며 멈춘 받기 — 앞으로 돌아오면 잇는다(설정의 ‘멈춤’은 그대로 둔다). */
  private resumeOnActive = false;
  /** 제안 저장 줄 — 저장할 때 스토어의 **지금** 값을 쓴다(늦게 끝난 옛 쓰기가 닫음을 덮지 않게). */
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly deps: AssistantServiceDeps = {}) {
    this.busAction =
      deps.busAction ??
      new RecordOnlyBusAction(async (output, { from, roomId }) => {
        await (
          await this.dao()
        ).appendLog({
          kind: 'app1',
          roomId,
          data: { ...output, tapped: from },
          createdAt: Date.now(),
        });
      });
  }

  dao(): Promise<AssistantDao> {
    this.daoPromise ??= (this.deps.openDao ?? openAssistantDao)();
    return this.daoPromise;
  }

  private lowPower(): boolean {
    return (this.deps.lowPower ?? isLowPowerNow)();
  }

  /**
   * 지금 모델(`modelSpec()`)의 파일 저장소 — 매니페스트로 지금 모델이 바뀌면 그 모델의 것. 시험이 넣은 저장소가
   * 있으면 그것.
   */
  get modelStore(): ModelStore {
    if (this.deps.modelStore) return this.deps.modelStore;
    const spec = modelSpec();
    let store = this.stores.get(spec.id);
    if (!store) {
      store = new ModelStore(spec);
      this.stores.set(spec.id, store);
    }
    return store;
  }

  /**
   * 받아 둔 모델이 있는지 다시 본다 — 설정 화면 · 방에 들어갈 때 · 지금 모델이 바뀐 뒤. 돌려주는 값은 **기본 모델**을
   * 받아 두었는가다(설정의 받기 상태와 같다). 기본 모델이 없으면 대신 쓸 옛 모델도 찾아 둔다(`activeModelSpec`).
   */
  async refreshModelState(): Promise<boolean> {
    const spec = modelSpec();
    const store = this.modelStore;
    const ok = (await store.state()).kind === 'ready';
    this.ready = ok ? { spec, store, pickedFor: spec.id } : null;
    this.older = ok ? null : await this.findOlderModel();
    return ok;
  }

  /**
   * 지금 판정에 쓰는 모델 — 기본 모델, 없으면 대신 쓰는 옛 모델, 둘 다 없으면 null(규칙). 모델이 배운 판정으로 무엇을
   * 켤지 정하는 곳은 이것을 본다(`modelSpec()` 은 앱이 받으려는 모델이다).
   */
  activeModelSpec(): ModelSpec | null {
    return this.activeModel()?.spec ?? null;
  }

  /** 기본 모델을 받기 전이라 옛 모델로 판정하는 중인가 — 새 모델 제안의 문구가 다르다. */
  usingOlderModel(): boolean {
    const active = this.activeModel();
    return active !== null && active.spec.id !== modelSpec().id;
  }

  /**
   * 서버에 지금 모델을 묻는다(설정의 라임이 구역을 열 때는 `force`) — 바뀌었으면 받아 둔 모델을 다시 본다. 실패해도
   * 던지지 않는다(가진 매니페스트 · 앱 안 기본으로 계속 돈다). 바뀌었으면 true.
   */
  async syncCurrentModel(opts: { force?: boolean } = {}): Promise<boolean> {
    let result: ManifestSyncResult;
    try {
      result = await (this.deps.syncCurrentModel ?? syncManifest)(opts);
    } catch {
      return false;
    }
    if (result !== 'applied') return false;
    await this.refreshModelState().catch(() => undefined);
    return true;
  }

  /** 받아 둔(크기가 맞는) 형식이 같은 옛 모델 — 없거나 확인에 실패하면 null. */
  private async findOlderModel(): Promise<PickedModel | null> {
    const pickedFor = modelSpec().id;
    const candidates = (this.deps.olderModels ?? compatibleOlderModels)();
    const storeFor = this.deps.modelStoreFor ?? ((s: ModelSpec) => new ModelStore(s));
    for (const spec of candidates) {
      if (spec.template !== modelSpec().template) continue;
      const store = storeFor(spec);
      try {
        if ((await store.state()).kind === 'ready') return { spec, store, pickedFor };
      } catch {
        // 확인에 실패한 파일은 쓰지 않는다.
      }
    }
    return null;
  }

  /**
   * 모델을 받는다(안내 시트 · 설정) — 진행은 `useModelDownloadStore`. 이미 받는 중이면(지금 모델을 묻는 중 포함) 그
   * 작업을 같이 기다린다. 받기 전에 서버에 지금 모델을 묻는다(10분에 한 번) — 처음 받는 사람이 앱 안 기본이 아니라 지금
   * 모델을 받게. 다 받으면 다음 판정부터 모델을 쓴다. 실패해도 라임이는 규칙 엔진으로 돈다. 받는 사이 지금 모델이
   * 바뀌었으면(매니페스트) 받은 것을 지금 모델로 치지 않고, 아무 파일도 지우지 않고 다시 본다.
   */
  downloadModel(): Promise<void> {
    if (this.downloading) return this.downloading;
    // 설정에서 시작해도(방을 안 열었어도) 백그라운드에서 멈추고 돌아오면 잇는다.
    this.watchAppState();
    this.pauseBeforeStart = false;
    // 바로 받는 중으로 보인다 — 크기는 지금 모델을 물은 뒤 다시 맞춘다.
    setModelDownload({ kind: 'downloading', received: 0, total: modelSpec().bytes });
    const run = this.downloadCurrent().finally(() => {
      this.downloading = null;
      this.downloadStore = null;
    });
    this.downloading = run;
    return run;
  }

  /** 지금 모델을 물은 뒤 그 모델을 받는다 — 결과는 `useModelDownloadStore` 에만(던지지 않는다). */
  private async downloadCurrent(): Promise<void> {
    await this.syncCurrentModel().catch(() => false);
    if (this.pauseBeforeStart) {
      setModelDownload({ kind: 'paused' });
      return;
    }
    const spec = modelSpec();
    const store = this.modelStore;
    setModelDownload({ kind: 'downloading', received: 0, total: spec.bytes });
    // 받는 동안 쓰는 옛 모델은 남긴다 — 다 받은 뒤에 지운다(공간이 모자라면 그때 먼저 지운다).
    const keep = this.keepWhileUpdating(spec);
    this.downloadStore = store;
    try {
      await store.download(
        (received, all) => setModelDownload({ kind: 'downloading', received, total: all }),
        // 받는 사이 지금 모델이 바뀌었으면(되돌리기) 지우지 않는다 — 남긴 옛 모델이 다시 지금 모델일 수 있다.
        { keep, cleanupAfter: () => modelSpec().id === spec.id },
      );
    } catch (err) {
      if (err instanceof ModelDownloadPausedError) setModelDownload({ kind: 'paused' });
      else
        setModelDownload({
          kind: 'error',
          message: err instanceof Error ? err.message : String(err),
          ...(err instanceof ModelNoSpaceError && { freeUp: err.freeUp }),
        });
      return;
    }
    if (modelSpec().id !== spec.id) {
      // 받는 사이 지금 모델이 바뀌었다 — 받은 파일은 옛 모델로 쓸 수 있는지 다시 본다.
      setModelDownload({ kind: 'idle' });
      void this.refreshModelState().catch(() => undefined);
      return;
    }
    this.ready = { spec, store, pickedFor: spec.id };
    this.older = null;
    setModelDownload({ kind: 'ready' });
  }

  /** 받기 멈춤(설정) — 받는 사이 지금 모델이 바뀌었어도 받고 있는 그 파일을 멈춘다. */
  pauseDownload(): Promise<void> {
    // 아직 지금 모델을 묻는 중이다(받기 전) — 물은 뒤 받지 않는다.
    if (this.downloading && !this.downloadStore) {
      this.pauseBeforeStart = true;
      return Promise.resolve();
    }
    return (this.downloadStore ?? this.modelStore).pause();
  }

  /** 지금 모델을 받는 동안 남길 파일 — 지금 판정에 쓰는 다른 모델(형식이 같은 옛 모델 · 바뀌기 전 모델). */
  private keepWhileUpdating(spec: ModelSpec): string[] {
    const active = this.activeModel();
    return active && active.spec.id !== spec.id ? [active.spec.file] : [];
  }

  /**
   * 라임이가 새 모델을 권할 때인가 — 앱이 쓰는 모델이 바뀌어 옛 파일만 남았다(형식이 같아 지금도 쓰는 옛 모델이든,
   * 쓰지 못하는 옛 파일이든). AI 를 켠 방에 들어갈 때 · 방에서 AI 를 켤 때 본다. 처음 쓰는 사람은 안내 시트가 묻는다.
   * 모델마다 **한 번만** 묻는다 — 답(받기 · 나중에)을 `modelOfferKey`(매니페스트면 `id@seq`)로 남기고, 다음에 모델이
   * 바뀌거나 새 seq 로 다시 내보내면(되돌리기 포함) 다시 한 번 묻는다.
   * 먼저 서버에 지금 모델을 묻는다(10분에 한 번) — 새 매니페스트가 왔으면 그 모델로 한 번 묻는다.
   */
  async modelOfferDue(): Promise<boolean> {
    await this.syncCurrentModel();
    await useAssistantSettingsStore.getState().hydrate();
    if (useAssistantSettingsStore.getState().modelOfferAnswered === modelOfferKey()) return false;
    if (this.downloading || (await this.modelStore.state()).kind !== 'absent') return false;
    this.older = await this.findOlderModel();
    return this.older !== null || this.modelStore.hasOtherModel();
  }

  /**
   * 제안에 답했다 — [받기] 는 받기 시작한다. [나중에] 는 쓰지 못하는 옛 파일만 지운다(지금 쓰는 형식이 같은 옛 모델은
   * 남긴다). 어느 쪽이든 이 모델로는 다시 묻지 않는다 — 설정에서 언제든 받을 수 있다.
   */
  async answerModelOffer(accept: boolean): Promise<void> {
    await useAssistantSettingsStore.getState().update({ modelOfferAnswered: modelOfferKey() });
    if (accept) void this.downloadModel();
    else await this.discardUnusableModels();
  }

  /** 쓰지 못하는 옛 모델 파일을 지워 공간을 돌려준다 — 지금 대신 쓰는 옛 모델은 남긴다. */
  async discardUnusableModels(): Promise<void> {
    await this.modelStore.removeOtherModels(this.keepWhileUpdating(modelSpec()));
  }

  currentEngine(): AgentEngine {
    if (this.engineMode === 'scripted') return this.scripted;
    const active = this.activeModel();
    if (this.engineMode === 'rules' || !active) return this.rules;
    if (this.engineMode === 'auto' && this.lowPower()) return this.rules;
    return this.llamaEngine(active);
  }

  /**
   * 보안 파일 판정기 — 일정 판정이 모델을 쓸 때와 같은 조건이고, **지금 쓰는 모델**(`activeModelSpec`)이 그 판정을
   * 배웠을 때만(`tasks` 에 `pol`). 새 모델을 받는 동안 대신 쓰는 옛 모델이 `pol` 을 모르면 null — 카드 판정은 쉬고 형식
   * 규칙 · `바로 경고` 만 돈다. 엔진은 일정 판정과 같은 것이라 둘이 겹치지 않는다.
   */
  policyJudge(): PolicyJudge | null {
    const active = this.activeModel();
    if (this.engineMode === 'scripted' || this.engineMode === 'rules' || !active) return null;
    // 백그라운드에서는 쉰다 — 입력 멈춤 타이머가 내린 모델(`releaseEngine`)을 다시 올리지 않게.
    if (AppState.currentState === 'background') return null;
    if (this.engineMode === 'auto' && this.lowPower()) return null;
    // 판정 사이 새 모델을 다 받았으면 그 모델 엔진으로 — 받은 뒤 지운 옛 파일을 다시 올리지 않게.
    return createPolicyJudge(active.spec, () => this.llamaEngine(this.activeModel() ?? active));
  }

  /**
   * 쓰는 모델과 그 파일 — 기본 모델, 없으면 대신 쓰는 옛 모델, 둘 다 없으면 null. 고른 뒤 지금 모델이 바뀌었으면(다시
   * 보기 전) 그것이 지금 모델이거나 지금 모델보다 옛 모델일 때만 쓴다 — 되돌리기 뒤 새 모델로 판정하지 않게.
   */
  private activeModel(): PickedModel | null {
    const picked = this.ready ?? this.older;
    if (!picked) return null;
    const current = modelSpec();
    if (picked.pickedFor === current.id || picked.spec.id === current.id) return picked;
    return isOlderModel(picked.spec, current) ? picked : null;
  }

  /** 모델 엔진 하나 — 처음 부를 때 만든다(모델은 첫 판정 때 올린다). 내리면(`releaseEngine`) 다음에 새로. */
  private llamaEngine(active: PickedModel): LlamaEngine {
    if (!this.llama || this.llamaModelId !== active.spec.id) {
      // 쓰는 모델이 바뀌었다(옛 모델로 판정하다 새 모델을 다 받음) — 옛 엔진은 내린다.
      const previous = this.llama;
      this.llama = new LlamaEngine(active.spec, {
        modelPath: active.store.path.replace(/^file:\/\//, ''),
      });
      this.llamaModelId = active.spec.id;
      void previous?.release().catch(() => undefined);
    }
    return this.llama;
  }

  /**
   * AI 를 켠 방에 들어감 — 분석기를 만들고 저장된 제안을 스토어에 올린다. 여는 사이 방을 닫았으면(나갔다 · AI 끔 ·
   * 로그아웃) 멈춘 분석기를 돌려준다(그 분석기는 아무것도 하지 않는다). `group` 은 셋 이상이 말하는 방 — 에피소드
   * 형식의 이탈 줄 수가 짧다. `loadTexts` 는 지금 목록에 없는 메시지의 글을 대화 저장소에서 읽는다(에피소드 옛 줄).
   */
  openRoom(
    roomId: string,
    opts: { group?: boolean; loadTexts?: RoomAnalyzerDeps['loadTexts'] } = {},
  ): Promise<RoomAnalyzer> {
    this.cancelRelease();
    this.watchAppState();
    void startPowerWatch();
    const existing = this.analyzers.get(roomId);
    if (existing) return Promise.resolve(existing);
    const inflight = this.opening.get(roomId);
    if (inflight) return inflight;
    const token = this.roomTokens.get(roomId) ?? 0;
    const closed = () => (this.roomTokens.get(roomId) ?? 0) !== token;
    const open = (async () => {
      const dao = await this.dao();
      await this.refreshModelState();
      // 앞 분석기가 줄을 다 비우고, 닫힌 방에서 고치던 기록이 끝난 뒤에 연다 — 새 분석기가 고치기 전 기억을
      // 읽어 덮어쓰지 않게.
      await this.closing.get(roomId)?.catch(() => undefined);
      await this.storedEdits.get(roomId)?.catch(() => undefined);
      const analyzer = new RoomAnalyzer(roomId, {
        dao,
        engine: () => this.currentEngine(),
        events: this.deps.events ?? scheduledEvents,
        onSuggestion: (s) => void this.addSuggestion(s),
        onWithdraw: (planKey) => void this.withdraw(roomId, planKey),
        onForget: (messageId) => useAssistantStore.getState().removeByMessage(roomId, messageId),
        lowPower: () => this.lowPower(),
        enabled: this.deps.enabled ?? settingsSwitches,
        // 입력 형식은 지금 모델의 템플릿이 정한다 — 기본 모델(student-ep)은 약속 에피소드 형식이다.
        format: () => sessionFormat((this.activeModelSpec() ?? modelSpec()).template),
        group: opts.group ?? false,
        ...(opts.loadTexts && { loadTexts: opts.loadTexts }),
      });
      // 그 사이 닫혔으면(로그아웃 · 백그라운드) 저장소를 더 만지지 않는다 — 닫힌 저장소일 수 있다.
      if (closed()) {
        void analyzer.dispose();
        return analyzer;
      }
      const saved = await dao.listSuggestions(roomId);
      if (closed()) {
        void analyzer.dispose();
        return analyzer;
      }
      useAssistantStore.getState().hydrateRoom(
        roomId,
        saved.map((r) => ({ ...(r.payload as Suggestion), status: r.status })),
      );
      this.analyzers.set(roomId, analyzer);
      return analyzer;
    })().finally(() => {
      if (this.opening.get(roomId) === open) this.opening.delete(roomId);
    });
    this.opening.set(roomId, open);
    return open;
  }

  /** 방을 떠남 · 그 방 AI 끔 — 분석을 멈추고 잠시 뒤 모델을 내린다. 돌던 일이 끝나면 풀린다. */
  closeRoom(roomId: string): Promise<void> {
    this.roomTokens.set(roomId, (this.roomTokens.get(roomId) ?? 0) + 1);
    // 여는 중이던 작업은 끝나면 스스로 멈춘다(토큰이 바뀌었다) — 바로 다시 열면 새로 연다.
    this.opening.delete(roomId);
    const analyzer = this.analyzers.get(roomId);
    this.analyzers.delete(roomId);
    if (this.analyzers.size === 0) this.scheduleRelease();
    if (!analyzer) return this.closing.get(roomId) ?? Promise.resolve();
    const drained = analyzer.dispose();
    this.closing.set(roomId, drained);
    void drained.finally(() => {
      if (this.closing.get(roomId) === drained) this.closing.delete(roomId);
    });
    return drained;
  }

  async setSuggestionStatus(roomId: string, id: string, status: SuggestionStatus): Promise<void> {
    if (useAssistantStore.getState().setStatus(roomId, id, status))
      await this.persist(roomId, [id]);
  }

  /**
   * 메시지가 지워졌다(나 · 상대 · 사라지는 메시지) — 그 메시지를 근거로 한 기억 · 판정 · 제안을 지운다. 방이 열려
   * 있으면 분석기 줄에서, 여는 중이면 다 연 뒤, 닫혀 있으면 저장된 기록에서.
   */
  async forgetMessage(roomId: string, messageId: string): Promise<void> {
    const open = await this.liveAnalyzer(roomId);
    if (open) {
      try {
        await open.forgetMessage(messageId);
        return;
      } catch (err) {
        // 그 사이 닫혔다 — 저장된 기록에서 지운다.
        if (!(err instanceof AnalyzerClosedError)) throw err;
      }
    }
    await this.closing.get(roomId)?.catch(() => undefined);
    await this.editStored(roomId, async (dao) => {
      const ref = (await dao.loadMessageRefs(roomId)).find((r) => r.messageId === messageId);
      await dao.deleteMessage(messageId);
      useAssistantStore.getState().removeByMessage(roomId, messageId);
      if (!ref) return;
      const record = await dao.loadRoom(roomId);
      if (!record) return;
      // 열린 방의 `forget` 과 같다 — 지운 메시지가 열린 에피소드의 줄이면 그 에피소드를 닫고, `[room]` 에서도 뺀다.
      const flow = storedFlow(record);
      flow.forget(ref.seq);
      await dao.saveRoom(withFlow(record, flow));
    });
  }

  /** 열려 있는(또는 여는 중이던) 분석기 — 닫혔으면 null. */
  private async liveAnalyzer(roomId: string): Promise<RoomAnalyzer | null> {
    const open =
      this.analyzers.get(roomId) ?? (await this.opening.get(roomId)?.catch(() => null)) ?? null;
    return open && this.analyzers.get(roomId) === open ? open : null;
  }

  /** 닫힌 방의 저장된 기록을 고친다 — 방마다 한 줄로. */
  private editStored<T>(roomId: string, work: (dao: AssistantDao) => Promise<T>): Promise<T> {
    const previous = this.storedEdits.get(roomId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => work(await this.dao()));
    const tail = run.catch(() => undefined);
    this.storedEdits.set(roomId, tail);
    void tail.then(() => {
      if (this.storedEdits.get(roomId) === tail) this.storedEdits.delete(roomId);
    });
    return run;
  }

  /** 방 설정의 ‘AI가 기억한 것’ — 방이 열려 있으면 분석기의 값, 아니면 저장된 값. */
  async roomMemory(roomId: string): Promise<RoomMemoryJSON | null> {
    const open = this.analyzers.get(roomId);
    if (open) {
      try {
        return await open.memorySnapshot();
      } catch (err) {
        if (!(err instanceof AnalyzerClosedError)) throw err;
      }
    }
    await this.closing.get(roomId)?.catch(() => undefined);
    await this.storedEdits.get(roomId)?.catch(() => undefined);
    return (await (await this.dao()).loadRoom(roomId))?.memory ?? null;
  }

  /** 기억 한 칸 · 전부 지우기. 방이 열려 있으면 분석기 줄에서(돌던 판정과 섞이지 않게). */
  async editMemory(roomId: string, item: MemoryEdit): Promise<RoomMemoryJSON | null> {
    const open = await this.liveAnalyzer(roomId);
    if (open) {
      try {
        return await open.editMemory(item);
      } catch (err) {
        if (!(err instanceof AnalyzerClosedError)) throw err;
      }
    }
    await this.closing.get(roomId)?.catch(() => undefined);
    return this.editStored(roomId, async (dao) => {
      const record = await dao.loadRoom(roomId);
      if (!record) return null;
      // 열린 에피소드의 `[room]` 에서도 뺀다(열린 방의 `drop` 과 같다).
      const flow = storedFlow(record);
      flow.drop(item);
      await dao.saveRoom(withFlow(record, flow));
      return flow.memory.toJSON();
    });
  }

  /** 방 설정의 ‘라임이가 찾은 약속’ — 방이 열려 있으면 화면 스토어, 아니면 저장된 것. 최근 것부터. */
  async roomSuggestions(roomId: string): Promise<Suggestion[]> {
    const live = useAssistantStore.getState().byRoom[roomId];
    if (live) return live;
    const saved = await (await this.dao()).listSuggestions(roomId);
    return saved.map((r) => ({ ...(r.payload as Suggestion), status: r.status }));
  }

  /** 그 메시지의 저장된 판정(제보에 싣는다) — 판정한 적 없으면 null. */
  async analysisOf(messageId: string): Promise<AnalysisRecord | null> {
    const found = await (await this.dao()).getAnalyses([messageId]);
    return found.get(messageId) ?? null;
  }

  /** 방 삭제 · 나가기 — 그 방의 기억 · 판정 · 제안 · 기록을 지운다(돌던 판정이 끝난 뒤에). */
  async forgetRoom(roomId: string): Promise<void> {
    await this.closeRoom(roomId);
    useAssistantStore.getState().clearRoom(roomId);
    await this.writes;
    await (await this.dao()).deleteRoom(roomId);
  }

  /**
   * 약속 전 알림을 눌렀다 — 설계 v1.8 `trigger: reminder` 출력을 만들어 버스 열기에 넘긴다(모델을 돌리지 않는다).
   * 장소가 없으면 목적지가 없어 아무것도 하지 않는다.
   */
  async openBusFromReminder(event: ScheduleEvent): Promise<App1Output | null> {
    const place = event.place?.trim();
    // 방 없는 개인 일정 — 버스 열기는 돌아갈 방이 있어야 한다(개인 일정은 약속 전 알림도 안 잡는다).
    const roomId = event.conversationId;
    if (roomId === undefined) return null;
    if (!place || !(this.deps.enabled ?? settingsSwitches)().bus) return null;
    const output = buildApp1Output({
      trigger: 'reminder',
      destination: place,
      sourceMessageId: event.sourceMessageId ?? null,
      planKey: event.planKey ?? null,
      eventId: event.id,
      arriveBy: event.startAt,
      lowPower: this.lowPower(),
    });
    await this.busAction.open(output, { from: 'reminder', roomId });
    return output;
  }

  /**
   * 라임이 이동 카드의 ‘알아보기’ — 그 제안의 출력을 버스 열기에 넘기고 제안을 받아들인 것으로 둔다.
   * 결과의 `connected` 가 false 면 라임이가 “버스 연결은 준비 중이에요” 라고 말한다.
   */
  async openBusFromSuggestion(s: Suggestion): Promise<BusActionResult | null> {
    if (s.kind !== 'travel' || !s.destination) return null;
    const output = buildApp1Output({
      trigger: 'context',
      destination: s.destination,
      sourceMessageId: s.messageId,
      planKey: s.planKey,
      eventId: null,
      arriveBy: s.arriveBy ?? null,
      lowPower: this.lowPower(),
    });
    const result = await this.busAction.open(output, { from: 'card', roomId: s.roomId });
    await this.setSuggestionStatus(s.roomId, s.id, 'accepted');
    return result;
  }

  /** 로그아웃 — 메모리 상태만 비운다. */
  async resetSession(): Promise<void> {
    await this.suspendRooms();
    this.cancelRelease();
    await this.writes;
    await this.releaseEngine();
    // 카드 검색 모델도 내린다(보안 파일 검사는 이 서비스의 엔진 · 판정 모델 조건을 따른다).
    await policyEmbeddingService.release().catch(() => undefined);
    this.appState?.remove();
    this.appState = null;
    this.resumeOnActive = false;
    stopPowerWatch();
    useAssistantStore.getState().clearAll();
    const dao = this.daoPromise;
    this.daoPromise = null;
    await (await dao?.catch(() => null))?.close();
    this.engineMode = 'auto';
  }

  /** 전체 삭제 · 계정 전환 — DB 파일까지 지운다. 받아 둔 모델 파일은 사용자 데이터가 아니라 남긴다. */
  async wipeAll(): Promise<void> {
    await this.resetSession();
    await deleteAssistantDatabase();
  }

  /** 방들을 멈춘다(돌던 판정이 끝나기를 기다린다) — 백그라운드 · 로그아웃. 앞으로 돌아오면 스레드가 다시 연다. */
  private async suspendRooms(): Promise<void> {
    const rooms = new Set([...this.analyzers.keys(), ...this.opening.keys()]);
    // 여는 중이던 작업도 끝까지 기다린다 — 저장소를 닫은 뒤에 그 작업이 저장소를 만지지 않게.
    const pendingOpens = [...this.opening.values()];
    await Promise.all([...rooms].map((roomId) => this.closeRoom(roomId)));
    await Promise.allSettled(pendingOpens);
    await Promise.allSettled([...this.closing.values(), ...this.storedEdits.values()]);
  }

  /** 스토어의 지금 값을 줄 세워 저장한다. */
  private persist(roomId: string, ids: string[]): Promise<void> {
    const run = this.writes.then(async () => {
      const dao = await this.dao();
      const list = useAssistantStore.getState().byRoom[roomId] ?? [];
      for (const id of ids) {
        const s = list.find((x) => x.id === id);
        if (s) await dao.putSuggestion(toRecord(s, Date.now()));
      }
    });
    this.writes = run.catch((err: unknown) => console.warn('[assistant] save failed', err));
    return run;
  }

  private async addSuggestion(s: Suggestion): Promise<void> {
    const store = useAssistantStore.getState();
    const before = store.byRoom[s.roomId] ?? [];
    if (!store.add(s)) return;
    // 같은 약속의 이전 제안이 거둬졌으면 그 상태도 저장한다.
    const after = useAssistantStore.getState().byRoom[s.roomId] ?? [];
    const changed = after
      .filter((x) => before.find((b) => b.id === x.id)?.status !== x.status)
      .map((x) => x.id);
    await this.persist(s.roomId, [s.id, ...changed.filter((id) => id !== s.id)]);
  }

  private async withdraw(roomId: string, planKey: string): Promise<void> {
    const changed = useAssistantStore.getState().withdrawPlan(roomId, planKey);
    if (changed.length > 0)
      await this.persist(
        roomId,
        changed.map((x) => x.id),
      );
  }

  private scheduleRelease(): void {
    this.cancelRelease();
    this.releaseTimer = setTimeout(() => void this.releaseEngine(), RELEASE_AFTER_MS);
  }

  private cancelRelease(): void {
    if (this.releaseTimer !== null) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }

  private async releaseEngine(): Promise<void> {
    const llama = this.llama;
    this.llama = null;
    this.llamaModelId = null;
    await llama?.release().catch(() => undefined);
  }

  private watchAppState(): void {
    if (this.appState) return;
    this.appState = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        // 돌던 판정 · 줄 선 판정을 멈추고 나서 모델을 내린다. 돌아오면 스레드가 방을 다시 연다.
        void this.suspendRooms().then(() => this.releaseEngine());
        // 안드로이드는 받던 모델을 멈추고(.part 크기로 잇는다) 돌아오면 잇는다. iOS 는 멈추지 않는다 — 받기가
        // 백그라운드 URLSession 이라 앱이 내려가도 계속 받고, 서버 중계 응답에 ETag 가 없어 멈추면 resumeData 가
        // 없어 화면을 잠글 때마다 0.83GB 를 처음부터 다시 받는다.
        if (Platform.OS === 'android') {
          if (this.downloading) this.resumeOnActive = true;
          void this.pauseDownload().catch(() => undefined);
        }
      } else if (state === 'active' && this.resumeOnActive) {
        this.resumeOnActive = false;
        // 멈춘 받기가 다 끝난 뒤에 — 아직 끝나는 중이면 그 약속을 돌려받아 멈춤으로 끝나므로.
        void (this.downloading ?? Promise.resolve()).then(() => this.downloadModel());
      }
    });
  }
}

export const assistantService = new AssistantService();
