/**
 * 라임이 서비스 × 서명된 매니페스트 — 지금 모델이 바뀌면 모델 파일 저장소 · 옛 모델 대신 쓰기 · 새 모델 제안이 따라간다.
 * 받는 사이 지금 모델이 바뀌면 받은 파일을 새 모델로 치지 않는다.
 *
 * 모델 파일 저장소는 파일 이름별 가짜(`mockFiles`)로 바꿔 끼운다 — 서비스가 모델마다 만드는 저장소를 그대로 쓴다.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';

import { AssistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import { CurrentModel, type ManifestSyncResult } from '@/features/assistant/engine/current-model';
import { useModelDownloadStore } from '@/features/assistant/engine/model-download-store';
import {
  DEFAULT_MODEL_ID,
  MODELS,
  modelSpec,
  setRuntimeModels,
  type ModelSpec,
} from '@/features/assistant/engine/model-registry';
import type { ModelState } from '@/features/assistant/engine/model-store';
import { AI_MANIFEST_DOMAIN } from '@/features/assistant/engine/signed-manifest';
import { toBase64 } from '@/crypto/encoding';

import golden from '../../fixtures/ai-manifest-golden.json';

/** 파일 이름 → 상태(없으면 absent). */
const mockFiles = new Map<string, ModelState>();
/** 받는 중인 파일 → 끝내기. */
const mockFinish = new Map<string, () => void>();
const mockDownloadCalls: { file: string; keep: readonly string[] }[] = [];
/** 받기마다 넘긴 '다 받은 뒤 지워도 되나'. */
const mockCleanupAfter: (() => boolean)[] = [];
/** 지우기마다 남긴 파일(keep). */
const mockRemoved: { file: string; keep: readonly string[] }[] = [];
const mockPaused: string[] = [];

jest.mock('@/features/assistant/engine/model-store', () => {
  const actual = jest.requireActual<typeof import('@/features/assistant/engine/model-store')>(
    '@/features/assistant/engine/model-store',
  );
  class FakeModelStore {
    readonly file: string;
    constructor(given: { file: string }) {
      this.file = given.file;
    }
    get path() {
      return `file:///doc/models/${this.file}`;
    }
    async state() {
      return mockFiles.get(this.file) ?? { kind: 'absent' };
    }
    download(
      _onProgress?: unknown,
      opts: { keep?: readonly string[]; cleanupAfter?: () => boolean } = {},
    ) {
      mockDownloadCalls.push({ file: this.file, keep: opts.keep ?? [] });
      mockCleanupAfter.push(opts.cleanupAfter ?? (() => true));
      return new Promise<string>((resolve) => {
        mockFinish.set(this.file, () => {
          mockFiles.set(this.file, { kind: 'ready', path: this.path });
          resolve(this.path);
        });
      });
    }
    async pause() {
      mockPaused.push(this.file);
    }
    async hasOtherModel() {
      return [...mockFiles.keys()].some((f) => f !== this.file);
    }
    async removeOtherModels(keep: readonly string[] = []) {
      mockRemoved.push({ file: this.file, keep });
    }
  }
  return { ...actual, ModelStore: FakeModelStore };
});

const SEED = hexToBytes(golden.seed_hex);
const TEST_KEYS = { [golden.kid]: golden.public_hex };
const POL2 = 'student-pol2-q35-0.8b-q8_0';
const EP4 = 'student-ep4-q35-0.8b-q8_0';
const POL3 = 'student-pol3-q35-0.8b-q8_0';
const READY: ModelState = { kind: 'ready', path: 'x' };

function sign(p: unknown) {
  const payload = new TextEncoder().encode(JSON.stringify(p));
  const domain = new TextEncoder().encode(AI_MANIFEST_DOMAIN);
  const message = new Uint8Array(domain.length + payload.length);
  message.set(domain);
  message.set(payload, domain.length);
  return {
    v: 1,
    kid: golden.kid,
    payload: toBase64(payload),
    sig: toBase64(ed25519.sign(message, SEED)),
  };
}

/** 앱 안 목록에 없는 모델(골든 pol2 의 파일 정보) — id · seq 만 바꾼다. */
function remote(id: string, seq: number) {
  const p = JSON.parse(golden.valid.payload_json);
  p.seq = seq;
  p.model.id = id;
  return sign(p);
}

/** 앱 안 id 를 가리키는 매니페스트 — 그 항목과 같은 파일 정보. */
function pointingAt(spec: ModelSpec, seq: number) {
  const p = JSON.parse(golden.valid.payload_json);
  p.seq = seq;
  Object.assign(p.model, {
    id: spec.id,
    stage: spec.stage,
    template: spec.template,
    tasks: spec.tasks,
    bytes: spec.bytes,
    md5: spec.md5,
    sha256: spec.sha256,
  });
  return sign(p);
}

const services: AssistantService[] = [];

function setup(opts: { serve?: unknown } = {}) {
  let served: unknown = opts.serve ?? null;
  const fetchManifest = jest.fn(async () => served);
  const cm = new CurrentModel({
    storage: null,
    keys: TEST_KEYS,
    // 골든 seq 는 앱 안 바닥보다 옛것이다.
    minSeq: 0,
    fetchManifest,
    loggedIn: () => true,
    onChange: setRuntimeModels,
  });
  const sync = jest.fn((o: { force?: boolean }) => cm.sync(o));
  const s = new AssistantService({
    openDao: async () => new InMemoryAssistantDao(),
    events: () => [],
    lowPower: () => false,
    syncCurrentModel: sync,
  });
  services.push(s);
  return {
    s,
    cm,
    sync,
    fetchManifest,
    serve: (env: unknown) => {
      served = env;
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  mockFiles.clear();
  mockFinish.clear();
  mockDownloadCalls.length = 0;
  mockCleanupAfter.length = 0;
  mockRemoved.length = 0;
  mockPaused.length = 0;
  useAssistantSettingsStore.setState({ modelOfferAnswered: null, hydrated: true });
});

afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.resetSession()));
  setRuntimeModels({ current: null, previous: [] });
  useAssistantSettingsStore.setState({ modelOfferAnswered: null });
});

describe('모델 파일 저장소는 지금 모델을 따른다', () => {
  it('매니페스트로 바뀌면 그 모델의 저장소 — 모델마다 하나를 계속 쓴다', () => {
    const { s, cm } = setup();
    const first = s.modelStore;
    expect(first.path).toBe(`file:///doc/models/${MODELS[DEFAULT_MODEL_ID].file}`);
    expect(s.modelStore).toBe(first);
    cm.accept(golden.valid.envelope);
    expect(s.modelStore.path).toBe(`file:///doc/models/${POL2}.gguf`);
    expect(s.modelStore).toBe(s.modelStore);
    // 앱 안 기본을 다시 가리키면 처음 저장소 그대로.
    expect(cm.accept(pointingAt(MODELS[DEFAULT_MODEL_ID], 1763251999))).toBe('applied');
    expect(s.modelStore).toBe(first);
  });

  it('시험이 넣은 저장소가 있으면 그것', () => {
    const injected = { path: 'file:///x.gguf', state: async () => READY };
    const s = new AssistantService({
      openDao: async () => new InMemoryAssistantDao(),
      modelStore: injected as never,
      syncCurrentModel: async () => 'signed-out',
    });
    services.push(s);
    setRuntimeModels({
      current: { ...modelSpec(), id: 'other', file: 'other.gguf' },
      previous: [],
    });
    expect(s.modelStore).toBe(injected);
  });

  it('바뀐 뒤 다시 보면 새 모델이 없으니 형식이 같은 옛 모델(앱 안 ep3)로 판정한다', async () => {
    mockFiles.set(MODELS[DEFAULT_MODEL_ID].file, READY);
    const { s, cm } = setup();
    await expect(s.refreshModelState()).resolves.toBe(true);
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    cm.accept(golden.valid.envelope);
    // 다시 보기 전에도 확인한 그 모델(ep3)과 그 파일로 판정한다 — 새 모델 저장소와 섞지 않는다.
    expect(s.currentEngine().id).toBe(`llama:${DEFAULT_MODEL_ID}`);
    expect(s.usingOlderModel()).toBe(true);
    await expect(s.refreshModelState()).resolves.toBe(false);
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    expect(s.usingOlderModel()).toBe(true);
  });

  it('옛 모델 후보에 앞서 받은 매니페스트 모델도 든다(앱 안 목록에 없는 pol2)', async () => {
    mockFiles.set(`${POL2}.gguf`, READY);
    const { s, cm } = setup();
    cm.accept(golden.valid.envelope);
    cm.accept(golden.valid_no_policy.envelope);
    expect(modelSpec().id).toBe(EP4);
    await expect(s.refreshModelState()).resolves.toBe(false);
    expect(s.activeModelSpec()?.id).toBe(POL2);
    expect(s.currentEngine().id).toBe(`llama:${POL2}`);
    // 받는 동안 그 옛 모델 파일은 남긴다.
    void s.downloadModel();
    await flush();
    expect(mockDownloadCalls).toEqual([{ file: `${EP4}.gguf`, keep: [`${POL2}.gguf`] }]);
    mockFinish.get(`${EP4}.gguf`)!();
    await flush();
    expect(s.activeModelSpec()?.id).toBe(EP4);
    expect(s.usingOlderModel()).toBe(false);
  });
});

describe('받는 사이 지금 모델이 바뀌면', () => {
  it('다 받은 옛 지금 모델을 새 지금 모델로 치지 않고 다시 본다', async () => {
    const { s, cm } = setup();
    const done = s.downloadModel();
    await flush();
    expect(mockDownloadCalls[0]?.file).toBe(MODELS[DEFAULT_MODEL_ID].file);
    cm.accept(golden.valid.envelope);
    // 받는 사이 지금 모델이 바뀌었다 — 다 받아도 다른 모델 파일을 지우지 않는다.
    expect(mockCleanupAfter[0]()).toBe(false);
    mockFinish.get(MODELS[DEFAULT_MODEL_ID].file)!();
    await done;
    await flush();
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'idle' });
    // pol2 는 아직 없다 — 받은 ep3 는 형식이 같아 옛 모델로 쓴다.
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    expect(s.usingOlderModel()).toBe(true);
    expect(await s.refreshModelState()).toBe(false);
  });

  it('멈춤은 받고 있는 그 파일을 멈춘다 — 지금 모델의 새 저장소가 아니라', async () => {
    const { s, cm } = setup();
    void s.downloadModel();
    await flush();
    cm.accept(golden.valid.envelope);
    await s.pauseDownload();
    expect(mockPaused).toEqual([MODELS[DEFAULT_MODEL_ID].file]);
    mockFinish.get(MODELS[DEFAULT_MODEL_ID].file)!();
    await flush();
    // 받기가 끝난 뒤에는 지금 모델의 저장소.
    await s.pauseDownload();
    expect(mockPaused).toEqual([MODELS[DEFAULT_MODEL_ID].file, `${POL2}.gguf`]);
  });

  it('바뀌지 않았으면 받은 모델을 바로 쓴다', async () => {
    const { s } = setup();
    const done = s.downloadModel();
    await flush();
    expect(mockCleanupAfter[0]()).toBe(true);
    mockFinish.get(MODELS[DEFAULT_MODEL_ID].file)!();
    await done;
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'ready' });
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    expect(s.usingOlderModel()).toBe(false);
  });
});

describe('새 모델 제안 — 먼저 서버에 지금 모델을 묻는다', () => {
  it('새 매니페스트가 오면 그 모델로 한 번 묻는다 — 답하면 다시 묻지 않는다', async () => {
    mockFiles.set(MODELS[DEFAULT_MODEL_ID].file, READY);
    useAssistantSettingsStore.setState({ modelOfferAnswered: DEFAULT_MODEL_ID });
    const { s, sync, fetchManifest, serve } = setup();
    await s.refreshModelState();
    // 서버에 아직 없다(404) — 지금 모델(ep3)에 이미 답했다.
    await expect(s.modelOfferDue()).resolves.toBe(false);
    expect(sync).toHaveBeenCalledTimes(1);

    serve(golden.valid.envelope);
    // 10분 안이라 묻지 않는다.
    await expect(s.modelOfferDue()).resolves.toBe(false);
    expect(fetchManifest).toHaveBeenCalledTimes(1);
    // 설정을 열면 바로 묻는다.
    await expect(s.syncCurrentModel({ force: true })).resolves.toBe(true);
    expect(fetchManifest).toHaveBeenCalledTimes(2);
    expect(modelSpec().id).toBe(POL2);
    await expect(s.modelOfferDue()).resolves.toBe(true);
    expect(s.usingOlderModel()).toBe(true);
    expect(s.currentEngine().id).toBe(`llama:${DEFAULT_MODEL_ID}`);

    await s.answerModelOffer(false);
    // 매니페스트 세대마다 — id@seq.
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(`${POL2}@1763251200`);
    await expect(s.modelOfferDue()).resolves.toBe(false);
  });

  it('방에 들어갈 때(modelOfferDue) 받은 새 매니페스트로 바로 묻는다', async () => {
    mockFiles.set(MODELS[DEFAULT_MODEL_ID].file, READY);
    useAssistantSettingsStore.setState({ modelOfferAnswered: DEFAULT_MODEL_ID });
    const { s, sync } = setup({ serve: golden.valid.envelope });
    await s.refreshModelState();
    await expect(s.modelOfferDue()).resolves.toBe(true);
    expect(sync).toHaveBeenCalledWith({});
    expect(modelSpec().id).toBe(POL2);
    // 받아들인 뒤 받아 둔 모델을 다시 봤다 — ep3 는 옛 모델이다.
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    expect(s.usingOlderModel()).toBe(true);
  });

  it('묻기가 실패해도 제안은 가진 것으로 정한다', async () => {
    const s = new AssistantService({
      openDao: async () => new InMemoryAssistantDao(),
      syncCurrentModel: async (): Promise<ManifestSyncResult> => {
        throw new Error('offline');
      },
    });
    services.push(s);
    mockFiles.set('old.gguf', READY);
    await expect(s.modelOfferDue()).resolves.toBe(true);
    await expect(s.syncCurrentModel({ force: true })).resolves.toBe(false);
  });

  it('바뀐 것이 없으면 syncCurrentModel 은 false — 받아 둔 모델을 다시 보지 않는다', async () => {
    const { s, cm } = setup({ serve: golden.valid.envelope });
    cm.accept(golden.valid.envelope);
    const refresh = jest.spyOn(s, 'refreshModelState');
    await expect(s.syncCurrentModel({ force: true })).resolves.toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('받기 전에 서버에 지금 모델을 묻는다', () => {
  it('처음 받는 사람 — 앱 안 기본(ep3)이 아니라 서버가 알려 준 pol2 를 받는다, 두 번 불러도 받기는 하나', async () => {
    const { s, sync, fetchManifest } = setup({ serve: golden.valid.envelope });
    const a = s.downloadModel();
    const b = s.downloadModel();
    expect(b).toBe(a);
    // 묻는 동안에도 받는 중으로 보인다.
    expect(useModelDownloadStore.getState().state.kind).toBe('downloading');
    await flush();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith({});
    expect(fetchManifest).toHaveBeenCalledTimes(1);
    expect(mockDownloadCalls).toEqual([{ file: `${POL2}.gguf`, keep: [] }]);
    expect(useModelDownloadStore.getState().state).toEqual({
      kind: 'downloading',
      received: 0,
      total: modelSpec(POL2).bytes,
    });
    mockFinish.get(`${POL2}.gguf`)!();
    await a;
    expect(s.activeModelSpec()?.id).toBe(POL2);
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'ready' });
  });

  it('묻기가 실패해도 가진 것(앱 안 기본)을 받는다', async () => {
    const s = new AssistantService({
      openDao: async () => new InMemoryAssistantDao(),
      syncCurrentModel: async (): Promise<ManifestSyncResult> => {
        throw new Error('offline');
      },
    });
    services.push(s);
    void s.downloadModel();
    await flush();
    expect(mockDownloadCalls).toEqual([{ file: MODELS[DEFAULT_MODEL_ID].file, keep: [] }]);
  });

  it('묻는 사이 멈추면 받지 않고 멈춤으로 끝난다 — 다시 받으면 받는다', async () => {
    let answer: (r: ManifestSyncResult) => void = () => undefined;
    const sync = jest.fn(
      () =>
        new Promise<ManifestSyncResult>((r) => {
          answer = r;
        }),
    );
    const s = new AssistantService({
      openDao: async () => new InMemoryAssistantDao(),
      syncCurrentModel: sync,
    });
    services.push(s);
    const done = s.downloadModel();
    await s.pauseDownload();
    answer('missing');
    await done;
    expect(mockDownloadCalls).toEqual([]);
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'paused' });

    sync.mockResolvedValue('throttled');
    void s.downloadModel();
    await flush();
    expect(mockDownloadCalls).toHaveLength(1);
  });
});

describe('되돌리기 — 지금 모델보다 새 모델은 대신 쓰지 않는다', () => {
  it('앱 안 ep3 로 되돌리면(pol2 → ep3) 받아 둔 pol2 로 판정하지 않고 규칙 — [나중에] 는 pol2 를 지운다', async () => {
    mockFiles.set(`${POL2}.gguf`, READY);
    const { s, cm } = setup();
    cm.accept(golden.valid.envelope);
    await expect(s.refreshModelState()).resolves.toBe(true);
    expect(s.activeModelSpec()?.id).toBe(POL2);

    expect(cm.accept(pointingAt(MODELS[DEFAULT_MODEL_ID], 1763251999))).toBe('applied');
    // 다시 보기 전에도 pol2 로 판정하지 않는다.
    expect(s.activeModelSpec()).toBeNull();
    expect(s.currentEngine().id).toBe('rules-fallback');
    await expect(s.refreshModelState()).resolves.toBe(false);
    expect(s.activeModelSpec()).toBeNull();
    await expect(s.modelOfferDue()).resolves.toBe(true);
    expect(s.usingOlderModel()).toBe(false);
    await s.answerModelOffer(false);
    expect(mockRemoved).toEqual([{ file: MODELS[DEFAULT_MODEL_ID].file, keep: [] }]);
  });

  it('앱 안 ep3 로 되돌린 뒤 ep3 를 받을 때 pol2 를 남기지 않는다', async () => {
    mockFiles.set(`${POL2}.gguf`, READY);
    const { s, cm } = setup();
    cm.accept(golden.valid.envelope);
    await s.refreshModelState();
    cm.accept(pointingAt(MODELS[DEFAULT_MODEL_ID], 1763251999));
    void s.downloadModel();
    await flush();
    expect(mockDownloadCalls).toEqual([{ file: MODELS[DEFAULT_MODEL_ID].file, keep: [] }]);
  });

  it('매니페스트 모델끼리 되돌리면(pol3 → pol2, 새 seq) 받아 둔 pol3 는 대신 쓰지 않는다', async () => {
    mockFiles.set(`${POL3}.gguf`, READY);
    const { s, cm } = setup();
    cm.accept(remote(POL2, 10));
    cm.accept(remote(POL3, 20));
    await expect(s.refreshModelState()).resolves.toBe(true);
    expect(s.activeModelSpec()?.id).toBe(POL3);
    expect(cm.accept(remote(POL2, 30))).toBe('applied');
    await expect(s.refreshModelState()).resolves.toBe(false);
    expect(s.activeModelSpec()).toBeNull();
    void s.downloadModel();
    await flush();
    expect(mockDownloadCalls).toEqual([{ file: `${POL2}.gguf`, keep: [] }]);
  });

  it('앞으로(ep3 → pol2)는 그대로 — 받는 동안 앱 안 ep3 로 판정하고 그 파일을 남긴다', async () => {
    mockFiles.set(MODELS[DEFAULT_MODEL_ID].file, READY);
    const { s, cm } = setup();
    cm.accept(golden.valid.envelope);
    await expect(s.refreshModelState()).resolves.toBe(false);
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    void s.downloadModel();
    await flush();
    expect(mockDownloadCalls).toEqual([
      { file: `${POL2}.gguf`, keep: [MODELS[DEFAULT_MODEL_ID].file] },
    ]);
  });
});

describe('새 모델 제안의 답 — 매니페스트 세대마다', () => {
  it('매니페스트가 있으면 id 만 남긴 답은 답하지 않은 것 · 같은 모델을 새 seq 로 다시 내보내면 한 번 더 묻는다', async () => {
    mockFiles.set(MODELS[DEFAULT_MODEL_ID].file, READY);
    const { s, cm } = setup();
    await s.refreshModelState();
    cm.accept(golden.valid.envelope);
    useAssistantSettingsStore.setState({ modelOfferAnswered: POL2 });
    await expect(s.modelOfferDue()).resolves.toBe(true);
    await s.answerModelOffer(false);
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(`${POL2}@1763251200`);
    await expect(s.modelOfferDue()).resolves.toBe(false);

    expect(cm.accept(remote(POL2, 1763251201))).toBe('applied');
    await expect(s.modelOfferDue()).resolves.toBe(true);
  });
});
