/** 첨부를 앱 내부에서 표시하는 전체 화면 뷰어. 일반방만 저장을 허용한다. */

import { EncodingType, readAsStringAsync } from 'expo-file-system/legacy';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Pdf from 'react-native-pdf';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeInsets } from '@/theme/use-safe-insets';

import type { MediaBody } from '@/crypto/normal/media/media';
import { useViewerVideoProps } from '@/features/chats/components/screen-lock-cover';
import {
  useNormalMediaDownload,
  type NormalMediaDownloadState,
} from '@/features/chats/use-normal-media-download';
import { messageIdBytesToHex } from '@/features/chats/normal-media-body-codec';
import { translate, useT } from '@/features/i18n/language-store';
// 스레드 4종이 전부 리디자인 라임(#D8F859)으로 이행했으므로 이 뷰어의 스피너·
// 재시도 버튼도 같은 라임을 쓴다 — 레거시 `palette.binuLime`(#D6FE51)을 쓰면
// 뷰어를 닫는 순간 뒤 스레드와 라임이 두 종류로 갈라진다.
import { redesignColors } from '@/theme/redesign';

import {
  DOCUMENT_PREVIEW_KIND,
  documentPreviewKindOf,
  TEXT_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_CHARS,
} from './document-preview-kind';
import { MediaProgressRing } from './components/media-progress-ring';
import { albumPageStep } from './album-paging';
import { ViewerHeader } from './components/viewer-header';
import { describeMediaDownloadFailure } from './media-failure-message';
import { isDrmMedia } from './drm-policy';
import { shareMediaFileUri } from './media-share';
import { useMediaProgress } from './media-progress-store';
import {
  formatFileSize,
  isSaveableMedia,
  MEDIA_FILE_KIND,
  mediaFileKindOf,
  mediaFileName,
  mediaKindLabel,
  mediaSaveTargetFor,
  MEDIA_SAVE_TARGET,
} from './media-file-naming';
import { mediaImageSourceProps } from './media-image-source';
import { mediaPreviewSourceOf, type MediaPreviewSource } from './media-preview-model';
import { saveFileUriToGallery } from './normal-media-transfer';
import { dsColor } from '@/theme/design-system';

/** 두 번 탭했을 때 확대 배율 · 손가락으로 벌릴 수 있는 최대 배율. */
const DOUBLE_TAP_SCALE = 2.5;
const MAX_SCALE = 6;
/** 사진 뷰어가 지금 장 양옆으로 그려 둘 장 수. */
const ALBUM_RENDER_RANGE = 2;

export interface MediaPreviewViewerProps {
  onClose: () => void;
  contentType: string;
  /** 봉투에 실려 온 원본 파일명(없으면 MIME 으로 지어 준다). */
  filename?: string;
  /** 원본 바이트 수 — 헤더에 크기로 찍는다. */
  sizeBytes: number;
  /** 복호된 로컬 파일 uri. `state === 'ready'` 일 때만 유효. */
  localUri: string | null;
  state: NormalMediaDownloadState;
  error: Error | null;
  /** 실패 상태에서 [다시 시도]. */
  onRetry: () => void;
  /** 일반방에서만 true. 비밀방 및 이전 DRM 첨부는 저장 버튼을 표시하지 않는다. */
  allowSave?: boolean;
  /** 받기 전에 깔아 둘 흐린 미리보기(말풍선이 쓰던 것과 같은 소스). */
  preview?: MediaPreviewSource | null;
  /**
   * 진행률 스토어 키(`useNormalMediaDownload().progressKey`). 주면 스피너 대신
   * 말풍선과 **같은 링**이 뜬다 — 뷰어를 열어 둔 채로 받는 동안 단계(받는 중 → 푸는 중)와
   * 퍼센트가 그대로 이어진다. 안 주면 종전 스피너.
   */
  progressKey?: string;
  /** 보호된 작성자 미디어 — 그린 그림을 디스크 캐시에 두지 않는다(`mediaImageSourceProps`). */
  ephemeral?: boolean;
}

export function MediaPreviewViewer({
  onClose,
  contentType,
  filename,
  sizeBytes,
  localUri,
  state,
  error,
  onRetry,
  allowSave = false,
  preview = null,
  progressKey,
  ephemeral = false,
}: MediaPreviewViewerProps) {
  // ⚠️ 진행률은 **여기서 구독하지 않는다.** 이 컴포넌트가 리렌더되면 메모이즈되지 않은
  // 자식(`ZoomableImage`)이 제스처 객체를 통째로 새로 만들어 `GestureDetector` 가
  // 핸들러를 재부착하는데, 다운로드 중에는 그게 초당 최대 10번 일어난다. 링만 다시
  // 그리면 되는 자리라 구독을 잎(`ViewerProgressOverlay`)으로 내렸다.
  const t = useT();
  const kind = mediaFileKindOf(contentType);
  const title = mediaFileName({ filename, contentType });
  const ready = state === 'ready' && localUri !== null;
  const [saving, setSaving] = useState(false);
  // 동영상은 보기만 한다 (2026-10-21 · `isSaveableMedia`). DRM 은 원래부터 저장하지 않는다.
  const canSave = allowSave && !isDrmMedia(contentType) && isSaveableMedia(contentType);
  const save = async (): Promise<void> => {
    if (!canSave || !ready || localUri === null || saving) return;
    setSaving(true);
    try {
      await saveToDevice(contentType, localUri);
    } finally {
      setSaving(false);
    }
  };
  // ⚠️ 여기서 `<SafeAreaView>` 를 쓰면 안 된다 — 이 뷰어는 RN `Modal` 안에서 산다.
  // 모달은 별도 윈도우라 네이티브 SafeAreaView 가 인셋을 0 으로 재고, 그래서 헤더
  // (파일명·크기·✕)가 상태바 밑으로 파고들어 시계·배터리와 겹쳐 있었다.
  // 컨텍스트 인셋은 앱 윈도우 기준이라 정확하므로 패딩으로 직접 얹는다 — 위는
  // 헤더가 상태바를 피하게 한다.
  const insets = useSafeInsets();

  return (
    // ⚠️ RN Modal 은 별도 뷰 계층이라 앱 루트의 GestureHandlerRootView 가 닿지
    // 않는다. 여기서 한 번 더 감싸야 Android 에서 핀치 줌이 동작한다.
    <GestureHandlerRootView style={styles.root}>
      <View
        style={[styles.root, styles.viewer, { paddingTop: insets.top }]}
        testID="media-preview-viewer"
      >
        <ViewerHeader
          title={title}
          subtitle={`${mediaKindLabel(contentType)} · ${formatFileSize(sizeBytes)}`}
          onClose={onClose}
          {...(canSave && {
            save: { onPress: () => void save(), disabled: !ready || saving, saving },
          })}
          testID="media-preview"
        />

        <View style={styles.body}>
          {kind === MEDIA_FILE_KIND.image ? (
            <ZoomableImage uri={ready ? localUri : null} preview={preview} ephemeral={ephemeral} />
          ) : kind === MEDIA_FILE_KIND.video ? (
            <VideoBody uri={ready ? localUri : null} preview={preview} ephemeral={ephemeral} />
          ) : kind === MEDIA_FILE_KIND.audio ? (
            <AudioBody uri={ready ? localUri : null} />
          ) : (
            <DocumentBody
              title={title}
              contentType={contentType}
              filename={filename}
              sizeBytes={sizeBytes}
              uri={ready ? localUri : null}
            />
          )}
          {state === 'loading' || state === 'idle' ? (
            <ViewerProgressOverlay progressKey={progressKey ?? null} />
          ) : null}
          {state === 'error' ? (
            <View style={styles.statusOverlay}>
              <Text style={styles.statusText} testID="media-preview-error">
                {describeMediaDownloadFailure(error)}
              </Text>
              <Pressable
                onPress={onRetry}
                accessibilityRole="button"
                accessibilityLabel={t('Try Again', '다시 시도')}
                testID="media-preview-retry"
                style={styles.retryButton}
              >
                <Text style={styles.retryLabel}>{t('Try Again', '다시 시도')}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </GestureHandlerRootView>
  );
}

// ---------------------------------------------------------------------------
// 진행률 오버레이 (잎)
// ---------------------------------------------------------------------------

/**
 * 링만 담당하는 잎(leaf) 컴포넌트.
 *
 * 진행률 구독을 여기 가둬 두는 것이 요점이다 — 뷰어 루트에서 구독하면 1% 마다 무거운
 * 뷰어 트리 전체(줌 제스처·PDF·비디오)가 다시 그려진다. 스토어 갱신이 잦은 값일수록
 * 구독 지점을 잎으로 내린다(`media-progress-store` 의 "리렌더 규율").
 *
 * 엔트리가 없으면(스토어를 안 거친 경로) 예전 스피너로 떨어진다.
 */
function ViewerProgressOverlay({ progressKey }: { progressKey: string | null }) {
  const t = useT();
  const progress = useMediaProgress(progressKey);
  if (progress !== null) {
    return (
      // 말풍선과 같은 링·같은 값(같은 스토어 키) — 뷰어를 열어 둔 채로 받는 동안
      // 단계와 퍼센트가 끊기지 않는다.
      <View style={styles.statusOverlay} pointerEvents="none">
        {/* ⚠️ 여기엔 취소 ✕ 를 두지 않는다. 전체 화면에서 끊으면 뒤 말풍선은
            `idle` 로 돌아간 채 남고, 사용자는 "중단됨" 과 "아직 시작 전" 을
            구별할 수 없다. 취소는 말풍선 링에서만 제공한다(닫기는 그대로). */}
        <MediaProgressRing progress={progress} size={72} strokeWidth={5} />
      </View>
    );
  }
  return (
    <View style={styles.statusOverlay} pointerEvents="none">
      <ActivityIndicator size="large" color={redesignColors.lime} />
      <Text style={styles.statusText}>{t('Downloading…', '받는 중…')}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 사진 · 핀치/더블탭 줌
// ---------------------------------------------------------------------------

/**
 * 핀치 · 드래그 · 더블탭 확대.
 *
 * 배율이 1 일 때는 팬을 무시한다 — 안 그러면 사진이 화면 밖으로 끌려 나가고
 * 돌아올 방법이 없다. 손을 떼면 1 아래로 내려간 배율은 1 로 되돌린다(고무줄).
 */
function ZoomableImage({
  uri,
  preview,
  ephemeral,
  onZoomChange,
}: {
  uri: string | null;
  preview: MediaPreviewSource | null;
  ephemeral: boolean;
  /**
   * 묶음 뷰어 안이면 넘긴다 — 확대했는지 알려 주고, 확대하지 않았을 때는 한 손가락
   * 이동을 **받지 않는다**. 그 이동은 바깥의 "옆 사진으로 넘기기" 몫이다. 한 장짜리
   * 뷰어(안 넘김)는 예전처럼 이동을 늘 받는다.
   */
  onZoomChange?: (zoomed: boolean) => void;
}) {
  const t = useT();
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const [zoomed, setZoomed] = useState(false);
  const panAlways = onZoomChange === undefined;
  useEffect(() => {
    onZoomChange?.(zoomed);
  }, [zoomed, onZoomChange]);

  // 제스처 객체는 **한 번만** 만든다. shared value 는 참조가 고정이라 클로저가 늘
  // 최신 값을 보고, 새로 만들면 `GestureDetector` 가 핸들러를 매번 재부착한다 —
  // 리렌더가 잦은 화면(받는 중)에서는 그게 그대로 프레임 손실이 된다.
  const gesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .onUpdate((event) => {
        const next = savedScale.value * event.scale;
        scale.value = next < 1 ? 1 : next > MAX_SCALE ? MAX_SCALE : next;
      })
      .onEnd(() => {
        savedScale.value = scale.value;
        const stillZoomed = scale.value > 1.01;
        if (!stillZoomed) {
          scale.value = withTiming(1);
          savedScale.value = 1;
          translateX.value = withTiming(0);
          translateY.value = withTiming(0);
          savedX.value = 0;
          savedY.value = 0;
        }
        runOnJS(setZoomed)(stillZoomed);
      });

    const pan = Gesture.Pan()
      .enabled(panAlways || zoomed)
      .averageTouches(true)
      .onUpdate((event) => {
        if (scale.value <= 1) return;
        translateX.value = savedX.value + event.translationX;
        translateY.value = savedY.value + event.translationY;
      })
      .onEnd(() => {
        savedX.value = translateX.value;
        savedY.value = translateY.value;
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd(() => {
        const zoomedIn = scale.value > 1.01;
        scale.value = withTiming(zoomedIn ? 1 : DOUBLE_TAP_SCALE);
        savedScale.value = zoomedIn ? 1 : DOUBLE_TAP_SCALE;
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedX.value = 0;
        savedY.value = 0;
        runOnJS(setZoomed)(!zoomedIn);
      });

    return Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pinch, pan));
    // 의존성 없음이 **의도**다. `useSharedValue` 가 준 상자는 마운트 동안 참조가
    // 고정이고 핸들러는 늘 `.value` 를 읽으므로 한 번 만든 제스처가 계속 유효하다.
    // (deps 에 넣으면 `react-hooks/immutability` 가 "훅 인자로 넘긴 값은 못 바꾼다" 로
    //  막는다 — shared value 를 쓰는 제스처는 그 규칙과 양립하지 않는다.)
    // 확대 여부가 바뀔 때만 다시 만든다(이동을 받을지가 거기에 달렸다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomed, panAlways]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[styles.stage, animatedStyle]}>
        <Image
          testID="media-preview-image"
          {...mediaImageSourceProps(uri, preview, ephemeral)}
          placeholderContentFit="contain"
          style={styles.stage}
          contentFit="contain"
          transition={200}
          accessibilityLabel={t('Photo', '사진')}
        />
      </Animated.View>
    </GestureDetector>
  );
}

// ---------------------------------------------------------------------------
// 동영상
// ---------------------------------------------------------------------------

/**
 * 실제 재생. 파일이 준비되기 전에는 포스터만 깔아 둔다 — `useVideoPlayer(null)` 은
 * 허용되고, uri 가 채워지면 플레이어가 소스를 교체한다.
 */
function VideoBody({
  uri,
  preview,
  ephemeral,
}: {
  uri: string | null;
  preview: MediaPreviewSource | null;
  ephemeral: boolean;
}) {
  const t = useT();
  const viewerVideoProps = useViewerVideoProps();
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });

  if (uri === null) {
    return (
      <Image
        testID="media-preview-video-poster"
        {...mediaImageSourceProps(null, preview, ephemeral)}
        placeholderContentFit="contain"
        style={styles.stage}
        contentFit="contain"
        accessibilityLabel={t('Video preview', '동영상 미리보기')}
      />
    );
  }
  return (
    <VideoView
      testID="media-preview-video"
      player={player}
      style={styles.stage}
      contentFit="contain"
      nativeControls
      {...viewerVideoProps}
    />
  );
}

/** 음성은 외부 공유 시트 대신 앱 안에서만 재생한다. */
function AudioBody({ uri }: { uri: string | null }) {
  const t = useT();
  const player = useVideoPlayer(uri);
  const [playing, setPlaying] = useState(false);
  return (
    <View style={styles.audioBody}>
      <Text style={styles.audioLabel}>{t('Audio file', '음성 파일')}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={playing ? t('Pause', '일시정지') : t('Play', '재생')}
        disabled={uri === null}
        onPress={() => {
          if (playing) player.pause();
          else player.play();
          setPlaying(!playing);
        }}
        style={styles.audioButton}
      >
        <Text style={styles.audioButtonText}>
          {playing ? t('Pause', '일시정지') : t('Play', '재생')}
        </Text>
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 문서 · 음성
// ---------------------------------------------------------------------------

/**
 * 문서 갈래 — 앱 안에서 렌더할 수 있으면 렌더하고, 아니면 카드로 떨어진다.
 *
 * 파일이 아직 안 받아졌으면(uri === null) 무조건 카드다. 렌더러들은 전부 실제 파일을
 * 요구하고, 받는 동안에는 상위 뷰어가 "받는 중…" 오버레이를 덮어 준다.
 */
function DocumentBody({
  title,
  contentType,
  filename,
  sizeBytes,
  uri,
}: {
  title: string;
  contentType: string;
  filename?: string | undefined;
  sizeBytes: number;
  uri: string | null;
}) {
  const kind = documentPreviewKindOf(contentType, filename);

  if (uri === null) {
    return <FileBody title={title} sizeBytes={sizeBytes} ready={false} />;
  }
  if (kind === DOCUMENT_PREVIEW_KIND.pdf) {
    return <PdfBody uri={uri} title={title} sizeBytes={sizeBytes} />;
  }
  if (kind === DOCUMENT_PREVIEW_KIND.text && sizeBytes <= TEXT_PREVIEW_MAX_BYTES) {
    return <TextBody uri={uri} title={title} sizeBytes={sizeBytes} />;
  }
  return <FileBody title={title} sizeBytes={sizeBytes} ready />;
}

/**
 * PDF 인라인 렌더 — pdfium(`react-native-pdf`).
 *
 * 복호된 파일은 이미 앱 전용 캐시에 있으므로(`useNormalMediaDownload`) 여기서 따로
 * 쓰거나 지우지 않는다. 레거시 뷰어가 하던 "바이트를 캐시에 쓰고 언마운트 때 삭제"
 * 는 그쪽이 data URI 로 받았기 때문이고, 여기선 이미 파일 경로가 손에 있다.
 *
 * 렌더에 실패하면(암호가 걸린 PDF · 손상) 카드로 되돌아간다 — 검은 화면보다 낫다.
 */
function PdfBody({ uri, title, sizeBytes }: { uri: string; title: string; sizeBytes: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <FileBody title={title} sizeBytes={sizeBytes} ready />;
  // `Pdf` 의 타입에는 testID 가 없어(라이브러리 d.ts 누락) 감싸는 View 에 붙인다.
  return (
    <View style={styles.stage} testID="media-preview-pdf">
      <Pdf
        source={{ uri, cache: false }}
        style={styles.stage}
        trustAllCerts={false}
        renderActivityIndicator={() => (
          <ActivityIndicator size="large" color={redesignColors.lime} />
        )}
        onError={() => setFailed(true)}
      />
    </View>
  );
}

/**
 * 텍스트 계열 인라인 렌더 — 그냥 읽어서 스크롤 뷰에 붙인다.
 *
 * 크기 상한은 호출부가 이미 걸렀지만(`TEXT_PREVIEW_MAX_BYTES`), 글자 수로 한 번 더
 * 자른다: UTF-8 기준 바이트 수와 글자 수는 다르고, 한 줄짜리 거대 JSON 은 바이트가
 * 작아도 렌더가 무겁다.
 */
function TextBody({ uri, title, sizeBytes }: { uri: string; title: string; sizeBytes: number }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void readAsStringAsync(uri, { encoding: EncodingType.UTF8 })
      .then((content) => {
        if (cancelled) return;
        setText(
          content.length > TEXT_PREVIEW_MAX_CHARS
            ? `${content.slice(0, TEXT_PREVIEW_MAX_CHARS)}\n\n${translate('…(truncated)', '…(이하 생략)')}`
            : content,
        );
      })
      .catch(() => {
        // 텍스트가 아닌 바이트였거나 읽기 실패 — 카드로 되돌린다.
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [uri]);

  if (failed) return <FileBody title={title} sizeBytes={sizeBytes} ready />;
  if (text === null) return <ActivityIndicator size="large" color={redesignColors.lime} />;
  return (
    <ScrollView style={styles.textScroll} contentContainerStyle={styles.textContent}>
      <Text style={styles.textBody} testID="media-preview-text" selectable>
        {text}
      </Text>
    </ScrollView>
  );
}

/** 앱에서 미리보기를 지원하지 않는 파일의 이름과 크기만 표시한다. */
function FileBody({
  title,
  sizeBytes,
  ready,
}: {
  title: string;
  sizeBytes: number;
  ready: boolean;
}) {
  const t = useT();
  const hint = ready
    ? t(
        ' · Preview isn’t supported for this format',
        ' · 이 앱에서 미리보기를 지원하지 않는 형식이에요',
      )
    : '';
  return (
    <View style={styles.fileCard} testID="media-preview-file-card">
      <Text style={styles.fileIcon}>📄</Text>
      <Text style={styles.fileName} numberOfLines={3}>
        {title}
      </Text>
      <Text style={styles.fileMeta}>
        {formatFileSize(sizeBytes)}
        {hint}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// 사진 묶음 · 옆으로 넘겨 보기
// ---------------------------------------------------------------------------

/** 묶음 뷰어가 넘겨 볼 사진 한 장. */
export interface MediaAlbumViewerItem {
  body: MediaBody;
  /** outer 봉투의 16B messageId — 다운로드·복호에 쓴다. */
  messageId: Uint8Array;
  filename?: string;
  /** 평문을 디스크 캐시에 남기지 않는다(일반 1:1 모듈 보호 · 보호된 작성자 미디어). */
  ephemeral?: boolean;
  /** 상단에 적을 보낸 사람. 없으면 '사진'. */
  senderName?: string;
}

export interface MediaAlbumViewerProps {
  /** 묶음 전체(고른 순서). */
  items: readonly MediaAlbumViewerItem[];
  /** 처음 보여 줄 장 — 그리드에서 누른 칸. */
  startIndex: number;
  onClose: () => void;
  /** 일반방에서만 true(방 정책 '다운 금지' 면 false). */
  allowSave?: boolean;
  /** 지금 장의 번호가 바뀔 때마다 알린다 — 오래된 끝에 가까워지면 위 쪽을 읽는다. */
  onIndexChange?: (index: number) => void;
}

/**
 * 사진 여러 장을 한 화면에서 옆으로 넘겨 본다 — 손가락을 왼쪽으로 밀면 오른쪽에 있던 다음
 * 장이, 오른쪽으로 밀면 전에 보낸 장이 들어온다(사진 앱과 같은 방향). 버튼은 두지 않는다.
 *
 * `items` 는 뷰어가 열린 뒤에도 바뀐다 — 방 전체를 넘겨 보는 동안 위 쪽을 읽으면 오래된
 * 사진이 **앞에** 붙고, 지워지거나 잠긴 사진은 빠진다. 그래서 지금 장을 번호가 아니라
 * messageId 로 기억하고, 줄의 위치는 **맨 끝(최신)에서 센 거리**로 잡는다. 앞에 사진이 붙어도
 * 보고 있던 장의 위치가 그대로라 화면이 튀지 않는다.
 *
 * 확대한 동안에는 넘기지 않는다 — 그때의 한 손가락 이동은 확대한 사진을 움직이는 몫이다
 * (`ZoomableImage` 의 `onZoomChange`).
 *
 * 그리는 것은 지금 장과 양옆 두 장씩이고 파일은 양옆 한 장까지만 받는다 — 방의 사진이 수백
 * 장이어도 한꺼번에 받지 않는다. 말풍선이 이미 받아 둔 장은 디스크 캐시에서 바로 뜬다.
 */
export function MediaAlbumViewer({
  items,
  startIndex,
  onClose,
  allowSave = false,
  onIndexChange,
}: MediaAlbumViewerProps) {
  const t = useT();
  const insets = useSafeInsets();
  const { width } = useWindowDimensions();
  const count = items.length;
  const pageIds = useMemo(() => items.map((page) => messageIdBytesToHex(page.messageId)), [items]);
  const first = Math.min(Math.max(startIndex, 0), Math.max(count - 1, 0));
  const [currentId, setCurrentId] = useState(pageIds[first] ?? '');
  const [lastIndex, setLastIndex] = useState(first);
  const [zoomed, setZoomed] = useState(false);
  // 지금 장의 복호된 파일 — 저장 버튼이 쓴다. 장이 바뀌면 그 장이 다시 알려 준다.
  const [currentUri, setCurrentUri] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const found = pageIds.indexOf(currentId);
  const index = found >= 0 ? found : Math.min(lastIndex, Math.max(count - 1, 0));
  // 보던 장이 사라졌으면(삭제 · 잠금) 그 자리의 장으로 옮긴다.
  if (found < 0 && count > 0) {
    setCurrentId(pageIds[index] ?? '');
    setCurrentUri(null);
    setZoomed(false);
  }
  if (index !== lastIndex) setLastIndex(index);
  const fromEnd = Math.max(count - 1 - index, 0);

  const offset = useSharedValue(fromEnd * width);
  const settled = useSharedValue(fromEnd * width);
  const at = useSharedValue(fromEnd);
  useEffect(() => {
    onIndexChange?.(index);
  }, [index, onIndexChange]);

  const goTo = (nextFromEnd: number) => {
    setCurrentUri(null);
    setZoomed(false);
    setCurrentId(pageIds[count - 1 - nextFromEnd] ?? '');
  };

  const pager = Gesture.Pan()
    .withTestId('media-album-pager')
    .enabled(!zoomed && count > 1)
    .maxPointers(1)
    .activeOffsetX([-12, 12])
    .failOffsetY([-14, 14])
    .onUpdate((event) => {
      // 첫 장 앞 · 마지막 장 뒤로는 고무줄처럼 덜 따라온다.
      const pastEdge =
        (event.translationX > 0 && at.value === count - 1) ||
        (event.translationX < 0 && at.value === 0);
      offset.value = settled.value + (pastEdge ? event.translationX / 3 : event.translationX);
    })
    .onEnd((event) => {
      const from = at.value;
      // 비밀방 보호 뷰어와 같은 규칙(`albumPageStep`). 다음 장일수록 끝까지의 거리가 줄어든다.
      const step = albumPageStep(
        event.translationX,
        event.velocityX,
        width,
        count - 1 - from,
        count,
      );
      const target = from - step;
      at.value = target;
      settled.value = target * width;
      offset.value = withTiming(target * width, { duration: 220 });
      if (target !== from) runOnJS(goTo)(target);
    });

  // 목록이 바뀌어 지금 장의 위치가 달라졌을 때만 줄을 옮긴다. 손으로 넘긴 장은 `at` 이 이미
  // 맞으므로 건너뛴다 — 안 그러면 넘기는 애니메이션이 중간에 끊긴다. 제스처보다 뒤에 둬야
  // 컴파일러가 shared value 쓰기를 막지 않는다(deps 에 넣지 않는 이유는 `ZoomableImage` 와 같다).
  useEffect(() => {
    if (at.value === fromEnd) return;
    at.value = fromEnd;
    settled.value = fromEnd * width;
    offset.value = fromEnd * width;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromEnd, width]);

  const stripStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));

  const item = items[index];
  const canSave =
    allowSave &&
    item !== undefined &&
    !isDrmMedia(item.body.contentType) &&
    isSaveableMedia(item.body.contentType);
  const save = async (): Promise<void> => {
    if (!canSave || currentUri === null || saving) return;
    setSaving(true);
    try {
      await saveToDevice(item.body.contentType, currentUri);
    } finally {
      setSaving(false);
    }
  };

  return (
    <GestureHandlerRootView style={styles.root}>
      <View
        style={[
          styles.root,
          styles.viewer,
          { paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
        testID="media-album-viewer"
      >
        <ViewerHeader
          title={item?.senderName ?? t('Photo', '사진')}
          onClose={onClose}
          {...(canSave && {
            save: { onPress: () => void save(), disabled: currentUri === null || saving, saving },
          })}
          testID="media-album"
        />

        <GestureDetector gesture={pager}>
          <View style={styles.albumWindow}>
            <Animated.View style={[styles.albumStrip, { width: width * count }, stripStyle]}>
              {items.map((page, i) =>
                Math.abs(i - index) <= ALBUM_RENDER_RANGE ? (
                  <AlbumPage
                    key={pageIds[i]}
                    item={page}
                    width={width}
                    fromEnd={count - 1 - i}
                    nearby={Math.abs(i - index) <= 1}
                    current={i === index}
                    onZoomChange={setZoomed}
                    onReady={setCurrentUri}
                  />
                ) : null,
              )}
            </Animated.View>
          </View>
        </GestureDetector>
      </View>
    </GestureHandlerRootView>
  );
}

/** 묶음의 한 장 — 지금 장 근처일 때만 받는다. */
function AlbumPage({
  item,
  width,
  fromEnd,
  nearby,
  current,
  onZoomChange,
  onReady,
}: {
  item: MediaAlbumViewerItem;
  width: number;
  /** 맨 끝 장에서 몇 번째 앞인가 — 줄 안의 위치. */
  fromEnd: number;
  nearby: boolean;
  current: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onReady: (uri: string | null) => void;
}) {
  const t = useT();
  const { state, localUri, error, download, cancelled, progressKey } = useNormalMediaDownload(
    item.body,
    item.messageId,
    { fileName: item.filename, ...(item.ephemeral === true && { secretRoom: true }) },
  );
  useEffect(() => {
    if (nearby && state === 'idle' && !cancelled) void download();
  }, [nearby, state, cancelled, download]);
  const ready = state === 'ready' && localUri !== null;
  useEffect(() => {
    if (current) onReady(ready ? localUri : null);
  }, [current, ready, localUri, onReady]);
  const preview = useMemo(() => mediaPreviewSourceOf(item.body), [item.body]);

  return (
    <View style={[styles.albumPage, { width, right: fromEnd * width }]} testID="media-album-page">
      <ZoomableImage
        uri={ready ? localUri : null}
        preview={preview}
        ephemeral={item.ephemeral === true}
        // 화면 밖 장은 확대할 일이 없다 — 지금 장만 넘기기와 확대를 주고받는다.
        {...(current && { onZoomChange })}
      />
      {nearby && (state === 'loading' || state === 'idle') ? (
        <ViewerProgressOverlay progressKey={progressKey ?? null} />
      ) : null}
      {state === 'error' ? (
        <View style={styles.statusOverlay}>
          <Text style={styles.statusText}>{describeMediaDownloadFailure(error)}</Text>
          <Pressable
            onPress={() => void download()}
            accessibilityRole="button"
            accessibilityLabel={t('Try Again', '다시 시도')}
            style={styles.retryButton}
          >
            <Text style={styles.retryLabel}>{t('Try Again', '다시 시도')}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** 갤러리(사진·동영상) 또는 공유 시트(그 밖)로 내보낸다. 결과는 알림으로 알린다. */
async function saveToDevice(contentType: string, uri: string): Promise<void> {
  try {
    const target = mediaSaveTargetFor(contentType);
    const saved =
      target === MEDIA_SAVE_TARGET.gallery
        ? await saveFileUriToGallery(uri)
        : await shareMediaFileUri({ uri, mime: contentType });
    if (!saved) {
      Alert.alert(
        translate('Can’t Save', '저장 불가'),
        translate('This device can’t save the file.', '이 기기에서 파일을 저장할 수 없습니다.'),
      );
    } else if (target === MEDIA_SAVE_TARGET.gallery) {
      Alert.alert(
        translate('Saved', '저장 완료'),
        translate('Saved to your device.', '기기에 저장했습니다.'),
      );
    }
  } catch {
    Alert.alert(
      translate('Save Failed', '저장 실패'),
      translate('Couldn’t save the file.', '파일을 저장하지 못했습니다.'),
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  // 화면 너비만큼만 보이는 창 안에서 장 전체를 한 줄로 민다. 줄은 오른쪽 끝에 붙어 있어 앞에
  // 장이 붙으면 왼쪽으로만 늘어난다(`MediaAlbumViewer` 주석).
  albumWindow: { flex: 1, overflow: 'hidden' },
  albumStrip: { position: 'absolute', top: 0, bottom: 0, right: 0 },
  albumPage: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // 헤더 · 사진 · 액션 세 덩어리를 위/가운데/아래로 벌린다. 가운데(`body`)가
  // `flex: 1` 로 남는 공간을 전부 먹으므로 기기 크기가 달라져도 헤더는 위에,
  // 버튼은 아래에 붙고 사진만 늘었다 줄었다 한다.
  viewer: { flex: 1, justifyContent: 'space-between' },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stage: { width: '100%', height: '100%' },
  audioBody: { alignItems: 'center', gap: 20 },
  audioLabel: { color: '#FFFFFF', fontSize: 16 },
  audioButton: {
    backgroundColor: redesignColors.lime,
    borderRadius: 8,
    paddingHorizontal: 28,
    paddingVertical: 12,
  },
  audioButtonText: { color: dsColor.neutral.n800, fontSize: 15, fontWeight: '700' },
  statusOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 24,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  statusText: { color: '#FFFFFF', fontSize: 14, textAlign: 'center' },
  retryButton: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: redesignColors.lime,
  },
  retryLabel: { color: dsColor.neutral.n800, fontSize: 14, fontWeight: '700' },
  textScroll: { flex: 1, alignSelf: 'stretch' },
  textContent: { padding: 16 },
  textBody: { color: '#E8E8E8', fontSize: 13, lineHeight: 19 },
  fileCard: { alignItems: 'center', gap: 8, paddingHorizontal: 32 },
  fileIcon: { fontSize: 44 },
  fileName: { color: '#FFFFFF', fontSize: 16, fontWeight: '600', textAlign: 'center' },
  fileMeta: { color: dsColor.neutral.n300, fontSize: 13, textAlign: 'center' },
});
