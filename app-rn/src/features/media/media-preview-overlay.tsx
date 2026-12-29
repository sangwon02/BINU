/**
 * 전체 화면 뷰어를 **필요할 때만** 로드해서 띄우는 껍데기.
 *
 * 왜 나눴나 — `media-preview-viewer` 는 `expo-video` · gesture-handler 같은 네이티브
 * 모듈을 정적으로 끌고 온다. 말풍선이 그걸 직접 import 하면 **채팅방을 여는 것만으로**
 * 전부 로드되고, jest 에서는 `expo-video` 가 import 시점에 죽어 스레드 테스트가
 * 통째로 무너진다. 그래서 실제로 뷰어를 여는 순간에만 동적 import 한다
 * (`large-video-bubble` 이 쓰던 것과 같은 규율).
 *
 * Modal 은 여기가 소유한다 — 로딩/실패 중에도 화면을 덮고 있어야 뒤의 말풍선이
 * 눌리지 않고, Android 뒤로가기(`onRequestClose`) 가 항상 닫기로 동작한다.
 */

import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { ViewerScreenLockCover } from '@/features/chats/components/screen-lock-cover';
// 뷰어 본체(media-preview-viewer)와 같은 리디자인 라임 — 로딩 스피너와 본체
// 스피너가 다른 라임이면 로드 완료 순간 색이 튄다.
import { useT } from '@/features/i18n/language-store';
import { redesignColors } from '@/theme/redesign';

import type { MediaAlbumViewerProps, MediaPreviewViewerProps } from './media-preview-viewer';
import { dsColor } from '@/theme/design-system';

type ViewerComponent = ComponentType<MediaPreviewViewerProps>;
type AlbumViewerComponent = ComponentType<MediaAlbumViewerProps>;

export interface MediaPreviewOverlayProps extends MediaPreviewViewerProps {
  visible: boolean;
  /**
   * 뷰어 모듈 로더 — 기본값은 위에서 설명한 동적 import.
   *
   * 테스트 seam 이다: jest 는 `--experimental-vm-modules` 없이는 동적 import 를 아예
   * 돌리지 못하고 **항상 reject** 시킨다("A dynamic import callback was invoked
   * without …"). 그래서 이 컴포넌트는 오랫동안 테스트가 하나도 없었고, 그 사이에
   * "두 번째 열기에서 앱이 죽는" 버그가 릴리스까지 나갔다. 주입 가능하게 두면
   * 로드 성공·실패·캐시 재사용을 전부 검증할 수 있다.
   */
  loadViewer?: () => Promise<{ MediaPreviewViewer: ViewerComponent }>;
}

/** 한 번 불러온 모듈은 앱이 사는 동안 재사용한다(두 번째 탭부터는 즉시 열린다). */
const cache: { viewer: ViewerComponent | null; album: AlbumViewerComponent | null } = {
  viewer: null,
  album: null,
};

const importViewer = () => import('./media-preview-viewer');

/**
 * 열릴 때 한 번만 뷰어 모듈을 불러온다. 성공하면 캐시에 넣어 다음부터는 즉시 그린다.
 *
 * ⚠️ `useState` 에는 반드시 **함수를 돌려주는 초기화 함수**를 넘긴다. 컴포넌트를 그대로
 * 넘기면 React 가 그것을 lazy initializer 로 보고 **즉시 호출**한다 — 즉 뷰어가 props 없이
 * 불려 `undefined` 에서 구조분해를 하다 "Cannot read property 'onClose' of undefined" 로
 * 앱이 죽는다. 캐시가 빈 첫 번째 열기는 멀쩡하고 **두 번째 열기부터** 죽어서 원인을 찾기
 * 특히 어렵다.
 */
function useLazyViewer<C>(
  visible: boolean,
  cached: () => C | null,
  load: () => Promise<C>,
  remember: (component: C) => void,
): { Viewer: C | null; failed: boolean } {
  const [Viewer, setViewer] = useState<C | null>(() => cached());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible || Viewer !== null) return;
    let cancelled = false;
    void load()
      .then((component) => {
        remember(component);
        if (!cancelled) setViewer(() => component);
      })
      .catch(() => {
        // 여기서 삼키지 않으면 unhandled rejection 이 된다. 사용자에겐 닫기만
        // 있는 오류 화면을 보여 준다 — 빈 검은 화면보다는 낫다.
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // `cached` · `remember` 는 모듈 캐시를 읽고 쓰는 고정된 함수다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, Viewer, load]);

  return { Viewer, failed };
}

/**
 * Modal 은 여기가 소유한다 — 로딩/실패 중에도 화면을 덮고 있어야 뒤의 말풍선이
 * 눌리지 않고, Android 뒤로가기(`onRequestClose`) 가 항상 닫기로 동작한다.
 */
function OverlayShell({
  onClose,
  failed,
  testID,
  children,
}: {
  onClose: () => void;
  failed: boolean;
  testID: string;
  children: ReactNode | null;
}) {
  const t = useT();
  return (
    <Modal
      visible
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
      testID={testID}
    >
      <ViewerScreenLockCover>
        {children !== null ? (
          children
        ) : (
          <View style={styles.fallback}>
            {failed ? (
              <>
                <Text style={styles.fallbackText}>
                  {t('Couldn’t open the preview.', '미리보기를 열 수 없습니다.')}
                </Text>
                <Pressable
                  onPress={onClose}
                  accessibilityRole="button"
                  accessibilityLabel={t('Close', '닫기')}
                  testID="media-preview-fallback-close"
                  style={styles.fallbackButton}
                >
                  <Text style={styles.fallbackButtonLabel}>{t('Close', '닫기')}</Text>
                </Pressable>
              </>
            ) : (
              <ActivityIndicator size="large" color={redesignColors.lime} />
            )}
          </View>
        )}
      </ViewerScreenLockCover>
    </Modal>
  );
}

export function MediaPreviewOverlay({
  visible,
  loadViewer = importViewer,
  ...viewerProps
}: MediaPreviewOverlayProps) {
  const load = useCallback(async () => (await loadViewer()).MediaPreviewViewer, [loadViewer]);
  const { Viewer, failed } = useLazyViewer<ViewerComponent>(
    visible,
    () => cache.viewer,
    load,
    (component) => {
      cache.viewer = component;
    },
  );
  if (!visible) return null;
  return (
    <OverlayShell onClose={viewerProps.onClose} failed={failed} testID="media-preview-modal">
      {Viewer !== null ? <Viewer {...viewerProps} /> : null}
    </OverlayShell>
  );
}

export interface MediaAlbumOverlayProps extends MediaAlbumViewerProps {
  visible: boolean;
  /** 테스트 seam — {@link MediaPreviewOverlayProps.loadViewer} 와 같다. */
  loadViewer?: () => Promise<{ MediaAlbumViewer: AlbumViewerComponent }>;
}

/** 여러 장 사진 묶음 뷰어(옆으로 넘겨 보기)를 띄우는 껍데기. 한 장짜리와 같은 규율이다. */
export function MediaAlbumOverlay({
  visible,
  loadViewer = importViewer,
  ...viewerProps
}: MediaAlbumOverlayProps) {
  const load = useCallback(async () => (await loadViewer()).MediaAlbumViewer, [loadViewer]);
  const { Viewer, failed } = useLazyViewer<AlbumViewerComponent>(
    visible,
    () => cache.album,
    load,
    (component) => {
      cache.album = component;
    },
  );
  if (!visible) return null;
  return (
    <OverlayShell onClose={viewerProps.onClose} failed={failed} testID="media-album-modal">
      {Viewer !== null ? <Viewer {...viewerProps} /> : null}
    </OverlayShell>
  );
}

const styles = StyleSheet.create({
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    backgroundColor: '#000000',
  },
  fallbackText: { color: '#FFFFFF', fontSize: 15 },
  fallbackButton: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: redesignColors.lime,
  },
  fallbackButtonLabel: { color: dsColor.neutral.n800, fontSize: 14, fontWeight: '700' },
});
