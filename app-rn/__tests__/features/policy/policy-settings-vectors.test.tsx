/**
 * 설정 › 보안 파일 — 가져온 뒤 항목 검색 벡터 채우기, 보안 파일 검색 모델 줄(받을 수 있는 판에서만).
 * 검색 모델 서비스 · 벡터 채우기는 바꿔 끼운다.
 */
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { createMMKV } from 'react-native-mmkv';

import { useLanguageStore } from '@/features/i18n/language-store';
import { __resetPolicyStorageForTests } from '@/features/policy/policy-storage';
import { usePolicyStore } from '@/features/policy/policy-store';
import { ensurePolicyVectorsIfReady } from '@/features/policy/policy-vectors';
import { PolicySettingsScreen } from '@/features/policy/settings/policy-settings-screen';
import { useAuthStore } from '@/store/auth-store';

const mockSecureStore = new Map<string, string>();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock('@/features/policy/policy-vectors', () => ({
  ensurePolicyVectorsIfReady: jest.fn(async () => undefined),
}));

type ProgressFn = (received: number, total: number) => void;

interface MockEmbeddingService {
  available: boolean;
  ready: boolean;
  isAvailable: jest.Mock<boolean, []>;
  isReady: jest.Mock<Promise<boolean>, []>;
  download: jest.Mock<Promise<void>, [ProgressFn?]>;
  downloadProgress: jest.Mock<Progress | null, []>;
  spec: { bytes: number };
}

type Progress = { received: number; total: number };

const mockService: MockEmbeddingService = {
  available: false,
  ready: false,
  isAvailable: jest.fn((): boolean => mockService.available),
  isReady: jest.fn(async (): Promise<boolean> => mockService.ready),
  download: jest.fn<Promise<void>, [ProgressFn?]>(),
  downloadProgress: jest.fn((): Progress | null => null),
  spec: { bytes: 130_000_000 },
};
jest.mock('@/features/policy/embedding/embedding-service', () => ({
  policyEmbeddingService: {
    isAvailable: () => mockService.isAvailable(),
    isReady: () => mockService.isReady(),
    download: (cb?: ProgressFn) => mockService.download(cb),
    downloadProgress: () => mockService.downloadProgress(),
    get spec() {
      return mockService.spec;
    },
  },
}));

jest.setTimeout(30_000);

const mockEnsure = jest.mocked(ensurePolicyVectorsIfReady);

async function renderScreen() {
  const view = await render(<PolicySettingsScreen />);
  await waitFor(() => expect(usePolicyStore.getState().hydrated).toBe(true));
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSecureStore.clear();
  mockService.available = false;
  mockService.ready = false;
  mockService.downloadProgress.mockImplementation(() => null);
  createMMKV({ id: 'binu.policy' }).clearAll();
  usePolicyStore.getState().reset();
  __resetPolicyStorageForTests();
  useAuthStore.setState({ username: 'alice' });
  useLanguageStore.setState({ language: 'ko' });
});

it('가져오면 항목 검색 벡터를 채우러 간다', async () => {
  const view = await renderScreen();
  try {
    expect(mockEnsure).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('policy-preset-lawyer'));
    await waitFor(() => expect(usePolicyStore.getState().policy?.job).toBe('변호사'));
    await waitFor(() => expect(mockEnsure).toHaveBeenCalledTimes(1));
  } finally {
    await view.unmount();
  }
});

it('검색 모델 정보가 없는 판(자리표시)에서는 모델 줄을 보이지 않는다', async () => {
  const view = await renderScreen();
  try {
    expect(view.queryByTestId('policy-embedding-model')).toBeNull();
    expect(mockService.isReady).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it('받을 수 있으면 줄을 보이고, 누르면 받은 뒤 벡터를 채운다', async () => {
  mockService.available = true;
  let finish: () => void = () => undefined;
  mockService.download.mockImplementation(
    (onProgress?: ProgressFn) =>
      new Promise<void>((resolve) => {
        onProgress?.(65_000_000, 130_000_000);
        finish = resolve;
      }),
  );
  const view = await renderScreen();
  try {
    const row = () => view.getByTestId('policy-embedding-model');
    await waitFor(() => expect(row()).toHaveTextContent(/받지 않았어요 · 130MB · 눌러서 받기/));

    await fireEvent.press(row());
    await waitFor(() => expect(row()).toHaveTextContent(/받는 중 50%/));
    expect(mockEnsure).not.toHaveBeenCalled();

    finish();
    await waitFor(() => expect(row()).toHaveTextContent(/받았어요/));
    expect(mockEnsure).toHaveBeenCalledTimes(1);
    // 받은 뒤 다시 눌러도 또 받지 않는다.
    await fireEvent.press(row());
    expect(mockService.download).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

it('받기에 실패하면 다시 누를 수 있다', async () => {
  mockService.available = true;
  mockService.download.mockRejectedValueOnce(new Error('network'));
  mockService.download.mockResolvedValueOnce(undefined);
  const view = await renderScreen();
  try {
    const row = () => view.getByTestId('policy-embedding-model');
    await waitFor(() => expect(row()).toHaveTextContent(/눌러서 받기/));
    await fireEvent.press(row());
    await waitFor(() => expect(row()).toHaveTextContent(/받지 못했어요\. 눌러서 다시 받기/));
    await fireEvent.press(row());
    await waitFor(() => expect(row()).toHaveTextContent(/받았어요/));
    expect(mockService.download).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
  }
});

it('이미 받아 두었으면 받았다고만 보인다', async () => {
  mockService.available = true;
  mockService.ready = true;
  const view = await renderScreen();
  try {
    await waitFor(() =>
      expect(view.getByTestId('policy-embedding-model')).toHaveTextContent(/받았어요/),
    );
  } finally {
    await view.unmount();
  }
});

it('받는 중에 나갔다 들어와도 같은 받기를 이어서 보인다(다시 받지 않는다)', async () => {
  mockService.available = true;
  const listeners: ProgressFn[] = [];
  let progress: Progress | null = null;
  let finish: () => void = () => undefined;
  const running = new Promise<void>((resolve) => {
    finish = () => {
      progress = null;
      resolve();
    };
  });
  // 진짜 서비스처럼 — 받기는 하나, 진행은 부른 쪽 모두에게.
  mockService.download.mockImplementation((onProgress?: ProgressFn) => {
    if (onProgress) listeners.push(onProgress);
    progress ??= { received: 0, total: 130_000_000 };
    return running;
  });
  mockService.downloadProgress.mockImplementation(() => progress);
  const report = (received: number) => {
    progress = { received, total: 130_000_000 };
    listeners.forEach((fn) => fn(received, 130_000_000));
  };

  const first = await renderScreen();
  await waitFor(() =>
    expect(first.getByTestId('policy-embedding-model')).toHaveTextContent(/눌러서 받기/),
  );
  await fireEvent.press(first.getByTestId('policy-embedding-model'));
  report(13_000_000);
  await first.unmount();

  const again = await renderScreen();
  try {
    const row = () => again.getByTestId('policy-embedding-model');
    await waitFor(() => expect(row()).toHaveTextContent(/받는 중 10%/));
    // 들어올 때 파일을 보지 않는다 — 받는 중이라 .part 만 있다.
    expect(mockService.isReady).toHaveBeenCalledTimes(1);
    await act(async () => report(65_000_000));
    await waitFor(() => expect(row()).toHaveTextContent(/받는 중 50%/));
    await act(async () => finish());
    await waitFor(() => expect(row()).toHaveTextContent(/받았어요/));
  } finally {
    await again.unmount();
  }
});
