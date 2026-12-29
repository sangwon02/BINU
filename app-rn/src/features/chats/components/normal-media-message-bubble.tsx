/** Signal 첨부를 말풍선으로 표시하고, 탭하면 앱 내부 미리보기로 연다. */

import { Image } from 'expo-image';
import { DrmMediaBubble } from '@/features/media/drm-media-bubble';
import { isDrmMedia } from '@/features/media/drm-policy';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import type { MediaBody } from '@/crypto/normal/media/media';
import { maxSingleMediaWidth } from '@/features/chats/bubble-metrics';
import { useNormalMediaDownload } from '@/features/chats/use-normal-media-download';
import {
  MEDIA_PROGRESS_PHASE_LABEL,
  MediaProgressRing,
  MediaProgressRingOverlay,
} from '@/features/media/components/media-progress-ring';
import {
  formatFileSize,
  MEDIA_FILE_KIND,
  mediaFileKindOf,
  mediaFileName,
  mediaKindLabel,
} from '@/features/media/media-file-naming';
import {
  planMediaPreview,
  shouldAutoDownloadMedia,
  type MediaPreviewPlan,
} from '@/features/media/media-preview-model';
import { mediaImageSourceProps } from '@/features/media/media-image-source';
import { MediaPreviewOverlay } from '@/features/media/media-preview-overlay';
import {
  useMediaProgress,
  useMediaProgressStore,
  type MediaProgressEntry,
} from '@/features/media/media-progress-store';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useT, type Translate } from '@/features/i18n/language-store';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

const CARD_MAX_WIDTH = 236;

export interface NormalMediaMessageBubbleProps {
  body: MediaBody;
  /** outer 봉투의 · 16B UUID · downloadNormalMedia 가 · AD 재조립에 · 사용. */
  messageId: Uint8Array;
  /** 옵션 · document 카드에 · 표시할 · 원본 filename (봉투 안 · caption 이 · 없으면 · MIME 요약). */
  filename?: string;
  /** 옵션 · 자동 다운로드 · (정책과 무관하게 · mount 즉시 · trigger). */
  autoDownload?: boolean;
  /**
   * 옵션 · 탭 동작 자체를 상위가 가져간다.
   *
   * 비밀채팅은 모듈 및 작성자 키 접근 검사를 거친 전용 모달로 연다.
   */
  onPressOverride?: () => void;
  /**
   * 옵션 · 탭하면 먼저 불러 본다. true 면 스레드가 방 전체 사진 뷰어로 연 것이고, false 면
   * (아직 보내는 중 · 실패한 사진 등) 이 말풍선의 한 장짜리 뷰어로 연다.
   */
  onOpenInRoom?: () => boolean;
  /**
   * 옵션 · **미리보기까지만** 그린다. 원본을 자동으로 받지 않고, 받아 놨더라도
   * 말풍선에 평문 이미지를 깔지 않는다.
   *
   * 비밀채팅 스레드용이다: 복호된 사진이 목록에 그냥 깔려 있는 것은 그 방의 전제와
   * 어긋난다. 흐릿한 미리보기까지만 보여 주고 실제 내용은 뷰어에서 본다.
   */
  previewOnly?: boolean;
  /** 롱프레스 · 상위 (message-bubble outer wrapper) 로 forward · 액션시트 열기용. */
  onLongPress?: () => void;
  /**
   * 옵션 · **내(라임) 말풍선 안**에서 렌더 중인가. 문서·음성 카드의 글자색이 이걸로
   * 갈린다 — 라임(#D8F859) 위에는 onLimeHeadline/onLimeBody(검정 계열), 어두운
   * 상대 말풍선 위에는 기존 흰/회색. 예전엔 흰색이 하드코딩이라 **내가 보낸 문서·
   * 음성의 제목이 라임 위 흰 글자(대비 ~1.4:1)로 사실상 안 보였다.** 같은 문제를
   * 이미 mine 분기로 푼 `LargeVideoBubble`(onLime/onDark)과 동일 규칙이다.
   *
   * 기본 false — 비밀 스레드는 이 컴포넌트를 사진·동영상(previewOnly)에만 쓰고
   * 문서·음성은 자체 텍스트로 그리므로 안 넘겨도 종전과 동일하다.
   */
  mine?: boolean;
  /** 일반방의 파일 저장만 허용한다. 비밀방은 전용 뷰어/정책을 따른다. */
  blockDownload?: boolean;
  /**
   * 옵션 · 사진 칸 크기를 고정한다(여러 장 묶음 그리드의 한 칸). 없으면 원본 비율로
   * 잡는다. 칸 안은 가운데를 채워 자른다(`cover`).
   */
  frame?: { width: number; height: number };
  /**
   * 복호한 평문을 디스크 캐시에 남기지 않는다 — 비밀방과 같은 임시 파일(뷰어 수명만큼 · 앱 시작 때 청소).
   * 일반 1:1 모듈 보호(2026-11-01)의 보호된 작성자 미디어에 쓴다 — 키를 지운 뒤에도 사진이 남지 않게.
   */
  ephemeral?: boolean;
}

export function NormalMediaMessageBubble(props: NormalMediaMessageBubbleProps) {
  return isDrmMedia(props.body.contentType) ? (
    <DrmMediaBubble {...props} />
  ) : (
    <LegacyMediaMessageBubble {...props} />
  );
}

function LegacyMediaMessageBubble({
  body,
  messageId,
  filename,
  autoDownload = false,
  onPressOverride,
  onOpenInRoom,
  previewOnly = false,
  onLongPress,
  mine = false,
  blockDownload = false,
  frame,
  ephemeral = false,
}: NormalMediaMessageBubbleProps) {
  const t = useT();
  const { state, localUri, error, download, cancelled, progressKey } = useNormalMediaDownload(
    body,
    messageId,
    { fileName: filename, ...(ephemeral && { secretRoom: true }) },
  );
  // 이 메시지 **하나만** 구독한다 — 같은 방에서 다른 첨부가 아무리 자주 갱신돼도
  // 이 말풍선은 다시 그려지지 않는다 (media-progress-store 의 "리렌더 규율").
  const progress = useMediaProgress(progressKey);
  const cancelDownload = useCallback(() => {
    if (progressKey !== null) useMediaProgressStore.getState().cancel(progressKey);
  }, [progressKey]);
  const kind = mediaFileKindOf(body.contentType);
  const { width: viewportWidth } = useWindowDimensions();
  // 한 장은 원본에 가깝게 크게(2026-11-09). 묶음 칸은 `frame` 으로 크기를 받아 이 값을 안 쓴다.
  const maxPreviewWidth = maxSingleMediaWidth(viewportWidth);
  const plan = useMemo(() => planMediaPreview(body, maxPreviewWidth), [body, maxPreviewWidth]);
  const [viewerOpen, setViewerOpen] = useState(false);
  useEffect(() => {
    // 사용자가 ✕ 로 끊었으면 다시 받지 않는다. `cancelled` 없이 state 만 보면 취소가
    // 곧바로 자동 다운로드를 재시작시켜, ✕ 를 눌러도 아무 일이 없는 것처럼 보인다.
    if (state !== 'idle' || cancelled) return;
    const auto = shouldAutoDownloadMedia({
      kind,
      previewOnly,
      autoDownload,
      originalSize: body.originalSize,
      hasPreview: plan.source !== null,
    });
    if (auto) void download();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, cancelled, autoDownload, previewOnly, kind, body.originalSize, plan.source]);

  const handlePress = (): void => {
    if (onPressOverride) {
      onPressOverride();
      return;
    }
    if (onOpenInRoom?.() === true) return;
    // 일반방은 뷰어에서 저장할 수 있다. 비밀방은 onPressOverride 로 전용 뷰어를 연다.
    setViewerOpen(true);
    if (state === 'idle' || state === 'error') void download();
  };

  return (
    <>
      <Pressable
        onPress={handlePress}
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t(
          `Open ${mediaKindLabel(body.contentType)}`,
          `${mediaKindLabel(body.contentType)} 열기`,
        )}
        testID="normal-media-bubble"
      >
        {kind === MEDIA_FILE_KIND.image ? (
          <ImageInner
            plan={plan}
            ephemeral={ephemeral}
            {...(frame !== undefined && { frame })}
            state={state}
            localUri={previewOnly ? null : localUri}
            error={error}
            progress={progress}
            onCancel={cancelDownload}
            onRetry={() => void download()}
          />
        ) : kind === MEDIA_FILE_KIND.video ? (
          <VideoInner
            plan={plan}
            ephemeral={ephemeral}
            {...(frame !== undefined && { frame })}
            body={body}
            state={state}
            error={error}
            progress={progress}
            onCancel={cancelDownload}
            onRetry={() => void download()}
          />
        ) : kind === MEDIA_FILE_KIND.audio ? (
          <AudioInner
            body={body}
            filename={filename}
            state={state}
            error={error}
            mine={mine}
            progress={progress}
          />
        ) : (
          <DocumentInner
            body={body}
            filename={filename}
            state={state}
            error={error}
            mine={mine}
            progress={progress}
          />
        )}
      </Pressable>
      {viewerOpen ? (
        <MediaPreviewOverlay
          visible={viewerOpen}
          onClose={() => setViewerOpen(false)}
          contentType={body.contentType}
          {...(filename !== undefined && { filename })}
          sizeBytes={body.originalSize}
          localUri={localUri}
          state={state}
          error={error}
          onRetry={() => void download()}
          allowSave={!blockDownload && !previewOnly && onPressOverride === undefined}
          preview={plan.source}
          ephemeral={ephemeral}
          {...(progressKey !== null && { progressKey })}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// modality inners
// ---------------------------------------------------------------------------

interface InnerProps {
  body: MediaBody;
  state: ReturnType<typeof useNormalMediaDownload>['state'];
  error: ReturnType<typeof useNormalMediaDownload>['error'];
  /** 진행 중이면 링을 그린다. 완료·미시작이면 null. */
  progress: MediaProgressEntry | null;
}

/** 사진·동영상 프레임 위 링에 붙는 동작들. */
interface FrameActions {
  onCancel: () => void;
  onRetry: () => void;
}

/**
 * 사진 — 항상 **같은 상자**를 먼저 잡아 두고 그 안을 채운다.
 *
 * 상자를 먼저 잡는 게 핵심이다. 예전엔 다운로드 전엔 회색 정사각형, 후엔 원본이
 * 들어오면서 말풍선 높이가 바뀌어 목록이 튀었다. 이제 봉투가 원본 비율을 실어
 * 오므로 받기 전에 최종 크기를 안다.
 */
function ImageInner({
  plan,
  ephemeral,
  frame,
  state,
  localUri,
  error,
  progress,
  onCancel,
  onRetry,
}: {
  plan: MediaPreviewPlan;
  /** 보호된 작성자 미디어 — 그린 그림을 디스크 캐시에 두지 않는다(`mediaImageSourceProps`). */
  ephemeral: boolean;
  frame?: { width: number; height: number };
  state: InnerProps['state'];
  error: InnerProps['error'];
  localUri: string | null;
  progress: InnerProps['progress'];
} & FrameActions) {
  const t = useT();
  const ready = state === 'ready' && localUri !== null;
  return (
    <View style={[styles.frame, frame ?? plan.size, frame !== undefined && styles.tile]}>
      <Image
        testID={ready ? 'normal-media-image-full' : 'normal-media-image-thumb'}
        {...mediaImageSourceProps(ready ? localUri : null, plan.source, ephemeral)}
        placeholderContentFit="cover"
        style={styles.fill}
        contentFit="cover"
        // 흐린 미리보기 → 원본으로 부드럽게 넘어간다(카톡의 그 느낌).
        transition={180}
        accessibilityLabel={ready ? t('Photo', '사진') : t('Photo preview', '사진 미리보기')}
      />
      {plan.source === null && !ready ? (
        <View style={styles.emptyOverlay}>
          <Text style={styles.placeholderText}>{t('Photo', '사진')}</Text>
        </View>
      ) : null}
      <StateOverlay
        state={state}
        error={error}
        progress={progress}
        onCancel={onCancel}
        onRetry={onRetry}
      />
    </View>
  );
}

/**
 * 동영상 — 포스터 + 가운데 재생 배지 + `0:14 · 12MB` 칩.
 *
 * 원본은 자동으로 받지 않는다(수십 MB). 탭하면 뷰어가 받으면서 재생한다.
 * 포스터가 없는 기기(iOS 는 동영상 프레임을 못 읽는다)에서는 어두운 상자만 남지만, 배지와 칩 덕에
 * "무엇이 왔는지" 는 그대로 읽힌다. 보내는 중 카드와 같은 색이라 끝나는 순간 튀지 않는다.
 */
function VideoInner({
  plan,
  ephemeral,
  frame,
  body,
  state,
  error,
  progress,
  onCancel,
  onRetry,
}: {
  plan: MediaPreviewPlan;
  ephemeral: boolean;
  /** 동영상 묶음 그리드의 한 칸 크기(2026-11-07). 없으면 포스터 비율 그대로. */
  frame?: { width: number; height: number };
  body: MediaBody;
  state: InnerProps['state'];
  error: InnerProps['error'];
  progress: InnerProps['progress'];
} & FrameActions) {
  const t = useT();
  const meta =
    plan.durationLabel.length > 0
      ? `${plan.durationLabel} · ${formatFileSize(body.originalSize)}`
      : formatFileSize(body.originalSize);
  return (
    <View
      style={[styles.frame, frame ?? plan.size, frame !== undefined && styles.tile]}
      testID="normal-media-video-card"
    >
      <Image
        testID="normal-media-video-poster"
        {...mediaImageSourceProps(null, plan.source, ephemeral)}
        placeholderContentFit="cover"
        style={styles.fill}
        contentFit="cover"
        accessibilityLabel={t('Video preview', '동영상 미리보기')}
      />
      <View style={styles.playBadge} pointerEvents="none">
        <Text style={styles.playGlyph}>▶</Text>
      </View>
      <View style={styles.metaChip} pointerEvents="none">
        <Text style={styles.metaChipText} numberOfLines={1}>
          {meta}
        </Text>
      </View>
      <StateOverlay
        state={state}
        error={error}
        progress={progress}
        onCancel={onCancel}
        onRetry={onRetry}
      />
    </View>
  );
}

function AudioInner({
  body,
  filename,
  state,
  error,
  mine,
  progress,
}: InnerProps & { filename?: string; mine: boolean }) {
  const t = useT();
  const myColors = useMyBubbleColors();
  const label = filename ?? t('Voice message', '음성 메시지');
  return (
    <View style={styles.cardRow}>
      {/* 문서·음성은 시각 프레임이 없어 링을 덮어씌울 자리가 없다 — 카드 왼쪽에
          작은 링을 세운다(사진·동영상과 같은 단계·같은 값). */}
      {progress !== null ? (
        <MediaProgressRing
          progress={progress}
          size={32}
          strokeWidth={3}
          tone={mine ? 'onLime' : 'onDark'}
          hideLabel
          testID="normal-media-card-ring"
        />
      ) : null}
      <View style={styles.card}>
        <Text
          style={[
            styles.cardTitle,
            mine ? [styles.cardTitleMine, { color: myColors.headline }] : styles.cardTitleTheirs,
          ]}
        >
          ▶ {label}
        </Text>
        <Text
          style={[
            styles.cardText,
            mine ? [styles.cardTextMine, { color: myColors.body }] : styles.cardTextTheirs,
          ]}
        >
          {progress !== null
            ? cardProgressText(progress, t)
            : state === 'loading'
              ? t('Downloading…', '다운로드 중…')
              : state === 'error'
                ? t(`Error · ${formatError(error, t)}`, `오류 · ${formatError(error, t)}`)
                : state === 'ready'
                  ? t('Tap to play', '탭하여 재생')
                  : t(
                      `${formatFileSize(body.originalSize)} · Tap to play`,
                      `${formatFileSize(body.originalSize)} · 탭하여 재생`,
                    )}
        </Text>
      </View>
    </View>
  );
}

function DocumentInner({
  body,
  filename,
  state,
  error,
  mine,
  progress,
}: InnerProps & { filename?: string; mine: boolean }) {
  const t = useT();
  const myColors = useMyBubbleColors();
  // 이름이 없으면 최소한 확장자가 맞는 이름을 지어 준다 — 예전엔 raw MIME
  // (`application/haansofthwp`) 이 그대로 제목 자리에 찍혔다.
  const label = mediaFileName({ filename, contentType: body.contentType });
  const size = formatFileSize(body.originalSize);
  return (
    <View style={styles.cardRow} testID="normal-media-document-card">
      {progress !== null ? (
        <MediaProgressRing
          progress={progress}
          size={32}
          strokeWidth={3}
          tone={mine ? 'onLime' : 'onDark'}
          hideLabel
          testID="normal-media-card-ring"
        />
      ) : null}
      <View style={styles.card}>
        <Text
          style={[
            styles.cardTitle,
            mine ? [styles.cardTitleMine, { color: myColors.headline }] : styles.cardTitleTheirs,
          ]}
          numberOfLines={2}
        >
          📄 {label}
        </Text>
        <Text
          style={[
            styles.cardText,
            mine ? [styles.cardTextMine, { color: myColors.body }] : styles.cardTextTheirs,
          ]}
        >
          {progress !== null
            ? `${size} · ${cardProgressText(progress, t)}`
            : state === 'loading'
              ? t(`${size} · Downloading…`, `${size} · 받는 중…`)
              : state === 'error'
                ? t(
                    `Error · ${formatError(error, t)} · Tap to retry`,
                    `오류 · ${formatError(error, t)} · 탭하여 재시도`,
                  )
                : t(`${size} · Tap to open`, `${size} · 탭하여 열기`)}
        </Text>
      </View>
    </View>
  );
}

/** 문서·음성 카드 한 줄 — `받는 중 42%` · 불확정이면 퍼센트를 붙이지 않는다. */
function cardProgressText(progress: MediaProgressEntry, t: Translate): string {
  const phase = MEDIA_PROGRESS_PHASE_LABEL[progress.phase];
  if (progress.failure !== undefined) {
    return t(`${phase} failed · Tap to retry`, `${phase} 실패 · 탭하여 재시도`);
  }
  return progress.ratio === null ? phase : `${phase} ${Math.round(progress.ratio * 100)}%`;
}

/**
 * 받는 중 · 실패 표시. **미리보기를 덮지 않고 위에 얹는다** — 예전에는 상태가
 * 바뀔 때마다 미리보기 자리를 통째로 회색 상자로 갈아치웠다.
 *
 * 진행률 엔트리가 있으면 링이 이긴다(단계·퍼센트·취소를 다 담는다). 엔트리가 없는
 * 경우(스토어를 안 거친 경로)에는 예전의 스피너/에러 문구가 그대로 남는다.
 */
function StateOverlay({
  state,
  error,
  progress,
  onCancel,
  onRetry,
}: {
  state: InnerProps['state'];
  error: InnerProps['error'];
  progress: InnerProps['progress'];
} & FrameActions) {
  const t = useT();
  if (progress !== null) {
    return (
      <MediaProgressRingOverlay
        progress={progress}
        {...(progress.cancellable === true && { onCancel })}
        {...(progress.failure !== undefined && { onRetry })}
        testID="normal-media-progress-ring"
      />
    );
  }
  if (state === 'loading') {
    return (
      <View style={styles.stateOverlay} pointerEvents="none">
        <ActivityIndicator size="small" color="#FFFFFF" testID="normal-media-spinner" />
      </View>
    );
  }
  if (state === 'error') {
    return (
      <View style={styles.stateOverlay} pointerEvents="none">
        <Text style={styles.errorText} numberOfLines={2}>
          {t(`${formatError(error, t)} · Tap to retry`, `${formatError(error, t)} · 탭하여 재시도`)}
        </Text>
      </View>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function formatError(err: Error | null, t: Translate): string {
  if (err === null) return '';
  // MediaDigestMismatch · MediaDecryptFail · 사용자 · noise 방지 · 짧게.
  return err.name === 'MediaDigestMismatch'
    ? t('Integrity check failed', '무결성 실패')
    : err.name === 'MediaDecryptFail'
      ? t('Decryption failed', '복호 실패')
      : err.message.slice(0, 40);
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: dsColor.neutral.n700,
  },
  // 그리드 칸은 바깥 그리드가 모서리를 둥글린다 — 칸끼리는 거의 붙어 보이게.
  tile: { borderRadius: 2 },
  fill: {
    width: '100%',
    height: '100%',
  },
  emptyOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  playBadge: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: 52,
    height: 52,
    marginTop: -26,
    marginLeft: -26,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.7)',
  },
  // ▶ 글리프는 시각 중심이 왼쪽으로 치우쳐 있어 2dp 밀어야 가운데로 보인다.
  playGlyph: { color: '#FFFFFF', fontSize: 20, marginLeft: 3 },
  metaChip: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    maxWidth: '80%',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  metaChipText: { color: '#FFFFFF', fontSize: 11, fontWeight: '600' },
  errorText: {
    color: '#FFFFFF',
    fontSize: 12,
    textAlign: 'center',
  },
  placeholderText: {
    color: dsColor.neutral.n300,
    fontSize: 13,
  },
  // 링 + 카드 한 줄. 링이 없을 때의 세로 여백/폭은 예전 `card` 와 동일하다.
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  card: {
    maxWidth: CARD_MAX_WIDTH,
    paddingVertical: 4,
    flexShrink: 1,
  },
  // ⚠️ 문서·음성 카드 글자색은 말풍선 배경(mine)에 따라 갈린다. 예전엔 흰색
  // 하드코딩이라 라임(#D8F859)인 내 말풍선에서 제목이 흰 글자(대비 ~1.4:1)로
  // 사실상 안 보였다. 라임 위에는 리디자인 토큰 onLimeHeadline/onLimeBody,
  // 어두운 상대 말풍선 위에는 종전 흰/회색 — `LargeVideoBubble` 과 동일 규칙.
  cardTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  cardTitleMine: { color: redesignColors.onLimeHeadline },
  cardTitleTheirs: { color: '#FFFFFF' },
  cardText: {
    fontSize: 13,
    marginTop: 2,
  },
  cardTextMine: { color: redesignColors.onLimeBody },
  cardTextTheirs: { color: dsColor.neutral.n300 },
});
