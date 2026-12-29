/**
 * 새 모델 제안 — 방 훅이 AI 를 켠 방에서 권할 때인지 묻고, 답하면 바로 내린다.
 */
import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';

import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import { useLimeRoom } from '@/features/assistant/companion/use-lime-room';
import { setModelDownload } from '@/features/assistant/engine/model-download-store';
import {
  DEFAULT_MODEL_ID,
  modelSpec,
  setRuntimeModels,
  type ModelSpec,
} from '@/features/assistant/engine/model-registry';

jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
const mockOfferDue = jest.fn<Promise<boolean>, []>();
const mockAnswerOffer = jest.fn<Promise<void>, [boolean]>();
const mockRemoveOthers = jest.fn(async () => undefined);
const mockDownload = jest.fn(async () => undefined);
/** 안내 시트를 열 때 부르는 차례 — 지금 모델 묻기 · 받아 둔 모델 다시 보기. */
const mockOrder: string[] = [];
const mockSync = jest.fn(async (..._args: unknown[]) => {
  mockOrder.push('sync');
  return false;
});
const mockRefresh = jest.fn(async () => {
  mockOrder.push('refresh');
  return false;
});
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    forgetMessage: async () => {},
    openRoom: () => new Promise(() => {}),
    closeRoom: async () => {},
    refreshModelState: () => mockRefresh(),
    syncCurrentModel: (...args: unknown[]) => mockSync(...args),
    downloadModel: () => mockDownload(),
    setSuggestionStatus: async () => {},
    modelOfferDue: () => mockOfferDue(),
    answerModelOffer: (accept: boolean) => mockAnswerOffer(accept),
    // 쓰지 못하는 옛 모델 파일만 지운다(대신 쓰는 형식이 같은 옛 모델은 남긴다).
    discardUnusableModels: () => mockRemoveOthers(),
  },
}));
let mockOptions: { modelOfferDue: boolean; answerModelOffer: (accept: boolean) => void };
const mockNotice = jest.fn<void, [string]>();
jest.mock('@/features/assistant/companion/companion-scope', () => ({
  useCompanionController: (options: typeof mockOptions) => {
    mockOptions = options;
    return { api: { notice: (text: string) => mockNotice(text) } };
  },
}));

const FAILED = "Couldn't download the model. You can try again in Settings.";

const ROW = 'normal:r1';
const NO_EDITS: ReadonlyMap<string, number> = new Map();

async function setup() {
  const hook = await renderHook(() =>
    useLimeRoom({
      roomId: 'r1',
      rowKey: ROW,
      roomTitle: null,
      selfId: 'me',
      paused: false,
      editedAt: NO_EDITS,
      messages: [],
    }),
  );
  await act(async () => {});
  return hook;
}

function setAi(on: boolean) {
  useAssistantSettingsStore.setState({
    aiRooms: on ? { [ROW]: true } : {},
    aiRoomsSeen: on ? { [ROW]: true } : {},
    introSeen: true,
    hydrated: true,
  });
}

beforeEach(() => {
  mockOfferDue.mockReset();
  mockOfferDue.mockResolvedValue(true);
  mockAnswerOffer.mockReset();
  mockAnswerOffer.mockResolvedValue(undefined);
  mockNotice.mockClear();
  mockRemoveOthers.mockClear();
  mockDownload.mockClear();
  mockSync.mockClear();
  mockRefresh.mockClear();
  mockOrder.length = 0;
  setModelDownload({ kind: 'idle' });
  useAssistantSettingsStore.setState({ modelOfferAnswered: null });
  setAi(true);
});

it('AI 를 켠 방에서 권할 때면 올린다', async () => {
  const hook = await setup();
  expect(mockOfferDue).toHaveBeenCalledTimes(1);
  expect(mockOptions.modelOfferDue).toBe(true);
  await hook.unmount();
});

it('권할 때가 아니면 올리지 않는다', async () => {
  mockOfferDue.mockResolvedValue(false);
  const hook = await setup();
  expect(mockOptions.modelOfferDue).toBe(false);
  await hook.unmount();
});

it('AI 를 끈 방에서는 묻지 않는다 — 켜는 순간 묻는다', async () => {
  setAi(false);
  const hook = await setup();
  expect(mockOfferDue).not.toHaveBeenCalled();
  expect(mockOptions.modelOfferDue).toBe(false);

  await act(async () => setAi(true));
  expect(mockOfferDue).toHaveBeenCalledTimes(1);
  expect(mockOptions.modelOfferDue).toBe(true);
  await hook.unmount();
});

it('답하면 바로 내린다 — 두 번 눌러도 먼저 누른 답 하나만 간다', async () => {
  const hook = await setup();
  const answer = mockOptions.answerModelOffer;
  await act(async () => answer(true));
  expect(mockAnswerOffer).toHaveBeenCalledTimes(1);
  expect(mockAnswerOffer).toHaveBeenCalledWith(true);
  expect(mockOptions.modelOfferDue).toBe(false);
  await hook.unmount();
});

it('답을 저장하지 못해도 조용히 넘어간다', async () => {
  mockAnswerOffer.mockRejectedValue(new Error('no storage'));
  const hook = await setup();
  await act(async () => mockOptions.answerModelOffer(false));
  expect(mockOptions.modelOfferDue).toBe(false);
  await hook.unmount();
});

it('앱이 앞으로 돌아오면 다시 본다 — 설정에서 받기 시작했으면 내려간다', async () => {
  let onChange: (state: string) => void = () => undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementationOnce(((
    _type: string,
    fn: (state: string) => void,
  ) => {
    onChange = fn;
    return { remove: () => undefined };
  }) as never);
  const hook = await setup();
  expect(mockOptions.modelOfferDue).toBe(true);

  mockOfferDue.mockResolvedValue(false);
  await act(async () => onChange('active'));
  expect(mockOptions.modelOfferDue).toBe(false);
  await hook.unmount();
});

it('답한 뒤 늦게 끝난 확인이 카드를 다시 띄우지 않는다', async () => {
  let onChange: (state: string) => void = () => undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementationOnce(((
    _type: string,
    fn: (state: string) => void,
  ) => {
    onChange = fn;
    return { remove: () => undefined };
  }) as never);
  const hook = await setup();

  let resolve: (due: boolean) => void = () => undefined;
  mockOfferDue.mockReturnValue(new Promise((r) => (resolve = r)));
  await act(async () => onChange('active'));
  await act(async () => mockOptions.answerModelOffer(false));
  await act(async () => resolve(true));
  expect(mockOptions.modelOfferDue).toBe(false);
  await hook.unmount();
});

describe('[받기] 뒤 실패', () => {
  it('이 방에서 말한다 — 한 번만', async () => {
    const hook = await setup();
    await act(async () => mockOptions.answerModelOffer(true));
    await act(async () => setModelDownload({ kind: 'downloading', received: 0, total: 1 }));
    expect(mockNotice).not.toHaveBeenCalled();

    await act(async () => setModelDownload({ kind: 'error', message: 'x' }));
    expect(mockNotice.mock.calls).toEqual([[FAILED]]);

    await act(async () => setModelDownload({ kind: 'idle' }));
    await act(async () => setModelDownload({ kind: 'error', message: 'y' }));
    expect(mockNotice).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('[나중에] 를 골랐거나 설정에서 받다 실패했으면 말하지 않는다', async () => {
    const hook = await setup();
    await act(async () => setModelDownload({ kind: 'error', message: 'x' }));
    await act(async () => setModelDownload({ kind: 'idle' }));
    await act(async () => mockOptions.answerModelOffer(false));
    await act(async () => setModelDownload({ kind: 'error', message: 'y' }));
    expect(mockNotice).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('다 받은 뒤의 실패는 이 제안의 일이 아니다', async () => {
    const hook = await setup();
    await act(async () => mockOptions.answerModelOffer(true));
    await act(async () => setModelDownload({ kind: 'ready' }));
    await act(async () => setModelDownload({ kind: 'error', message: 'x' }));
    expect(mockNotice).not.toHaveBeenCalled();
    await hook.unmount();
  });
});

it('처음 켤 때 안내 시트가 물었으면 카드로 또 묻지 않는다', async () => {
  setAi(false);
  useAssistantSettingsStore.setState({ introSeen: false });
  const hook = await setup();
  await act(async () => hook.result.current.toggleAi());
  const sheet = hook.result.current.introSheet as { props: { onConfirm(d: boolean): void } };
  await act(async () => sheet.props.onConfirm(false));
  expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(DEFAULT_MODEL_ID);
  // 받지 않기로 했다 — 쓰지 못하는 옛 모델 파일을 지운다(제안의 [나중에] 와 같다 — 대신 쓰는 옛 모델은 남긴다).
  expect(mockRemoveOthers).toHaveBeenCalledTimes(1);
  expect(mockDownload).not.toHaveBeenCalled();
  await hook.unmount();
});

it('안내 시트에서 받기를 고르면 옛 파일은 받기가 지운다 — 여기서 따로 지우지 않는다', async () => {
  setAi(false);
  useAssistantSettingsStore.setState({ introSeen: false });
  const hook = await setup();
  await act(async () => hook.result.current.toggleAi());
  const sheet = hook.result.current.introSheet as { props: { onConfirm(d: boolean): void } };
  await act(async () => sheet.props.onConfirm(true));
  expect(mockDownload).toHaveBeenCalledTimes(1);
  expect(mockRemoveOthers).not.toHaveBeenCalled();
  await hook.unmount();
});

it('묻는 사이 방을 나가면 답을 버린다', async () => {
  let resolve: (due: boolean) => void = () => undefined;
  mockOfferDue.mockReturnValue(new Promise((r) => (resolve = r)));
  const hook = await setup();
  await hook.unmount();
  await act(async () => resolve(true));
  expect(mockOptions.modelOfferDue).toBe(false);
});

describe('안내 시트 — 지금 모델', () => {
  const POL2: ModelSpec = {
    ...modelSpec(),
    id: 'student-pol2-q35-0.8b-q8_0',
    file: 'student-pol2-q35-0.8b-q8_0.gguf',
    bytes: 123_456_789,
  };
  afterEach(() => setRuntimeModels({ current: null, previous: [] }));

  it('열면 먼저 서버에 지금 모델을 묻고(10분에 한 번) 받아 둔 모델을 본다 — 시트는 지금 모델의 크기', async () => {
    setAi(false);
    useAssistantSettingsStore.setState({ introSeen: false });
    mockSync.mockImplementationOnce(async () => {
      mockOrder.push('sync');
      setRuntimeModels({ current: POL2, previous: [], seq: 1794754900 });
      return true;
    });
    const hook = await setup();
    expect(mockSync).not.toHaveBeenCalled();
    await act(async () => hook.result.current.toggleAi());
    // 묻기는 기다리지 않는 쪽(force 없음)이다.
    expect(mockSync).toHaveBeenCalledTimes(1);
    expect(mockSync).toHaveBeenCalledWith();
    expect(mockOrder).toEqual(['sync', 'refresh']);
    const sheet = hook.result.current.introSheet as { props: { modelBytes: number } };
    expect(sheet.props.modelBytes).toBe(123_456_789);
    await hook.unmount();
  });

  it('매니페스트가 정한 지금 모델이면 시트의 답도 id@seq 로 남긴다', async () => {
    setRuntimeModels({ current: POL2, previous: [], seq: 1794754900 });
    setAi(false);
    useAssistantSettingsStore.setState({ introSeen: false });
    const hook = await setup();
    await act(async () => hook.result.current.toggleAi());
    const sheet = hook.result.current.introSheet as { props: { onConfirm(d: boolean): void } };
    await act(async () => sheet.props.onConfirm(false));
    expect(useAssistantSettingsStore.getState().modelOfferAnswered).toBe(
      'student-pol2-q35-0.8b-q8_0@1794754900',
    );
    await hook.unmount();
  });
});
