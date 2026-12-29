import {
  act,
  fireEvent,
  render,
  renderHook,
  type RenderResult,
} from '@testing-library/react-native';

import { LUCIDE_ICON_NAMES, type LucideIconName } from '@/components/icons/lucide-icon';
import { UI_ICON_NAMES, type UiIconName } from '@/components/icons/ui-icons';
import { AttachSheet, type AttachOption } from '@/features/chats/components/attach-sheet';
import { useAttachActions } from '@/features/chats/use-attach-actions';
import {
  pickNormalDocuments,
  pickNormalImages,
  readPickedDocument,
  readPickedImage,
} from '@/features/media/normal-media-picker';

/**
 * 첨부 메뉴의 **아이콘 계약** 가드.
 *
 * 예전엔 항목 아이콘이 이모지 문자열(📷 🎬 📄 👤 🤝 🔒)이었다. 기기·OS 마다 글리프와
 * 색이 달라 검정+라임 톤에서 혼자 튀었고, 폭이 제각각이라 라벨 시작점이 줄마다 어긋났다.
 * 지금은 아이콘 **이름**(`UiIconName`)을 넘기고 시트가 `UiIcon` 을 그린다.
 *
 * 여기서 잡으려는 것:
 *  1. 이름 매핑이 조용히 바뀌는 것 — 타입은 union 이라 오타는 컴파일에서 걸리지만,
 *     `image` 를 `camera` 로 바꾸는 것처럼 **유효한 다른 이름**으로 갈아 끼우는 건
 *     타입체크가 통과시킨다.
 *  2. `key` / `label` / 항목 순서가 바뀌는 것 — 사용자 기억과 다른 테스트
 *     (`normal-group-thread-e2ee.test.tsx` 가 `attach-video` 를 누른다)가 걸려 있다.
 *  3. 시트가 아이콘 이름을 그대로 **글자로** 그려 버리는 회귀("image" 라고 쓰인 메뉴).
 *
 * 픽커 모듈은 mock 한다. 여기서 보는 건 목록 조립뿐인데 expo-image-picker /
 * expo-contacts 는 네이티브 모듈을 끌고 오기 때문이다. `useAttachActions` 는 React
 * Query 훅을 쓰지 않으므로 QueryClientProvider 는 필요 없다(이 스위트 규율대로).
 */

const PHOTO_ASSET = { uri: 'file:///a.jpg', width: 10, height: 10 };
const DOC_ASSET = { uri: 'file:///a.pdf', name: 'a.pdf', size: 1, mimeType: 'application/pdf' };
jest.mock('@/features/media/normal-media-picker', () => ({
  pickNormalImages: jest.fn(async () => [PHOTO_ASSET]),
  readPickedImage: jest.fn(async () => ({
    bytes: new Uint8Array([1]),
    contentType: 'image/jpeg',
    originalSize: 1,
  })),
  pickNormalVideo: jest.fn(async () => null),
  // 파일은 여러 개를 고르고(2026-11-07), 보낼 차례가 된 것만 읽는다.
  pickNormalDocuments: jest.fn(async () => [DOC_ASSET]),
  readPickedDocument: jest.fn(async () => ({
    bytes: new Uint8Array([1]),
    contentType: 'application/pdf',
    originalSize: 1,
    fileName: 'a.pdf',
  })),
}));

jest.mock('@/features/chats/contact-picker', () => ({
  pickContact: jest.fn(async () => null),
}));

/**
 * 정본 매핑 — 2026-09-29 사용자 지정 이미지(전부 lucide). 사진은 라이브러리를 여니까
 * camera 가 아니라 image 다. 비밀방 바로가기만 목업 밖이라 집 세트 `lock`.
 */
const EXPECTED_ICONS: Record<string, UiIconName | LucideIconName> = {
  photo: 'photoImage',
  camera: 'camera',
  video: 'videoCamera',
  document: 'documentFiles',
  contact: 'messageSquareMore',
  friend: 'usersRound',
  'secret-shortcut': 'lock',
};

const noopDeps = {
  sendPickedFile: async () => undefined,
  sendBody: async () => undefined,
};

async function optionsWithAllItems(): Promise<AttachOption[]> {
  const view = await renderHook(() =>
    useAttachActions({
      ...noopDeps,
      onOpenFriendCard: () => undefined,
      buildSecretShortcutBody: async () => null,
    }),
  );
  const options = view.result.current.attachOptions;
  await view.unmount();
  return options;
}

describe('useAttachActions · 첨부 진행 표시', () => {
  it('고르기부터 마지막 장을 보낼 때까지 켜져 있다', async () => {
    let finishPick: (assets: (typeof PHOTO_ASSET)[]) => void = () => undefined;
    (pickNormalImages as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPick = resolve;
        }),
    );
    let finishSend: () => void = () => undefined;
    const sendPickedFile = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSend = resolve;
        }),
    );
    const view = await renderHook(() => useAttachActions({ ...noopDeps, sendPickedFile }));
    expect(view.result.current.attachRunning).toBe(false);
    await act(async () => {
      view.result.current.attachOptions.find((option) => option.key === 'photo')?.onPress();
    });
    expect(view.result.current.attachRunning).toBe(true);
    await act(async () => finishPick([PHOTO_ASSET]));
    expect(sendPickedFile).toHaveBeenCalledTimes(1);
    expect(view.result.current.attachRunning).toBe(true);
    await act(async () => finishSend());
    expect(view.result.current.attachRunning).toBe(false);
    await view.unmount();
  });
});

describe('useAttachActions · 항목 목록', () => {
  it.each([false, true])(
    '사진·문서 픽커에 비밀방 DRM 설정(%s)을 전달한다',
    async (protectWithDrm) => {
      const view = await renderHook(() => useAttachActions({ ...noopDeps, protectWithDrm }));
      await act(async () => {
        view.result.current.attachOptions.find((option) => option.key === 'photo')?.onPress();
        view.result.current.attachOptions.find((option) => option.key === 'document')?.onPress();
      });
      // 사진 · 파일 모두 최대 10개까지 고르고, 읽을 때 DRM 설정을 넘긴다.
      expect(pickNormalImages).toHaveBeenLastCalledWith(10);
      expect(readPickedImage).toHaveBeenLastCalledWith(PHOTO_ASSET, protectWithDrm);
      expect(pickNormalDocuments).toHaveBeenLastCalledWith(10);
      expect(readPickedDocument).toHaveBeenLastCalledWith(DOC_ASSET, protectWithDrm);
      await view.unmount();
    },
  );
  it('key · label · 순서를 그대로 유지한다', async () => {
    const options = await optionsWithAllItems();

    expect(options.map((o) => o.key)).toEqual([
      'camera',
      'photo',
      'video',
      'document',
      'contact',
      'friend',
      'secret-shortcut',
    ]);
    // 2026-08 "채팅 파일 추가" 목업 문구 그대로다(친구 탭·프로필과 같은 영어 규칙).
    // 'Share Secret Chat' 만 목업 밖이라 임시 문구다 — 훅 주석 참조.
    expect(options.map((o) => o.label)).toEqual([
      'Camera',
      'Photos',
      'Videos',
      'Files',
      'Contacts',
      'Share Friend',
      'Share Secret Chat',
    ]);
  });

  it('각 항목이 정해진 아이콘 이름을 쓴다', async () => {
    const options = await optionsWithAllItems();

    options.forEach((opt) => {
      expect(opt.icon).toBe(EXPECTED_ICONS[opt.key]);
    });
  });

  it('아이콘 이름이 전부 실제로 존재하는 아이콘이다', async () => {
    const options = await optionsWithAllItems();

    // 이름이 union 을 통과해도 세트에서 그 아이콘이 지워지면 런타임에 빈 칸이 나간다.
    const known = [...UI_ICON_NAMES, ...LUCIDE_ICON_NAMES] as readonly string[];
    options.forEach((opt) => {
      expect(known).toContain(opt.icon);
    });
  });

  it('이모지 문자열이 남아 있지 않다', async () => {
    const options = await optionsWithAllItems();

    // 아이콘 이름은 전부 ASCII 다. 하나라도 이모지로 되돌아가면 여기서 걸린다.
    options.forEach((opt) => {
      expect(opt.icon).toMatch(/^[a-zA-Z]+$/);
    });
  });

  it('친구 공유 · 바로가기 콜백을 안 넘기면 그 항목도 없다', async () => {
    const view = await renderHook(() => useAttachActions(noopDeps));
    const keys = view.result.current.attachOptions.map((o) => o.key);
    await view.unmount();

    // 눌러도 갈 곳 없는 카드가 나가는 걸 막는 기존 규칙이다(훅 주석 참조).
    expect(keys).toEqual(['camera', 'photo', 'video', 'document', 'contact']);
  });
});

describe('AttachSheet', () => {
  const OPTIONS: AttachOption[] = [
    { key: 'photo', icon: 'image', label: 'Photos', onPress: jest.fn() },
    { key: 'secret-shortcut', icon: 'lock', label: 'Share Secret Chat', onPress: jest.fn() },
  ];

  /**
   * iOS 는 시트가 **완전히 닫힌 뒤** 항목 동작을 실행한다(`useSheetActionLaunch`) —
   * 닫는 즉시 피커를 띄우면 iOS 가 present 요청을 조용히 버리기 때문이다. 테스트에는
   * 네이티브 해제가 없으니 `Modal` 의 `onDismiss` 를 직접 불러 그 시점을 만든다.
   */
  async function dismissSheet(view: RenderResult): Promise<void> {
    await act(async () => {
      view.getByTestId('attach-sheet-modal').props.onDismiss();
    });
  }

  it('항목마다 이름에 맞는 아이콘을 그린다', async () => {
    const view = await render(<AttachSheet visible options={OPTIONS} onClose={() => undefined} />);

    expect(view.queryByTestId('ui-icon-image')).not.toBeNull();
    expect(view.queryByTestId('ui-icon-lock')).not.toBeNull();
    // 아이콘 이름이 글자로 새어 나오면 메뉴에 "image" 라고 쓰인다.
    expect(view.queryByText('image')).toBeNull();
    expect(view.queryByText('lock')).toBeNull();
    await view.unmount();
  });

  it('testID 와 접근성 라벨을 유지한다', async () => {
    const view = await render(<AttachSheet visible options={OPTIONS} onClose={() => undefined} />);

    // 다른 스위트가 이 testID 로 항목을 누른다 — 바꾸면 그쪽이 깨진다.
    const row = view.getByTestId('attach-photo');
    expect(row.props.accessibilityLabel).toBe('Photos');
    await view.unmount();
  });

  // 이 순서가 이 시트의 iOS 버그 방지 계약이다. 예전엔 누른 자리에서 바로
  // `onPress()` 를 불렀고, 그 순간 모달이 아직 해제 중이라 아이폰에서는 사진·동영상·
  // 문서 피커가 **뜨지 않았다**(눌러도 아무 일도 안 일어남).
  it('누르면 먼저 닫고, 동작은 시트가 닫힌 뒤에 실행한다', async () => {
    const onClose = jest.fn();
    const onPress = jest.fn();
    const view = await render(
      <AttachSheet
        visible
        options={[{ key: 'photo', icon: 'image', label: 'Photos', onPress }]}
        onClose={onClose}
      />,
    );

    await act(async () => {
      fireEvent.press(view.getByTestId('attach-photo'));
    });

    expect(onClose).toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();

    await dismissSheet(view);

    expect(onPress).toHaveBeenCalled();
    await view.unmount();
  });

  // 백드롭으로 닫은 것은 아무것도 고르지 않은 것이다 — 큐에 남은 동작이 있으면
  // 다음 해제 때 엉뚱한 피커가 열린다.
  it('백드롭으로 닫으면 해제 후에도 아무 동작도 실행하지 않는다', async () => {
    const onClose = jest.fn();
    const onPress = jest.fn();
    const view = await render(
      <AttachSheet
        visible
        options={[{ key: 'photo', icon: 'image', label: 'Photos', onPress }]}
        onClose={onClose}
      />,
    );

    await act(async () => {
      fireEvent.press(view.getByLabelText('Close attachment menu'));
    });
    await dismissSheet(view);

    expect(onClose).toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
    await view.unmount();
  });

  // 목업이 정한 것: 제목 · 드래그 핸들 · 행마다 오른쪽 `+`. '취소' 줄은 없앴다
  // (닫는 길은 핸들 드래그와 시트 밖 탭 둘뿐이다).
  it('목업의 제목 · 핸들 · 행 `+` 를 그리고 취소 줄은 없다', async () => {
    const view = await render(<AttachSheet visible options={OPTIONS} onClose={() => undefined} />);

    expect(view.getByText('Add Files')).toBeTruthy();
    expect(view.getByTestId('attach-sheet-handle')).toBeTruthy();
    expect(view.getByTestId('attach-photo-plus')).toBeTruthy();
    expect(view.queryByText('취소')).toBeNull();
    await view.unmount();
  });
});
