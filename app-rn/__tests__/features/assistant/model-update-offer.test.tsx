import { render } from '@testing-library/react-native';

import { AssistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { LimeModelOffer } from '@/features/assistant/companion/lime-card';
import {
  MODEL_OFFER,
  MODEL_OFFER_LATER,
  MODEL_OFFER_SIZE,
} from '@/features/assistant/companion/lime-copy';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import {
  DEFAULT_MODEL_ID,
  modelSpec,
  type ModelSpec,
} from '@/features/assistant/engine/model-registry';
import type { ModelState, ModelStore } from '@/features/assistant/engine/model-store';
import { useLanguageStore } from '@/features/i18n/language-store';

/**
 * 새 모델이 나왔을 때(사용자 요청 2026-11-15) — 형식이 같은 옛 모델은 새 모델을 받을 때까지 계속 쓰고, 모델마다 한 번만
 * 묻는다. [나중에] 는 받는 곳(설정 > 라임이 (AI) > AI 모델)을 알려 주고 그 모델로는 다시 묻지 않는다.
 */

const READY = (path: string): ModelState => ({ kind: 'ready', path });
const ABSENT: ModelState = { kind: 'absent' };

/** 기본 모델과 형식이 같은 옛 모델(ep3 → ep4 같은) · 형식이 다른 옛 모델(v1). */
const OLD_EP: ModelSpec = { ...modelSpec(), id: 'student-ep-old', file: 'student-ep-old.gguf' };
const OLD_V1: ModelSpec = {
  ...modelSpec(),
  id: 'student-v1-old',
  file: 'student-v1-old.gguf',
  template: 'student-v1',
};

const services: AssistantService[] = [];

function setup(
  opts: {
    defaultReady?: boolean;
    older?: ModelSpec | null;
    olderReady?: boolean;
    other?: boolean;
    answered?: string | null;
  } = {},
) {
  useAssistantSettingsStore.setState({ modelOfferAnswered: opts.answered ?? null, hydrated: true });
  let defaultState: ModelState = opts.defaultReady ? READY('d') : ABSENT;
  let finish: () => void = () => undefined;
  const modelStore = {
    path: `file:///doc/models/${modelSpec().file}`,
    state: jest.fn(async () => defaultState),
    hasOtherModel: jest.fn(async () => opts.other ?? opts.older != null),
    removeOtherModels: jest.fn(async (_keep?: readonly string[]) => undefined),
    download: jest.fn(
      (_onProgress?: unknown, _opts?: { keep?: readonly string[]; cleanupAfter?: () => boolean }) =>
        new Promise<string>((resolve) => {
          finish = () => {
            defaultState = READY('d');
            resolve('d');
          };
        }),
    ),
    pause: async () => undefined,
  };
  const olderState: ModelState = opts.olderReady === false ? ABSENT : READY('o');
  const s = new AssistantService({
    openDao: async () => new InMemoryAssistantDao(),
    events: () => [],
    modelStore: modelStore as unknown as ModelStore,
    lowPower: () => false,
    olderModels: () => (opts.older ? [opts.older] : []),
    modelStoreFor: (spec) =>
      ({
        path: `file:///doc/models/${spec.file}`,
        state: async () => olderState,
      }) as unknown as ModelStore,
  });
  services.push(s);
  return { s, modelStore, finishDownload: () => finish() };
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.resetSession()));
  useAssistantSettingsStore.setState({ modelOfferAnswered: null });
});

describe('쓰는 모델 고르기 — 기본 모델 · 형식이 같은 옛 모델 · 규칙', () => {
  it('기본 모델을 받아 두었으면 그것', async () => {
    const { s } = setup({ defaultReady: true, older: OLD_EP });
    await s.refreshModelState();
    expect(s.currentEngine().id).toBe(`llama:${DEFAULT_MODEL_ID}`);
    expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
    expect(s.usingOlderModel()).toBe(false);
  });

  it('기본 모델이 아직이면 형식이 같은 옛 모델로 판정한다', async () => {
    const { s } = setup({ older: OLD_EP });
    await expect(s.refreshModelState()).resolves.toBe(false);
    expect(s.currentEngine().id).toBe('llama:student-ep-old');
    expect(s.activeModelSpec()?.id).toBe('student-ep-old');
    expect(s.usingOlderModel()).toBe(true);
  });

  it('형식이 다른 옛 모델(v1)은 쓰지 않는다 — 규칙', async () => {
    const { s } = setup({ older: OLD_V1 });
    await s.refreshModelState();
    expect(s.currentEngine().id).toBe('rules-fallback');
    expect(s.activeModelSpec()).toBeNull();
  });

  it('옛 모델 파일이 다 받지 않은 것이면 쓰지 않는다 — 규칙', async () => {
    const { s } = setup({ older: OLD_EP, olderReady: false });
    await s.refreshModelState();
    expect(s.currentEngine().id).toBe('rules-fallback');
  });

  it('아무 모델도 없으면 규칙', async () => {
    const { s } = setup();
    await s.refreshModelState();
    expect(s.currentEngine().id).toBe('rules-fallback');
    expect(s.activeModelSpec()).toBeNull();
  });
});

describe('새 모델 제안 — 모델마다 한 번', () => {
  it('형식이 같은 옛 모델로 판정하는 중이면 권한다', async () => {
    const { s } = setup({ older: OLD_EP });
    await expect(s.modelOfferDue()).resolves.toBe(true);
    expect(s.usingOlderModel()).toBe(true);
  });

  it('[나중에] — 그 모델로는 다시 묻지 않고, 옛 모델은 남겨 계속 쓴다(쓰지 못하는 옛 파일만 지운다)', async () => {
    const { s, modelStore } = setup({ older: OLD_EP });
    await s.modelOfferDue();
    await s.answerModelOffer(false);
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(DEFAULT_MODEL_ID);
    expect(modelStore.removeOtherModels).toHaveBeenCalledWith(['student-ep-old.gguf']);
    expect(modelStore.download).not.toHaveBeenCalled();
    await expect(s.modelOfferDue()).resolves.toBe(false);
    await s.refreshModelState();
    expect(s.currentEngine().id).toBe('llama:student-ep-old');
  });

  it('[나중에] — 쓰는 옛 모델이 없으면 옛 파일을 다 지운다', async () => {
    const { s, modelStore } = setup({ other: true });
    await expect(s.modelOfferDue()).resolves.toBe(true);
    await s.answerModelOffer(false);
    expect(modelStore.removeOtherModels).toHaveBeenCalledWith([]);
  });

  it('더 새 모델이 나오면(답한 것은 옛 모델 id) 다시 한 번 묻는다', async () => {
    const { s } = setup({ older: OLD_EP, answered: 'student-ep-old' });
    await expect(s.modelOfferDue()).resolves.toBe(true);
  });

  it('[받기] — 받는 동안 옛 모델을 남기고, 다 받으면 새 모델로 바꾼다', async () => {
    const { s, modelStore, finishDownload } = setup({ older: OLD_EP });
    await s.modelOfferDue();
    await s.answerModelOffer(true);
    // 받기 전에 서버에 지금 모델을 묻는다.
    await new Promise((r) => setTimeout(r, 0));
    expect(modelStore.download).toHaveBeenCalledTimes(1);
    expect(modelStore.download.mock.calls[0][1]).toEqual({
      keep: ['student-ep-old.gguf'],
      cleanupAfter: expect.any(Function),
    });
    // 지금 모델이 그대로면 다 받은 뒤 옛 모델을 지운다.
    expect(modelStore.download.mock.calls[0][1]?.cleanupAfter?.()).toBe(true);
    // 받는 동안에는 옛 모델로 판정한다.
    expect(s.currentEngine().id).toBe('llama:student-ep-old');
    await expect(s.modelOfferDue()).resolves.toBe(false);
    finishDownload();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.currentEngine().id).toBe(`llama:${DEFAULT_MODEL_ID}`);
    expect(s.usingOlderModel()).toBe(false);
  });
});

describe('문구', () => {
  const ko = () => useLanguageStore.setState({ language: 'ko' });
  afterEach(() => useLanguageStore.setState({ language: 'ko' }));

  it('옛 모델로 판정하는 중 / 쓸 모델이 없음 / [나중에] 안내', () => {
    ko();
    expect(MODEL_OFFER(true)).toBe(
      '새 AI 모델이 나왔어요. 받을까요? 받는 동안에는 지금 모델로 챙겨요.',
    );
    expect(MODEL_OFFER(false)).toBe('새 AI 모델을 받을까요? 받기 전에는 간단한 규칙으로 챙겨요.');
    expect(MODEL_OFFER_LATER()).toBe('설정 > 라임이 (AI) > AI 모델에서 언제든 받을 수 있어요.');
    expect(MODEL_OFFER_SIZE(811_843_232)).toBe('약 0.8GB, 와이파이 권장.');
  });

  it('카드 — 옛 모델로 판정하는 중이면 그 문구, 크기 · Wi-Fi 알약은 그대로', async () => {
    ko();
    const screen = await render(
      <LimeModelOffer bytes={811_843_232} usingOld onDownload={jest.fn()} onLater={jest.fn()} />,
    );
    expect(
      screen.getByText('새 AI 모델이 나왔어요. 받을까요? 받는 동안에는 지금 모델로 챙겨요.'),
    ).toBeTruthy();
    expect(screen.getByText('약 0.8GB')).toBeTruthy();
  });
});
