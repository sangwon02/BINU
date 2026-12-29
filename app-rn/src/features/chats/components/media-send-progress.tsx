import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { UiIcon, type UiIconName } from '@/components/icons/ui-icons';

import {
  MEDIA_PROGRESS_TONE,
  MEDIA_PROGRESS_PHASE_LABEL,
  MediaProgressRing,
  mediaProgressByteLabel,
} from '@/features/media/components/media-progress-ring';
import {
  useMediaProgress,
  type MediaProgressEntry,
  type MediaProgressPhase,
} from '@/features/media/media-progress-store';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useT } from '@/features/i18n/language-store';
import { redesignColors } from '@/theme/redesign';

import type { MediaSendProgress } from '../chat-room-model';

/**
 * Progress card shown INSIDE an optimistic outgoing media bubble while the file
 * is being chunk-encrypted and then uploaded. Replaces the old
 * "🎬 암호화 중 45%" body-text hack with an icon + filename + phase label + a
 * real progress bar, so the sender sees a proper loading state on the bubble.
 *
 * Styled for the sender's own (lime) bubble — dark text/fill on the bright
 * background. Only large secret videos take this path, hence the 🎬 icon.
 *
 * ⚠️ 이 막대 버전은 **라우팅되지 않는 레거시 스레드**(`secret-chat-thread.tsx`)만
 * 쓴다. 라이브 4방은 아래 {@link MediaSendProgressCard}(링)로 이행했다.
 */

const PHASE_LABEL: Record<MediaSendProgress['phase'], string> = {
  encrypting: '암호화 중',
  uploading: '업로드 중',
};

export function MediaSendProgressContent({
  progress,
  label,
}: {
  progress: MediaSendProgress;
  label: string;
}) {
  const fraction = Math.max(0, Math.min(1, progress.fraction));
  const percent = Math.round(fraction * 100);
  const phaseText = PHASE_LABEL[progress.phase];
  return (
    <View style={styles.container} accessibilityLabel={`${label} ${phaseText} ${percent}퍼센트`}>
      <View style={styles.header}>
        <Text style={styles.icon}>🎬</Text>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            {label}
          </Text>
          <Text style={styles.phase}>{phaseText}</Text>
        </View>
        <Text style={styles.percent}>{percent}%</Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${percent}%` }]} />
      </View>
    </View>
  );
}

/**
 * 라이브 4방(일반 1:1·일반 그룹·비밀 1:1·비밀 그룹)의 전송 진행률 — 입력창 위 카드.
 *
 * ## 왜 여전히 말풍선 밖인가
 *
 * 옵티미스틱 row 는 봉인·업로드가 **다 끝난 뒤** `sendMediaMessage` 안에서 삽입된다
 * (`use-normal-conversation.ts` / `use-normal-group.ts`). 즉 암호화·업로드가 도는
 * 동안에는 그릴 말풍선이 아직 없다. 순서를 뒤집으면 파이프라인·DAO 까지 건드려야
 * 해서 그건 별개 작업이다. **받는 쪽 링은 말풍선 안에 있다** — 그쪽은 row 가 이미
 * 존재하기 때문이다.
 *
 * ## 값의 출처가 둘인 이유
 *
 * `progressKey` (진행률 스토어)가 정본이다. `fallback` 은 훅의 자체 state 로,
 * 스토어에 첫 프레임이 들어오기 전이나 **훅이 mock 된 테스트**에서 카드가 사라지지
 * 않게 받쳐 준다. 둘 다 없으면 아무것도 그리지 않는다.
 */
export function MediaSendProgressCard({
  progressKey,
  fallback = null,
}: {
  progressKey: string | null;
  fallback?: MediaSendProgress | null;
}) {
  const t = useT();
  const live = useMediaProgress(progressKey);
  // 이 카드는 내 말풍선 색 띠 위에 놓인다 — 글자도 그 배경에 맞춘다.
  const myColors = useMyBubbleColors();
  const entry: MediaProgressEntry | null =
    live ??
    (fallback === null
      ? null
      : { phase: fallback.phase as MediaProgressPhase, ratio: fallback.fraction });
  if (entry === null) return null;

  const percent = entry.ratio === null ? null : Math.round(entry.ratio * 100);
  const byteText = mediaProgressByteLabel(entry);
  const phaseText = MEDIA_PROGRESS_PHASE_LABEL[entry.phase];
  const attachLabel = entry.label ?? t('Attachment', '첨부');
  return (
    <View
      style={cardStyles.row}
      testID="media-send-progress-card"
      accessibilityLabel={t(
        `${attachLabel} ${phaseText}${percent === null ? '' : ` ${percent} percent`}`,
        `${attachLabel} ${phaseText}${percent === null ? '' : ` ${percent}퍼센트`}`,
      )}
    >
      {/* 카드 배경이 라임이라 링도 어두운 잉크로 뒤집는다(라임 위 라임은 안 보인다). */}
      <MediaProgressRing
        progress={entry}
        size={40}
        strokeWidth={3}
        tone={MEDIA_PROGRESS_TONE.onLime}
        hideLabel
        testID="media-send-progress-ring"
      />
      <View style={cardStyles.text}>
        {/* 이모지(🎬) 대신 앱 아이콘 세트 — 종류에 맞는 아이콘 (2026-10-21 · 디자인 통일). */}
        <View style={cardStyles.titleRow}>
          <UiIcon
            name={progressIconOf(entry)}
            size={15}
            color={myColors.headline}
            testID="media-send-progress-icon"
          />
          <Text style={[cardStyles.title, { color: myColors.headline }]} numberOfLines={1}>
            {attachLabel}
          </Text>
        </View>
        <Text style={[cardStyles.phase, { color: myColors.body }]} numberOfLines={1}>
          {phaseText}
          {percent === null ? '' : ` · ${percent}%`}
          {byteText.length > 0 ? ` · ${byteText}` : ''}
        </Text>
      </View>
    </View>
  );
}

/** 진행 중인 첨부 종류 → 아이콘. 동영상 표식이 없으면 파일명 확장자로 사진을 가린다. */
export function progressIconOf(entry: Pick<MediaProgressEntry, 'isVideo' | 'label'>): UiIconName {
  if (entry.isVideo === true) return 'video';
  const ext = (entry.label ?? '').split('.').pop()?.toLowerCase() ?? '';
  return ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif', 'bmp'].includes(ext)
    ? 'image'
    : 'fileText';
}

/**
 * 입력창 위 전송 진행 띠 — **동영상은 띄우지 않는다** (2026-10-21 · 디자인 통일).
 *
 * 동영상은 방 맨 아래 "보내는 중" 타일(`SendingVideoBubble`)이 같은 진행률을 보여 준다.
 * 예전엔 그 타일과 이 띠가 같은 11% 를 두 번 보여 줬다. 사진 · 문서는 방 안에 그릴 자리가
 * 없으니 예전처럼 이 띠에 보인다. `fallback` 은 대용량 동영상 훅의 자체 상태라 언제나
 * 동영상이다.
 */
export function ComposerSendProgressBar({
  progressKey,
  fallback = null,
  style,
}: {
  progressKey: string | null;
  fallback?: MediaSendProgress | null;
  style?: StyleProp<ViewStyle>;
}) {
  const live = useMediaProgress(progressKey);
  if (live === null && fallback === null) return null;
  if (live?.isVideo === true || (live === null && fallback !== null)) return null;
  return (
    <View testID="large-video-progress" style={style}>
      <MediaSendProgressCard progressKey={progressKey} fallback={fallback} />
    </View>
  );
}

const cardStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  text: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { flexShrink: 1, color: redesignColors.onLimeHeadline, fontSize: 14, fontWeight: '700' },
  phase: { color: redesignColors.onLimeBody, fontSize: 12, marginTop: 2 },
});

const FILL_COLOR = '#1B6E00'; // dark green — reads on the lime bubble, matches mention color
const ON_LIME_MUTED = 'rgba(0,0,0,0.55)';

const styles = StyleSheet.create({
  container: { minWidth: 190 },
  header: { flexDirection: 'row', alignItems: 'center' },
  icon: { fontSize: 22 },
  headerText: { flex: 1, marginHorizontal: 8 },
  title: { color: '#000000', fontSize: 14, fontWeight: '700' },
  phase: { color: ON_LIME_MUTED, fontSize: 12, marginTop: 1 },
  percent: { color: '#000000', fontSize: 13, fontWeight: '700' },
  track: {
    marginTop: 10,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(0,0,0,0.15)',
    overflow: 'hidden',
  },
  fill: { height: 6, borderRadius: 3, backgroundColor: FILL_COLOR },
});
