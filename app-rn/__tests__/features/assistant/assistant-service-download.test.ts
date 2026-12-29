import { AppState, Platform, type AppStateStatus } from 'react-native';

import { AssistantService } from '@/features/assistant/assistant-service';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import { useModelDownloadStore } from '@/features/assistant/engine/model-download-store';
import {
  ModelDownloadPausedError,
  ModelNoSpaceError,
  type ModelStore,
} from '@/features/assistant/engine/model-store';

/** 서비스의 모델 받기 — 백그라운드에서 멈춘 받기는 앞으로 오면 잇고, 공간이 모자라면 비울 크기를 알린다. */

let listeners: ((state: AppStateStatus) => void)[] = [];
const emit = (state: AppStateStatus) => [...listeners].forEach((h) => h(state));
const flush = () => new Promise((r) => setTimeout(r, 0));
const services: AssistantService[] = [];
const originalOs = Platform.OS;
const setOs = (os: typeof Platform.OS) =>
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

beforeEach(() => {
  listeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    listeners.push(handler);
    return { remove: () => void (listeners = listeners.filter((h) => h !== handler)) };
  });
  useModelDownloadStore.setState({ state: { kind: 'idle' } });
  // 백그라운드 멈춤 · 잇기는 안드로이드 동작이다(iOS 는 아래 따로).
  setOs('android');
});
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.resetSession()));
  jest.restoreAllMocks();
  setOs(originalOs);
});

/** 받기가 끝나지 않고 기다리는 가짜 저장소 — 진짜처럼 멈추면 받던 것이 멈춤으로 끝난다. */
function make() {
  let current: { finish: () => void; fail: (err: unknown) => void } | null = null;
  const store = {
    path: 'file:///doc/models/qwen.gguf',
    state: async () => ({ kind: 'absent' as const }),
    download: jest.fn(
      () =>
        new Promise<string>((resolve, reject) => {
          current = { finish: () => resolve('file:///doc/models/qwen.gguf'), fail: reject };
        }),
    ),
    pause: jest.fn(async () => current?.fail(new ModelDownloadPausedError())),
  };
  const s = new AssistantService({
    openDao: async () => new InMemoryAssistantDao(),
    events: () => [],
    modelStore: store as unknown as ModelStore,
  });
  services.push(s);
  return {
    s,
    store,
    finish: () => current?.finish(),
    paused: () => current?.fail(new ModelDownloadPausedError()),
  };
}

describe('AssistantService — 모델 받기', () => {
  it('백그라운드로 가며 멈춘 받기는 앞으로 돌아오면 잇는다(방을 안 열었어도)', async () => {
    const { s, store, finish } = make();
    const first = s.downloadModel();
    await flush();
    emit('background');
    await first;
    expect(store.pause).toHaveBeenCalledTimes(1);
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'paused' });

    emit('active');
    await flush();
    expect(store.download).toHaveBeenCalledTimes(2);
    finish();
    await flush();
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'ready' });
  });

  it('설정에서 멈춘 받기는 앞으로 돌아와도 멈춘 채로 둔다', async () => {
    const { s, store } = make();
    const first = s.downloadModel();
    await flush();
    await store.pause();
    await first;
    emit('background');
    emit('active');
    await flush();
    expect(store.download).toHaveBeenCalledTimes(1);
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'paused' });
  });

  it('바로 앞으로 와서 멈춘 받기가 아직 끝나는 중이어도 끝난 뒤에 다시 받는다', async () => {
    const { s, store, paused } = make();
    store.pause.mockImplementation(async () => undefined);
    const first = s.downloadModel();
    await flush();
    emit('background');
    emit('active');
    await flush();
    expect(store.download).toHaveBeenCalledTimes(1);
    paused();
    await first;
    await flush();
    expect(store.download).toHaveBeenCalledTimes(2);
  });

  it('iOS 는 백그라운드로 가도 받기를 멈추지 않는다 — 백그라운드 세션이 계속 받는다(멈추면 처음부터 다시 받게 된다)', async () => {
    setOs('ios');
    const { s, store, finish } = make();
    const first = s.downloadModel();
    await flush();
    emit('background');
    emit('active');
    await flush();
    expect(store.pause).not.toHaveBeenCalled();
    expect(store.download).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(useModelDownloadStore.getState().state).toEqual({ kind: 'ready' });
  });

  it('공간이 모자라면 비워야 할 크기를 같이 알린다', async () => {
    const { s, store } = make();
    store.download.mockImplementation(async () => {
      throw new ModelNoSpaceError(300_000_000);
    });
    await s.downloadModel();
    expect(useModelDownloadStore.getState().state).toEqual({
      kind: 'error',
      message: expect.stringContaining('not enough storage'),
      freeUp: 300_000_000,
    });
  });
});
