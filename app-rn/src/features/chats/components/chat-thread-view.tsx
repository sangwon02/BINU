import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/theme';

import type { SecretShortcutCardPayload } from '../chat-card';
import { dateDividerLabel, shouldShowDateDivider } from '../chat-date-separators';
import type { ChatMessage } from '../chat-room-model';
import { peerActivityDotColor, type PeerActivity } from '../peer-presence';
import { useComposerBottomInset } from '../use-composer-bottom-inset';
import { ChatComposer } from './chat-composer';
import { MessageBubble } from './message-bubble';

/** 입력창 자체의 아래 여백. 홈 인디케이터 인셋은 여기에 더해서 얹는다. */
const COMPOSER_PAD_BOTTOM = 8;

/**
 * Presentational chat thread chrome (header + message list + composer), shared
 * by the normal and secret threads. Holds no data/crypto logic — the parent
 * supplies the already-resolved `messages`.
 */
interface ChatThreadViewProps {
  title: string;
  messages: ChatMessage[];
  draft: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  sending: boolean;
  loading: boolean;
  onBack: () => void;
  emptyLabel?: string;
  /** Open the secure media viewer for a media-marker message (secret thread only). */
  onMediaPress?: (messageId: string) => void;
  /** Long-press a bubble → message-action menu (edit/delete/reply). */
  onLongPress?: (message: ChatMessage) => void;
  /** Active reply target preview shown above the composer (null = not replying). */
  replyPreview?: { senderLabel: string | null; snippet: string | null } | null;
  /** Cancel the active reply. */
  onCancelReply?: () => void;
  /** Open the conversation-settings (policy) sheet from the header ⚙. */
  onOpenSettings?: () => void;
  /** Peer presence for the header dot (secret rooms; UNKNOWN/omitted = no dot). */
  peerActivity?: PeerActivity;
  /**
   * 방장 배지 문구(비밀 1:1). 같은 상대와 여러 개 열려 있는 비밀방 중 지금 어느
   * 방에 들어와 있는지를 제목 옆에서 바로 알려 준다. null/생략 → 배지 없음.
   */
  ownerBadge?: string | null;
  /** 위 배지가 "내가 방장"인지 — 색 강조(내 방=라임)를 가른다. */
  ownerBadgeMine?: boolean;
  /** 이 방에 "동시 접속 요구"가 켜져 있는지 (헤더 자물쇠 버튼 상태). */
  copresenceRequired?: boolean;
  /** 동시 접속 요구 토글. Omitted → 버튼 자체를 렌더하지 않음 (일반방). */
  onToggleCopresence?: () => void;
  /** Open the media picker from the composer (이슈 #10). Omitted → no attach button. */
  onAttachPress?: () => void;
  /** 사라지는 메시지 시간 선택 시트 열기. Omitted → no timer button. */
  onTimerPress?: () => void;
  /** 현재 선택된 사라짐 시간(초), null = 꺼짐 — 작성기 ⏱ 버튼 표시용. */
  timerSeconds?: number | null;
  // --- group (#17) ---
  /** Secondary header line under the title (e.g. "멤버 5명"). */
  subtitle?: string;
  /** Open group info from the header ⓘ (replaces the ⚙ when set). */
  onOpenInfo?: () => void;
  /** Pinned notice bar rendered under the header. */
  noticeBar?: ReactNode;
  /** Accessory rendered directly above the composer (mention autocomplete). */
  composerAccessory?: ReactNode;
  /** Owner-only mode: block the composer with an explanation. */
  composerDisabled?: boolean;
  composerDisabledLabel?: string;
  /** Highlight `@nickname` spans in bubbles; `viewerNickname` gets the extra glow. */
  highlightMentions?: boolean;
  viewerNickname?: string;
  /** Friend-card (#17) tap → open that user's profile. */
  onOpenProfile?: (username: string) => void;
  /** 비밀채팅 바로가기 카드 탭 → 카드가 가리키는 방으로(1:1 만 배선). 발신자 = 방장. */
  onOpenSecretShortcut?: (payload: SecretShortcutCardPayload, senderUserId: string) => void;
  /** username → 프로필 사진 URL — 상대 버블 옆 아바타 (없으면 이니셜). */
  resolveAvatarUri?: (username: string) => string | null;
  /**
   * 눌러서 보기(tap-to-reveal) 정책 ON — 버블 본문을 숨기고 탭하면 그 메시지만
   * 공개, 빈 곳 탭으로 전체 숨김. 공개 상태(id 집합)는 이 컴포넌트 내부에서
   * 관리하며 방 전환(리마운트) 시 초기화된다(Kotlin `revealedMessageIds` 파리티).
   */
  tapToRevealEnabled?: boolean;
}

export function ChatThreadView({
  title,
  messages,
  draft,
  onChangeText,
  onSend,
  sending,
  loading,
  onBack,
  emptyLabel = '아직 메시지가 없습니다.',
  onMediaPress,
  onLongPress,
  replyPreview,
  onCancelReply,
  onOpenSettings,
  peerActivity,
  ownerBadge,
  ownerBadgeMine,
  copresenceRequired,
  onToggleCopresence,
  onAttachPress,
  onTimerPress,
  timerSeconds,
  subtitle,
  onOpenInfo,
  noticeBar,
  composerAccessory,
  composerDisabled,
  composerDisabledLabel,
  highlightMentions,
  viewerNickname,
  onOpenProfile,
  onOpenSecretShortcut,
  resolveAvatarUri,
  tapToRevealEnabled,
}: ChatThreadViewProps) {
  const theme = useTheme();
  const composerBottomInset = useComposerBottomInset();
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const dotColor = peerActivity ? peerActivityDotColor(peerActivity) : null;
  // 눌러서 보기: 공개된 메시지 id 집합(ephemeral, 방 단위). 이 컴포넌트는 방마다
  // 새로 마운트되므로 방 전환 시 자동 초기화된다(Kotlin remember(conversationId) 파리티).
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
  const revealMessage = useCallback((id: string) => {
    setRevealedIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);
  const clearReveal = useCallback(() => setRevealedIds(new Set()), []);
  // 빈 곳(리스트 배경) 탭으로 전체 숨김 — 공개된 게 있을 때만 활성(Kotlin
  // LazyColumn backgroundTap 파리티). 없을 땐 배경 탭이 비활성이라 무간섭.
  const backgroundClearActive = Boolean(tapToRevealEnabled) && revealedIds.size > 0;

  // Render newest-first into an INVERTED FlatList: the list opens anchored at the
  // bottom (most recent message visible) with no scroll-to-end hack, new messages
  // slot in at the bottom, and the newest stays pinned above the composer when the
  // keyboard opens — the standard chat-app behavior. `previous` (the older message
  // shown ABOVE the current one) is the NEXT index in this reversed array.
  const data = useMemo(() => messages.slice().reverse(), [messages]);

  const renderItem = useCallback(
    ({ item, index }: { item: ChatMessage; index: number }) => {
      const previous = index < data.length - 1 ? data[index + 1] : undefined;
      const showSender = !item.isMine && (!previous || previous.senderUserId !== item.senderUserId);
      const showDate = shouldShowDateDivider(item.ts, previous?.ts ?? null);
      return (
        <View>
          {showDate ? <DateDivider label={dateDividerLabel(item.ts ?? '')} /> : null}
          <MessageBubble
            message={item}
            showSender={showSender}
            onMediaPress={onMediaPress}
            onLongPress={onLongPress}
            highlightMentions={highlightMentions}
            viewerNickname={viewerNickname}
            onOpenProfile={onOpenProfile}
            onOpenSecretShortcut={onOpenSecretShortcut}
            avatarUri={!item.isMine ? (resolveAvatarUri?.(item.senderUserId) ?? null) : null}
            tapToRevealEnabled={tapToRevealEnabled}
            revealed={revealedIds.has(item.id)}
            onReveal={revealMessage}
          />
        </View>
      );
    },
    [
      data,
      onMediaPress,
      onLongPress,
      highlightMentions,
      viewerNickname,
      onOpenProfile,
      onOpenSecretShortcut,
      resolveAvatarUri,
      tapToRevealEnabled,
      revealedIds,
      revealMessage,
    ],
  );

  return (
    <SafeAreaView
      style={[styles.root, { backgroundColor: theme.colors.background }]}
      edges={['top']}
    >
      <View style={[styles.header, { borderBottomColor: theme.colors.outline }]}>
        <Pressable
          testID="chat-back"
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="뒤로"
        >
          <Text style={[styles.back, { color: theme.colors.onBackground }]}>‹</Text>
        </Pressable>
        {dotColor ? (
          <View
            testID="peer-presence-dot"
            style={[styles.presenceDot, { backgroundColor: dotColor }]}
          />
        ) : null}
        <View style={styles.titleBox}>
          {/* 제목 + 동시접속 토글은 한 줄에 나란히 — titleBox 자체는 세로 스택이라
              (제목/부제) 여기서 가로로 묶어준다. */}
          <View style={styles.titleRow}>
            <Text style={[styles.title, { color: theme.colors.onBackground }]} numberOfLines={1}>
              {title}
            </Text>
            {/* 방장 배지 — 비밀 1:1 은 같은 상대와도 방이 매번 새로 생겨서, 제목만
                봐서는 지금 들어와 있는 방이 내가 만든 방인지 알 수 없다. 폭파 권한이
                방장에게만 있으므로 설정을 열기 전에 여기서 먼저 드러내 준다. */}
            {ownerBadge ? (
              <View
                testID="owner-badge"
                style={[
                  styles.ownerBadge,
                  { borderColor: ownerBadgeMine ? theme.colors.primary : theme.colors.outline },
                ]}
              >
                <Text
                  style={[
                    styles.ownerBadgeText,
                    {
                      color: ownerBadgeMine ? theme.colors.primary : theme.colors.onSurfaceVariant,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {ownerBadge}
                </Text>
              </View>
            ) : null}
            {onToggleCopresence ? (
              <Pressable
                testID="copresence-toggle"
                onPress={onToggleCopresence}
                accessibilityRole="switch"
                accessibilityState={{ checked: copresenceRequired === true }}
                accessibilityLabel={
                  copresenceRequired
                    ? '내 메시지 잠금 켜짐 — 내가 이 방에 있을 때만 상대가 읽을 수 있습니다'
                    : '내 메시지 잠금 꺼짐'
                }
                hitSlop={8}
                style={[
                  styles.copresenceButton,
                  copresenceRequired
                    ? { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary }
                    : { borderColor: theme.colors.outline },
                ]}
              >
                <Text
                  style={[
                    styles.copresenceLabel,
                    {
                      color: copresenceRequired
                        ? theme.colors.onPrimary
                        : theme.colors.onSurfaceVariant,
                    },
                  ]}
                >
                  내 메시지 잠금
                </Text>
              </Pressable>
            ) : null}
          </View>
          {/* 활성 여부를 제목 아래 한 줄로 — 버튼 색만으로는 켜짐/꺼짐이 모호하다.
              문구는 '내 메시지가 상대에게 어떻게 보이는가' 관점으로 쓴다. 이 설정은
              내 메시지에 대한 내 통제권이지, 상대 메시지를 가리는 기능이 아니다. */}
          {!subtitle && onToggleCopresence ? (
            <Text
              testID="copresence-state"
              style={[
                styles.subtitle,
                {
                  color: copresenceRequired ? theme.colors.primary : theme.colors.onSurfaceVariant,
                },
              ]}
              numberOfLines={1}
            >
              {copresenceRequired
                ? '내가 이 방에 있을 때만 상대가 읽을 수 있음'
                : '상대가 언제든 읽을 수 있음'}
            </Text>
          ) : null}
          {subtitle ? (
            <Text
              style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        {onOpenInfo ? (
          <Pressable
            testID="chat-info"
            onPress={onOpenInfo}
            accessibilityRole="button"
            accessibilityLabel="단톡방 정보"
            style={styles.settingsBtn}
          >
            <Text style={[styles.settingsIcon, { color: theme.colors.onBackground }]}>☰</Text>
          </Pressable>
        ) : onOpenSettings ? (
          <Pressable
            testID="chat-settings"
            onPress={onOpenSettings}
            accessibilityRole="button"
            accessibilityLabel="대화 설정"
            style={styles.settingsBtn}
          >
            <Text style={[styles.settingsIcon, { color: theme.colors.onBackground }]}>⚙</Text>
          </Pressable>
        ) : (
          <View style={styles.headerSpacer} />
        )}
      </View>
      {noticeBar}

      <KeyboardAvoidingView
        style={styles.flex}
        // Android is edge-to-edge (Expo SDK 56 / RN 0.85): the window no longer
        // resizes for the keyboard, so `padding` (driven by the Keyboard API, not
        // window resize) is what lifts the composer on BOTH platforms.
        behavior="padding"
        keyboardVerticalOffset={0}
      >
        {/* 눌러서 보기: 리스트 배경 탭 → 전체 숨김. 공개된 게 있을 때만 onPress 를
            달아(비활성이면 무반응) 스크롤·버블 탭에는 간섭하지 않는다. 버블 자체의
            Pressable 이 탭을 소비하므로 빈 곳 탭만 여기로 전달된다. */}
        <Pressable
          style={styles.flex}
          onPress={backgroundClearActive ? clearReveal : undefined}
          disabled={!backgroundClearActive}
        >
          <FlatList
            ref={listRef}
            data={data}
            // Only invert once there is content — an inverted empty list would flip
            // the "아직 메시지가 없습니다" placeholder upside down.
            inverted={data.length > 0}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
            contentContainerStyle={styles.listContent}
            keyboardDismissMode="interactive"
            ListEmptyComponent={
              loading ? null : (
                <Text style={[styles.empty, { color: theme.colors.onSurfaceVariant }]}>
                  {emptyLabel}
                </Text>
              )
            }
          />
        </Pressable>
        {replyPreview ? (
          <View style={[styles.replyStrip, { borderTopColor: theme.colors.outline }]}>
            <View style={styles.replyStripText}>
              <Text
                style={[styles.replyStripSender, { color: theme.colors.primary }]}
                numberOfLines={1}
              >
                {replyPreview.senderLabel ?? '답장'}에게 답장
              </Text>
              <Text
                style={[styles.replyStripSnippet, { color: theme.colors.onSurfaceVariant }]}
                numberOfLines={1}
              >
                {replyPreview.snippet ?? '🔒 비밀 메시지'}
              </Text>
            </View>
            <Pressable
              testID="reply-cancel"
              onPress={onCancelReply}
              accessibilityRole="button"
              accessibilityLabel="답장 취소"
            >
              <Text style={[styles.replyCancel, { color: theme.colors.onSurfaceVariant }]}>✕</Text>
            </Pressable>
          </View>
        ) : null}
        {composerAccessory}
        <View
          style={[styles.composer, { paddingBottom: COMPOSER_PAD_BOTTOM + composerBottomInset }]}
        >
          <ChatComposer
            value={draft}
            onChangeText={onChangeText}
            onSend={onSend}
            sending={sending}
            onAttachPress={onAttachPress}
            onTimerPress={onTimerPress}
            timerSeconds={timerSeconds}
            disabled={composerDisabled}
            disabledLabel={composerDisabledLabel}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Centered day-boundary divider (legacy ItemDateDivider): line — label — line. */
function DateDivider({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View style={styles.dateRow}>
      <View style={[styles.dateLine, { backgroundColor: theme.colors.outlineVariant }]} />
      <Text style={[styles.dateLabel, { color: theme.colors.onSurfaceVariant }]}>{label}</Text>
      <View style={[styles.dateLine, { backgroundColor: theme.colors.outlineVariant }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  presenceDot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  dateLine: { flex: 1, height: StyleSheet.hairlineWidth },
  dateLabel: { fontSize: 12, fontWeight: '600' },
  flex: { flex: 1 },
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  back: { fontSize: 28, width: 32 },
  titleBox: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 17, fontWeight: '600', flexShrink: 1 },
  copresenceButton: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  copresenceLabel: { fontSize: 11, fontWeight: '600' },
  ownerBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  ownerBadgeText: { fontSize: 11, fontWeight: '600' },
  subtitle: { fontSize: 12, marginTop: 1 },
  headerSpacer: { width: 32 },
  settingsBtn: { width: 32, alignItems: 'center' },
  settingsIcon: { fontSize: 20 },
  listContent: { paddingHorizontal: 12, paddingVertical: 12, flexGrow: 1 },
  empty: { textAlign: 'center', marginTop: 48 },
  composer: { paddingHorizontal: 12, paddingBottom: COMPOSER_PAD_BOTTOM, paddingTop: 4 },
  replyStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  replyStripText: { flex: 1 },
  replyStripSender: { fontSize: 12, fontWeight: '700' },
  replyStripSnippet: { fontSize: 13 },
  replyCancel: { fontSize: 16, paddingHorizontal: 4 },
});
