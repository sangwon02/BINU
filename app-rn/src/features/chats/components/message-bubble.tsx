import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { palette } from '@/theme/colors';

import { AVATAR_FALLBACK_BG, AVATAR_FALLBACK_MARK } from '@/features/friends/components/friend-row';

import { parseBubblePayload, type SecretShortcutCardPayload } from '../chat-card';
import { formatMessageTime, shouldHideRevealText, type ChatMessage } from '../chat-room-model';
import { buildMentionSegments } from '../mention-util';
import {
  ContactCardContent,
  FriendCardContent,
  SecretShortcutCardContent,
  dialContact,
} from './card-bubble-content';
import { LockedMessageBars } from './locked-message-bars';
import { MediaSendProgressContent } from './media-send-progress';
import { SecretMediaCardContent } from './secret-media-card-content';
import { NormalMediaContent } from './normal-media-content';
import { dsColor } from '@/theme/design-system';

/**
 * Single chat bubble, visuals ported 1:1 from the legacy ChatRoom ChatBubble
 * (Color.kt / ChatRoomScreen.kt): mine = BinuLime on the right with a sharp
 * top-right corner; theirs = charcoal on the left with a sharp top-left corner.
 */
const THEIRS_BG = dsColor.neutral.n700;
const META_GRAY = dsColor.neutral.n300;
const BUBBLE_MAX_WIDTH = 260;
// 기본 프로필(사진 미업로드) — 목록 행 `PixelAvatar` 와 같은 색, 같은 비율의 마크
// (AVATAR 48 에 26×27 → 아바타 32 기준). 채팅방 버블만 이니셜을 그려서 같은 사람이
// 화면마다 다른 얼굴로 보이던 것을 맞춘다.
const AVATAR_SIZE = 32;
const AVATAR_MARK_WIDTH = Math.round((26 * AVATAR_SIZE) / 48);
const AVATAR_MARK_HEIGHT = Math.round((27 * AVATAR_SIZE) / 48);

interface MessageBubbleProps {
  message: ChatMessage;
  /** Show the sender label above a peer's bubble (first in a run / after a gap). */
  showSender: boolean;
  /** Open the secure media viewer for a media-marker message (secret thread). */
  onMediaPress?: (messageId: string) => void;
  /** Long-press → message-action menu (edit/delete/reply). Skipped for pending/deleted. */
  onLongPress?: (message: ChatMessage) => void;
  /** Group rooms (#17): color `@nickname` spans; highlight the viewer's own. */
  highlightMentions?: boolean;
  viewerNickname?: string;
  /** Friend-card (#17) tap → open that user's profile. */
  onOpenProfile?: (username: string) => void;
  /**
   * 비밀채팅 바로가기 카드 탭 → 카드가 가리키는 비밀방으로 이동. 카드 payload 와 그
   * 카드를 **보낸 사람**을 함께 넘긴다 — 방장은 보낸 사람이고, 방 id 를 안 싣던
   * 구버전 카드는 발신자로만 갈 방을 되찾을 수 있다.
   */
  onOpenSecretShortcut?: (payload: SecretShortcutCardPayload, senderUserId: string) => void;
  /** 상대 버블 옆 프로필 사진 URL (null → 이니셜 아바타). */
  avatarUri?: string | null;
  /** 눌러서 보기 정책 ON — 본문을 숨기고 탭하면 공개(텍스트 버블만). */
  tapToRevealEnabled?: boolean;
  /** 이 메시지가 이미 공개됐는지(공개된 id 집합에 포함). */
  revealed?: boolean;
  /** 숨겨진 버블 탭 → 이 메시지를 공개 요청. */
  onReveal?: (messageId: string) => void;
}

/** 상대 버블 왼쪽의 프로필 아바타 — 탭하면 그 사람 프로필로. 같은 사람의
 *  연속 메시지에서는 정렬 유지를 위한 스페이서만 렌더링(카톡 규칙). */
function SenderAvatar({
  message,
  showSender,
  avatarUri,
  onOpenProfile,
}: Pick<MessageBubbleProps, 'message' | 'showSender' | 'avatarUri' | 'onOpenProfile'>) {
  if (!showSender) return <View style={styles.avatarSpacer} />;
  const open = onOpenProfile ? () => onOpenProfile(message.senderUserId) : undefined;
  return (
    <Pressable
      onPress={open}
      disabled={!open}
      accessibilityRole={open ? 'button' : undefined}
      accessibilityLabel={`${message.senderLabel} 프로필 열기`}
      style={styles.avatarWrap}
    >
      {avatarUri ? (
        <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
      ) : (
        // 사진이 없으면 이니셜이 아니라 기본 프로필 마크 — 목록 행·버블 아바타
        // (`ChatBubbleAvatar`)와 같은 규칙이다.
        <View style={styles.avatarFallback}>
          <OnboardingPixelMark
            width={AVATAR_MARK_WIDTH}
            height={AVATAR_MARK_HEIGHT}
            color={AVATAR_FALLBACK_MARK}
          />
        </View>
      )}
    </Pressable>
  );
}

export function MessageBubble({
  message,
  showSender,
  onMediaPress,
  onLongPress,
  highlightMentions,
  viewerNickname,
  onOpenProfile,
  onOpenSecretShortcut,
  avatarUri,
  tapToRevealEnabled,
  revealed,
  onReveal,
}: MessageBubbleProps) {
  const mine = message.isMine;
  const time = formatMessageTime(message.ts);
  // 내 메시지에만 읽음/보냄 표시 — 상대 버블은 receiptStatus 를 노출하지 않는다.
  // 서버 echo 로 확정(pending 해제)된 내 메시지는 상대가 열람하면 "읽음", 그 전엔
  // "보냄"(sent/delivered). 아직 전송 확정 전(pending)이면 라벨 없이 시간만.
  const receiptLabel =
    !mine || message.pending ? null : message.receiptStatus === 'read' ? '읽음' : '보냄';
  // 사라지는 메시지 표시 — 타이머가 걸린 버블 옆에 "⏱ N초" 칩(Kotlin
  // `messageTimerSummary` 파리티). 만료된 메시지는 리스트에서 이미 제거된다.
  const disappearLabel = message.expireAfterSec != null ? `⏱ ${message.expireAfterSec}초` : null;
  // 카카오식 안읽은 인원 수 — 발신자를 뺀 멤버 중 아직 안 읽은 사람 수. 모두
  // 읽으면(0) 사라진다. 내/상대 버블 모두 표시하고 WS message.read 로 라이브 감소.
  const unreadLabel =
    !message.pending && !message.deleted && message.unreadCount != null && message.unreadCount > 0
      ? String(message.unreadCount)
      : null;
  const timeLabel = [message.isEdited ? '수정됨' : null, receiptLabel, time]
    .filter((part): part is string => Boolean(part))
    .join(' · ');

  if (message.deleted) {
    return (
      <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
        <View style={styles.column}>
          {showSender && !mine ? <Text style={styles.sender}>{message.senderLabel}</Text> : null}
          <View
            style={[
              styles.bubble,
              styles.bubbleDeleted,
              mine ? styles.bubbleMine : styles.bubbleTheirs,
            ]}
          >
            <Text style={styles.deletedText}>삭제된 메시지</Text>
          </View>
        </View>
      </View>
    );
  }

  // An optimistic large-media send still being encrypted/uploaded — the bubble
  // shows a progress bar and is not yet tappable (nothing to open).
  const sending = message.pending && message.progress != null;
  // Normal-chat server media (이슈 #10): an image thumbnail; tapping saves to the gallery.
  const isNormalMedia = message.mediaUrl != null;
  // A media message taps through: secret → secure viewer, normal → gallery save.
  const openMedia =
    onMediaPress && !sending && ((message.media && !message.locked) || isNormalMedia)
      ? () => onMediaPress(message.id)
      : undefined;
  const bubbleText = message.locked ? `🔒 ${message.body}` : message.body;
  // Magic-tag card payload (#17): friend / contact card, or plain text.
  const payload = !isNormalMedia && !message.locked ? parseBubblePayload(message.body) : null;
  const cardPress =
    payload?.kind === 'friend' && onOpenProfile
      ? () => onOpenProfile(payload.username)
      : payload?.kind === 'contact' && payload.phone
        ? () => dialContact(payload.phone as string)
        : payload?.kind === 'secret_shortcut' && onOpenSecretShortcut
          ? // 카드 payload(어느 방인지)와 발신자(방장이 누구인지)를 함께 넘긴다.
            () => onOpenSecretShortcut(payload, message.senderUserId)
          : undefined;
  // Long-press opens the action menu (the menu gates which actions are shown).
  const longPress = onLongPress && !message.pending ? () => onLongPress(message) : undefined;
  // 눌러서 보기: 평문 텍스트 버블만 숨긴다(카드는 payload 로 추가 제외). 숨겨진
  // 버블을 탭하면 그 메시지 하나만 공개된다(Kotlin onRevealMessage 파리티).
  const hideText =
    !payload && shouldHideRevealText(message, tapToRevealEnabled ?? false, revealed ?? false);
  const revealPress = hideText && onReveal ? () => onReveal(message.id) : undefined;
  const primaryPress = revealPress ?? openMedia ?? cardPress;

  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
      {!mine ? (
        <SenderAvatar
          message={message}
          showSender={showSender}
          avatarUri={avatarUri}
          onOpenProfile={onOpenProfile}
        />
      ) : null}
      <View style={styles.column}>
        {showSender && !mine ? <Text style={styles.sender}>{message.senderLabel}</Text> : null}
        <View style={[styles.metaRow, mine ? styles.metaRowMine : styles.metaRowTheirs]}>
          {mine ? (
            <View style={[styles.metaCol, styles.metaColMine]}>
              {unreadLabel ? <Text style={styles.unreadCount}>{unreadLabel}</Text> : null}
              {disappearLabel ? <Text style={styles.disappearChip}>{disappearLabel}</Text> : null}
              <Text style={styles.time}>{timeLabel}</Text>
            </View>
          ) : null}
          <Pressable
            onPress={primaryPress}
            onLongPress={longPress}
            delayLongPress={300}
            disabled={!primaryPress && !longPress}
            accessibilityRole={primaryPress ? 'button' : undefined}
            accessibilityLabel={
              hideText
                ? '눌러서 보기'
                : openMedia
                  ? '미디어 열기'
                  : cardPress
                    ? '카드 열기'
                    : undefined
            }
            style={[
              styles.bubble,
              mine ? styles.bubbleMine : styles.bubbleTheirs,
              message.locked ? styles.bubbleLocked : null,
            ]}
          >
            {message.replyTo ? (
              <View style={styles.quote}>
                <Text style={styles.quoteSender} numberOfLines={1}>
                  {message.replyTo.senderLabel ?? '답장'}
                </Text>
                <Text style={styles.quoteSnippet} numberOfLines={1}>
                  {message.replyTo.snippet ?? '🔒 비밀 메시지'}
                </Text>
              </View>
            ) : null}
            {message.locked ? (
              // 잠긴 메시지 — "[Encrypted message]" 텍스트 대신 블러 느낌의
              // 스켈레톤 바 (평문이 없어 진짜 블러는 불가능, fail-closed).
              <LockedMessageBars light={!mine} />
            ) : sending && message.progress ? (
              <MediaSendProgressContent
                progress={message.progress}
                label={message.media?.name ?? '동영상'}
              />
            ) : message.media ? (
              // 비밀 미디어 — 이모지 한 줄 대신 파일타입 칩+이름 카드.
              <SecretMediaCardContent marker={message.media} isMine={mine} />
            ) : isNormalMedia ? (
              <NormalMediaContent message={message} />
            ) : payload?.kind === 'friend' ? (
              <FriendCardContent payload={payload} isMine={mine} />
            ) : payload?.kind === 'contact' ? (
              <ContactCardContent payload={payload} isMine={mine} />
            ) : payload?.kind === 'secret_shortcut' ? (
              <SecretShortcutCardContent isMine={mine} />
            ) : (
              <Text
                style={[
                  styles.body,
                  mine ? styles.bodyMine : styles.bodyTheirs,
                  message.locked ? styles.bodyLocked : null,
                  // 눌러서 보기: 본문을 투명하게 — 텍스트는 그대로 레이아웃되어 버블
                  // 크기/모양은 유지되고 글자만 안 보인다(Kotlin Color.Transparent 파리티).
                  hideText ? styles.bodyHidden : null,
                ]}
              >
                {hideText
                  ? bubbleText
                  : highlightMentions && !message.locked
                    ? buildMentionSegments(bubbleText, viewerNickname).map((seg, i) =>
                        seg.isMention ? (
                          <Text
                            key={i}
                            style={[
                              styles.mention,
                              { color: mine ? '#1B6E00' : palette.binuLime },
                              seg.isViewer && styles.mentionViewer,
                            ]}
                          >
                            {seg.text}
                          </Text>
                        ) : (
                          seg.text
                        ),
                      )
                    : openMedia
                      ? `${bubbleText} ›`
                      : bubbleText}
              </Text>
            )}
          </Pressable>
          {!mine ? (
            <View style={[styles.metaCol, styles.metaColTheirs]}>
              {unreadLabel ? <Text style={styles.unreadCount}>{unreadLabel}</Text> : null}
              {disappearLabel ? <Text style={styles.disappearChip}>{disappearLabel}</Text> : null}
              <Text style={styles.time}>{timeLabel}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    width: '100%',
    marginVertical: 4,
    flexDirection: 'row',
  },
  avatarWrap: { marginRight: 8, marginTop: 2 },
  avatarImage: { width: 32, height: 32, borderRadius: 12 },
  avatarFallback: {
    width: 32,
    height: 32,
    borderRadius: 12,
    backgroundColor: AVATAR_FALLBACK_BG,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarSpacer: { width: 40 },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubbleLocked: { backgroundColor: dsColor.neutral.n600, opacity: 0.7 },
  bodyLocked: { color: dsColor.neutral.n400, fontStyle: 'italic' },
  bubbleDeleted: { opacity: 0.6 },
  deletedText: { color: META_GRAY, fontSize: 14, fontStyle: 'italic' },
  column: { maxWidth: BUBBLE_MAX_WIDTH },
  sender: {
    color: META_GRAY,
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 2,
    paddingHorizontal: 4,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  metaRowMine: { justifyContent: 'flex-end' },
  metaRowTheirs: { justifyContent: 'flex-start' },
  bubble: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    maxWidth: BUBBLE_MAX_WIDTH,
  },
  // 2026-11-02 디자인 시스템 chat_bubble: 세 귀 8 · 보내는 쪽 위 귀만 직각(옛 값 24/8).
  bubbleMine: {
    backgroundColor: palette.binuLime,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 0,
    borderBottomRightRadius: 8,
    borderBottomLeftRadius: 8,
  },
  bubbleTheirs: {
    backgroundColor: THEIRS_BG,
    borderTopLeftRadius: 0,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    borderBottomLeftRadius: 8,
  },
  quote: {
    borderLeftWidth: 3,
    borderLeftColor: META_GRAY,
    paddingLeft: 8,
    marginBottom: 6,
    opacity: 0.85,
  },
  quoteSender: { fontSize: 12, fontWeight: '700', color: META_GRAY },
  quoteSnippet: { fontSize: 13, color: META_GRAY },
  body: { fontSize: 15, lineHeight: 20 },
  mention: { fontWeight: '700' },
  mentionViewer: { backgroundColor: 'rgba(214,254,81,0.22)' },
  bodyMine: { color: '#000000' },
  bodyTheirs: { color: '#FFFFFF' },
  bodyHidden: { color: 'transparent' },
  time: { color: META_GRAY, fontSize: 11 },
  metaCol: { gap: 2 },
  metaColMine: { alignItems: 'flex-end' },
  metaColTheirs: { alignItems: 'flex-start' },
  disappearChip: { color: palette.binuLime, fontSize: 10, fontWeight: '700' },
  unreadCount: { color: palette.binuLime, fontSize: 11, fontWeight: '700' },
});
