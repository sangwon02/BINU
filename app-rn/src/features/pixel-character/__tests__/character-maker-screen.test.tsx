/** 아바타 화면의 저장과 프로필 사진 전환을 확인한다. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import {
  deleteAsync,
  createDownloadResumable,
  getInfoAsync,
  moveAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from 'expo-file-system/legacy';
import { router } from 'expo-router';
import React from 'react';
import { Alert, Platform, StyleSheet, type AlertButton } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import CharacterMakerRoute from '@/app/(app)/character-maker';
import ProfileRoute from '@/app/(app)/profile';
import { useToastStore } from '@/components/toast';
import { useLanguageStore } from '@/features/i18n/language-store';
import { MyProfileScreen } from '@/features/profile/components/my-profile-screen';
import { toBase64 } from '@/crypto/encoding';
import { useAuthStore } from '@/store/auth-store';
import { dsColor } from '@/theme/design-system';
import { redesignColors, redesignLayout } from '@/theme/redesign';

import { previewHeightFor } from '../character-maker-screen';
import { clearAllCharacterData } from '../character-photo-files';
import { profileKeys } from '@/api/hooks/profile-keys';
import { CAT_FLOOR, DEFAULT_CAT, renderCatFrame } from '../cat/cat-sprite';
import { CatPreview } from '../components/cat-preview';
import { CharacterPreview } from '../components/character-preview';
import { compose, GRID_WIDTH } from '../pixel-art';
import { snapCell } from '../pixel-paths';
import { catPhotoGrid, renderCharacterPng } from '../pixel-png';
import {
  clearCharacterStorage,
  loadCharacterPhotoUrl,
  loadCharacterRecipe,
  loadOriginalPhoto,
  loadPendingCharacterPhoto,
  saveOriginalPhoto,
  savePendingCharacterPhoto,
  saveCharacterPhotoUrl,
  saveCharacterRecipe,
} from '../pixel-storage';
import { DEFAULT_RECIPE } from '../pixel-recipe';

jest.mock('expo-router', () => {
  const mockRouter = {
    back: jest.fn(),
    push: jest.fn(),
    replace: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useEffect } = require('react');
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useFocusEffect: (effect: () => undefined | (() => void)) => useEffect(effect, [effect]),
  };
});

const mockMe: { current: { profile_image_url: string | null } | undefined } = {
  current: { profile_image_url: null },
};
const mockFetching = { current: false };
const mockUpload = jest.fn();
const mockDeleteImage = jest.fn();
const mockDownload = jest.fn();
const mockCancelDownload = jest.fn();
const mockRefetch = jest.fn();
jest.mock('@/api/hooks/useProfile', () => {
  const mutation = () => ({ isPending: false, mutateAsync: jest.fn() });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useQuery, useQueryClient } = require('@tanstack/react-query');
  const profileKeys = { me: () => ['profile', 'me'] };
  return {
    profileKeys,
    useMe: () => {
      const client = useQueryClient();
      const query = useQuery({
        queryKey: profileKeys.me(),
        enabled: false,
        initialData:
          mockMe.current === undefined
            ? undefined
            : {
                username: 'u_jun',
                handle: 'jun',
                nickname: 'Jun',
                bio: '',
                ...mockMe.current,
              },
      });
      return {
        ...query,
        isPending: false,
        isFetching: mockFetching.current,
        refetch: async () => {
          const result = await mockRefetch();
          if (result.isSuccess && result.data) client.setQueryData(profileKeys.me(), result.data);
          return result;
        },
      };
    },
    useChangeHandle: mutation,
    useChangeNickname: mutation,
    useChangeBio: mutation,
    useDeleteProfileImage: () => ({ isPending: false, mutateAsync: mockDeleteImage }),
    useUploadProfileImage: () => ({ isPending: false, mutateAsync: mockUpload }),
  };
});

// 자르기와 배치는 넘어가는 격자로 확인한다. SVG 안쪽은 pixel-paths 테스트가 본다.
jest.mock('../components/pixel-grid-view', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createElement } = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    PixelGridView: ({ grid, cell, testID }: { grid: unknown; cell: number; testID?: string }) =>
      createElement(View, { testID: testID ?? 'pixel-grid', grid, cell }),
  };
});

jest.mock('@/features/notifications/push-registration', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: false })),
  launchImageLibraryAsync: jest.fn(),
  MediaTypeOptions: { Images: 'Images' },
}));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  documentDirectory: 'file:///docs/',
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  writeAsStringAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
  createDownloadResumable: jest.fn(() => ({
    downloadAsync: mockDownload,
    cancelAsync: mockCancelDownload,
  })),
  getInfoAsync: jest.fn(async () => ({ exists: false })),
  moveAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
}));

const BACKUP = 'file:///docs/profile-photo-backup-u_jun.jpg';
const SWITCH = 'character-profile-photo-switch';
const pendingUri = () => jest.mocked(createDownloadResumable).mock.calls.at(-1)![1];
const PHOTO_URL = '/static/profiles/u_jun.jpg?v=1';
const UPLOADED = {
  kind: 'success',
  response: { profile_image_url: '/static/profiles/u_jun.jpg?v=2' },
};
const EARLIER_CHARACTER_URL = '/static/profiles/u_jun.jpg?v=0';

const mockInfo = jest.mocked(getInfoAsync);
const mockMove = jest.mocked(moveAsync);
const mockDelete = jest.mocked(deleteAsync);
const mockWrite = jest.mocked(writeAsStringAsync);
const mockReadDir = jest.mocked(readDirectoryAsync);

let backupOnDisk: boolean;
let alertSpy: jest.SpyInstance;
let queryClient: QueryClient;

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>
  );
}

const renderMaker = async () => {
  await render(<CharacterMakerRoute />, { wrapper: Wrapper });
  await act(async () => undefined);
};

const press = (testID: string) => fireEvent.press(screen.getByTestId(testID));
const toggle = (value: boolean) => fireEvent(screen.getByTestId(SWITCH), 'valueChange', value);
const switchValue = () => screen.getByTestId(SWITCH).props.accessibilityState.checked as boolean;
const switchDisabled = () =>
  screen.getByTestId(SWITCH).props.accessibilityState.disabled as boolean;
const selected = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState?.selected === true;

function lastAlertButtons(): AlertButton[] {
  const call = alertSpy.mock.calls[alertSpy.mock.calls.length - 1];
  return call[2] as AlertButton[];
}
async function pressAlert(text: string) {
  const button = lastAlertButtons().find((b) => b.text === text);
  if (!button?.onPress) throw new Error(`no alert button ${text}`);
  await act(async () => {
    await button.onPress?.();
  });
}
const lastAlertBody = () => alertSpy.mock.calls[alertSpy.mock.calls.length - 1][1] as string;

beforeEach(() => {
  queryClient = new QueryClient();
  backupOnDisk = false;
  mockMe.current = { profile_image_url: null };
  mockFetching.current = false;
  mockUpload.mockReset().mockResolvedValue(UPLOADED);
  mockRefetch.mockReset().mockImplementation(async () => ({
    isSuccess: true,
    data: queryClient.getQueryData(profileKeys.me()) ?? mockMe.current,
  }));
  mockDeleteImage
    .mockReset()
    .mockResolvedValue({ kind: 'success', response: { profile_image_url: null } });
  jest.mocked(createDownloadResumable).mockClear();
  mockCancelDownload.mockReset().mockResolvedValue(undefined);
  mockDownload.mockReset().mockResolvedValue({ status: 200 } as never);
  mockInfo.mockReset().mockImplementation(
    async (uri) =>
      ({
        exists: uri === BACKUP && backupOnDisk,
      }) as never,
  );
  mockMove.mockReset().mockImplementation(async () => {
    backupOnDisk = true;
  });
  mockDelete.mockReset().mockResolvedValue(undefined);
  mockWrite.mockReset().mockResolvedValue(undefined);
  jest.mocked(router.push).mockClear();
  jest.mocked(router.back).mockClear();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  useLanguageStore.setState({ language: 'ko' });
  useAuthStore.setState({ username: 'u_jun', nickname: 'Jun', handle: 'jun' });
  useToastStore.setState({ current: null });
  // 시나리오마다 비우고, 저장해 둔 기본 모습에서 시작한다. 저장값이 없는 경우는 따로 지운다.
  clearCharacterStorage();
  saveCharacterRecipe('u_jun', { ...DEFAULT_RECIPE });
  saveCharacterRecipe('u_other', { ...DEFAULT_RECIPE });
});

afterEach(() => {
  alertSpy.mockRestore();
  jest.mocked(console.warn).mockRestore();
});

describe('프로필 버튼', () => {
  it('내 프로필에서 편집과 내 QR 사이에 있고 /character-maker 로 간다', async () => {
    await render(<ProfileRoute />, { wrapper: Wrapper });
    const order = screen.getAllByRole('button').map((b) => b.props.testID as string | undefined);
    const edit = order.indexOf('my-profile-edit');
    expect(edit).toBeGreaterThanOrEqual(0);
    expect(screen.getByText('내 아바타')).toBeTruthy();
    const row = screen.getByTestId('my-profile-avatar-qr-row');
    const avatar = screen.getByTestId('my-profile-character');
    const qr = screen.getByTestId('my-profile-my-qr');
    expect(avatar.parent).toBe(qr.parent);
    expect(StyleSheet.flatten(row.props.style)).toMatchObject({ flexDirection: 'row', gap: 12 });
    for (const button of [avatar, qr]) {
      expect(StyleSheet.flatten(button.props.style)).toMatchObject({
        flex: 1,
        height: redesignLayout.ctaHeight,
        backgroundColor: redesignColors.surface,
      });
    }
    expect(order.slice(edit, edit + 4)).toEqual([
      'my-profile-edit',
      'my-profile-character',
      'my-profile-my-qr',
      'my-profile-logout',
    ]);
    await press('my-profile-character');
    expect(router.push).toHaveBeenCalledWith('/character-maker');
  });

  it('영어 프로필 버튼도 My Avatar를 쓴다', async () => {
    useLanguageStore.setState({ language: 'en' });
    await render(<ProfileRoute />, { wrapper: Wrapper });
    expect(screen.getByTestId('my-profile-character')).toHaveTextContent('My Avatar');
  });

  it('핸들러를 안 넘긴 화면(내 프로필 외 쓰임)에는 그리지 않는다', async () => {
    await render(<MyProfileScreen onBack={jest.fn()} onOpenMyQr={jest.fn()} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByTestId('my-profile-character')).toBeNull();
  });
});

describe('탭과 선택', () => {
  it('고른 탭의 타일만 마운트한다', async () => {
    await renderMaker();
    expect(screen.queryByTestId('character-skin-0')).not.toBeNull();
    expect(screen.queryByTestId('character-option-hair-bob')).toBeNull();

    await press('character-tab-hair');
    expect(screen.queryByTestId('character-skin-0')).toBeNull();
    expect(screen.queryByTestId('character-option-hair-bob')).not.toBeNull();

    await press('character-tab-presets');
    expect(screen.queryByTestId('character-preset-7')).not.toBeNull();
  });

  it('옵션을 고르면 조합이 바뀌고 표시가 옮겨 간다', async () => {
    await renderMaker();
    await press('character-tab-hair');
    expect(selected('character-option-hair-bob')).toBe(true);

    await press('character-option-hair-afro');
    expect(selected('character-option-hair-afro')).toBe(true);
    expect(selected('character-option-hair-bob')).toBe(false);
  });

  it('눈동자 색을 고를 수 없는 눈매면 안내를 보여 준다', async () => {
    await renderMaker();
    expect(screen.queryByTestId('character-no-iris')).not.toBeNull();
    await press('character-option-eye-soft');
    expect(screen.queryByTestId('character-no-iris')).toBeNull();
    expect(screen.queryByTestId('character-iris-0')).not.toBeNull();
  });

  it('새 눈매마다 눈동자 색 줄이 그 눈의 설정을 따른다', async () => {
    await renderMaker();
    for (const [id, hasIris] of [
      ['big', true],
      ['droopy', true],
      ['cat', true],
      ['smile', false],
      ['lashes', true],
    ] as const) {
      await press(`character-option-eye-${id}`);
      expect(selected(`character-option-eye-${id}`)).toBe(true);
      expect(screen.queryByTestId('character-no-iris') === null).toBe(hasIris);
      expect(screen.queryByTestId('character-iris-0') !== null).toBe(hasIris);
    }
  });
});

describe('시안 자르기와 배치', () => {
  const tileGrid = (testID: string) =>
    within(screen.getByTestId(testID)).getByTestId('pixel-grid').props.grid;

  it('눈 · 머리 · 옷 썸네일은 시안과 같은 줄을 보여 준다', async () => {
    await renderMaker();
    expect(tileGrid('character-option-eye-soft')).toEqual(
      compose({ ...DEFAULT_RECIPE, eye: 'soft' }).slice(5, 19),
    );

    await press('character-tab-hair');
    expect(tileGrid('character-option-hair-afro')).toEqual(
      compose({ ...DEFAULT_RECIPE, hair: 'afro' }).slice(0, 24),
    );

    await press('character-tab-outfit');
    const outfit = 'character-option-outfit-';
    const first = screen.getAllByTestId(new RegExp(`^${outfit}`))[0].props.testID as string;
    expect(tileGrid(first)).toEqual(
      compose({ ...DEFAULT_RECIPE, outfit: first.slice(outfit.length) as never }).slice(14, 49),
    );
  });

  it('전신은 시안의 sh - 51 줄에, 얼굴 크롭은 위 24줄로 그린다', async () => {
    await render(
      <CharacterPreview recipe={{ ...DEFAULT_RECIPE }} width={300} height={400} animate={false} />,
    );
    const cell = snapCell(400 / 53);
    const figure = screen.getByTestId('character-figure');
    expect(figure.props.grid).toEqual(compose(DEFAULT_RECIPE));
    expect(StyleSheet.flatten(figure.parent?.props.style).top).toBeCloseTo(
      (Math.ceil(400 / cell) - 51) * cell,
      5,
    );
    const inset = within(screen.getByTestId('character-head-inset')).getByTestId('pixel-grid');
    expect(inset.props.grid).toEqual(compose(DEFAULT_RECIPE).slice(0, 24));
    expect(inset.props.grid[0]).toHaveLength(GRID_WIDTH);
  });
});

describe('고양이 미리보기 (2026-11-15)', () => {
  afterEach(() => jest.useRealTimers());

  it('발 아래 외곽선 줄이 바닥 첫 줄에 걸치고, 움직일 때만 꼬리를 흔든다', async () => {
    jest.useFakeTimers();
    const { rerender } = await render(
      <CatPreview look={DEFAULT_CAT} tile={2} width={343} height={300} animate />,
    );
    const figure = () => screen.getByTestId('character-figure');
    const stage = screen.getByTestId('character-preview');
    const floorTop = StyleSheet.flatten((stage.children[0] as typeof stage).props.style).top;
    const figureTop = StyleSheet.flatten(figure().parent?.props.style).top;
    expect(Number(floorTop) - Number(figureTop)).toBeCloseTo(
      (CAT_FLOOR + 1) * figure().props.cell,
      5,
    );

    expect(figure().props.grid).toBe(renderCatFrame('sit_idle_A', DEFAULT_CAT));
    await act(async () => jest.advanceTimersByTime(240));
    expect(figure().props.grid).toBe(renderCatFrame('sit_idle_B', DEFAULT_CAT));

    // 동작 줄이기 · 화면 밖이면 앉은 그림 그대로
    await rerender(
      <CatPreview look={DEFAULT_CAT} tile={2} width={343} height={300} animate={false} />,
    );
    await act(async () => jest.advanceTimersByTime(5_000));
    expect(figure().props.grid).toBe(renderCatFrame('sit_idle_A', DEFAULT_CAT));
  });
});

describe('폰 배치', () => {
  const optionsHeight = (screenHeight: number, topInset: number, bottomInset: number) => {
    const preview = previewHeightFor({ screenHeight, topInset, bottomInset });
    return screenHeight - topInset - bottomInset - 52 - 52 - 65 - preview;
  };

  it.each([
    [852, 59, 34],
    [800, 24, 0],
    [667, 20, 0],
  ])('%d pt 화면에서 고르는 영역을 먼저 확보한다 (%d/%d)', (h, top, bottom) => {
    expect(optionsHeight(h, top, bottom)).toBeGreaterThanOrEqual(240);
  });

  it('아주 작은 화면에서도 미리보기가 사라지지 않는다', () => {
    expect(previewHeightFor({ screenHeight: 568, topInset: 20, bottomInset: 0 })).toBe(160);
  });

  it('색은 8개여도 한 줄에 둔다', async () => {
    await renderMaker();
    await press('character-tab-hair');
    const row = screen.getByTestId('character-hair-color-0').parent;
    expect(StyleSheet.flatten(row?.props.style).flexWrap).toBeUndefined();
  });

  it('긴 문구는 줄바꿈이나 말줄임 없이 줄여서 넣는다', async () => {
    useLanguageStore.setState({ language: 'en' });
    await renderMaker();
    for (const label of ['Background']) {
      expect(screen.getByText(label).props).toMatchObject({
        numberOfLines: 1,
        adjustsFontSizeToFit: true,
        maxFontSizeMultiplier: 1.3,
      });
    }
  });
});

describe('저장', () => {
  it('저장한 적이 없으면 기본 모습 그대로도 저장할 수 있다', async () => {
    clearCharacterStorage();
    await renderMaker();
    expect(screen.getByTestId('character-save').props.accessibilityState?.disabled).toBe(false);
    await press('character-save');
    expect(loadCharacterRecipe('u_jun')).toEqual(DEFAULT_RECIPE);
  });

  it('저장값이 깨져 있으면 기본 모습으로 연다', async () => {
    createMMKV({ id: 'binu.pixel-character' }).set('recipe.v1.u_jun', 'not-json');
    expect(loadCharacterRecipe('u_jun')).toBeNull();
    await renderMaker();
    await press('character-tab-hair');
    expect(selected(`character-option-hair-${DEFAULT_RECIPE.hair}`)).toBe(true);
  });

  it('저장하면 계정별로 복원된다', async () => {
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-mohawk');
    await press('character-save');
    expect(loadCharacterRecipe('u_jun')?.hair).toBe('mohawk');
    expect(loadCharacterRecipe('u_other')?.hair).toBe(DEFAULT_RECIPE.hair);
    await screen.unmount();

    await renderMaker();
    await press('character-tab-hair');
    expect(selected('character-option-hair-mohawk')).toBe(true);
    await screen.unmount();

    useAuthStore.setState({ username: 'u_other' });
    await renderMaker();
    await press('character-tab-hair');
    expect(selected('character-option-hair-mohawk')).toBe(false);
  });

  it('저장하지 않은 변경이 있으면 나가기 전에 묻는다', async () => {
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-afro');
    await press('character-back');
    expect(router.back).not.toHaveBeenCalled();
    await pressAlert('나가기');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('변경이 없으면 바로 나간다', async () => {
    await renderMaker();
    await press('character-back');
    expect(alertSpy).not.toHaveBeenCalled();
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('저장은 프로필 사진을 건드리지 않는다', async () => {
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-afro');
    await press('character-save');
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });
});

describe('아바타 이름과 헤더', () => {
  it.each([
    ['ko', '내 아바타', '프로필로 설정'],
    ['en', 'My Avatar', 'Set as profile'],
  ] as const)(
    '%s 이름과 스위치를 보여 주고 예전 동작 버튼은 없앤다',
    async (language, title, label) => {
      useLanguageStore.setState({ language });
      await renderMaker();
      // 한국어는 받은 캐릭터 탭 이름도 '내 아바타' 다 (2026-11-12)
      expect(screen.getAllByText(title).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByTestId('character-tab-coshow')).toHaveTextContent(
        language === 'ko' ? '내 아바타' : 'My Avatars',
      );
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.getByRole('switch', { name: label }).props.testID).toBe(SWITCH);
      expect(screen.queryByTestId('character-use-photo')).toBeNull();
      expect(screen.queryByTestId('character-restore-photo')).toBeNull();
      expect(screen.queryByText(language === 'ko' ? /^단발 ·/ : /^Bob ·/)).toBeNull();
      const save = StyleSheet.flatten(screen.getByTestId('character-save').props.style);
      expect(save.alignSelf).toBe('stretch');
    },
  );

  it.each([
    ['ios', false],
    ['ios', true],
    ['android', false],
    ['android', true],
  ] as const)(
    '%s에서 설정과 같은 토글 색과 44pt 터치 영역을 유지한다: %s',
    async (platform, on) => {
      const os = jest.replaceProperty(Platform, 'OS', platform);
      try {
        if (on) startOn();
        await renderMaker();
        const control = screen.getByTestId(SWITCH);
        const style = StyleSheet.flatten(control.props.style);
        expect(style.backgroundColor).toBe(on ? dsColor.primary.p300 : dsColor.neutral.n600);
        expect(style.transform).toEqual([{ scale: 0.8 }]);
        expect((style.width + control.props.hitSlop * 2) * 0.8).toBeGreaterThanOrEqual(44);
        expect((style.height + control.props.hitSlop * 2) * 0.8).toBeGreaterThanOrEqual(44);
        expect(StyleSheet.flatten(control.parent?.props.style).minHeight).toBeGreaterThanOrEqual(
          44,
        );
      } finally {
        os.restore();
      }
    },
  );

  it('토글을 직접 누르면 프로필 사진을 설정하고 다시 누르면 해제한다', async () => {
    await renderMaker();
    await fireEvent.press(screen.getByTestId(SWITCH));
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(true);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId(SWITCH));
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(false);
    expect(mockDeleteImage).toHaveBeenCalledTimes(1);
  });
});

describe('프로필 사진 스위치 켜기', () => {
  it('원래 사진이 없으면 묻지 않고 화면의 PNG를 올리고 조합을 저장한다', async () => {
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-afro');
    await toggle(true);
    await waitFor(() => expect(switchValue()).toBe(true));
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    const png = renderCharacterPng({ ...DEFAULT_RECIPE, hair: 'afro' });
    expect(mockWrite.mock.calls[0][1]).toBe(toBase64(png));
    expect(mockUpload.mock.calls[0][0]).toMatchObject({
      mimeType: 'image/png',
      fileSize: png.length,
    });
    expect(loadCharacterRecipe('u_jun')?.hair).toBe('afro');
    expect(loadOriginalPhoto('u_jun')).toEqual({ url: null });
    expect(useToastStore.getState().current).toBe('아바타를 저장했어요.');
  });

  it('원래 사진이 있으면 먼저 보관하고 확인창 없이 교체한다', async () => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(switchValue()).toBe(true));
    expect(createDownloadResumable).toHaveBeenCalledWith(
      expect.stringContaining(PHOTO_URL),
      pendingUri(),
    );
    expect(mockMove).toHaveBeenCalledWith({ from: pendingUri(), to: BACKUP });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(loadOriginalPhoto('u_jun')).toEqual({ url: PHOTO_URL });
  });

  it.each([true, false])('백업 실패 때 계속하기 %s 를 선택한다', async (proceed) => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    backupOnDisk = true;
    mockDownload.mockResolvedValueOnce({ status: 404 });
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(lastAlertBody()).toContain('보관하지 못해서');
    expect(switchValue()).toBe(true);
    expect(switchDisabled()).toBe(true);
    expect(mockUpload).not.toHaveBeenCalled();
    await pressAlert(proceed ? '그래도 바꾸기' : '취소');
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(proceed);
    expect(mockUpload).toHaveBeenCalledTimes(proceed ? 1 : 0);
    expect(mockMove).not.toHaveBeenCalled();
    if (proceed) {
      expect(loadOriginalPhoto('u_jun')).toEqual({ url: PHOTO_URL });
      expect(mockDelete).toHaveBeenCalledWith(BACKUP, { idempotent: true });
      backupOnDisk = false;
      await toggle(false);
      await waitFor(() => expect(lastAlertBody()).toContain('이 기기에 없어요'));
      expect(mockDeleteImage).not.toHaveBeenCalled();
    }
  });

  it('다른 곳에서 바꾼 새 사진은 꺼짐으로 읽고 다음 켜기에서 새로 보관한다', async () => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    saveCharacterPhotoUrl('u_jun', EARLIER_CHARACTER_URL);
    saveOriginalPhoto('u_jun', { url: '/old.jpg' });
    backupOnDisk = true;
    await renderMaker();
    expect(switchValue()).toBe(false);
    await toggle(true);
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(createDownloadResumable).toHaveBeenCalledWith(
      expect.stringContaining(PHOTO_URL),
      pendingUri(),
    );
    expect(loadOriginalPhoto('u_jun')).toEqual({ url: PHOTO_URL });
  });

  it.each([undefined, { profile_image_url: PHOTO_URL }])(
    '사진 상태를 모르면 스위치를 막는다: %s',
    async (me) => {
      mockMe.current = me;
      mockFetching.current = me !== undefined;
      await renderMaker();
      expect(switchDisabled()).toBe(true);
      await toggle(true);
      expect(mockUpload).not.toHaveBeenCalled();
    },
  );

  it('실패하면 스위치를 되돌리고 원본과 저장 조합을 유지하며 재시도한다', async () => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    backupOnDisk = true;
    mockUpload.mockResolvedValueOnce({ kind: 'failure', message: '서버 오류' });
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-afro');
    await toggle(true);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(lastAlertBody()).toBe('서버 오류');
    expect(switchValue()).toBe(false);
    expect(loadCharacterRecipe('u_jun')?.hair).toBe(DEFAULT_RECIPE.hair);
    expect(mockMove).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith(pendingUri(), { idempotent: true });
    expect(mockDelete).not.toHaveBeenCalledWith(BACKUP, { idempotent: true });
    await press('character-option-hair-mohawk');
    await press('character-save');
    await pressAlert('다시 시도');
    await waitFor(() => expect(switchValue()).toBe(true));
    expect(loadCharacterRecipe('u_jun')?.hair).toBe('mohawk');
  });
});

function startOn(originalUrl: string | null = PHOTO_URL, backup = true) {
  mockMe.current = { profile_image_url: UPLOADED.response.profile_image_url };
  saveCharacterPhotoUrl('u_jun', UPLOADED.response.profile_image_url);
  saveOriginalPhoto('u_jun', { url: originalUrl });
  backupOnDisk = backup;
}

describe('프로필 사진 스위치 끄기', () => {
  it('원본을 같은 업로드 훅으로 복구하고 백업을 지운다', async () => {
    startOn();
    mockUpload.mockResolvedValueOnce({
      kind: 'success',
      response: { profile_image_url: '/restored.jpg' },
    });
    await renderMaker();
    expect(switchValue()).toBe(true);
    await toggle(false);
    await waitFor(() => expect(switchValue()).toBe(false));
    expect(mockUpload).toHaveBeenCalledWith({
      uri: BACKUP,
      mimeType: 'image/jpeg',
      fileName: 'profile-photo-backup.jpg',
    });
    expect(mockDelete).toHaveBeenCalledWith(BACKUP, { idempotent: true });
    expect(loadOriginalPhoto('u_jun')).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    '원래 사진이 없었으면 사진 삭제 훅으로 되돌린다: 남은 파일 %s',
    async (staleBackup) => {
      startOn(null, staleBackup);
      await renderMaker();
      await toggle(false);
      await waitFor(() => expect(switchValue()).toBe(false));
      expect(mockDeleteImage).toHaveBeenCalledTimes(1);
      expect(mockUpload).not.toHaveBeenCalled();
      expect(loadOriginalPhoto('u_jun')).toBeNull();
      expect(queryClient.getQueryData(profileKeys.me())).toMatchObject({ profile_image_url: null });
    },
  );

  it('처음에 사진이 없던 사용자가 켰다가 끌 수 있다', async () => {
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(true);
    await toggle(false);
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(false);
    expect(mockDeleteImage).toHaveBeenCalledTimes(1);
  });

  it('원본 기록은 있지만 파일이 없으면 켜진 채로 기기에 없다고 알린다', async () => {
    startOn(PHOTO_URL, false);
    await renderMaker();
    await toggle(false);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(lastAlertBody()).toBe('이전 사진이 이 기기에 없어요.');
    expect(switchValue()).toBe(true);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it.each([true, false])('복구 또는 삭제 실패 시 스위치를 되돌린다: 백업 %s', async (backup) => {
    startOn(backup ? PHOTO_URL : null, backup);
    (backup ? mockUpload : mockDeleteImage).mockResolvedValueOnce({
      kind: 'failure',
      message: '복구 실패',
    });
    await renderMaker();
    await toggle(false);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(lastAlertBody()).toBe('복구 실패');
    expect(switchValue()).toBe(true);
    expect(loadCharacterPhotoUrl('u_jun')).toBe(UPLOADED.response.profile_image_url);
    expect(mockDelete).not.toHaveBeenCalledWith(BACKUP, { idempotent: true });
    await pressAlert('다시 시도');
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(false);
  });
});

describe('켜진 상태의 저장과 업로드 잠금', () => {
  it('저장하면 현재 아바타를 다시 올리고 백업은 건드리지 않는다', async () => {
    startOn();
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-afro');
    await press('character-save');
    await waitFor(() => expect(loadCharacterRecipe('u_jun')?.hair).toBe('afro'));
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockWrite.mock.calls[0][1]).toBe(
      toBase64(renderCharacterPng({ ...DEFAULT_RECIPE, hair: 'afro' })),
    );
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalledWith(BACKUP, { idempotent: true });
    expect(loadOriginalPhoto('u_jun')).toEqual({ url: PHOTO_URL });
  });

  it.each(['face', 'hair', 'outfit', 'background', 'presets'])(
    '%s 옵션과 저장은 업로드 중에 막혀 완료된 업로드가 새 저장값을 덮지 않는다',
    async (tab) => {
      let finish: (value: unknown) => void = () => undefined;
      mockUpload.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await renderMaker();
      await press(`character-tab-${tab}`);
      await toggle(true);
      await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
      expect(switchValue()).toBe(true);
      expect(switchDisabled()).toBe(true);
      for (const control of screen
        .getAllByRole('button')
        .filter((b) =>
          /character-(option|skin|blush|iris|hair-color|cloth|tile|preset|random|save)/.test(
            b.props.testID,
          ),
        )) {
        expect(control).toBeDisabled();
        await fireEvent.press(control);
      }
      await toggle(true);
      expect(mockUpload).toHaveBeenCalledTimes(1);
      expect(loadCharacterRecipe('u_jun')).toEqual(DEFAULT_RECIPE);
      await act(async () => {
        finish(UPLOADED);
      });
      await waitFor(() => expect(switchDisabled()).toBe(false));
      await press('character-tab-hair');
      await press('character-option-hair-mohawk');
      await press('character-save');
      await waitFor(() => expect(loadCharacterRecipe('u_jun')?.hair).toBe('mohawk'));
    },
  );

  it('켜진 상태면 저장한 모습 그대로도 다시 올릴 수 있다', async () => {
    startOn();
    await renderMaker();
    expect(screen.getByTestId('character-save')).not.toBeDisabled();
    await press('character-save');
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('열린 화면에서 다른 곳의 사진 변경을 받으면 스위치가 꺼진다', async () => {
    startOn();
    await renderMaker();
    await act(async () => {
      queryClient.setQueryData(profileKeys.me(), { profile_image_url: '/new-original.jpg' });
    });
    expect(switchValue()).toBe(false);
    await toggle(true);
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(createDownloadResumable).toHaveBeenCalledWith(
      expect.stringContaining('/new-original.jpg'),
      pendingUri(),
    );
    expect(loadOriginalPhoto('u_jun')).toEqual({ url: '/new-original.jpg' });
  });

  it('보관을 기다리는 중에도 조합과 저장을 잠근다', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockDownload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mockMe.current = { profile_image_url: PHOTO_URL };
    await renderMaker();
    await toggle(true);
    expect(screen.getByTestId('character-skin-1')).toBeDisabled();
    expect(screen.getByTestId('character-save')).toBeDisabled();
    await screen.unmount();
    await act(async () => {
      finish({ status: 200 });
    });
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith(pendingUri(), { idempotent: true });
  });
});

describe('미확인 업로드 복구', () => {
  it.each([true, false])('응답을 잃어도 /me로 아바타를 확인한다: 백업 %s', async (original) => {
    mockMe.current = { profile_image_url: original ? PHOTO_URL : null };
    mockUpload.mockResolvedValueOnce({ kind: 'failure', message: '연결 끊김' });
    mockRefetch.mockResolvedValueOnce({
      isSuccess: true,
      data: { profile_image_url: UPLOADED.response.profile_image_url },
    });
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(loadCharacterPhotoUrl('u_jun')).toBe(UPLOADED.response.profile_image_url);
    expect(loadPendingCharacterPhoto('u_jun')).toBeNull();
    expect(switchValue()).toBe(true);
    if (original) expect(mockMove).toHaveBeenCalledWith({ from: pendingUri(), to: BACKUP });
  });

  it.each([true, false])(
    '응답과 /me가 모두 끊겨도 재입장 후 백업을 덮지 않는다: 백업 %s',
    async (original) => {
      mockMe.current = { profile_image_url: original ? PHOTO_URL : null };
      mockUpload.mockResolvedValueOnce({ kind: 'failure', message: '연결 끊김' });
      mockRefetch.mockResolvedValueOnce({ isSuccess: false });
      await renderMaker();
      await toggle(true);
      await waitFor(() => expect(alertSpy).toHaveBeenCalled());
      const pending = loadPendingCharacterPhoto('u_jun');
      expect(pending).toMatchObject({
        previousUrl: original ? PHOTO_URL : null,
        replacesOriginal: true,
      });
      expect(switchDisabled()).toBe(true);
      expect(mockMove).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalledWith(pending?.backupUri, { idempotent: true });
      const downloadsBefore = mockDownload.mock.calls.length;
      await screen.unmount();
      queryClient.clear();
      mockMe.current = { profile_image_url: UPLOADED.response.profile_image_url };
      mockRefetch.mockResolvedValueOnce({ isSuccess: true, data: mockMe.current });
      await renderMaker();
      await waitFor(() => expect(switchDisabled()).toBe(false));
      expect(switchValue()).toBe(true);
      expect(loadPendingCharacterPhoto('u_jun')).toBeNull();
      expect(mockDownload).toHaveBeenCalledTimes(downloadsBefore);
      await press('character-tab-hair');
      await press('character-option-hair-afro');
      await press('character-save');
      await waitFor(() => expect(loadCharacterRecipe('u_jun')?.hair).toBe('afro'));
      expect(mockDownload).toHaveBeenCalledTimes(downloadsBefore);
      expect(loadOriginalPhoto('u_jun')).toEqual({ url: original ? PHOTO_URL : null });
    },
  );

  it('켜진 상태의 저장도 결과가 불확실하면 기록하고 기존 원본을 유지한다', async () => {
    startOn();
    mockUpload.mockResolvedValueOnce({ kind: 'failure', message: '연결 끊김' });
    mockRefetch.mockResolvedValueOnce({ isSuccess: false });
    await renderMaker();
    await press('character-tab-hair');
    await press('character-option-hair-afro');
    await press('character-save');
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(loadPendingCharacterPhoto('u_jun')).toMatchObject({
      replacesOriginal: false,
      backupUri: null,
    });
    await screen.unmount();
    queryClient.clear();
    mockMe.current = { profile_image_url: '/avatar-v3.jpg' };
    mockRefetch.mockResolvedValueOnce({ isSuccess: true, data: mockMe.current });
    await renderMaker();
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(true);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockMove).not.toHaveBeenCalled();
    expect(loadOriginalPhoto('u_jun')).toEqual({ url: PHOTO_URL });
    expect(mockDelete).not.toHaveBeenCalledWith(BACKUP, { idempotent: true });
  });

  it('확인이 계속 실패하면 재시도에서도 원본 백업을 받거나 덮지 않는다', async () => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    mockUpload.mockResolvedValueOnce({ kind: 'failure', message: '연결 끊김' });
    mockRefetch.mockResolvedValue({ isSuccess: false });
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    await pressAlert('다시 시도');
    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(2));
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockMove).not.toHaveBeenCalled();
    expect(loadPendingCharacterPhoto('u_jun')).not.toBeNull();
  });

  it('서버 사진이 그대로면 임시 백업만 지우고 이후 새 사진을 보관한다', async () => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    mockUpload.mockResolvedValueOnce({ kind: 'failure', message: '연결 끊김' });
    mockRefetch.mockRejectedValueOnce(new Error('오프라인'));
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const firstPending = pendingUri();
    await screen.unmount();
    mockRefetch.mockResolvedValueOnce({ isSuccess: true, data: mockMe.current });
    await renderMaker();
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(switchValue()).toBe(false);
    expect(mockDelete).toHaveBeenCalledWith(firstPending, { idempotent: true });
    expect(mockMove).not.toHaveBeenCalled();
    await toggle(true);
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(mockDownload).toHaveBeenCalledTimes(2);
    expect(pendingUri()).not.toBe(firstPending);
  });

  it('이전 미확인 업로드를 확인해도 이후 저장한 조합을 덮지 않는다', async () => {
    savePendingCharacterPhoto('u_jun', {
      previousUrl: null,
      originalUrl: null,
      replacesOriginal: true,
      backupUri: null,
    });
    saveCharacterRecipe('u_jun', { ...DEFAULT_RECIPE, hair: 'mohawk' });
    mockRefetch.mockResolvedValueOnce({
      isSuccess: true,
      data: { profile_image_url: UPLOADED.response.profile_image_url },
    });
    await renderMaker();
    await waitFor(() => expect(switchDisabled()).toBe(false));
    expect(loadCharacterRecipe('u_jun')?.hair).toBe('mohawk');
  });
});

describe('계정 전환 전체 삭제', () => {
  it('전체 삭제가 다운로드와 겹쳐도 사진을 바꾸거나 기록을 되살리지 않는다', async () => {
    mockMe.current = { profile_image_url: PHOTO_URL };
    mockDownload.mockImplementationOnce(() => new Promise(() => undefined));
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1));
    await act(async () => {
      await clearAllCharacterData();
    });
    expect(mockCancelDownload).toHaveBeenCalledTimes(1);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(loadOriginalPhoto('u_jun')).toBeNull();
    expect(loadPendingCharacterPhoto('u_jun')).toBeNull();
  });

  it('전체 삭제 뒤 늦은 업로드 응답도 저장값을 되살리지 않는다', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockUpload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderMaker();
    await toggle(true);
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
    await act(async () => {
      await clearAllCharacterData();
      finish(UPLOADED);
    });
    expect(loadCharacterRecipe('u_jun')).toBeNull();
    expect(loadCharacterPhotoUrl('u_jun')).toBeNull();
    expect(loadPendingCharacterPhoto('u_jun')).toBeNull();
  });

  it('조합 · 캐릭터 주소 · 보관 사진을 전부 지우고 다른 파일은 남긴다', async () => {
    saveCharacterPhotoUrl('u_jun', PHOTO_URL);
    saveOriginalPhoto('u_jun', { url: PHOTO_URL });
    savePendingCharacterPhoto('u_jun', {
      previousUrl: PHOTO_URL,
      originalUrl: PHOTO_URL,
      replacesOriginal: true,
      backupUri: null,
    });
    mockReadDir.mockResolvedValueOnce([
      'profile-photo-backup-u_jun.jpg',
      'profile-photo-backup-u_old.pending.jpg',
      'other.db',
    ]);
    await clearAllCharacterData();
    expect(loadCharacterRecipe('u_jun')).toBeNull();
    expect(loadCharacterPhotoUrl('u_jun')).toBeNull();
    expect(loadOriginalPhoto('u_jun')).toBeNull();
    expect(loadPendingCharacterPhoto('u_jun')).toBeNull();
    expect(mockDelete).toHaveBeenCalledWith(BACKUP, { idempotent: true });
    expect(mockDelete).toHaveBeenCalledWith('file:///docs/profile-photo-backup-u_old.pending.jpg', {
      idempotent: true,
    });
    expect(mockDelete).not.toHaveBeenCalledWith('file:///docs/other.db', { idempotent: true });
  });
});

describe('이벤트(CO-SHOW) 캐릭터를 쓰는 중 (2026-11-12)', () => {
  const PACK = {
    v: 1 as const,
    id: 'evt1',
    skin: '#f3c6a5',
    hair: '#1d1d22',
    hairFront: [[4, 1, '#1d1d22'] as [number, number, string]],
    hairBack: [],
    torso: Array.from({ length: 4 }, () => Array<string>(6).fill('#00dcb0')),
    sleeve: ['#00dcb0', '#00dcb0', '#f3c6a5', '#f3c6a5'],
    leg: ['#4585be', '#4585be', '#4585be'],
    shoe: '#fafdff',
  };

  it('내 아바타 탭이 맨 앞이고 그 탭부터 열린다, 랜덤 조합은 숨긴다', async () => {
    saveCharacterRecipe('u_jun', { ...DEFAULT_RECIPE, chibi: PACK });
    await renderMaker();
    const tabs = screen.getAllByRole('tab').map((n) => n.props.testID);
    expect(tabs[0]).toBe('character-tab-coshow');
    expect(selected('character-tab-coshow')).toBe(true);
    expect(screen.queryByTestId('character-random')).toBeNull();
  });

  it('꾸미기 탭은 잠기고 누르면 안내만 한다', async () => {
    saveCharacterRecipe('u_jun', { ...DEFAULT_RECIPE, chibi: PACK });
    await renderMaker();
    for (const id of ['face', 'hair', 'outfit', 'background', 'presets']) {
      // 누르면 안내를 띄워야 해서 막지는 않고 흐리게만 한다
      const style = StyleSheet.flatten(screen.getByTestId(`character-tab-${id}`).props.style);
      expect(style.opacity).toBe(0.35);
    }
    press('character-tab-hair');
    expect(selected('character-tab-hair')).toBe(false);
    expect(useToastStore.getState().current).toBe('이벤트 아바타는 커스텀할 수 없습니다');
  });

  it('고양이 카드를 고르면 고양이가 되고 털 색 · 눈 색 · 무늬를 꾸밀 수 있다 (2026-11-15)', async () => {
    await renderMaker();
    await press('character-tab-coshow');
    await press('coshow-pick-cat');
    expect(selected('coshow-pick-cat')).toBe(true);
    expect(selected('coshow-pick-own')).toBe(false);
    // 미리보기 · 프로필 사진 자리는 앉은 고양이, 바탕은 고른 타일
    expect(screen.getByTestId('character-figure').props.grid).toBe(
      renderCatFrame('sit_idle_A', DEFAULT_CAT),
    );
    const inset = within(screen.getByTestId('character-head-inset')).getByTestId('pixel-grid');
    expect(inset.props.grid).toEqual(catPhotoGrid(DEFAULT_CAT));

    // 옷 · 추천 탭은 숨기고, 머리 탭은 '무늬'
    const tabs = screen.getAllByRole('tab').map((n) => n.props.testID);
    expect(tabs).toEqual([
      'character-tab-coshow',
      'character-tab-face',
      'character-tab-hair',
      'character-tab-background',
    ]);
    expect(screen.getByTestId('character-tab-hair')).toHaveTextContent('무늬');

    // 얼굴 탭: 털 색 7 · 눈 색 5, 사람 피부 · 블러셔는 없다
    await press('character-tab-face');
    expect(screen.queryByTestId('character-skin-0')).toBeNull();
    expect(screen.queryByTestId('character-blush-0')).toBeNull();
    expect(screen.getAllByTestId(/^character-cat-fur-/)).toHaveLength(7);
    expect(screen.getAllByTestId(/^character-cat-iris-/)).toHaveLength(5);
    await press('character-cat-fur-3');
    await press('character-cat-iris-2');
    expect(selected('character-cat-iris-2')).toBe(true);

    // 무늬 탭: 썸네일은 그 무늬로 앉은 고양이
    await press('character-tab-hair');
    expect(screen.getAllByTestId(/^character-option-cat-pattern-/)).toHaveLength(4);
    const thumb = within(screen.getByTestId('character-option-cat-pattern-solid')).getByTestId(
      'pixel-grid',
    );
    expect(thumb.props.grid).toEqual(catPhotoGrid({ fur: 3, pattern: 'solid', iris: 2 }));
    await press('character-option-cat-pattern-tuxedo');
    expect(selected('character-option-cat-pattern-tuxedo')).toBe(true);

    await press('character-tab-background');
    await press('character-tile-2');

    await press('character-save');
    const saved = loadCharacterRecipe('u_jun');
    expect(saved?.cat).toEqual({ fur: 3, pattern: 'tuxedo', iris: 2 });
    expect(saved?.tile).toBe(2);
    expect(saved?.hair).toBe(DEFAULT_RECIPE.hair); // 사람 칸은 그대로 남는다(옛 앱은 이걸 그린다)

    // 랜덤 조합도 고양이와 바탕만 바꾼다
    await press('character-random');
    expect(screen.getByTestId('character-figure').props.grid[0]).toHaveLength(32);

    // 다시 사람으로
    await press('character-tab-coshow');
    await press('coshow-pick-own');
    expect(selected('coshow-pick-own')).toBe(true);
    expect(screen.getByTestId('character-figure').props.grid[0]).toHaveLength(GRID_WIDTH);
    expect(screen.getAllByRole('tab')).toHaveLength(6);
    await press('character-tab-hair');
    expect(screen.getByTestId('character-tab-hair')).toHaveTextContent('머리');
    expect(screen.queryByTestId('character-option-hair-bob')).not.toBeNull();
    await press('character-save');
    expect(loadCharacterRecipe('u_jun')?.cat).toBeUndefined();
  });

  it('내가 꾸민 캐릭터면 예전처럼 얼굴 탭부터, 랜덤 조합도 보인다', async () => {
    await renderMaker();
    expect(selected('character-tab-face')).toBe(true);
    expect(screen.getByTestId('character-random')).toBeTruthy();
  });
});
