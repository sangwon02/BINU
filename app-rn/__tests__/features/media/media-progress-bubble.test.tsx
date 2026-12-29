/**
 * 말풍선 안 진행률 링 — 통합.
 *
 * ## 이 파일이 4개 방을 어떻게 덮는가
 *
 * `NormalMediaMessageBubble` 하나가 **네 방의 인라인 미디어 말풍선 전부**다. 방마다
 * 다른 것은 이 컴포넌트에 넘기는 prop 조합뿐이라, 그 두 조합을 각각 검증한다:
 *   - 일반 1:1 / 일반 그룹 → `save` 를 주고 미리보기·원본을 그대로 그린다(자동 다운로드)
 *   - 비밀 1:1 / 비밀 그룹 → `previewOnly` + `onPressOverride` (자동 다운로드 없음,
 *     실제 받기는 `SecretMediaModal` 이 **같은 messageId 키**로 돌린다)
 *
 * 여기서 고정하는 것:
 *   1. 받는 중 → 링 + 실측 퍼센트, 복호 단계 → 불확정(퍼센트 없음)
 *   2. 완료되면 링이 사라지고 원본이 드러난다
 *   3. 비밀방 말풍선은 모달이 흘린 진행률을 **같은 키로** 그대로 본다
 *   4. 실패 → 링이 사유와 함께 남고, 다시 시도하면 새로 시작한다
 *   5. ✕ 취소 → 링이 사라지고 **자동 다운로드가 재시작하지 않는다**
 *      (이게 깨지면 ✕ 를 눌러도 즉시 다시 받아 취소가 성립하지 않는다)
 *   6. 문서 카드도 링과 단계 문구를 얻는다
 */

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

const mockDownloadNormalMedia = jest.fn();

jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: (...args: unknown[]) => mockDownloadNormalMedia(...args),
}));
jest.mock('expo-file-system', () => {
  class FileMock {
    uri: string;
    constructor(_dir: string, name: string) {
      this.uri = `file:///cache/${name}`;
    }
    delete = () => {};
    create = () => {};
    open = () => ({ writeBytes: (_b: Uint8Array) => {}, close: () => {} });
  }
  return {
    File: FileMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
  };
});
jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    Image: (props: { testID?: string; accessibilityLabel?: string }) =>
      React.createElement(View, {
        testID: props.testID,
        accessibilityLabel: props.accessibilityLabel,
      }),
  };
});
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
// 뷰어는 `expo-video` 를 정적으로 끌고 와 jest 에서 import 만으로 죽는다 — 열렸는지만 본다.
jest.mock('@/features/media/media-preview-overlay', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    MediaPreviewOverlay: (props: { visible: boolean }) =>
      props.visible ? React.createElement(View, { testID: 'media-preview-overlay' }) : null,
  };
});

// eslint-disable-next-line import/first
import { MEDIA_THUMBNAIL_FORMAT } from '@/crypto/normal/media/media';
// eslint-disable-next-line import/first
import { NormalMediaMessageBubble } from '@/features/chats/components/normal-media-message-bubble';
// eslint-disable-next-line import/first
import { mediaDownloadProgressKey } from '@/features/chats/use-normal-media-download';
// eslint-disable-next-line import/first
import { MEDIA_PROGRESS_PHASE, useMediaProgressStore } from '@/features/media/media-progress-store';

const messageId = new Uint8Array(16).fill(0x7c);
const progressKey = mediaDownloadProgressKey(messageId);

function imageBody() {
  return {
    contentType: 'image/jpeg',
    originalSize: 10_000,
    attachmentId: 'att-ring',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
    thumbnail: {
      inlineBlob: new Uint8Array([0x21, 0x33, 0x88, 0x77, 0x11, 0x02]),
      width: 1200,
      height: 1600,
      format: MEDIA_THUMBNAIL_FORMAT.thumbhash,
    },
  };
}

function docBody() {
  return {
    contentType: 'application/pdf',
    originalSize: 900_000,
    attachmentId: 'att-doc',
    digest: new Uint8Array(32).fill(1),
    mediaKey: new Uint8Array(32).fill(2),
    mediaNonce: new Uint8Array(12).fill(3),
  };
}

/** 다운로드 훅이 넘긴 콜백을 붙잡아 테스트가 단계를 직접 몰아준다. */
interface Pending {
  hooks: {
    signal: AbortSignal;
    onDownloadProgress: (p: { fraction: number; bytesDone: number; bytesTotal: number }) => void;
    onDecryptStart: () => void;
  };
  resolve: (v: { bytes: Uint8Array; contentType: string }) => void;
  reject: (e: Error) => void;
}
let pending: Pending | null = null;

beforeEach(() => {
  pending = null;
  useMediaProgressStore.getState().clearAll();
  mockDownloadNormalMedia.mockReset();
  mockDownloadNormalMedia.mockImplementation(
    (_body: unknown, _mid: unknown, hooks: Pending['hooks']) =>
      new Promise((resolve, reject) => {
        pending = { hooks, resolve, reject } as Pending;
      }),
  );
});

async function takePending(): Promise<Pending> {
  await waitFor(() => expect(pending).not.toBeNull());
  return pending as Pending;
}

describe('일반 1:1 · 일반 그룹 배선 — 받는 중 링', () => {
  it('받는 중 % → 푸는 중(불확정) → 완료 시 링이 사라진다', async () => {
    const view = await render(
      <NormalMediaMessageBubble body={imageBody()} messageId={messageId} mine />,
    );
    const p = await takePending();

    // 시작 직후엔 총 바이트를 모른다 — 불확정 링('받는 중')으로 시작한다.
    await waitFor(() => expect(view.getByTestId('normal-media-progress-ring')).toBeTruthy());
    expect(view.getByTestId('normal-media-progress-ring-label').props.children).toBe('Downloading');

    await act(async () => {
      p.hooks.onDownloadProgress({ fraction: 0.42, bytesDone: 4200, bytesTotal: 10_000 });
    });
    // 받는 중에는 링 **가운데가 ✕**(취소 가능 단계)라 퍼센트는 라벨 줄로 간다 —
    // 카톡과 같은 배치이고, 숫자를 잃지 않는 것이 규칙이다.
    expect(view.getByTestId('normal-media-progress-ring-cancel')).toBeTruthy();
    expect(view.getByTestId('normal-media-progress-ring-label').props.children).toBe(
      'Downloading 42%',
    );
    expect(view.getByText('4KB / 10KB')).toBeTruthy();

    // 복호는 통짜 AES-GCM 1회 — 퍼센트를 지어내지 않는다.
    await act(async () => {
      p.hooks.onDecryptStart();
    });
    expect(view.getByTestId('normal-media-progress-ring-label').props.children).toBe('Decrypting');
    expect(view.queryByTestId('normal-media-progress-ring-percent')).toBeNull();
    // 복호는 끊을 수 없다 — ✕ 가 내려가 있어야 한다.
    expect(view.queryByTestId('normal-media-progress-ring-cancel')).toBeNull();

    await act(async () => {
      p.resolve({ bytes: new Uint8Array([9]), contentType: 'image/jpeg' });
    });
    await waitFor(() => expect(view.queryByTestId('normal-media-progress-ring')).toBeNull());
    // 링이 사라지고 원본이 드러난다.
    expect(view.getByTestId('normal-media-image-full')).toBeTruthy();
    expect(useMediaProgressStore.getState().byKey.size).toBe(0);
  });

  it('실패하면 링이 사유와 함께 남고 [다시 시도] 로 새로 시작한다', async () => {
    const view = await render(
      <NormalMediaMessageBubble body={imageBody()} messageId={messageId} />,
    );
    const p = await takePending();
    const fail = new Error('boom');
    fail.name = 'MediaDigestMismatch';
    await act(async () => {
      p.reject(fail);
    });

    await waitFor(() =>
      expect(view.getByTestId('normal-media-progress-ring-label').props.children).toBe(
        'Downloading failed',
      ),
    );
    expect(view.getByText('Integrity check failed')).toBeTruthy();
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);

    pending = null;
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-media-progress-ring-retry'));
    });
    await waitFor(() => expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(2));
    // 재시도는 실패 표시를 지우고 처음부터 다시 돈다.
    expect(useMediaProgressStore.getState().progressOf(progressKey)?.failure).toBeUndefined();
  });

  it('✕ 취소 — 링이 사라지고 자동 다운로드가 재시작하지 않는다', async () => {
    const view = await render(
      <NormalMediaMessageBubble body={imageBody()} messageId={messageId} />,
    );
    const p = await takePending();
    await waitFor(() => expect(view.getByTestId('normal-media-progress-ring-cancel')).toBeTruthy());

    await act(async () => {
      fireEvent.press(view.getByTestId('normal-media-progress-ring-cancel'));
    });
    // 네이티브 task 를 실제로 끊었는지 — signal 이 abort 됐다.
    expect(p.hooks.signal.aborted).toBe(true);

    await act(async () => {
      p.reject(new Error('aborted'));
    });
    await waitFor(() => expect(view.queryByTestId('normal-media-progress-ring')).toBeNull());
    // ✕ 를 눌렀는데 즉시 다시 받으면 취소가 아니다 — 호출 횟수가 1 그대로여야 한다.
    expect(mockDownloadNormalMedia).toHaveBeenCalledTimes(1);
    // 실패 UI 도 뜨지 않는다(사용자가 의도한 행동이므로 오류가 아니다).
    expect(view.queryByText('Integrity check failed')).toBeNull();
  });

  it('문서 카드도 링과 단계 문구를 얻는다', async () => {
    const view = await render(
      <NormalMediaMessageBubble body={docBody()} messageId={messageId} filename="계약서.pdf" />,
    );
    // 문서는 자동으로 받지 않는다 — 탭이 시작점이다.
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(view.getByTestId('normal-media-bubble'));
    });
    const p = await takePending();
    await act(async () => {
      p.hooks.onDownloadProgress({ fraction: 0.6, bytesDone: 540_000, bytesTotal: 900_000 });
    });

    expect(view.getByTestId('normal-media-card-ring')).toBeTruthy();
    expect(view.getByText(/Downloading 60%/)).toBeTruthy();
  });
});

describe('비밀 1:1 · 비밀 그룹 배선 — 모달이 흘린 진행률을 말풍선이 본다', () => {
  it('previewOnly 말풍선은 자동으로 받지 않지만, 같은 messageId 키의 링은 그린다', async () => {
    const view = await render(
      <NormalMediaMessageBubble
        body={imageBody()}
        messageId={messageId}
        previewOnly
        onPressOverride={jest.fn()}
      />,
    );
    // 비밀방 규율 — 스레드에서는 아무것도 자동으로 받지 않는다.
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
    expect(view.queryByTestId('normal-media-progress-ring')).toBeNull();

    // SecretMediaModal 이 같은 봉투 messageId 로 받기를 시작한 상황.
    await act(async () => {
      useMediaProgressStore
        .getState()
        .start(progressKey, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.25 });
    });
    expect(view.getByTestId('normal-media-progress-ring-percent').props.children).toEqual([
      25,
      '%',
    ]);

    await act(async () => {
      useMediaProgressStore.getState().clear(progressKey);
    });
    expect(view.queryByTestId('normal-media-progress-ring')).toBeNull();
  });

  // 회귀: 진행률 엔트리를 **다운로드를 시작하지 않은** previewOnly 말풍선도 소유한다고
  // 보고 언마운트 때 무조건 `clear` 했다. 그래서 모달이 떠 있는 동안 아래 FlatList 가
  // 그 row 를 윈도우 밖으로 밀어내면(새 메시지 수신·레이아웃 변화) 전체 화면 링이
  // 영구히 증발했다 — 이후 콜백은 `update` 의 부재 가드에 막혀 되살아나지 않는다.
  it('previewOnly 말풍선이 언마운트돼도 모달이 소유한 엔트리를 지우지 않는다', async () => {
    const view = await render(
      <NormalMediaMessageBubble
        body={imageBody()}
        messageId={messageId}
        previewOnly
        onPressOverride={jest.fn()}
      />,
    );
    // SecretMediaModal 이 같은 봉투 messageId 로 받는 중.
    await act(async () => {
      useMediaProgressStore
        .getState()
        .start(progressKey, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.5 });
    });

    await act(async () => {
      view.unmount();
    });

    expect(useMediaProgressStore.getState().progressOf(progressKey)).not.toBeNull();
    useMediaProgressStore.getState().clear(progressKey);
  });

  it('언마운트하면 진행률 엔트리가 남지 않는다(누수 금지)', async () => {
    const view = await render(
      <NormalMediaMessageBubble body={imageBody()} messageId={messageId} />,
    );
    await takePending();
    expect(useMediaProgressStore.getState().byKey.size).toBe(1);
    await act(async () => {
      view.unmount();
    });
    expect(useMediaProgressStore.getState().byKey.size).toBe(0);
  });
});
