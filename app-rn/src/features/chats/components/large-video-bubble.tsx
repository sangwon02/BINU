import { Image } from 'expo-image';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import { maxBubbleMediaWidth } from '@/features/chats/bubble-metrics';
import { INLINE_VIDEO_MAX_BYTES } from '@/features/media/large-media-policy';

import {
  MEDIA_PROGRESS_PHASE_LABEL,
  MediaProgressRing,
} from '@/features/media/components/media-progress-ring';
import { mediaRefPreviewOf, type MediaRefPayload } from '@/features/media/media-envelope';
import { mediaImageSourceProps } from '@/features/media/media-image-source';
import {
  formatMediaDuration,
  mediaPreviewSize,
  mediaPreviewSourceOf,
} from '@/features/media/media-preview-model';
import {
  mediaBlobProgressKey,
  useMediaProgress,
  type MediaProgressPhase,
} from '@/features/media/media-progress-store';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { translate, useT, type Translate } from '@/features/i18n/language-store';
import { palette } from '@/theme/colors';
import { useSafeInsets } from '@/theme/use-safe-insets';
import { dsColor } from '@/theme/design-system';

import { useOpenLargeVideo } from './large-video-viewer-context';
import { ViewerScreenLockCover } from './screen-lock-cover';

/**
 * 큰 동영상 말풍선 — 탭하면 전체 화면으로 재생한다.
 *
 * ## 왜 카드인가
 *
 * 큰 동영상은 본문에 파일이 실리지 않는다. 파일키가 담긴 작은 봉투(`media_ref`)만 오고,
 * 실제 바이트는 탭한 뒤에 받아서 청크 복호한다 — 방을 열 때마다 수백 MB 를 자동으로
 * 내려받으면 안 되기 때문이다. 카드는 "무엇이 왔는지"(이름·크기)까지만 보여 준다.
 *
 * 재생 자체는 비밀채팅이 쓰던 `LargeVideoContent` 를 그대로 재사용한다(다운로드 %·
 * 복호 % 표시가 이미 그 안에 있다). 여기서 다시 구현하면 두 벌이 어긋난다.
 *
 * ⚠️ 그 컴포넌트는 `expo-video`·`react-native-pdf` 같은 무거운 네이티브 모듈을 끌고 온다.
 * 정적으로 import 하면 **채팅방을 여는 것만으로** 그 전부가 로드된다(테스트 그래프도 같이
 * 무너진다). 그래서 모달을 여는 순간에만 동적으로 불러온다.
 */
type LargeVideoPlayer = ComponentType<{
  refPayload: MediaRefPayload;
  keyPresent: boolean;
  allowSave?: boolean;
}>;

/**
 * `onLongPress` 를 받는 이유: 이 카드가 자체 `Pressable` 을 갖고 있어서, 상위 말풍선이
 * 롱프레스를 걸어 놔도 여기서 제스처를 삼킨다. 그래서 대용량 동영상 메시지에만
 * 리액션·삭제 액션 메뉴를 **어떤 경로로도 열 수 없었다** — 바로 옆 미디어·문서 말풍선은
 * 전부 forward 하는데 여기만 빠져 있었다.
 */
export function LargeVideoBubble({
  payload,
  mine,
  onLongPress,
  showPreview = false,
  ephemeral = false,
  messageId,
}: {
  payload: MediaRefPayload;
  mine: boolean;
  onLongPress?: () => void;
  /** 이 말풍선의 메시지 id — 스레드 안이면 뷰어를 스레드가 쥐게 넘긴다(줄이 다시 마운트돼도 안 닫힌다). */
  messageId?: string;
  /**
   * 예전엔 저장 버튼을 가렸다. 동영상은 이제 늘 보기만 하므로(2026-10-21) 쓰지 않는다 —
   * 호출부 호환으로만 남긴다.
   */
  blockDownload?: boolean;
  /**
   * 봉투의 포스터 · 길이로 작은 동영상과 같은 말풍선(포스터 + ▶ + `0:14 · 70MB`)을 그린다
   * (2026-10-21). **일반채팅만** 켠다 — 비밀채팅 말풍선에 잠금 없는 미리보기를 그리면 안 된다.
   */
  showPreview?: boolean;
  /**
   * 보호된 작성자(일반 1:1 모듈 보호 · 2026-11-01)의 동영상 — 포스터를 디스크 캐시에 두지 않는다
   * (`mediaImageSourceProps`). 키를 지운 뒤에도 미리보기 그림이 기기에 남지 않게.
   */
  ephemeral?: boolean;
}) {
  const t = useT();
  // 내 말풍선 배경이 고른 마스티콘 색 — 캡션 글자도 그 배경에 맞춘다.
  const myColors = useMyBubbleColors();
  const [open, setOpen] = useState(false);
  const openInHost = useOpenLargeVideo();
  const { width: viewportWidth } = useWindowDimensions();
  const tileWidth = Math.min(TILE_WIDTH, maxBubbleMediaWidth(viewportWidth));
  const sizeLabel = formatSize(payload.size, t);
  // 미리보기 — 봉투에 실려 왔고 이 방이 그려도 되는 곳일 때만.
  const poster = useMemo(() => {
    if (!showPreview) return null;
    const { durationMs, thumbnail } = mediaRefPreviewOf(payload);
    if (durationMs === undefined && thumbnail === undefined) return null;
    const source =
      thumbnail === undefined
        ? null
        : mediaPreviewSourceOf({ contentType: payload.mime, thumbnail });
    const durationLabel = formatMediaDuration(durationMs);
    return {
      source,
      size: mediaPreviewSize(thumbnail, tileWidth),
      meta: durationLabel.length > 0 ? `${durationLabel} · ${sizeLabel}` : sizeLabel,
    };
  }, [showPreview, payload, tileWidth, sizeLabel]);
  // 받기·복호 진행률은 전체 화면 플레이어(`LargeVideoContent`)가 스토어에 흘린다.
  // 카드가 **같은 키**를 구독하므로, 모달이 떠 있는 동안 뒤 말풍선도 같은 단계·같은
  // 퍼센트를 들고 있다(뷰어를 닫고 여는 사이에 값이 끊기지 않는다).
  //
  // ⚠️ 모달을 닫으면 링은 사라지고 카드는 `크기 · 탭해서 재생` 로 돌아간다. RN Modal 은
  // visible=false 면 children 을 언마운트하고, `LargeVideoContent` 의 정리가 **전송을
  // 실제로 끊은 뒤**(AbortController) 진행률 엔트리를 회수하기 때문이다 — 즉 링이
  // 사라지는 것과 전송이 멈추는 것이 같은 사건이다. (예전엔 정리가 엔트리만 지우고
  // 네이티브 다운로드는 계속 돌아, 사용자가 보는 것과 실제가 어긋났다.)
  const progress = useMediaProgress(mediaBlobProgressKey(payload.media_id));

  return (
    <>
      <Pressable
        testID="large-video-bubble"
        onPress={() => {
          if (openInHost !== null && messageId !== undefined) openInHost(messageId, payload);
          else setOpen(true);
        }}
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t(
          `Play video ${payload.name} ${sizeLabel}`,
          `동영상 ${payload.name} ${sizeLabel} 재생`,
        )}
        style={styles.tile}
      >
        {/* 스켈레톤 — 대용량 경로에는 포스터가 없다(`MediaRefPayload` 에 썸네일 필드가
            없다). 그래서 "무엇이 올 자리인지" 만 먼저 그려 두고, 받는 동안 그 위에
            진행률을 얹는다. 파일 행으로 그리면 동영상인지 문서인지 한눈에 안 들어온다. */}
        <VideoSkeletonTile
          progress={progress}
          width={poster?.size.width ?? tileWidth}
          testID="large-video-bubble-ring"
          ephemeral={ephemeral}
          {...(poster !== null && { poster })}
        />
        {/* 이름·크기는 타일 **아래**에 둔다 — 목업의 사진 말풍선과 같은 자리다. 미리보기가 있으면
            작은 동영상처럼 타일 안 칩(`0:14 · 70MB`)이 대신한다. */}
        {poster === null ? (
          <View style={[styles.caption, { width: tileWidth }]}>
            <Text
              style={[
                styles.name,
                mine ? [styles.onLime, { color: myColors.headline }] : styles.onDark,
              ]}
              numberOfLines={1}
            >
              {payload.name || t('Video', '동영상')}
            </Text>
            <Text
              style={[
                styles.hint,
                mine ? [styles.hintOnLime, { color: myColors.body }] : styles.hintOnDark,
              ]}
            >
              {sizeLabel}
            </Text>
          </View>
        ) : null}
      </Pressable>

      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <ViewerScreenLockCover>
          <LargeVideoViewerContent payload={payload} onClose={() => setOpen(false)} />
        </ViewerScreenLockCover>
      </Modal>
    </>
  );
}

/**
 * 큰 동영상 전체 화면 뷰어 — 말풍선 밖(파일 모아보기)에서 바로 연다. 떠 있는 동안만 마운트한다.
 * 말풍선과 같은 내용(`LargeVideoViewerContent`)이라 받기 · 복호 · 진행률이 한 벌이다.
 */
export function LargeVideoViewerModal({
  payload,
  onClose,
}: {
  payload: MediaRefPayload;
  onClose: () => void;
}) {
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <ViewerScreenLockCover>
        <LargeVideoViewerContent payload={payload} onClose={onClose} />
      </ViewerScreenLockCover>
    </Modal>
  );
}

/**
 * 같은 동영상인 동안 처음 받은 봉투 객체를 계속 돌려준다.
 *
 * 플레이어의 받기 · 복호 이펙트는 봉투 객체에 묶여 있고, 호출부는 재렌더(읽음 표시 · 새 메시지)마다
 * 같은 메시지를 새 객체로 다시 파싱한다. 그대로 넘기면 보던 영상의 전송이 끊기고 평문 임시 파일이
 * 지워져 처음부터 다시 시작한다.
 */
function useHeldVideoPayload(incoming: MediaRefPayload): MediaRefPayload {
  const [held, setHeld] = useState(incoming);
  if (held.media_id === incoming.media_id && held.file_key === incoming.file_key) return held;
  setHeld(incoming);
  return incoming;
}

/**
 * 전체 화면 안쪽 — [닫기] 줄 + 플레이어. RN `Modal` 은 닫히면 children 을 언마운트하므로
 * 플레이어 모듈 적재 상태도 뷰어가 떠 있는 동안만 산다(다시 열면 이미 적재된 모듈이라 곧바로 풀린다).
 */
function LargeVideoViewerContent({
  payload: incomingPayload,
  onClose,
}: {
  payload: MediaRefPayload;
  onClose: () => void;
}) {
  const payload = useHeldVideoPayload(incomingPayload);
  // ⚠️ 전체 화면은 RN `Modal` 안이라 `<SafeAreaView>` 가 인셋을 0 으로 잰다 — [닫기] 가 상태바
  // (시계 · 배터리) 위에 겹쳐 그려졌다(2026-10-23 제보). 앱 윈도우 기준 인셋을 패딩으로 직접 얹는다
  // (`media-preview-viewer` · `drm-viewer-modal` 과 같은 규칙).
  const t = useT();
  const insets = useSafeInsets();
  const myColors = useMyBubbleColors();
  const [Player, setPlayer] = useState<LargeVideoPlayer | null>(null);
  // 뷰어 모듈 적재 실패 — 예전엔 `.catch()` 가 없어서 실패가 **아무 데도 안 잡혔다.**
  // 그러면 `Player` 가 null 로 굳어 스피너만 영원히 돌고, 사용자는 물론 로그에도
  // 아무것도 안 남는다. 실패를 상태로 만들어 화면에 말하고 다시 시도할 길을 준다.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    if (Player !== null) return;
    let cancelled = false;
    void import('@/features/media/secure-media-viewer-screen')
      .then((mod) => {
        if (!cancelled) setPlayer(() => mod.LargeVideoContent as LargeVideoPlayer);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn('[large-media] 뷰어 모듈을 불러오지 못했다 ·', err);
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [Player, loadAttempt]);

  return (
    <View
      style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
      testID="large-video-viewer"
    >
      <View style={styles.viewerBar}>
        <View />
        <Pressable
          testID="large-video-close"
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('Close', '닫기')}
          style={styles.close}
        >
          <Text style={[styles.closeText, { color: myColors.background }]}>
            {t('Close', '닫기')}
          </Text>
        </Pressable>
      </View>
      {/* 받는 중 링 · 여는 중 · 실패 안내가 화면 **가운데**에 오게 남은 영역을 채운다 — 예전엔
          플레이어의 받는 중 상자가 높이를 갖지 않아 [닫기] 바로 아래 맨 위에 붙었다. */}
      <View style={styles.viewerBody}>
        {/* keyPresent: 라이브 스택은 파일키가 봉투 안에 그대로 있다(방 키 게이트 없음). */}
        {Player !== null ? (
          // 동영상은 보기만 한다 (2026-10-21 · `isSaveableMedia`) — 저장 버튼을 넘기지 않는다.
          <Player refPayload={payload} keyPresent allowSave={false} />
        ) : loadFailed ? (
          <ViewerLoadFailed
            onRetry={() => {
              // 실패 표시를 먼저 내려야 다음 렌더에서 로딩 화면으로 돌아가고,
              // attempt 증가가 이펙트를 다시 태운다.
              setLoadFailed(false);
              setLoadAttempt((n) => n + 1);
            }}
          />
        ) : (
          <ViewerLoading payload={payload} />
        )}
      </View>
    </View>
  );
}

/**
 * **보내는 중** 동영상 말풍선 — 카톡처럼 전송을 누른 순간 방 맨 아래에 나타난다.
 *
 * ## 왜 별도 컴포넌트인가
 *
 * 대용량 동영상은 옵티미스틱 row 가 **업로드가 끝난 뒤에야** 삽입된다(파일키를 담은
 * 봉투는 업로드가 끝나야 만들어진다). 그래서 봉인·업로드 중에는 그릴 말풍선이 없고,
 * 예전에는 입력창 위 진행바 하나가 전부였다 — 방 안에는 아무 일도 안 일어나 보였다.
 *
 * 이 타일은 그 빈 구간을 메운다. 진짜 메시지 목록에 끼워 넣지 않고 `inverted`
 * FlatList 의 `ListHeaderComponent`(= 화면 최하단) 로 그린다 — 가짜 `NormalMessage`
 * 를 만들면 검색 인덱스·나감 앵커·반응이 전부 그 유령 row 를 실제 메시지로 센다.
 *
 * 업로드가 끝나면 진행률 엔트리가 사라지고 진짜 말풍선이 같은 자리에 들어온다.
 */
export function SendingVideoBubble({
  progress,
  name,
  size,
  inlineMaxBytes = INLINE_VIDEO_MAX_BYTES,
}: {
  progress: { phase: MediaProgressPhase; ratio: number | null };
  name: string;
  size: number;
  /** 카드로 끝나는 크기의 상한 — 일반 방은 8MiB, 비밀 1:1 은 48MiB 까지 한 덩어리로 보낸다. */
  inlineMaxBytes?: number;
}) {
  const t = useT();
  const { width: viewportWidth } = useWindowDimensions();
  const maxWidth = maxBubbleMediaWidth(viewportWidth);
  // 다 보낸 뒤의 말풍선과 크기를 맞춘다 — 작은 영상은 포스터 없는 정사각 카드, 큰 영상은 16:9 타일이 된다.
  const inline = size > 0 && size <= inlineMaxBytes;
  const tileWidth = Math.min(inline ? INLINE_CARD_SIZE : TILE_WIDTH, maxWidth);
  // 다 보낸 뒤의 동영상 말풍선과 **같은 모양**이다 (2026-10-21 · "동영상 올리는 UI 도 현재
  // 디자인에 맞게 통일되게"). 예전엔 라임 상자 + 파일명 줄이라 업로드가 끝나는 순간 테두리
  // 없는 타일로 바뀌며 말풍선이 튀었다. 이제 같은 크기의 어두운 타일 위에 링만 얹고, 시각이
  // 붙는 자리에 "보내는 중" 을 둔다.
  return (
    <View
      style={styles.sendingRow}
      accessibilityLabel={t(
        `Sending video ${name || ''} ${formatSize(size, t)}`,
        `동영상 ${name || ''} ${formatSize(size, t)} 보내는 중`,
      )}
    >
      <Text style={styles.sendingStatus}>{t('Sending', '보내는 중')}</Text>
      <VideoSkeletonTile
        progress={progress}
        width={tileWidth}
        {...(inline && { height: tileWidth })}
        testID="sending-video-ring"
      />
    </View>
  );
}

/**
 * 전체 화면 뷰어가 **아직 안 뜬 동안** 보여 주는 화면.
 *
 * 예전엔 맨 `ActivityIndicator` 하나였다. 그런데 이 자리는 생각보다 오래 걸릴 수 있다 —
 * 뷰어(`secure-media-viewer-screen`)는 동적 import 라, debug 빌드에서는 Metro 가 그
 * 시점에 2천 개가 넘는 모듈을 번들한다(2026-09-08 실측: **9분 12초**). 그동안 화면에는
 * 아무 설명 없는 스피너만 돌아서, 사용자에겐 "무한 로딩" 으로 보였고 실제로 그렇게 제보가
 * 왔다. 릴리즈는 번들이 구워져 있어 즉시 뜨지만, 느린 회선에서 같은 모양이 될 수 있다.
 *
 * 그래서 (1) 무엇을 기다리는지 말하고, (2) 길어지면 "원래 그럴 수 있다" 는 것까지 알린다.
 * 지연 문구는 처음부터 띄우지 않는다 — 대개는 금방 끝나는데 먼저 띄우면 멀쩡한 경우까지
 * 느리다고 광고하는 꼴이 된다.
 */
export function ViewerLoading({ payload }: { payload: MediaRefPayload }) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), VIEWER_SLOW_HINT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View style={styles.viewerLoading} testID="large-video-viewer-loading">
      {/* 방금 누른 말풍선과 **같은 타일**을 그대로 띄운다 — 크기·색이 같아서 카드가
          전체 화면으로 커진 것처럼 이어진다. 검은 화면에 스피너만 있으면 무엇을 눌렀는지
          조차 사라져서, 기다리는 사람은 잘못 눌렀는지부터 의심하게 된다. */}
      <View style={styles.skeleton}>
        <View style={styles.overlay}>
          <ActivityIndicator size="large" color={mc.background} />
        </View>
      </View>
      {/* 이름·용량은 말풍선과 같은 자리(타일 아래)에 둔다. 특히 용량은 이 기다림이
          10초짜리인지 5분짜리인지를 가늠할 유일한 단서다. */}
      <View style={styles.viewerLoadingCaption}>
        <Text style={styles.viewerLoadingName} numberOfLines={1}>
          {payload.name || t('Video', '동영상')}
        </Text>
        <Text style={styles.viewerLoadingSize}>{formatSize(payload.size, t)}</Text>
      </View>
      <Text style={styles.viewerLoadingText}>{t('Opening video', '동영상을 여는 중')}</Text>
      {slow ? (
        <Text style={styles.viewerLoadingHint}>
          {t('It may take a while the first time', '처음 열 때는 준비에 시간이 걸릴 수 있어요')}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * 뷰어 모듈을 못 불러왔을 때. **막다른 길을 만들지 않는 것**이 요점이다.
 *
 * 원인은 대개 일시적이다(개발 중 Metro 끊김 · 느린 회선). 그래서 되돌아가는 길과
 * 다시 시도하는 길을 둘 다 준다 — 예전처럼 스피너만 남으면 사용자가 할 수 있는 게
 * 앱을 죽이는 것뿐이다.
 */
function ViewerLoadFailed({ onRetry }: { onRetry: () => void }) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  return (
    <View style={styles.viewerLoading} testID="large-video-viewer-failed">
      <Text style={styles.viewerLoadingText}>
        {t("Couldn't open the video", '동영상을 열지 못했어요')}
      </Text>
      <Text style={styles.viewerLoadingHint}>
        {t('Check your connection and try again', '연결을 확인한 뒤 다시 시도해 주세요')}
      </Text>
      <Pressable
        testID="large-video-viewer-retry"
        onPress={onRetry}
        accessibilityRole="button"
        style={[styles.retryButton, { backgroundColor: mc.background }]}
      >
        <Text style={[styles.retryLabel, { color: mc.headline }]}>
          {t('Try Again', '다시 시도')}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * 동영상 자리를 나타내는 스켈레톤 타일 — **보내는 쪽과 받는 쪽이 같은 것을 쓴다.**
 *
 * 대용량 경로에는 포스터가 없다(`MediaRefPayload` 에 썸네일 필드가 없다). 그래서
 * 실제 화면 대신 "여기에 동영상이 있다" 는 자리만 먼저 그리고, 진행 중이면 그 위에
 * 링과 단계·퍼센트를 얹는다.
 *
 * 두 쪽이 같은 컴포넌트를 쓰는 것이 요점이다 — 보낼 때와 받을 때 모양이 다르면 같은
 * 메시지가 기기마다 달라 보인다(이 파일 위쪽 `ChatBubbleAvatar` 주석과 같은 규율).
 */
export function VideoSkeletonTile({
  progress,
  width = TILE_WIDTH,
  height,
  testID,
  poster,
  ephemeral = false,
}: {
  progress: {
    phase: MediaProgressPhase;
    ratio: number | null;
    bytesDone?: number;
    bytesTotal?: number;
  } | null;
  width?: number;
  /** 없으면 16:9. */
  height?: number;
  testID?: string;
  /** 봉투에 실려 온 포스터 · 길이 칩 (`LargeVideoBubble` · 일반채팅만). */
  poster?: {
    source: ReturnType<typeof mediaPreviewSourceOf>;
    size: { width: number; height: number };
    meta: string;
  };
  /** 보호된 작성자의 포스터 — 디스크 캐시 없이 · placeholder 를 쓰지 않고 그린다(`mediaImageSourceProps`). */
  ephemeral?: boolean;
}) {
  const t = useT();
  // 퍼센트만으로는 800MB 짜리가 얼마나 남았는지 감이 안 온다 — "39%" 와
  // "312MB / 798MB" 는 기다릴지 말지를 정하는 데 주는 정보가 다르다. 두 값이 다
  // 있을 때만 붙인다(단계 전환 중에는 지워질 수 있는 선택 필드다).
  const bytesLabel =
    progress?.bytesDone !== undefined && progress.bytesTotal !== undefined
      ? `${formatSize(progress.bytesDone, t)} / ${formatSize(progress.bytesTotal, t)}`
      : null;
  return (
    <View
      style={[
        styles.skeleton,
        { width, height: poster?.size.height ?? height ?? Math.round((width * 9) / 16) },
      ]}
      testID="video-skeleton-tile"
    >
      {poster?.source != null ? (
        <Image
          testID="large-video-poster"
          {...mediaImageSourceProps(null, poster.source, ephemeral)}
          placeholderContentFit="cover"
          contentFit="cover"
          style={styles.posterFill}
          accessibilityLabel={t('Video preview', '동영상 미리보기')}
        />
      ) : null}
      {poster !== undefined && progress === null ? (
        <View style={styles.metaChip} pointerEvents="none">
          <Text style={styles.metaChipText} numberOfLines={1} testID="large-video-meta">
            {poster.meta}
          </Text>
        </View>
      ) : null}
      {progress !== null ? (
        <View style={styles.overlay}>
          <MediaProgressRing
            progress={progress}
            size={52}
            strokeWidth={4}
            tone="onDark"
            hideLabel
            {...(testID !== undefined && { testID })}
          />
          <Text style={styles.overlayLabel}>
            {MEDIA_PROGRESS_PHASE_LABEL[progress.phase]}
            {progress.ratio === null ? '' : ` ${Math.round(progress.ratio * 100)}%`}
          </Text>
          {bytesLabel !== null ? <Text style={styles.overlaySubLabel}>{bytesLabel}</Text> : null}
        </View>
      ) : (
        <View style={styles.overlay}>
          <View style={styles.playCircle}>
            <Text style={styles.playGlyph}>▶</Text>
          </View>
        </View>
      )}
    </View>
  );
}

/** 사람이 읽는 크기 — 소수 한 자리면 충분하다. */
export function formatSize(bytes: number, t: Translate = translate): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return t('Unknown size', '크기 미상');
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)}${units[unit]}`;
}

/** 타일 가로폭 — 말풍선 최대폭(260) 안에 들어가는 값. 사진 말풍선과 같은 기준이다. */
const TILE_WIDTH = 240; // 2026-11-09 사진과 함께 조금 키움(220 → 240)
/** 16:9 — 세로 영상이어도 이 자리에 맞춰 보여 준다(포스터가 없어 비율을 알 수 없다). */
const TILE_HEIGHT = Math.round((TILE_WIDTH * 9) / 16);
/** 스켈레톤 바탕 — 말풍선(라임/차콜) 어느 쪽에 얹혀도 영상 자리로 읽히는 어두운 회색. */
// 다 보낸 뒤의 카드(`normal-media-message-bubble` frame)와 같은 면.
const SKELETON_BG = dsColor.neutral.n700;
// 포스터 없는 인라인 동영상 카드의 크기(`planMediaPreview` 기본값).
const INLINE_CARD_SIZE = 200;

/** 이 시간을 넘겨야 "오래 걸릴 수 있다" 문구를 띄운다 — 대개는 그 전에 끝난다. */
const VIEWER_SLOW_HINT_MS = 6000;

const styles = StyleSheet.create({
  tile: { paddingVertical: 2 },
  skeleton: {
    width: TILE_WIDTH,
    height: TILE_HEIGHT,
    borderRadius: 8,
    backgroundColor: SKELETON_BG,
    overflow: 'hidden',
  },
  // 진행률·재생버튼 공통 자리 — 스켈레톤 정중앙.
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayLabel: { marginTop: 8, color: dsColor.neutral.n100, fontSize: 12, fontWeight: '600' },
  // 용량은 한 단 아래 · 한 톤 죽여서 — 단계/퍼센트가 먼저 읽혀야 한다.
  overlaySubLabel: { marginTop: 2, color: '#B8B8BD', fontSize: 11 },
  playCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // ▶ 는 글리프 특성상 광학 중심이 왼쪽이라 살짝 밀어 준다.
  playGlyph: { color: '#FFFFFF', fontSize: 20, marginLeft: 3 },
  posterFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  // 작은 동영상 말풍선(`normal-media-message-bubble` VideoInner)과 같은 칩.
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
  // 보내는 중 말풍선 — 내 메시지이므로 오른쪽 정렬. 다 보낸 동영상 말풍선처럼 상자 없이
  // 타일만 두고, 시각 자리(왼쪽 아래)에 상태를 둔다.
  sendingRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'flex-end',
    gap: 6,
    // 말풍선 줄과 같은 오른쪽 여백 — 다르면 전송이 끝날 때 말풍선이 옆으로 튄다.
    paddingHorizontal: 20,
    marginBottom: 6,
  },
  // 말풍선 옆 시각과 같은 글자 (`message-bubble` time).
  sendingStatus: { color: dsColor.neutral.n300, fontSize: 11 },
  caption: { marginTop: 6, width: TILE_WIDTH },
  name: { fontSize: 14, fontWeight: '600' },
  hint: { fontSize: 12, marginTop: 2 },
  onLime: { color: dsColor.neutral.n800 },
  onDark: { color: dsColor.neutral.n100 },
  hintOnLime: { color: dsColor.neutral.n600 },
  hintOnDark: { color: dsColor.neutral.n300 },
  viewer: { flex: 1, backgroundColor: '#000000' },
  viewerBody: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  // 상단은 [닫기] 만 오른쪽에 둔다.
  viewerBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  close: { alignSelf: 'flex-end', paddingHorizontal: 20, paddingVertical: 12 },
  closeText: { color: palette.binuLime, fontSize: 16, fontWeight: '600' },
  viewerLoading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 },
  viewerLoadingCaption: { alignItems: 'center', gap: 2 },
  retryButton: {
    marginTop: 6,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: palette.binuLime,
  },
  retryLabel: { color: dsColor.neutral.n800, fontSize: 14, fontWeight: '700' },
  viewerLoadingName: {
    color: dsColor.neutral.n100,
    fontSize: 14,
    fontWeight: '600',
    maxWidth: TILE_WIDTH,
  },
  viewerLoadingSize: { color: dsColor.neutral.n300, fontSize: 12 },
  viewerLoadingText: { color: dsColor.neutral.n100, fontSize: 15, fontWeight: '600', marginTop: 6 },
  viewerLoadingHint: {
    color: dsColor.neutral.n400,
    fontSize: 13,
    textAlign: 'center',
    paddingHorizontal: 32,
  },
});
