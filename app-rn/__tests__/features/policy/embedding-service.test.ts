/**
 * 카드 검색 모델 서비스 — 자리표시 항목이거나 판정 모델이 `pol` 을 배우기 전에는 받지도 쓰지도 않고, 받아 둔 모델이
 * 있을 때만 임베딩을 주며, 판정 모델과 다른 폴더(`models-embedding/`)에 둔다.
 */
import { AppState } from 'react-native';

import {
  embeddingModelSpec,
  modelSpec,
  modelSupports,
  type EmbeddingModelSpec,
} from '@/features/assistant/engine/model-registry';
import { FakeEmbedder } from '@/features/policy/embedding/embedder';
import {
  EMBEDDING_MODEL_DIR,
  PolicyEmbeddingService,
  policyEmbeddingService,
  type EmbeddingModelStore,
} from '@/features/policy/embedding/embedding-service';

/** 시험 안에서 바꾼다 — 기본 판정 모델 대신 쓸 항목(합성 레지스트리). null 이면 진짜 기본. */
let mockDefaultModelId: string | null = null;

jest.mock('@/features/assistant/engine/model-registry', () => {
  const actual = jest.requireActual<typeof import('@/features/assistant/engine/model-registry')>(
    '@/features/assistant/engine/model-registry',
  );
  return {
    ...actual,
    modelSpec: (id?: string) =>
      actual.modelSpec(id ?? mockDefaultModelId ?? actual.DEFAULT_MODEL_ID),
  };
});

const PUBLISHED: EmbeddingModelSpec = { ...embeddingModelSpec(), bytes: 123, md5: 'abc' };
const PLACEHOLDER: EmbeddingModelSpec = {
  ...embeddingModelSpec(),
  bytes: 0,
  md5: '',
  sha256: '',
};

type Progress = (received: number, total: number) => void;

function fakeStore(ready: boolean) {
  return {
    path: 'file:///doc/models-embedding/multilingual-e5-small-q8_0.gguf',
    state: jest.fn(async () =>
      ready ? { kind: 'ready' as const, path: 'x' } : { kind: 'absent' as const },
    ),
    download: jest.fn<Promise<string>, [Progress?]>(async () => 'x'),
  } satisfies EmbeddingModelStore;
}

function make(spec: EmbeddingModelSpec, ready: boolean, judgeLearnedPol = true) {
  const store = fakeStore(ready);
  const created: FakeEmbedder[] = [];
  const createEmbedder = jest.fn((path: string) => {
    const e = new FakeEmbedder(() => [1, 0, 0], `fake:${path}`, 3);
    created.push(e);
    return e;
  });
  const service = new PolicyEmbeddingService({
    spec,
    store,
    createEmbedder,
    judgeLearnedPol: () => judgeLearnedPol,
  });
  return { service, store, createEmbedder, created };
}

const realCurrentState = Object.getOwnPropertyDescriptor(AppState, 'currentState');

/** 지금 앱 상태 — 시험 모의 `AppState.currentState` 는 함수라 값으로 바꿔 끼운다. */
function setAppState(state: string) {
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => state });
}

afterEach(() => {
  jest.restoreAllMocks();
  mockDefaultModelId = null;
  if (realCurrentState) Object.defineProperty(AppState, 'currentState', realCurrentState);
});

it('기본 서비스는 판정 모델과 다른 폴더에 둔다', () => {
  expect(EMBEDDING_MODEL_DIR).toBe('models-embedding/');
  expect(policyEmbeddingService.store.path).toMatch(
    /models-embedding\/multilingual-e5-small-q8_0\.gguf$/,
  );
  expect(policyEmbeddingService.store.path).not.toMatch(/\/models\/multilingual/);
});

it('자리표시 항목이면 받지도 쓰지도 않는다(파일을 보지도 않는다)', async () => {
  const { service, store, createEmbedder } = make(PLACEHOLDER, true);
  expect(service.isAvailable()).toBe(false);
  await expect(service.isReady()).resolves.toBe(false);
  await expect(service.embedder()).resolves.toBeNull();
  await expect(service.download()).rejects.toThrow('not in use');
  expect(store.state).not.toHaveBeenCalled();
  expect(store.download).not.toHaveBeenCalled();
  expect(createEmbedder).not.toHaveBeenCalled();
});

it('파일 정보가 있어도 판정 모델이 pol 을 배우기 전에는 받지도 쓰지도 않는다', async () => {
  const { service, store, createEmbedder } = make(PUBLISHED, true, false);
  expect(service.isAvailable()).toBe(false);
  await expect(service.isReady()).resolves.toBe(false);
  await expect(service.embedder()).resolves.toBeNull();
  await expect(service.download()).rejects.toThrow('not in use');
  expect(store.state).not.toHaveBeenCalled();
  expect(store.download).not.toHaveBeenCalled();
  expect(createEmbedder).not.toHaveBeenCalled();
});

it('합성 레지스트리 — 기본 판정 모델이 pol 을 배웠으면(pol1) 132MB 를 받아 쓸 수 있다', async () => {
  mockDefaultModelId = 'student-pol1-q35-0.8b-q8_0';
  expect(modelSupports(modelSpec(), 'pol')).toBe(true);
  const store = fakeStore(false);
  const service = new PolicyEmbeddingService({ store });
  expect(service.spec.bytes).toBe(132440576);
  expect(service.isAvailable()).toBe(true);
  expect(policyEmbeddingService.isAvailable()).toBe(true);
  // 받기 전에는 임베딩이 없고, 받으면 쓴다.
  await expect(service.isReady()).resolves.toBe(false);
  await service.download();
  expect(store.download).toHaveBeenCalledTimes(1);
  await expect(service.isReady()).resolves.toBe(true);
});

it('지금 레지스트리 — 앱 기본 판정 모델(ep3)은 pol 을 배우지 않아 132MB 를 받지도 쓰지도 않는다', async () => {
  expect(modelSpec().id).toBe('student-ep3-q35-0.8b-s1-q8_0');
  expect(modelSupports(modelSpec(), 'pol')).toBe(false);
  const store = fakeStore(true);
  const service = new PolicyEmbeddingService({ store });
  expect(service.isAvailable()).toBe(false);
  expect(policyEmbeddingService.isAvailable()).toBe(false);
  await expect(service.isReady()).resolves.toBe(false);
  await expect(service.embedder()).resolves.toBeNull();
  await expect(service.download()).rejects.toThrow('not in use');
  expect(store.state).not.toHaveBeenCalled();
  expect(store.download).not.toHaveBeenCalled();
});

it('받아 두지 않았으면 임베딩이 없다', async () => {
  const { service, createEmbedder } = make(PUBLISHED, false);
  expect(service.isAvailable()).toBe(true);
  await expect(service.embedder()).resolves.toBeNull();
  expect(createEmbedder).not.toHaveBeenCalled();
});

it('받아 둔 모델이 있으면 경로(file:// 없이)로 임베딩을 하나 만들어 계속 쓴다', async () => {
  const { service, store, createEmbedder } = make(PUBLISHED, true);
  const a = await service.embedder();
  const b = await service.embedder();
  expect(a).not.toBeNull();
  expect(a).toBe(b);
  expect(createEmbedder).toHaveBeenCalledTimes(1);
  expect(createEmbedder).toHaveBeenCalledWith(
    '/doc/models-embedding/multilingual-e5-small-q8_0.gguf',
    PUBLISHED,
  );
  // 파일 확인은 한 번만.
  expect(store.state).toHaveBeenCalledTimes(1);
  await service.release();
});

it('release 는 모델을 내리고, 다음에 쓸 때 새로 만든다', async () => {
  const { service, created } = make(PUBLISHED, true);
  await service.embedder();
  await service.release();
  expect(created[0].released).toBe(1);
  const again = await service.embedder();
  expect(again).toBe(created[1]);
  await service.release();
});

it('확인하는 사이 내렸으면 새로 올리지 않는다', async () => {
  const { service, createEmbedder } = make(PUBLISHED, true);
  const pending = service.embedder();
  await service.release();
  await expect(pending).resolves.toBeNull();
  expect(createEmbedder).not.toHaveBeenCalled();
});

it('앱이 백그라운드로 가면 내린다', async () => {
  const listeners: ((s: string) => void)[] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    listeners.push(fn as (s: string) => void);
    return { remove: jest.fn() };
  });
  const { service, created } = make(PUBLISHED, true);
  await service.embedder();
  listeners.forEach((fn) => fn('background'));
  await new Promise((r) => setTimeout(r, 0));
  expect(created[0].released).toBe(1);
});

it('백그라운드에서는(내린 뒤 늦게 온 입력 멈춤) 다시 올리지 않는다', async () => {
  const { service, createEmbedder } = make(PUBLISHED, true);
  setAppState('background');
  await expect(service.embedder()).resolves.toBeNull();
  expect(createEmbedder).not.toHaveBeenCalled();
  setAppState('active');
  await expect(service.embedder()).resolves.not.toBeNull();
  await service.release();
});

it('받기는 한 번만 돌고, 다 받으면 쓸 수 있다', async () => {
  const { service, store } = make(PUBLISHED, false);
  await Promise.all([service.download(jest.fn()), service.download()]);
  expect(store.download).toHaveBeenCalledTimes(1);
  await expect(service.isReady()).resolves.toBe(true);
  await expect(service.embedder()).resolves.not.toBeNull();
  await service.release();
});

it('나중에 받기를 부른 쪽도 같은 진행을 듣고, 받는 중이면 받은 양을 알려 준다', async () => {
  const { service, store } = make(PUBLISHED, false);
  let report: Progress = () => undefined;
  let finish: () => void = () => undefined;
  store.download.mockImplementation(
    (onProgress?: Progress) =>
      new Promise<string>((resolve) => {
        report = onProgress ?? report;
        finish = () => resolve('x');
      }),
  );
  expect(service.downloadProgress()).toBeNull();
  const first = jest.fn();
  const a = service.download(first);
  expect(service.downloadProgress()).toEqual({ received: 0, total: 123 });
  report(40, 123);
  const second = jest.fn();
  const b = service.download(second);
  expect(b).toBe(a);
  expect(service.downloadProgress()).toEqual({ received: 40, total: 123 });
  report(100, 123);
  expect(first).toHaveBeenCalledWith(100, 123);
  expect(second).toHaveBeenCalledWith(100, 123);
  finish();
  await a;
  expect(service.downloadProgress()).toBeNull();
  expect(store.download).toHaveBeenCalledTimes(1);
});
