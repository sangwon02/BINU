import { useRouter } from 'expo-router';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  type ListRenderItemInfo,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useConversationList } from '@/api/hooks/useConversations';
import {
  pickNormalVideoRefs,
  previewWithinWait,
  type PickedFile,
  type PickedVideoRef,
} from '@/features/media/normal-media-picker';
import { MEDIA_MAX_SIZE } from '@/crypto/normal/media/media';
import { INLINE_VIDEO_MAX_BYTES } from '@/features/media/large-media-policy';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { readPickedBytes } from '@/features/media/read-picked-bytes';
import { peerActivityDotColor } from '@/features/chats/peer-presence';
import { usePeerPresence } from '@/features/chats/use-peer-presence';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useOnlineResolver } from '@/features/friends/use-online-resolver';
import { senderDisplayLabel } from '@/features/chats/chat-room-model';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { FRIEND_RELATION, isMutualRelation } from '@/features/friends/friend-relation';
import {
  BLOCK_STATE,
  useBlockState,
  useBlockedUsersStore,
} from '@/features/friends/blocked-users-store';
import { usePeerPrivacy } from '@/features/friends/use-peer-privacy';
import { usePeerRelation } from '@/features/friends/use-peer-relation';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useMasticonColor, useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { redesignColors, redesignRadius } from '@/theme/redesign';
import { queryClient } from '@/lib/query-client';
import { useAuthStore } from '@/store/auth-store';
import { translate, useT } from '@/features/i18n/language-store';
import { SHARE_ROOM_KIND } from '@/features/share/share-intake-model';
import { useShareSend, useShareSending } from '@/features/share/use-share-send';

import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdHexToBytes,
} from '../normal-media-body-codec';
import {
  BUBBLE_FONT_SIZE,
  BUBBLE_GAP,
  BUBBLE_GROUP_GAP,
  BUBBLE_LINE_HEIGHT,
  BUBBLE_PAD_X,
  BUBBLE_PAD_Y,
  BUBBLE_RADIUS,
  BUBBLE_TAIL_RADIUS,
  THEIR_BUBBLE_INSET,
  THREAD_PAD_X,
  bubbleColumnMaxWidth,
  bubbleColumnWidthStyle,
} from '../bubble-metrics';
import {
  formatNormalMessageTime,
  messageOptions,
  isBubbleGroupHead,
  isBubbleGroupTail,
  isMineNormal,
  showsBubbleAvatar,
  sortNormalMessages,
  type NormalMessage,
} from '../normal-chat-model';
import { chatRowKey, toConversationRow } from '../chats-model';
import { chatDraftKey, useChatDraft } from '../chat-draft-store';
import { useNormalConversation } from '../use-normal-conversation';
import { sendFailureDisplayText } from '../in-flight-sends';
import { isSealedBodyText, SEALED_SNIPPET } from '../normal-sealed-envelope';
import { useKeyboardLift } from '../use-composer-bottom-inset';
import {
  confirmAttachSend,
  runVideoBatch,
  sendBatchedFile,
  type AttachAlert,
  type VideoBatchTurn,
} from '../attach-actions-model';
import { MEDIA_ALBUM_KIND, MEDIA_ALBUM_MAX, newMediaAlbumId } from '../media-album';
import { useAttachActions } from '../use-attach-actions';
import { playSendSound } from '../send-sound';
import { useRoomPolicy } from '../use-room-policy';
import { useRoomSearch, useScrollToSearchHit } from '../use-room-search';
import { notifyQuoteMissing, useMessageJump } from '../use-message-jump';
import { useNewMessageNotice } from '../use-new-message-notice';
import { useScrollToLatestOnOwnSend } from '../use-scroll-to-latest-on-own-send';
import { NewMessageNotice, newMessagePreview } from './new-message-notice';
import { useTapToReveal } from '../use-tap-to-reveal';
import {
  disappearRemainingSec,
  forgetDisappearDeadline,
  useDisappearOnSend,
} from '../disappearing-messages';
import { useAppForeground } from '../use-app-foreground';
import { useReadReceiptStore } from '../read-receipt-store';
import { peerMessagesOf, readCursorBeforeLocked, useReadReceipts } from '../use-read-receipts';
import { buildFriendCardBodyFromSummary, type SecretShortcutCardPayload } from '../chat-card';
import { useSecretShortcut } from '../use-secret-shortcut';
import { useNormalMediaSend } from '../use-normal-media-send';
import { useNormalLargeVideoSend } from '../use-normal-large-video-send';
import { latestPrevMessage } from '@/features/policy/check/prev-message';
import { usePolicyComposerCheck } from '@/features/policy/check/use-policy-composer-check';

import { decodeReplyBodyText, encodeReplyBodyText } from '../normal-reply-body-codec';
import type { ReplyQuoteWire } from '../normal-reply-body-codec';
import { quoteFromMessage, resolveReplyBody } from '../reply-view-model';
import {
  canEditMessage,
  copyableTextOf,
  decodeEditBodyText,
  editableTextOf,
  encodeEditBodyText,
  foldMessageEdits,
} from '../message-edit';
import {
  canCommentOn,
  commentCountOf,
  commentsForIds,
  decodeCommentBodyText,
  encodeCommentBodyText,
  foldComments,
} from '../message-comment';
import {
  deleteEditRows,
  deleteRowsLocally,
  findEditRowIds,
  loadDirectRowWithEdit,
} from '../edit-row-cascade';
import { loadOlderUntilVisible, visibleRowCount } from '../load-older-until-visible';
import { listPreviewText } from '../list-preview-text';
import { CommentChip } from './comment-chip';
import { CommentThreadSheet } from './comment-thread-sheet';
import { ReplyComposerBar, ReplyQuoteBlock } from './reply-quote';
import { AttachSheet } from './attach-sheet';
import { limeBlocksMotion } from '@/features/pixel-character/motion/interaction-rules';
import { MotionBubbleBody } from '@/features/pixel-character/motion/motion-bubble-body';
import { MotionSpacer, MotionStage } from '@/features/pixel-character/motion/motion-stage';
import { EMPTY_ROOM, useMotionStore } from '@/features/pixel-character/motion/motion-store';
import { motionRoomKey, useChatMotions } from '@/features/pixel-character/motion/use-chat-motions';
import { ChatBubbleAvatar } from './chat-bubble-avatar';
import { TRANSLATE_ROOM_KIND, translateRoomKey } from '@/features/translate/translate-store';
import { TranslateMenu } from '@/features/translate/translate-menu';
import { useRoomTranslate } from '@/features/translate/use-room-translate';
import { TranslateRoomContext } from '@/features/translate/use-translated-text';
import { ChatRoomHeader } from './chat-room-header';
import { ScreenLockCover } from './screen-lock-cover';
import { canShowLargeVideo, LargeVideoViewerHost } from './large-video-viewer-host';
import { BARE_VEIL_BUBBLE, TapToReveal, VeilBlock } from './tap-to-reveal';
import { ChatRoomSearchBar } from './chat-room-search-bar';
import { ConversationSettingsSheet } from './conversation-settings-sheet';
import { ChatFilesModal } from './chat-files-modal';
import { collectChatFiles, type ChatFileItem } from '../chat-files-model';
import { UnreadCountBadge } from './unread-count-badge';
import { EdgeSwipeBack } from './edge-swipe-back';
import { FriendSharePicker } from './friend-share-picker';
import { SwipeToReply } from './swipe-to-reply';
import { DisappearTimerButton } from './disappear-timer-button';
import { ComposerBar } from './composer-bar';
import {
  BubbleMetaColumn,
  BubbleSenderName,
  TheirBubbleStack,
  ThreadDateDivider,
  ThreadEmptyState,
} from './thread-chrome';
import { ModuleGateNoticeLine } from './module-gate-notice-line';
import { TypingIndicator } from './typing-indicator';
import { typingKey, useTypingSender } from '../typing';
import { dateDividerLabel, shouldShowDateDivider } from '../chat-date-separators';
import type { DisappearPreset } from '../disappear-presets';
import { encodeTtlBodyText, stripTtlBodyText } from '../normal-ttl-body-codec';
import {
  isTtlMessage,
  pendingTtlMessageIds,
  scheduleTtlDelete,
  startTtlForMessage,
} from '../ttl-schedule';
import { mediaSendScope, useMediaProgress } from '@/features/media/media-progress-store';
import { LargeVideoBubble, SendingVideoBubble } from './large-video-bubble';
import { ComposerSendProgressBar } from './media-send-progress';
import { MEDIA_FILE_KIND, mediaFileKindOf } from '@/features/media/media-file-naming';
import { MediaAlbumOverlay } from '@/features/media/media-preview-overlay';
import { normalRoomPhotos } from '../room-photo-gallery';
import { useRoomPhotoViewer } from '../use-room-photo-viewer';
import { MediaAlbumGrid } from './media-album-grid';
import { BUNDLE_LAYOUT, mediaBundleLayout } from '../media-bundle';
import { NormalMediaMessageBubble } from './normal-media-message-bubble';
import { collapseMediaAlbums, type MediaAlbumTag } from '../media-album';
import {
  ScheduleOverlapBanner,
  useComposerScheduleCheck,
} from '@/features/schedule/components/schedule-overlap-banner';
import { openCalendarTab } from '@/features/schedule/open-calendar-tab';
import { emojiOnlyTextStyle } from '@/features/chats/emoji-only';
import { parseStickerBody } from '@/features/stickers/sticker-body';
import { GameCard } from '@/features/games/components/game-card';
import { GameBoardProvider } from '@/features/games/game-board-context';
import { GameScreen, type GameLaunch } from '@/features/games/components/game-screen';
import { parseGameBody, type GameChallenge } from '@/features/games/game-body';
import { StickerDraftBar, StickerPanel } from '@/features/stickers/sticker-panel';
import { StickerView } from '@/features/stickers/sticker-view';
import { useStickerComposer } from '@/features/stickers/use-sticker-composer';
import { CompanionScope, CompanionStage } from '@/features/assistant/companion/companion-scope';
import { LimeGlowFrame } from '@/features/assistant/companion/use-lime-glow';
import { useLimeRoom, type LimeRoomMessage } from '@/features/assistant/companion/use-lime-room';
import { typingClashText } from '@/features/assistant/companion/lime-copy';
import {
  MessagePullScope,
  PullColumn,
  useMessagePullClaim,
  useMessagePullDirector,
} from '@/features/jumpjump/message-pull';
import {
  JumpJumpScope,
  JumpJumpStage,
  JumpPerchGroup,
  useJumpJumpController,
  useJumpPart,
} from '@/features/jumpjump/jumpjump-scope';
import { ReactionRow } from './reaction-row';
import { SignalMessageActionMenu, useLaunchAfterMenu } from './signal-message-action-menu';
import { useReactionToggler, useReactionsFor, useToggleReaction } from '../use-message-reactions';
import { summarize, type ReactionEmoji } from '../reactions';
import { useNormalSignalMessageStore } from '../normal-signal-message-store-instance';
import { sameThreadRowProps } from '@/features/chats/thread-row-memo';
import { ThreadOlderSkeleton } from '@/features/chats/components/thread-older-skeleton';
import { usePostSignal } from '@/api/hooks/useMessages';
import { useExitOnBlast } from '../use-exit-on-blast';
import { needsPeerPrivacy, peerChatGate, peerChatGateSettled } from '../peer-chat-gate';
import { NonFriendBanner } from './non-friend-banner';

/**
 * Phase 1 M9 · B2 + B5 — E2EE 일반 채팅 스레드 (`SecretChatThread` 의 shape 을
 * 그대로 미러링하되 G2 파이프라인 훅 (`useNormalConversation`) 을 소비한다).
 *
 * B5 (미디어) — 첨부 버튼 → `pickNormalImages()` → 한 장씩 `readPickedImage()` →
 *   `uploadNormalMedia()` (via
 * `useNormalMediaSend`) → `useNormalConversation.sendMediaMessage(...)`. 텍스트
 * 발송 경로는 · 손대지 않는다 (회귀 방지).
 *
 * 이 컴포넌트가 지키는 규율:
 *   • G1/G2 소유 파일을 여기서 열지 않는다 — public API (`useNormalConversation`,
 *     `normalMessageStore`) 만 import 한다.
 *   • 복호화는 pipeline 안에서 완료된 채로 `bodyText` 를 받고, 여기서는 다시
 *     열어보지 않는다 (secret 스레드처럼 render-time decrypt 은 하지 않는다 —
 *     E2EE Double Ratchet 이 이미 파이프라인 상단에서 해결).
 *   • 텍스트 vs 미디어 판정은 · 순수 · sentinel 검사 (`isMediaBodyText`) — DAO
 *     schema 무변경.
 */

/** 저장조차 못 하고 거절된 전송 — 비밀방 입력창과 같은 문구. */
const sendFailTitle = () => translate('Send failed', '전송 실패');
const sendFailNotReady = () =>
  translate(
    'The secure channel is not ready yet. Please try sending again in a moment.',
    '보안 채널이 아직 준비되지 않았습니다. 잠시 후 다시 보내 주세요.',
  );

/** 일반 보호로 가린 글인가 — 말풍선의 `isLocked` · `isBroken` 과 같은 조건(작성자 모듈이 없어 잠김 · 깨진 봉투). */
function isVeiledRow(m: { lockedByAuthorId?: string; sealedBroken?: true }): boolean {
  return m.lockedByAuthorId !== undefined || m.sealedBroken === true;
}

/**
 * 라임이가 읽을 목록 (2026-11-04) — 일반 보호로 가린 글은 본문을 null 로 넘긴다(사진처럼 분석하지 않는다).
 * 근거가 되지 않으니 테두리 · 카드도 붙지 않고, 앞서 읽은 글이 가려지면 라임이가 잊는다(`staleMessageIds`).
 * 가린 글이 없으면 같은 배열 — 메모가 깨지지 않게.
 */
export function limeReadableMessages(
  rows: readonly (LimeRoomMessage & { lockedByAuthorId?: string; sealedBroken?: true })[],
): readonly LimeRoomMessage[] {
  if (!rows.some(isVeiledRow)) return rows;
  return rows.map((m) => (isVeiledRow(m) ? { ...m, bodyText: null } : m));
}

export function NormalE2eeChatThread({
  conversationId,
  focused = true,
}: {
  conversationId: string;
  /** 이 방 화면이 지금 보이는가 — 라우트가 넘긴다. 아니면 잠긴 메시지의 키를 요청하지 않는다. */
  focused?: boolean;
  /**
   * 라우트가 함께 넘기는 상대 user_id. P2-CD Step 4 이후 정상 1:1 은 id 슬롯
   * 자체가 peer 라 여기서는 소비하지 않는다 — 라우트 호환용(비밀 스레드와 같은
   * 호출 모양)으로만 시그니처에 남긴다.
   */
  peer?: string;
}) {
  const myColors = useMyBubbleColors();
  const router = useRouter();
  const t = useT();
  // 방장이 이 방을 폭파하면 스스로 나간다 — 전역 핸들러는 어느 방이 열려 있는지
  // 모르므로 표식만 남기고, 자기 id 를 아는 이 화면이 퇴장을 담당한다.
  useExitOnBlast(conversationId);
  const { composerBottomInset, keyboardLift } = useKeyboardLift();
  const username = useAuthStore((s) => s.username);
  // P2-CD Step 4 · 정상 1:1 방 폐기 이후 · route param `conversationId` 는
  // 상대 user_id 다 (서버 방 개념 없음). 예전에는 `useConversationList` 에서
  // participants 로 peer 를 유도했지만 · 이제 서버 목록에 정상 1:1 이 없어서
  // 그 방식은 성립하지 않는다. storage key · 로컬 SQLCipher 이력 · Ratchet
  // 세션 · 모두 peerUserId 축으로 저장되므로 · 그대로 넘긴다.
  //
  // (2026-08 리디자인 머지) main 은 route `peer` param → 대화 목록 순으로 peer 를
  // 풀었다 — 목록이 방을 아직 모르면 '' 이 되어 **저장까지 끝난 메시지가 한 줄도
  // 안 보이는** 회귀가 있었다(QA#4). Step 4 이후에는 id 슬롯 자체가 peer 라 그
  // 실패 모드가 구조적으로 사라진다. 이 파일의 signal · 정책 · TTL · presence
  // 축이 전부 `conversationId` 를 그대로 쓰므로, peer 를 다른 값으로 풀면 축이
  // 갈라진다 — `peer` prop 은 소비하지 않는다.
  const peerUserId = conversationId;
  // 헤더 제목 — 예전엔 `peerUserId` 를 그대로 찍어 **상대 아이디**가 보였다.
  // 목록과 같은 순수 함수(`toConversationRow`)로 뽑으면 목록·헤더가 어긋나지
  // 않는다. P2-F 이후 목록에는 로컬 파생 정상 1:1 행(conversation_id = peerUserId)
  // 이 병합돼 있어 서버 방이 없는 Step 4 이후에도 조회가 성립한다.
  // ⚠️ 요약만으로는 부족하다. `useLocalNormalConversations` 는 이력이 0 인 방을
  // 건너뛰므로(`!hasHistory && !includeEmpty → continue`) **막 만든 방**에는 요약 행이
  // 아예 없고, 그때 제목이 peerUserId(raw 계정 아이디)로 떨어진다. 그래서 친구 캐시
  // 폴백을 하나 더 둔다. 이 컴포넌트는 이미 `useAvatarResolver`(= useFriends)를 타고
  // 있으므로 React Query 의존이 새로 생기는 것은 아니다 — 다만 이 컴포넌트를 렌더하는
  // 테스트 스위트는 `use-display-name` 도 함께 jest.mock 해야 한다.
  // 상대 표시명 — 요약에 제목이 없는 새 방에서 헤더·말풍선 라벨이 raw 아이디로 떨어지는 것을 막는다.
  // 2026-10-27: 친구 캐시만 보는 `useDisplayName` 대신 `useUserDisplayName` — 친구가 아닌 사람
  // (한쪽 추가 · 모르는 사람이 먼저 보낸 방)도 앱 공용 저장소 · 프로필 조회로 닉네임이 뜬다.
  // mock 팩토리에 `useUserDisplayName` 이 있어야 한다.
  const resolveDisplayName = useUserDisplayName();
  // 게임 순위표의 이름 — 나는 "나"(순위는 소문자 id 로 센다).
  const gameNameOf = useCallback(
    (userId: string) =>
      userId === (username ?? '').toLowerCase()
        ? translate('Me', '나')
        : resolveDisplayName(userId),
    [username, resolveDisplayName],
  );
  const conversations = useConversationList();
  const roomTitle = useMemo(() => {
    // 정상·비밀 1:1 은 **같은 peer 이름**을 conversation_id 로 쓴다(목록 병합의
    // dedup 키가 `${type}:${id}` 인 이유) — type 까지 봐야 비밀 1:1 행을 집지 않는다.
    const summary = conversations.list.find(
      (c) => c.conversation_id === conversationId && c.type.toLowerCase() === 'normal',
    );
    const fromSummary = summary === undefined ? '' : toConversationRow(summary, username).title;
    // 요약 제목이 결국 peerUserId 와 같다면 그건 서버도 이름을 못 채운 것 — 표시명 리졸버로 한 번 더.
    if (fromSummary.length > 0 && fromSummary !== peerUserId) return fromSummary;
    return resolveDisplayName(peerUserId) || peerUserId || t('Chat', '대화');
  }, [conversations.list, conversationId, username, peerUserId, resolveDisplayName, t]);
  const { messages, sendMessage, sendMediaMessage, retryMessage, markRead, sendReady } =
    useNormalConversation(conversationId, peerUserId);
  // 알림창의 '다시 보내기' 는 나중에 눌린다 — 그때의 최신 재시도를 부른다(보낸 직후의 함수는 막
  // 보낸 줄을 아직 모른다).
  const retryRef = useRef(retryMessage);
  useEffect(() => {
    retryRef.current = retryMessage;
  });
  // 입력창 잠금(아래 `composerLocked` · 차단 · 승인 대기 · 친구 아닌 비공개 계정)을 수정본 · 댓글을 **보내는
  // 순간** 다시 본다 (2026-10-31). 수정 칸 · 댓글 화면은 잠기기 전에 열렸을 수 있고, 알림의 '다시 보내기' 와
  // iOS 한글 조합 확정 뒤의 보내기는 누른 뒤에 돈다. 잠금은 이 콜백들보다 뒤에서 계산돼 값 대신 ref 로 읽는다
  // — 의존성에 넣으면 선언 전 사용이다.
  const composerLockedRef = useRef(false);
  const uploadScope = mediaSendScope(username, conversationId);
  const {
    uploading,
    sendMedia,
    readLastError,
    beginPreflight,
    cancelPreflight,
    progressKey: inlineSendKey,
  } = useNormalMediaSend([peerUserId], undefined, uploadScope);
  // 큰 동영상 — 암호화 %/업로드 % 를 여기서 받아 입력창 위에 띄운다.
  const largeVideo = useNormalLargeVideoSend(uploadScope);
  // 인라인·대용량 둘 중 살아 있는 전송의 진행률 키. 한 방에서 두 전송이 동시에 돌지
  // 않도록 attachBusy 가 막고 있으므로 둘 중 하나만 non-null 이다.
  const sendProgressKey = inlineSendKey ?? largeVideo.progressKey ?? null;
  // `readFailureReason` 은 ref 기반이라 await 직후에 읽어도 최신값이다(state 였다면
  // 아직 갱신 전 null 이 잡혀 사유를 못 보여 준다).
  const { prepareLargeVideo, readFailureReason: readLargeVideoFailure } = largeVideo;
  // 첨부 잠금은 **두 경로를 다** 봐야 한다. `uploading` 은 인라인 업로드 훅의 state 라
  // 청크 경로(`useNormalLargeVideoSend`)를 전혀 모른다 — 그래서 큰 동영상이 암호화·
  // 업로드되는 몇 분 동안 `+` 가 그대로 열려 있었고, 그 사이 하나 더 고르면 같은 방에
  // 전송이 겹쳐 돌았다(진행률 카드는 하나뿐이라 화면엔 나중 것만 보이고, 앞의 전송이
  // 죽은 것처럼 보인다). boolean 으로 뽑아 두는 이유: 진행률 숫자를 콜백 의존성에 직접
  // 넣으면 1% 마다 콜백이 새로 만들어져 첨부 시트 옵션이 통째로 다시 조립된다.
  // (그룹 스레드에서 고친 것과 같은 수리 — 2026-08-08 1:1 에도 배선.)
  // 공유 사진은 장 사이에 `uploading` 이 내려가므로 따로 본다(`useShareSending`).
  const shareSending = useShareSending(SHARE_ROOM_KIND.direct, conversationId);
  const attachBusy = uploading || largeVideo.progress !== null || shareSending;
  // 상대 프로필 사진 — 친구 목록 캐시에서 푼다(친구가 아니면 이니셜 폴백).
  const resolveAvatarUri = useAvatarResolver();
  // 아바타 모서리 배지 — 접속 중이면 라임. 사진과 **같은 축**(친구 캐시)을 본다.
  const resolveOnline = useOnlineResolver();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 파일 모아보기 — 설정 시트의 줄에서 연다(`ChatFilesModal`).
  const [filesOpen, setFilesOpen] = useState(false);
  // 방 정책 — 설정 시트에서 저장하던 값들을 실제로 소비한다.
  const policy = useRoomPolicy(conversationId);
  // 방 설정의 '사라지는 메시지' — 보낸 뒤 N 초에 양쪽에서 로컬 삭제.
  // 정상 1:1 · P2-CD · signal · peer 축 (conversationId ≡ peerUserId).
  const disappearOnSend = useDisappearOnSend(conversationId, false, 'peer');
  // 눌러서 보기: 공개된 메시지 id 집합. 방을 나가면 사라진다(다시 들어오면 다시 가려짐).
  // 배경 탭 복구는 **공개된 게 있을 때만** 활성. 늘 켜 두면 빈 곳 탭이 항상 responder 를
  // 잡아 스크롤 시작이 둔해진다.
  const {
    revealedIds,
    reveal,
    hide: hideRevealed,
    clearAll: clearReveal,
    backgroundClearActive,
  } = useTapToReveal(policy.tapToRevealEnabled);
  // 상대가 이 방에 있는지 — 헤더 점. 비밀방과 같은 신호(room_active/inactive)를 쓴다.
  const peerActivity = usePeerPresence(conversationId, username);
  // 상대 온라인(방에 있음) 점 = 설정에서 고른 마스티콘 색.
  const masticonColor = useMasticonColor();
  const presenceDotColor = peerActivityDotColor(peerActivity, masticonColor);
  const sorted = useMemo(() => sortNormalMessages(messages), [messages]);
  // 수정본(2026-10-30)은 원본 말풍선에 접는다 — 수정본 줄은 목록에서 빠지고 원본 글이 바뀐다
  // (`message-edit.ts`). 목록 · 검색 · 묶음 판정 · 읽음 커서가 모두 접힌 축을 써야 한다.
  const edits = useMemo(() => foldMessageEdits(sorted), [sorted]);
  // 지금 읽을 수 있는 메시지(모듈 보호) — 사라지는 메시지 타이머는 이것만 건다. 잠김 · 깨짐, 그리고 잠긴
  // 수정본이 가린 원본(접은 흐름에서 잠김)은 아니다. id 묶음이 같으면 같은 집합을 돌려 타이머 효과가 매번
  // 다시 돌지 않게 한다.
  const veiledIds = new Set(
    edits.rows.filter((m) => m.lockedByAuthorId !== undefined).map((m) => m.messageId),
  );
  const readable: string[] = [];
  const unreadable: string[] = [];
  for (const m of messages) {
    const locked =
      m.lockedByAuthorId !== undefined || m.sealedBroken === true || veiledIds.has(m.messageId);
    (locked ? unreadable : readable).push(m.messageId);
  }
  const readableKey = readable.join(',');
  const unreadableKey = unreadable.join(',');
  const readableIds = useMemo(
    () => new Set(readableKey === '' ? [] : readableKey.split(',')),
    [readableKey],
  );
  const unreadableIds = useMemo(
    () => new Set(unreadableKey === '' ? [] : unreadableKey.split(',')),
    [unreadableKey],
  );
  // 방이 화면에 보이고 앱이 앞에 있다 — 이때만 읽음 커서를 올리고 사라지는 메시지를 세기 시작한다(다른 화면을
  // 띄웠거나 앱을 내린 사이 온 글을 본 것으로 치지 않는다 · 2026-11-01 사용자 결정).
  const appForeground = useAppForeground();
  const viewing = focused && appForeground;
  // 이미 알린 내 커서 — 방이 안 보이는 동안은 그대로 둔다.
  const myCursor = useReadReceiptStore(
    (s) => s.cursors[conversationId]?.[username.toLowerCase()] ?? 0,
  );
  // 가려진 상대 메시지(모듈 보호) 바로 앞에서 멈춘다 — 못 본 글을 읽었다고 알리지 않는다.
  const latestSeenTs = viewing ? readCursorBeforeLocked(messages, edits.rows, username) : myCursor;
  // 카카오식 안읽은 인원 수 — 읽음 커서를 주고받아 메시지별로 남은 인원을 센다.
  // 라이브 스택은 서버 무저장 relay 라 서버 영수증이 없어서, 커서 시그널이 유일한 출처다.
  const unreadReadersFor = useReadReceipts({
    conversationId,
    currentUser: username,
    latestSeenTs,
    peerMessages: peerMessagesOf(messages, username),
    sendReadReceipts: policy.readReceiptEnabled,
    expectedReaders: 1,
    // 정상 1:1 · P2-CD · 서버 방 없음 · signal 라우팅 · peer 축 (conversationId ≡ peerUserId).
    signalAxis: 'peer',
  });
  // 아직 안 읽은 옛 쪽이 남았는지 — 묶음 접기(쪽 경계에 걸린 묶음은 다음 쪽까지 미룬다) · 댓글 접기 ·
  // 위로 더 읽기가 같이 쓴다.
  const hasOlder = useNormalSignalMessageStore(
    (s) => s.olderByConversation.get(peerUserId) === true,
  );
  // 댓글(2026-10-30)은 대화 흐름에서 빼 원래 메시지 아래 '댓글 N' 으로 모은다(`message-comment.ts`).
  // 방을 끝까지 다 읽었는데도 원래 메시지가 없는 댓글은 흐름에 남긴다(2026-10-31 · `keepOrphans`) —
  // 인용 글(지운 원래 메시지의 사본)은 보이지 않는다(`orphanIds`). 옛 쪽이 남은 방에서는 원래 메시지가
  // 그 쪽에 있는지 몰라 그런 댓글도 방을 다 읽을 때까지 숨는다 — 알고 받아들인 한계다.
  const comments = useMemo(
    () => foldComments(edits.rows, { keepOrphans: !hasOlder }),
    [edits.rows, hasOlder],
  );
  // 댓글 화면을 연 메시지(없으면 닫힘). 고친 글이 보이게 접힌 줄에서 찾는다.
  const [commentParentId, setCommentParentId] = useState<string | null>(null);
  const commentParentLocked = useMemo(() => {
    if (commentParentId === null) return false;
    const parent = edits.rows.find((m) => m.messageId === commentParentId);
    return parent?.lockedByAuthorId !== undefined || parent?.sealedBroken === true;
  }, [commentParentId, edits.rows]);
  const commentParent = useMemo(
    () =>
      commentParentId === null
        ? null
        : (edits.rows.find((m) => m.messageId === commentParentId) ?? null),
    [edits.rows, commentParentId],
  );
  // 원래 메시지가 사라졌으면(모두에게서 삭제 · 사라지는 메시지) 댓글 화면을 닫는다 (2026-10-31).
  // 렌더 중에 바로 고친다 — 사라진 메시지의 댓글 화면이 한 번도 그려지지 않게.
  if (commentParentId !== null && commentParent === null) setCommentParentId(null);
  // FlatList `inverted` 는 · data[0] 를 · 화면 · 최하단에 · 렌더. 최신 메시지가 ·
  // 하단 (일반 채팅 UX) 에 · 오려면 · data 는 · 내림차순 (newest first) 이어야 함.
  // 모델 계약상 · `sorted` 는 · 오래된순 · 여기서 · 뒤집어 · FlatList 에 전달.
  const displayAll = useMemo(() => [...comments.rows].reverse(), [comments.rows]);
  // 여러 장 사진 묶음은 대표 행(가장 최신 장) 하나로 접는다. 목록 · 검색 · 아바타/시각
  // 묶음 판정 · 날짜 구분이 전부 이 접힌 축을 써야 index 가 어긋나지 않는다.
  const albums = useMemo(
    () => collapseMediaAlbums(displayAll, undefined, { olderNotLoaded: hasOlder }),
    [displayAll, hasOlder],
  );
  const displayData = albums.rows;
  // '댓글 N' (2026-10-31) — 사진 묶음은 대표 행 하나로 그리지만 댓글은 꾹 누른 **그 장**에 달린다.
  // 묶음의 모든 장에 달린 댓글을 대표 행에서 센다. 못 보낸 내 댓글은 숫자에서 뺀다(`commentCountOf`).
  const commentStats = useMemo(() => {
    const stats = new Map<string, { count: number; failed: boolean }>();
    if (comments.commentsOf.size === 0) return stats;
    for (const row of albums.rows) {
      const ids = albums.membersOf.get(row.messageId)?.map((m) => m.messageId) ?? [row.messageId];
      const list = commentsForIds(comments.commentsOf, ids);
      if (list.length > 0) stats.set(row.messageId, commentCountOf(list));
    }
    return stats;
  }, [albums, comments.commentsOf]);
  // 댓글 화면에 모아 보일 댓글 — 연 메시지가 사진 묶음의 한 장이면 묶음 전체의 댓글을 시각순으로.
  const sheetComments = useMemo(() => {
    if (commentParentId === null) return [];
    let ids = albums.membersOf.get(commentParentId)?.map((m) => m.messageId);
    if (ids === undefined) {
      for (const members of albums.membersOf.values()) {
        if (members.some((m) => m.messageId === commentParentId)) {
          ids = members.map((m) => m.messageId);
          break;
        }
      }
    }
    return commentsForIds(comments.commentsOf, ids ?? [commentParentId]);
  }, [albums.membersOf, comments.commentsOf, commentParentId]);
  // 맨 아래 자리가 **미아 알림**(앵커 메시지가 목록에 없는 것)을 맡기 위한 집합.
  // 아무도 안 맡으면 나갔다는 줄이 조용히 사라진다.

  // 방 안 내용 검색 — `displayData` 와 **같은 축**을 넘긴다(최신순). 매치 index 가 곧
  // FlatList index 라 스크롤이 바로 된다.
  const search = useRoomSearch(displayData);
  // 답장 인용을 누르면 원본으로 — 검색과 같은 스크롤 장치를 쓴다.
  const jump = useMessageJump(displayData);
  // ref 는 이 화면이 만들어 자기 FlatList 에 직접 꽂는다 — 훅이 들고 있으면 컴파일러가
  // 훅 반환값 전체를 ref 취급한다(`use-room-search` 주석).
  const listRef = useRef<FlatList<NormalMessage>>(null);
  // 대화 번역 — 이 방 말풍선만 옮긴다(`TranslateRoomContext`). 번역문은 메모리에만 둔다.
  const translateKey = translateRoomKey(TRANSLATE_ROOM_KIND.normal, conversationId);
  const roomTranslate = useRoomTranslate(translateKey);
  useScrollToLatestOnOwnSend(listRef, displayData[0], username);
  const newMessage = useNewMessageNotice(listRef, displayData[0], username);

  // 쪽 단위 읽기 (`message-page`) — 최근 쪽만 올려 두고, 위로 올리면(inverted 라 목록 끝) 한 쪽씩
  // 더 읽는다. 겹쳐 부르지 않게 한 번에 하나만. 저장 키는 상대 id(= conversationId) 다.
  //
  // 읽은 쪽이 통째로 수정본 · 댓글 줄이면 보이는 말풍선이 안 늘어 목록이 다시 부르지 않는다 —
  // 보이는 것이 늘 때까지 몇 쪽 더 이어 읽는다 (2026-10-31 · `loadOlderUntilVisible`).
  const loadingOlderRef = useRef(false);
  const loadOlder = useCallback(() => {
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    const store = useNormalSignalMessageStore;
    void loadOlderUntilVisible({
      loadPage: () =>
        store
          .getState()
          .loadOlderConversation(peerUserId)
          .catch(() => 0),
      visibleCount: () =>
        visibleRowCount(store.getState().messagesByConversation.get(peerUserId) ?? []),
      hasOlder: () => store.getState().olderByConversation.get(peerUserId) === true,
    }).finally(() => {
      loadingOlderRef.current = false;
    });
  }, [peerUserId]);
  // 사진 뷰어 — 묶음 경계를 넘어 전에 보낸 사진까지 옆으로 이어 본다(`room-photo-gallery`).
  const roomPhotos = useMemo(
    () =>
      normalRoomPhotos(
        displayData,
        albums.membersOf,
        (row) => policy.tapToRevealEnabled && revealedIds[row.messageId] !== true,
        gameNameOf,
      ),
    [displayData, albums.membersOf, policy.tapToRevealEnabled, revealedIds, gameNameOf],
  );
  const roomPhotoIds = useMemo(() => roomPhotos.map((photo) => photo.messageIdHex), [roomPhotos]);
  const photoViewer = useRoomPhotoViewer({
    ids: roomPhotoIds,
    hasOlder,
    loadOlder,
    loadedCount: displayData.length,
  });
  // 방 안 검색은 예전처럼 방 전체에서 찾는다 — 검색을 여는 순간 남은 쪽까지 다 읽는다.
  useEffect(() => {
    if (!search.open || !hasOlder) return;
    void useNormalSignalMessageStore
      .getState()
      .loadEntireConversation(peerUserId)
      .catch(() => undefined);
  }, [search.open, hasOlder, peerUserId]);
  // 파일 모아보기도 방 전체에서 모은다 — 여는 순간 남은 쪽까지 다 읽는다(검색과 같은 규율).
  // 실패하면 모아보기가 안내와 [다시 시도] 를 그린다 — 그래서 여기서 오류를 삼키지 않는다.
  const loadAllFiles = useCallback(
    () => useNormalSignalMessageStore.getState().loadEntireConversation(peerUserId),
    [peerUserId],
  );
  const chatFiles = useMemo<ChatFileItem[]>(
    () => (filesOpen ? collectChatFiles(messages, username) : []),
    [filesOpen, messages, username],
  );
  // 방을 나가면 최근 쪽만 남긴다 — 다음에 열 때도 한 쪽부터.
  useEffect(
    () => () => useNormalSignalMessageStore.getState().releaseOlderConversation(peerUserId),
    [peerUserId],
  );
  const { onScrollToIndexFailed } = useScrollToSearchHit(
    listRef,
    jump.targetIndex ?? search.targetIndex,
    search.scrollNonce + jump.nonce,
  );

  // 재진입/새 메시지 도착 시 pipeline 에게 read 마킹을 위임한다. Hook 이
  // idempotent 하도록 계약돼 있어(연속 호출 안전) 마운트/의존성 변경마다 안전.
  useEffect(() => {
    markRead();
    // 3초펑 · 받는 쪽 카운트는 **여기서** 시작한다. 받은 순간이 아니라 방을 열어
    // 읽은 순간부터여야 안 읽고 있는 사이에 사라지지 않는다. 그룹의 "각자 읽은
    // 시점" 도 이걸로 자동 만족된다 — 각자 자기 폰에서 자기가 연 때부터 센다.
    // 잠긴 메시지(모듈 보호)는 열기 전에 사라지지 않게 따로 건다 — 아래 효과.
    // 목록 배지도 함께 비운다. 알림 훅이 "열려 있는 방이면 세지 않는다" 를 이미
    // 판정하지만, 그 판정은 목록 캐시로 상대 id 를 푸는 데 의존한다(캐시가 아직
    // 없으면 축이 어긋난다). 방을 보고 있는 동안에는 어떤 경로로 세어졌든 0 이어야
    // 하므로 여기서 한 번 더 비운다 — "다 읽었는데 숫자가 남는" 상태를 없앤다.
    useUnreadStore.getState().clearRow(conversationId, peerUserId || null);
  }, [conversationId, messages.length, markRead, peerUserId]);

  // 3초펑 · 받은 메시지의 카운트 시작 — **지금 보이는 것만**, 방이 보이고 앱이 앞에 있을 때 (일반 1:1 모듈 보호 ·
  // 2026-11-01). 가려진 메시지는 보이기 전에 사라지면 안 된다. 방을 막 열어 아직 화면 배열에 없는 메시지(쪽을
  // 읽는 중 · 위로 밀려난 쪽)는 저장소에서 보고, 보호 글이 아니면 예전처럼 건다. 보호 글이면 남겨 둔다 —
  // 화면에 올라와 보이면(아래 의존성이 바뀐다) 그때부터 센다.
  useEffect(() => {
    if (!viewing) return undefined;
    const now = Date.now();
    const unknown: string[] = [];
    for (const id of pendingTtlMessageIds(conversationId)) {
      if (readableIds.has(id)) startTtlForMessage(conversationId, id, now);
      else if (!unreadableIds.has(id)) unknown.push(id);
    }
    const dao = useNormalSignalMessageStore.getState().dao;
    if (unknown.length === 0 || dao?.loadMessage === undefined) return undefined;
    let live = true;
    void (async () => {
      for (const id of unknown) {
        const row = await dao.loadMessage!(id).catch(() => undefined);
        if (!live) return;
        // 못 읽었으면(일시 오류) 다음에 다시 본다.
        if (row === undefined) continue;
        // 이 기기에 없는 메시지(나에게서 · 모두에게서 삭제)는 예전처럼 건다 — 지울 것이 없어 그냥 끝나고 대기
        // 기록만 정리된다(2026-11-03). 안 그러면 기록이 영영 남았다.
        if (row !== null && isSealedBodyText(row.bodyText)) continue;
        startTtlForMessage(conversationId, id, Date.now());
      }
    })();
    return () => {
      live = false;
    };
  }, [conversationId, readableIds, unreadableIds, viewing]);

  // 방을 나갈 때 대화 목록 무효화 — 읽음이 목록 배지에 반영되게.
  //
  // 위에서 비우는 건 **로컬** 추적분뿐이다. 목록 배지는
  // `Math.max(서버 unread_count, 로컬)` 이라, 서버 요약을 다시 받아오지 않으면
  // max 가 읽기 전 서버 숫자를 그대로 붙들어 "읽었는데 숫자가 안 지워진다" 가 된다.
  // 레거시 스레드엔 있던 배선인데 E2EE 컷오버 때 넘어오지 않았다.
  useEffect(() => () => void queryClient.invalidateQueries({ queryKey: ['conversations'] }), []);

  // 보내지 않은 글은 방을 나갔다 들어와도 남는다 — 방별 임시 저장(`chat-draft-store`).
  const [inputText, setInputText] = useChatDraft(chatDraftKey('normal', conversationId));
  // '작성 중' 표시(2026-10-30) — 쓰는 동안 상대에게 알린다. 일반 1:1 은 방 id 없이 보낸다(받는 쪽에서는
  // 보낸 사람이 곧 방이다 · `typing.ts`).
  useTypingSender(
    peerUserId !== '' ? { peers: [peerUserId], conversationId: null, secret: false } : null,
    inputText,
  );
  // 보내기 전 일정 확인 — 입력 중인 약속이 내 일정과 겹치면 입력창 위에 알린다.
  const scheduleCheck = useComposerScheduleCheck(inputText);
  const typingClash = scheduleCheck.visible ? scheduleCheck.overlap : null;
  // 스와이프로 잡은 답장 대상. null 이면 일반 전송.
  const [replyTarget, setReplyTarget] = useState<ReplyQuoteWire | null>(null);
  // 3초펑 — **이 한 통에만** 붙는 값. 보내고 나면 0 으로 되돌린다.
  const [ttlSec, setTtlSec] = useState<DisappearPreset>(0);
  const [actionTarget, setActionTarget] = useState<NormalMessage | null>(null);
  // 말풍선 아래 반응 칩을 누르면 그 이모지로 내 반응을 추가/해제한다(2026-09-29 목업).
  // 롱프레스 시트와 같은 판정 · 같은 신호 축이다.
  const toggleReaction = useReactionToggler({
    conversationId,
    reactor: username,
    signalAxis: 'peer',
  });
  const postSignal = usePostSignal();

  // 지울 때는 작성자가 그 메시지를 고친 수정본 줄도 함께 지운다 (2026-10-31 · `edit-row-cascade.ts`) —
  // 수정본은 고치기 전 · 고친 글을 담은 답장이라, 남기면 옛 앱 화면과 채팅 검색에 지운 글이 남는다.
  // 기억해 둔 사라질 시각도 뺀다(`disappearRemainingSec`).
  const handleDeleteSelf = useCallback(
    async (msg: NormalMessage) => {
      try {
        await useNormalSignalMessageStore.getState().deleteMessage(conversationId, msg.messageId);
        forgetDisappearDeadline(msg.messageId);
        await deleteEditRows(conversationId, msg.messageId, msg.senderId, false);
      } catch (err) {
        if (__DEV__) console.warn('[normal-e2ee] delete-self failed', err);
        Alert.alert(
          translate('Delete failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 · 다시 · 시도해 주세요.'),
        );
      }
    },
    [conversationId],
  );

  const handleDeleteAll = useCallback(
    async (msg: NormalMessage) => {
      try {
        // 수정본 줄마다 삭제 신호를 따로 보낸다 — 새 앱은 원본 삭제만으로도 지우지만, 옛 앱은 수정본을
        // 답장 말풍선으로 들고 있다.
        const editIds = await findEditRowIds(conversationId, msg.messageId, msg.senderId, false);
        // 정상 1:1 · P2-CD · 서버 방 없음 · signal · peer 축 (peerUserId ≡ conversationId).
        for (const id of [msg.messageId, ...editIds]) {
          postSignal.mutate({ type: 'delete', localMessageId: id, peerUserId: conversationId });
        }
        await useNormalSignalMessageStore.getState().deleteMessage(conversationId, msg.messageId);
        forgetDisappearDeadline(msg.messageId);
        await deleteRowsLocally(conversationId, editIds, false);
      } catch (err) {
        if (__DEV__) console.warn('[normal-e2ee] delete-all failed', err);
        Alert.alert(
          translate('Delete failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 · 다시 · 시도해 주세요.'),
        );
      }
    },
    [conversationId, postSignal],
  );

  // 입력창이 넘겨 준 글(`sendText`)을 보낸다 — iOS 는 조합 중인 한글을 확정한 실제 글이라
  // state(`inputText`)보다 정확하다(`ComposerBar` · `text-composition`).
  const handleSend = useCallback(
    async (sendText?: string) => {
      const text = (sendText ?? inputText).trim();
      if (!text) return;
      if (peerUserId === '') {
        // peer 미해석 (list 로딩 · 잘못된 room 배선) → 사용자 입력 · 유지 · 조용히 무시.
        console.warn('[normal-e2ee] peer not resolved · roomId:', conversationId);
        return;
      }
      // 개발 빌드에서만 · 본문은 찍지 않는다 — 예전엔 보낸 글(평문)을 릴리스에서도 로그로 남겼다.
      if (__DEV__) {
        console.log(
          `[normal-e2ee] handleSend start · len=${text.length} · conv=${conversationId} · peer=${peerUserId}`,
        );
      }
      // 입력을 먼저 비워 UI 가 즉시 반응. 파이프라인 실패는 message.status='failed'
      // 로 얹혀 내려오므로 여기서 별도 롤백 상태를 관리하지 않는다.
      setInputText('');
      // 답장이면 인용을 평문 안에 sentinel 로 실어 보낸다 — 파이프라인이 그대로
      // 암호화하므로 "누가 누구 말에 답했는지" 가 서버에 남지 않는다.
      const replied = replyTarget === null ? text : encodeReplyBodyText(replyTarget, text);
      // 타이머는 **가장 바깥**이다 — 답장·미디어 봉투를 감싸므로 받는 쪽이 껍질을
      // 벗기면 기존 코덱이 아는 그대로가 남는다.
      const wire = encodeTtlBodyText(ttlSec, replied);
      const sentTtl = ttlSec;
      setReplyTarget(null);
      setTtlSec(0); // 다음 메시지는 기본이 '끄기' — 실수로 계속 사라지지 않게.
      try {
        const sentId = await sendMessage(wire);
        // 보낸 쪽은 **보낸 순간부터** 센다 (받는 쪽은 자기가 읽은 순간부터).
        scheduleTtlDelete(conversationId, sentId, sentTtl);
        disappearOnSend(sentId, policy.disappearAfterSec);
        if (__DEV__) console.log('[normal-e2ee] sendMessage returned OK');
      } catch (error) {
        console.warn('[normal-e2ee] sendMessage failed', error);
        // ⚠️ 여기까지 예외가 왔다 = 저장조차 안 됐다(앱을 켠 직후 암호 저장소가 아직 여는 중
        // 등). 파이프라인 실패는 'failed' 버블로 남지만 이건 아무 흔적이 없어, 입력창을 먼저
        // 비운 탓에 **쓴 글이 그냥 사라졌다**(2026-10-21 · 에뮬 실측). 비밀방 입력창처럼
        // 글을 되돌리고 알린다.
        setInputText(text);
        if (replyTarget !== null) setReplyTarget(replyTarget);
        if (sentTtl > 0) setTtlSec(sentTtl);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
      // ⚠️ `ttlSec` · `disappearOnSend` · `policy.disappearAfterSec` 이 빠지면 stale
      // closure 다. 이 콜백은 inputText 가 바뀔 때만 다시 만들어지는데, 입력을 끝낸 뒤
      // ⏱ 로 3초를 골라 보내면 ttlSec=0 이던 시점의 클로저가 그대로 나가 **TTL 없이**
      // 전송된다 — 버튼은 0 으로 리셋돼 성공한 것처럼 보이는데 메시지는 영구 잔존.
      // 방 정책 '사라지는 메시지' 도 마찬가지다 (그룹 스레드의 같은 자리 주석 참조).
    },
    [
      inputText,
      sendMessage,
      conversationId,
      peerUserId,
      replyTarget,
      ttlSec,
      disappearOnSend,
      policy.disappearAfterSec,
      setInputText,
    ],
  );

  // 이모티콘 — 본문(태그 + 이름표)을 글 메시지와 같은 길로 보낸다(E2EE · 사라지는 메시지 타이머).
  // 답장 인용은 싣지 않는다 — 고른 답장 대상은 다음 글에 그대로 남는다.
  const sendStickerBody = useCallback(
    async (body: string) => {
      if (peerUserId === '') return;
      const wire = encodeTtlBodyText(ttlSec, body);
      const sentTtl = ttlSec;
      setTtlSec(0);
      try {
        const sentId = await sendMessage(wire);
        scheduleTtlDelete(conversationId, sentId, sentTtl);
        disappearOnSend(sentId, policy.disappearAfterSec);
      } catch (error) {
        console.warn('[normal-e2ee] sticker send failed', error);
        if (sentTtl > 0) setTtlSec(sentTtl);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
    },
    [peerUserId, ttlSec, sendMessage, conversationId, disappearOnSend, policy.disappearAfterSec],
  );
  const sticker = useStickerComposer(sendStickerBody);

  // 내 메시지 수정 (2026-10-30) — 수정본을 보통 메시지처럼 보내고, 보이는 반영은 목록이 접으며
  // 한다(`message-edit.ts`). `msg` 는 접힌 줄이라 본문이 이미 마지막으로 고친 글이다 — 옛 앱이
  // 인용으로 보여 줄 스냅샷도 그 글이다.
  //
  // 2026-10-31:
  //   - 원격 알림 없이 보낸다(`silent`) — 고친 것은 새 메시지가 아니다.
  //   - 방의 '사라지는 메시지' 타이머를 수정본에 따로 걸지 않는다. 타이머를 켜기 전에 보낸 원본을
  //     고치면 N 초 뒤 수정본만 지워져 고치기 전 글로 돌아갔다. 원본이 사라질 때 수정본도 같이
  //     지운다(`deleteDisappearedMessage` · `edit-row-cascade.ts`).
  //   - 다만 사라지는 원본을 고쳤으면 수정본에 원본이 **남은 시간**만큼 타이머를 건다
  //     (`disappearRemainingSec`). 옛 앱은 수정본을 고치기 전 글을 인용한 답장으로 보여 줘서, 수정본에
  //     사라짐 신호가 없으면 원본이 사라진 뒤에도 그 글이 남았다.
  //   - 못 보냈으면 알린다. 보내기는 실패해도 줄을 '실패' 로 남기고 끝나서(예외 없음) 말풍선이
  //     말없이 고치기 전 글로 돌아갔다. 실패한 수정본은 자동으로 다시 보내지 않는다(`in-flight-sends`).
  //   - 입력창이 잠긴 상대에게는 보내지 않는다(`composerLockedRef`) — 차단이면 서버가 버리는데도 고친 것처럼
  //     보였고, 승인 전이면 403 으로 늘 실패했다. 메뉴의 '수정' 은 잠기면 안 뜨지만, 연 채로 잠긴 수정
  //     칸은 남는다. 그사이 잠겼으면 알림에 '다시 보내기' 를 세우지 않고, 알림이 떠 있는 동안 잠기면
  //     누름을 버린다.
  const handleEdit = useCallback(
    async (msg: NormalMessage, newBody: string) => {
      if (composerLockedRef.current) return;
      try {
        const sentId = await sendMessage(
          encodeEditBodyText(msg, editableTextOf(msg.bodyText ?? ''), newBody),
          { silent: true },
        );
        const remainingSec = disappearRemainingSec(msg.messageId);
        if (remainingSec > 0) disappearOnSend(sentId, remainingSec);
        const sent = (
          useNormalSignalMessageStore.getState().messagesByConversation.get(peerUserId) ?? []
        ).find((m) => m.messageId === sentId);
        if (sent?.status === 'failed') {
          Alert.alert(
            sendFailTitle(),
            translate("Couldn't send your edit.", '고친 글을 보내지 못했어요.'),
            composerLockedRef.current
              ? undefined
              : [
                  { text: translate('Cancel', '취소'), style: 'cancel' },
                  {
                    text: translate('Retry', '다시 보내기'),
                    onPress: () => {
                      if (composerLockedRef.current) return;
                      void retryRef.current(sentId);
                    },
                  },
                ],
          );
        }
      } catch (error) {
        console.warn('[normal-e2ee] edit send failed', error);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
    },
    [sendMessage, peerUserId, disappearOnSend],
  );

  // 댓글 보내기 (2026-10-30) — 보통 메시지처럼 보낸다(`message-comment.ts`). 옛 앱이 인용으로 보여 줄
  // 원래 글은 목록 미리보기와 같은 글(미디어면 '사진' 같은 이름)이다. 방의 '사라지는 메시지' 설정은
  // 댓글에도 건다. 입력창이 잠긴 상대에게는 보내지 않는다 (2026-10-31 · 수정본과 같은 까닭 · 댓글 화면은
  // 잠기면 입력창 대신 이유 한 줄을 보인다).
  const handleComment = useCallback(
    async (parent: NormalMessage, text: string) => {
      if (composerLockedRef.current) return;
      try {
        const sentId = await sendMessage(
          encodeCommentBodyText(
            parent,
            // 보호된 작성자의 글이면 스냅샷을 🔒 로 — 위 답장과 같은 까닭.
            parent.protectedAuthor === true ? SEALED_SNIPPET : listPreviewText(parent.bodyText),
            text,
          ),
        );
        disappearOnSend(sentId, policy.disappearAfterSec);
      } catch (error) {
        console.warn('[normal-e2ee] comment send failed', error);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
    },
    [sendMessage, disappearOnSend, policy.disappearAfterSec],
  );

  // 첨부 — 봉인/업로드/전송 한 묶음. 첨부 메뉴의 사진 · 동영상 · 문서가 모두 이 경로를
  // 탄다(카드는 텍스트 경로).
  //
  // ⚠️ 반드시 `uploaded.messageId` 를 그대로 쓴다. sendMedia 가 mediaSeal AD 에 이미
  // 그 값을 심었으므로, 여기서 새 id 를 만들면 봉투와 AD 가 어긋나 수신측은 물론
  // 발신자 본인도 MediaDecryptFail 로 못 연다 (2026-07-21 실기기 검증).
  const sendPickedFile = useCallback(
    async (picked: PickedFile, album?: MediaAlbumTag, say: AttachAlert = Alert.alert) => {
      if (peerUserId === '') {
        console.warn('[normal-e2ee] peer not resolved · attach ignored');
        if (album) {
          throw new Error(
            translate(
              "Couldn't identify the other person. Please reopen the chat.",
              '상대를 확인하지 못했습니다. 방을 다시 열어 주세요.',
            ),
          );
        }
        return;
      }
      if (attachBusy) {
        // 진행 중이면 double-tap · 대용량 진행 중 재진입 방어.
        if (album) {
          throw new Error(
            translate(
              'Still sending the previous file. Please try again in a moment.',
              '이전 파일을 아직 보내는 중입니다. 잠시 후 다시 시도해 주세요.',
            ),
          );
        }
        return;
      }
      const uploaded = await sendMedia(picked);
      if (uploaded === null) {
        // useNormalMediaSend 가 이미 error state 를 세팅 — 여기선 UX 표시만.
        const reason =
          readLastError()?.message ??
          translate('An error occurred while uploading.', '업로드 중 오류가 발생했습니다.');
        // 여러 장이면 묶음 전송이 실패를 모아 한 번만 알린다(`runAttachImages`).
        if (album) throw new Error(reason);
        say(translate('Attachment failed', '첨부 실패'), reason);
        return;
      }
      // 원본 파일명을 봉투에 실어야 받는 쪽이 이름을 그리고, 저장했을 때 그 이름으로
      // 떨어진다. 안 실으면 MIME 으로만 이름을 짓는데, 기기가 문서를 octet-stream 으로
      // 보고하면 `.bin` 이 되어 한글·워드가 못 연다. (비밀 스레드는 이미 이렇게 한다.)
      await sendMediaMessage({
        mediaBody: uploaded.mediaBody,
        messageId: uploaded.messageId,
        ...(uploaded.fileName !== undefined && { filename: uploaded.fileName }),
        ...(album !== undefined && { album }),
      });
    },
    [peerUserId, attachBusy, sendMedia, sendMediaMessage, readLastError],
  );

  // 카드(연락처 · 친구 공유 · 비밀채팅 바로가기)는 본문 sentinel 이라 텍스트 경로 그대로.
  const sendCardBody = useCallback(
    async (body: string) => {
      if (peerUserId === '') return;
      await sendMessage(body);
    },
    [peerUserId, sendMessage],
  );

  // 동영상 — 작은 건 기존 인라인 경로 그대로, 큰 건 청크 암호화·업로드 경로.
  //
  // 갈림길을 여기 두는 이유: 인라인 경로는 파일을 통째로 메모리에 올리므로 큰 동영상에서
  // 앱이 죽고, 한 덩어리라 진행률을 만들 지점도 없다. 큰 파일만 다른 길로 보내면 기존
  // 사진·짧은 영상 흐름은 하나도 바뀌지 않는다.
  const sendOneVideo = useCallback(
    async (picked: PickedVideoRef, turn: VideoBatchTurn) => {
      const { sound, say, album } = turn;
      // 인라인(파일 전체를 메모리에 올리는 길)은 힙이 버티는 크기까지만 —
      // 넘으면 아래 스트리밍 경로(`media_ref`)로 간다. 예전엔 여기가
      // `MEDIA_MAX_SIZE.video`(200MiB)라 큰 동영상이 인라인으로 새어
      // OOM 으로 죽었다(2026-09-02 노트8 · 377MB).
      // 한 덩어리로 보내는 건 작은 영상만 (2026-10-21 · `INLINE_VIDEO_MAX_BYTES` 주석) — 그보다
      // 크면 네이티브 청크 암호화 · 업로드 % 가 있는 아래 경로로 간다.
      if (picked.size > 0 && picked.size <= INLINE_VIDEO_MAX_BYTES) {
        // 파일을 읽기 **전에** 방 안 '보내는 중' 말풍선을 띄운다. 아래 두 await
        // (미리보기 추출 · 파일 전체 base64 읽기) 는 40MB 만 돼도 몇 초라, 예전엔
        // 그동안 화면에 아무 표시도 없었다 — "전송을 눌렀는데 5초 뒤에야 로딩바가
        // 뜬다" 가 이것이다. `sendMedia` 는 여기서 잡은 키를 그대로 이어 쓴다.
        beginPreflight({
          label: picked.name.length > 0 ? picked.name : translate('Video', '동영상'),
          bytesTotal: picked.size,
          isVideo: true,
        });
        // 보내기('보내는 중' 말풍선)를 먼저 시작하고 효과음은 그 뒤에(사진 · 파일은 `useAttachActions`).
        if (sound) playSendSound();
        let bytes: Uint8Array;
        let thumbnail: PickedFile['thumbnail'];
        try {
          // 미리보기는 봉투에 실어야 해서 여기서 기다린다(픽커는 이미 돌아왔다).
          thumbnail = await previewWithinWait(picked.thumbnailTask);
          bytes = await readPickedBytes(picked.uri);
        } catch (e) {
          // 읽기에서 끝나면 `sendMedia` 까지 못 가므로 잡아 둔 자리를 직접 돌려준다.
          cancelPreflight();
          say(sendFailTitle(), translate("Couldn't read the video.", '동영상을 읽지 못했어요.'));
          return;
        }
        // 포스터를 같이 실어야 받는 쪽 말풍선이 재생 카드(포스터 + ▶ + 0:14)를 그린다.
        // 예전엔 이 경로만 썸네일을 버려서, 일반 1:1 의 동영상은 전부 `📄 clip.mp4` 였다.
        //
        // ⚠️ 파일명도 같이 싣는다. 이 분기만 `fileName` 을 빼먹어서, 받는 쪽은 이름을
        // MIME 으로 지어냈다 — 저장하면 원본이 `clip_2026.mp4` 인데 `video.mp4` 로
        // 떨어지고, 기기가 컨테이너를 octet-stream 으로 보고하면 확장자까지 잃었다.
        // 대용량 경로(`media_ref` 봉투)는 `picked.name` 을 원래부터 싣고 있어서, 같은
        // 파일이 크기에 따라 이름이 남거나 사라지는 상태였다 (그룹 스레드와 같은 수리).
        await sendBatchedFile(
          sendPickedFile,
          {
            bytes,
            contentType: picked.mime,
            originalSize: bytes.length,
            ...(picked.name.length > 0 && { fileName: picked.name }),
            ...(thumbnail !== undefined && { thumbnail }),
          },
          turn,
        );
        return;
      }
      // 대용량 보내기(암호화 · 업로드)를 먼저 시작하고 효과음은 그 뒤에.
      const bodyTask = prepareLargeVideo(conversationId, picked, {
        includePreview: true,
        ...(album !== undefined && { album }),
      });
      if (sound) playSendSound();
      const body = await bodyTask;
      if (body === null) {
        // 사유가 있으면 그대로 보여 준다 — "저장공간이 부족해요…" · "최대 2GB…" 처럼
        // 사용자가 **할 수 있는 게 있는** 안내가, 뭉뚱그린 '보내지 못했어요' 보다 낫다.
        say(
          sendFailTitle(),
          readLargeVideoFailure() ??
            translate("Couldn't send the video.", '동영상을 보내지 못했어요.'),
        );
        return;
      }
      await sendCardBody(body);
    },
    [
      beginPreflight,
      cancelPreflight,
      conversationId,
      peerUserId,
      prepareLargeVideo,
      readLargeVideoFailure,
      sendCardBody,
      sendPickedFile,
    ],
  );

  const sendVideo = useCallback(async () => {
    // 시트가 이미 열린 채로 전송이 시작된 경우가 있어 여기서도 한 번 막는다 —
    // 버튼 `disabled` 는 다시 여는 것만 막지, 열려 있던 시트의 항목은 못 막는다.
    if (attachBusy) return;
    const videos = await pickNormalVideoRefs(MEDIA_ALBUM_MAX);
    if (videos.length === 0) return;
    // 1:1 이라 상대가 안 풀리면 전송 함수들이 조용히 return 한다 — 고른 뒤 아무 일도 안 일어나지 않게
    // 여기서 막는다. 고르기 전이 아닌 이유는 취소했을 때까지 경고를 띄우지 않기 위해서다.
    if (peerUserId === '') {
      Alert.alert(
        sendFailTitle(),
        translate(
          "Couldn't identify the other person. Please try again in a moment.",
          '상대를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.',
        ),
      );
      return;
    }
    // 한 개씩 차례로 보낸다 — 작은 영상은 파일 전체를 메모리에 올려서 동시에 돌리면 안 된다.
    await runVideoBatch({
      videos,
      send: sendOneVideo,
      alert: Alert.alert,
      // 보내기 전에 한 번 묻고(2026-11-07), 두 개 이상이면 한 묶음으로 보낸다.
      confirm: confirmAttachSend(MEDIA_ALBUM_KIND.video),
      newAlbumId: newMediaAlbumId,
    });
  }, [attachBusy, peerUserId, sendOneVideo]);

  // 비밀채팅 바로가기 — 보낼 때 내가 방장인 방을 확보해 카드에 싣고, 탭하면 카드가
  // 가리키는 그 방으로 들어간다(양쪽 다 같은 방). 상대를 모르면(peer 미해결) 훅이
  // 스스로 안내하고 아무것도 보내지 않는다.
  const secretShortcut = useSecretShortcut(peerUserId === '' ? null : peerUserId);
  const { open: openSecretShortcut, buildCardBody: buildSecretShortcutBody } = secretShortcut;

  // 상대와의 관계 (2026-10-27) — 앱 전역 목록으로만 계산한다(프로필 폴링 없음). 친구가 아닌
  // 사람 · 차단한 사람 배너와 입력창 잠금(`peerChatGate`), 비밀 채팅 공유 노출을 가른다.
  // 차단 스토어도 함께 본다 — 차단 직후 목록을 다시 받기 전에도 바로 차단 화면으로 바뀐다.
  // 단 스토어가 **저장분뿐**이면(로그아웃 뒤 남은 사본 · 다른 기기에서 풀었을 수 있다) 관계 목록을
  // 아직 못 받았을 때만 믿는다 — 서버 목록이 오면 그게 이긴다(2026-10-29). 확실한 차단(이번 세션에
  // 받은 서버 목록 · 이 기기에서 방금 차단)은 언제나 믿는다.
  const peer = usePeerRelation(peerUserId);
  const peerBlockState = useBlockState(peer.capable ? peerUserId : null);
  // 저장분만 차단일 때 관계가 'none' 이어도 그것만으로 풀렸다고 보지 않는다 — 서버 차단 목록을 못
  // 받으면 관계 목록이 차단 없이 계산돼 'none' 이 된다(차단은 양쪽 추가를 지운다). 추가 관계(친구 ·
  // 내가 추가 · 요청 · 나를 추가)가 보이거나 서버 차단 목록을 받았을 때만 저장분을 내려놓는다.
  const blocksLoaded = useBlockedUsersStore((s) => s.loaded);
  const peerBlockedNow =
    peerBlockState === BLOCK_STATE.confirmed ||
    (peerBlockState === BLOCK_STATE.saved &&
      (peer.relation === FRIEND_RELATION.unknown ||
        (peer.relation === FRIEND_RELATION.none && !blocksLoaded)));
  const gateInput = { relation: peer.relation, capable: peer.capable, blockedNow: peerBlockedNow };
  // 친구 아닌 상대가 비공개 계정이면 입력창을 처음부터 잠근다(2026-10-29) — 보내 봐야 서버가 403 으로
  // 거절한다. 공개 여부는 그 경우에만 프로필로 묻고, 모르는 동안은 잠그지 않는다.
  const peerPrivate = usePeerPrivacy(peerUserId, needsPeerPrivacy(gateInput));
  const gate = peerChatGate({ ...gateInput, peerPrivate }, t);
  // 이모티콘 판을 연 채로(골라 둔 것까지) 입력창이 잠기면(차단 · 승인 대기 · 비공개 확인) 판을 닫고
  // 골라 둔 것도 버린다(2026-10-29) — 잠긴 입력창으로는 보낼 수 없다. 닫히기 전 한 번의 렌더에서도
  // 판 · 미리보기는 그리지 않고 입력창 아래 여백은 평소대로 둔다(아래 `composerLocked` 조건).
  const composerLocked = gate.composerDisabledLabel !== null;
  // 그려질 때 따라간다 — 잠긴 화면이 보이는 순간부터 수정본 · 댓글 보내기가 막힌다(위 `composerLockedRef`).
  useLayoutEffect(() => {
    composerLockedRef.current = composerLocked;
  }, [composerLocked]);
  const { close: closeSticker, cancel: cancelSticker } = sticker;
  useEffect(() => {
    if (!composerLocked) return;
    closeSticker();
    cancelSticker();
  }, [composerLocked, closeSticker, cancelSticker]);
  // 비밀 대화는 서로 추가한 친구끼리만 — 한쪽 추가 · 모르는 사람 방에는 "비밀 채팅 공유" 를
  // 띄우지 않는다. 관계를 아직 모를 때도 숨긴다(목록이 오면 나타난다). 카드 탭 쪽 문지기는
  // `useSecretShortcut.open` 에 있다(그룹 · 옛 앱이 보낸 카드까지 막아야 해서).
  const canShareSecretChat = isMutualRelation(peer.relation) && !peerBlockedNow;

  const [friendCardOpen, setFriendCardOpen] = useState(false);
  // 채팅 게임 — 새 도전(고르기 → 하기 → 도전장) · 받은 도전장에 도전.
  const [gameLaunch, setGameLaunch] = useState<GameLaunch | null>(null);
  // 고정된 함수 — 게임 화면(memo)이 대화방이 다시 그려질 때 함께 다시 그려지지 않게.
  const closeGame = useCallback(() => setGameLaunch(null), [setGameLaunch]);
  const { attachOpen, openAttach, closeAttach, attachOptions, attachRunning } = useAttachActions({
    sendPickedFile,
    sendBody: sendCardBody,
    sendVideo,
    onOpenFriendCard: () => setFriendCardOpen(true),
    onOpenGame: () => setGameLaunch({ mode: 'new' }),
    ...(canShareSecretChat && { buildSecretShortcutBody }),
  });
  // 사진 앱에서 공유한 사진 — 고른 방이 이 방이면 여기서 보낸다. `sendPickedFile` 을 바로 부르므로
  // 입력창 잠금은 훅이 다시 본다.
  useShareSend({
    kind: SHARE_ROOM_KIND.direct,
    roomId: conversationId,
    viewing,
    ready: sendReady,
    busy: attachBusy || attachRunning,
    lockedReason: gate.composerDisabledLabel,
    lockSettled: peerChatGateSettled({ ...gateInput, peerPrivate }),
    send: sendPickedFile,
  });

  // 메시지 끌어오기 — 새 메시지가 하나 붙으면 마스티콘이 화면 밖에서 끌고 들어온다(일반방만).
  const motionKey = motionRoomKey(username, conversationId);
  const motionPlaying = useMotionStore((s) => (s.rooms[motionKey] ?? EMPTY_ROOM).playing !== null);
  const messageIds = useMemo(() => displayData.map((m) => m.messageId), [displayData]);
  // 라임이가 읽는 목록 — 일반 보호로 가린 글(잠김 · 깨짐)은 본문 없이(`limeReadableMessages`).
  const limeMessages = useMemo(() => limeReadableMessages(displayData), [displayData]);
  // 라임이 · 보안 확인이 같이 쓰는 방 열쇠(`normal:<상대>`) — AI 를 켠 방 목록의 열쇠다.
  const limeRowKey = chatRowKey({
    id: conversationId,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
  });
  // 라임이(AI 비서) — 헤더 AI 버튼으로 켠 일반 방에서만. 늘 보이는 방에서는 점프점프를 쉰다.
  const lime = useLimeRoom({
    roomId: conversationId,
    rowKey: limeRowKey,
    roomTitle,
    messages: limeMessages,
    editedAt: edits.editedAt,
    selfId: username,
    paused: search.open || motionPlaying,
    // 라임이가 지금 목록(최근 쪽)에 없는 옛 메시지를 읽는다 — 열린 약속 이야기의 앞 줄(`storedTexts`).
    loadMessage: loadDirectRowWithEdit,
    // 올려 보던 중 보안 알림의 작은 “!” 를 누르면 새 메시지 알림처럼 맨 아래로 내린 뒤 말한다.
    scrollToLatest: newMessage.goToLatest,
  });
  const limePhase = lime.companion.api?.phase ?? 'home';
  // 보내기 전 보안 확인(보안 파일 · 민감정보) — AI 를 켠 이 방에서만. 그룹 · 비밀방은 하지 않는다.
  // 막지는 않는다: 카드에서 [그대로 보내기] 를 누르면 입력창 보내기와 같은 길로 나간다.
  const policyPrev = useMemo(
    () => latestPrevMessage(limeMessages, username),
    [limeMessages, username],
  );
  const { sendDraft: sendStickerDraft } = sticker;
  // 이모티콘을 골랐으면 그것부터, 글이 있으면 글도 이어서 보낸다.
  const sendNow = useCallback(
    (text: string) => {
      sendStickerDraft();
      void handleSend(text);
    },
    [sendStickerDraft, handleSend],
  );
  // 카드를 거쳐 보낼 때는 입력창이 소리를 내지 않았다(붙잡은 누름) — 여기서 낸다.
  const sendAfterPolicyCard = useCallback(
    (text: string) => {
      sendNow(text);
      playSendSound();
    },
    [sendNow],
  );
  const policyCheck = usePolicyComposerCheck({
    enabled: lime.aiOn && !composerLocked && peerUserId !== '',
    roomKey: limeRowKey,
    peerUserId,
    draft: inputText,
    prev: policyPrev,
    secretAllowed: canShareSecretChat,
    sourceDraftKey: chatDraftKey('normal', conversationId),
    onSendAnyway: sendAfterPolicyCard,
  });
  // 입력 중 알림은 라임이가 전한다(진동과 같은 순간 “!” · 점프 · 라임이 옆 한 줄 말풍선) — 입력창 아래 줄은 없다.
  // 라임이 줄 안에만 그려 목록 아래 여백은 그대로다. 보내거나 지우면 걷힌다.
  const setLimePolicy = lime.companion.policy;
  const policyAlert = policyCheck.alert;
  useEffect(() => {
    setLimePolicy(policyAlert);
  }, [setLimePolicy, policyAlert]);
  // 입력 중인 약속이 내 일정과 겹치면 — AI 를 켠 방에서는 배너 대신 라임이가 한 번 말한다.
  const clashSaid = useRef<string | null>(null);
  const limeApi = lime.companion.api;
  useEffect(() => {
    if (!typingClash) {
      clashSaid.current = null;
      return;
    }
    if (!limeApi || clashSaid.current === typingClash.id) return;
    clashSaid.current = typingClash.id;
    limeApi.notice(typingClashText(typingClash.title));
  }, [typingClash, limeApi]);
  // 라임이가 “!” · 말 · 카드를 보이는 동안은 끌어오기를 쉰다(보안 알림 말풍선도).
  const limePolicyTalking = limeApi?.policyTalking === true;
  const limeBusy =
    limePhase === 'alert' || limePhase === 'say' || limePhase === 'present' || limePolicyTalking;
  const pull = useMessagePullDirector({
    enabled: !search.open && !limeBusy && !motionPlaying,
    ids: messageIds,
  });
  const otherMascotBusy = useCallback(() => pull.director.isBusy(Date.now()), [pull.director]);
  const motions = useChatMotions({
    roomId: motionKey,
    selfId: username,
    peerId: peerUserId,
    messages: displayData,
    editedIds: edits.editedIds,
    viewing,
    searching: search.open,
    tapToReveal: policy.tapToRevealEnabled,
    limeBusy: limeBlocksMotion(limeApi) || limePolicyTalking,
    otherMascotBusy,
  });
  const pullCandidate =
    motionPlaying || motions.matchesNewest ? null : pull.director.candidate(messageIds);
  // 끄는 마스티콘이 나와 있으면 점프점프는 쉰다. 함수가 렌더마다 바뀌면 점프점프 시계가 매번
  // 다시 만들어지므로 고정한다.
  const pullBusy = useCallback(
    (now: number, peerWait: boolean) =>
      Boolean(useMotionStore.getState().rooms[motionKey]?.playing) ||
      pull.director.isBusy(now, peerWait ? 0 : undefined),
    [pull.director, motionKey],
  );

  // 점프점프용 — 댓글 · 수정까지 센 상대 메시지 수. 목록이 비면 null(방을 열어 처음 채우는 중).
  const peerCount = useMemo(
    () =>
      messages.length === 0
        ? null
        : messages.reduce((n, m) => (isMineNormal(m.senderId, username) ? n : n + 1), 0),
    [messages, username],
  );
  // 점프점프 — 화면을 4초 안 만지면 마스티콘이 말풍선 위를 깡충깡충(일반방만). signature 가
  // 바뀌면(목록 · 입력 · 키보드 · 답장 대상) 화면이 움직인 것으로 본다.
  const jumpJump = useJumpJumpController({
    isBusy: pullBusy,
    enabled: !search.open && !motionPlaying && lime.jumpJumpAllowed,
    signature: `${displayData.length}|${displayData[0]?.messageId ?? ''}|${displayData[0]?.status ?? ''}|${inputText.length}|${keyboardLift}|${replyTarget?.messageId ?? ''}`,
    // 상대가 보낸 메시지 수 — 늘면 숨었다가 2초 뒤 다시(2026-11-12).
    peerCount,
  });
  const onNoticeScroll = newMessage.onScroll;
  const onMotionScroll = motions.onScroll;
  // 라임이 줄은 맨 아래일 때만 비어 있다 — 올려 보는 동안 보안 말풍선은 쉰다(끝 이벤트까지 받아야 맨 아래를 안다).
  const onLimeScroll = lime.companion.listScroll;
  const onListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      jumpJump.onScroll();
      pull.onScroll(e);
      lime.companion.signal();
      onLimeScroll(e.nativeEvent.contentOffset.y);
      onNoticeScroll(e);
      onMotionScroll(e);
    },
    [jumpJump, pull, lime.companion, onLimeScroll, onNoticeScroll, onMotionScroll],
  );

  const onListScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      onLimeScroll(e.nativeEvent.contentOffset.y);
      onNoticeScroll(e);
      onMotionScroll(e);
    },
    [onLimeScroll, onNoticeScroll, onMotionScroll],
  );

  // 말풍선 줄에 넘기는 동작 — 줄마다 새 콜백을 만들면 `memo` 가 늘 깨진다(`thread-row-memo`).
  // 한 벌만 넘기고, 실제 동작은 누르는 순간 최신 것을 부른다. 누를 때만 불리므로 effect 로
  // 갱신해도 늦지 않다.
  const rowActionsRef = useRef<NormalChatRowActions | null>(null);
  useEffect(() => {
    rowActionsRef.current = {
      playGame: (challenge, challengerName) =>
        setGameLaunch({ mode: 'answer', challenge, challengerName }),
      jumpToQuote: (messageId) => {
        if (jump.jumpTo(messageId)) return;
        // 옛 앱이 댓글 · 수정본 줄을 인용해 답장했으면 그 줄은 흐름에 없다 (2026-10-31) — 댓글이면
        // 원래 메시지의 댓글 화면을, 수정본이면 고친 원본을 연다.
        const raw = sorted.find((m) => m.messageId === messageId);
        const comment = raw === undefined ? null : decodeCommentBodyText(raw.bodyText);
        if (comment !== null && edits.rows.some((m) => m.messageId === comment.parentId)) {
          setCommentParentId(comment.parentId);
          return;
        }
        const edit = raw === undefined ? null : decodeEditBodyText(raw.bodyText);
        if (edit !== null && jump.jumpTo(edit.targetId)) return;
        notifyQuoteMissing();
      },
      // 보호된 작성자의 글을 인용하면 스냅샷을 🔒 로 — 내가 보내는 (평문일 수 있는) 답장에 상대의
      // 보호된 글이 사본으로 남지 않게 (일반 1:1 모듈 보호 · 2026-11-01).
      reply: (m) =>
        setReplyTarget(
          m.protectedAuthor === true
            ? { ...quoteFromMessage(m), snippet: SEALED_SNIPPET }
            : quoteFromMessage(m),
        ),
      openComments: (messageId) => setCommentParentId(messageId),
      openPhoto: photoViewer.tryOpen,
      toggleReaction: (messageId, emoji) => void toggleReaction(messageId, emoji),
      retry: (messageId) => void retryMessage(messageId),
      reveal,
      hide: hideRevealed,
      longPress: (m) => setActionTarget(m),
      openSecretShortcut,
      openFriendProfile: (friendId) =>
        router.push({ pathname: '/friend/[friendId]', params: { friendId } }),
    };
  });
  const rowActions = useMemo<NormalChatRowActions>(
    () => ({
      playGame: (challenge, name) => rowActionsRef.current?.playGame(challenge, name),
      jumpToQuote: (messageId) => rowActionsRef.current?.jumpToQuote(messageId),
      reply: (m) => rowActionsRef.current?.reply(m),
      openComments: (messageId) => rowActionsRef.current?.openComments(messageId),
      openPhoto: (messageId) => rowActionsRef.current?.openPhoto(messageId) ?? false,
      toggleReaction: (messageId, emoji) => rowActionsRef.current?.toggleReaction(messageId, emoji),
      retry: (messageId) => rowActionsRef.current?.retry(messageId),
      reveal: (messageId) => rowActionsRef.current?.reveal(messageId),
      hide: (messageId) => rowActionsRef.current?.hide(messageId),
      longPress: (m) => rowActionsRef.current?.longPress(m),
      openSecretShortcut: (...args) => rowActionsRef.current?.openSecretShortcut(...args),
      openFriendProfile: (friendId) => rowActionsRef.current?.openFriendProfile(friendId),
    }),
    [],
  );

  // 인용한 원래 메시지가 지금 가려져 있나 — 남의 답장에 남은 인용 글도 그릴 때 가린다(2026-11-03).
  const quoteVeiledFor = useCallback(
    (bodyText: string | null): boolean => {
      const quoted = bodyText === null ? undefined : decodeReplyBodyText(bodyText)?.quote.messageId;
      return quoted !== undefined && quoted !== '' && unreadableIds.has(quoted);
    },
    [unreadableIds],
  );
  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<NormalMessage>) => (
      <NormalChatRow
        item={item}
        // 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(일반방만).
        pullable={index === 0 && item.messageId === pullCandidate}
        actions={rowActions}
        selfId={username}
        blockDownload={policy.blockDownload}
        // inverted 리스트라 시간상 바로 앞(더 오래된) 메시지는 index + 1.
        showAvatar={showsBubbleAvatar(item, displayData[index + 1], username)}
        // 묶음 첫 행에만 위 여백을 키운다(목업: 같은 사람 10 · 발신자 바뀌면 24).
        groupHead={isBubbleGroupHead(item, displayData[index + 1])}
        // 시각은 묶음 **마지막** 말풍선 옆에만. inverted 라 더 최근 이웃은 index - 1 이다.
        groupTail={isBubbleGroupTail(item, displayData[index - 1])}
        // 읽어 둔 구간의 맨 위 줄은 바로 앞 메시지를 아직 모른다 — 날짜선을 그렸다가 위 쪽을
        // 읽는 순간 지우면 깜빡인다. 위 쪽까지 읽은 뒤에 판단한다.
        showDateDivider={
          !(hasOlder && displayData[index + 1] === undefined) &&
          shouldShowDateDivider(item.timestamp, displayData[index + 1]?.timestamp)
        }
        highlighted={item.messageId === search.highlightedId || item.messageId === jump.flashId}
        unreadReaders={unreadReadersFor(item)}
        hideBody={policy.tapToRevealEnabled && revealedIds[item.messageId] !== true}
        canHide={policy.tapToRevealEnabled}
        peerLabel={roomTitle}
        conversationId={conversationId}
        // 아바타 조회 키는 **username** 이다 — senderLabel(표시명)을 넘기면 안 된다.
        avatarUri={resolveAvatarUri(item.senderId)}
        senderOnline={resolveOnline(item.senderId)}
        albumMembers={albums.membersOf.get(item.messageId)}
        onLongPressAlbumMember={setActionTarget}
        edited={edits.editedIds.has(item.messageId)}
        commentCount={commentStats.get(item.messageId)?.count ?? 0}
        commentFailed={commentStats.get(item.messageId)?.failed ?? false}
        quoteMissing={comments.orphanIds.has(item.messageId)}
        quoteVeiled={quoteVeiledFor(item.bodyText)}
      />
    ),
    // ⚠️ `unreadReadersFor` 가 여기 없으면 **읽음 표시가 화면에 안 나타난다**.
    // FlatList · VirtualizedList · CellRenderer 가 전부 PureComponent 라, 커서가
    // 도착해 스토어가 바뀌어도 renderItem 의 identity 가 그대로면 셀을 다시 그리지
    // 않는다. 증상은 "마지막에 보낸 것만 읽음 표시가 안 됨" — 다음 메시지를 보내야
    // displayData 가 바뀌면서 그제서야 이전 버블들이 한꺼번에 갱신된다.
    // 이 함수가 새로 만들어져도 줄은 보이는 값이 바뀐 것만 다시 그린다(`NormalChatRow`).
    [
      pullCandidate,
      username,
      rowActions,
      displayData,
      hasOlder,
      albums,
      edits.editedIds,
      commentStats,
      comments.orphanIds,
      resolveAvatarUri,
      resolveOnline,
      policy.tapToRevealEnabled,
      policy.blockDownload,
      revealedIds,
      unreadReadersFor,
      search.highlightedId,
      jump.flashId,
      // 대화에서 찾은 약속을 등록할 방(말풍선 일정 칩).
      conversationId,
      // 상대 표시명 — 대화 요약이 늦게 도착해 제목이 아이디 → 닉네임으로 바뀌는
      // 순간이 있다. 빠뜨리면 셀이 PureComponent 라 옛 라벨이 화면에 그대로 남는다.
      roomTitle,
      quoteVeiledFor,
    ],
  );

  // FlatList `inverted` — 최신 메시지가 아래에 있는 스레드 UX. 데이터는 오래된
  // 순으로 정렬돼 있고, inverted 가 렌더 축을 뒤집는다.
  return (
    <EdgeSwipeBack onBack={() => router.back()}>
      <ScreenLockCover enabled={policy.screenLockRequired}>
        <LargeVideoViewerHost
          canShow={(messageId) =>
            canShowLargeVideo(messageId, edits.rows, {
              enabled: policy.tapToRevealEnabled,
              revealedIds,
              membersOf: albums.membersOf,
            })
          }
        >
          {/* edges=top · 상단바가 상태바 밑으로 파고들지 않게 (비밀 1:1 과 같은 규율) */}
          <SafeAreaView style={styles.container} edges={['top']} testID="normal-e2ee-thread">
            {/* 점프점프 — 화면을 4초 안 만지면 마스티콘이 말풍선 위를 깡충깡충(일반방만).
              signature 가 바뀌면(목록 · 입력 · 키보드) 화면이 움직인 것으로 본다. */}
            <JumpJumpScope controller={jumpJump}>
              <GameBoardProvider messages={messages} nameOf={gameNameOf}>
                <CompanionScope controller={lime.companion}>
                  <MessagePullScope director={pull.director}>
                    {/* 검색 중에는 상단바를 **갈아끼운다** — 한 줄을 더 얹으면 그만큼 대화가
              밀려 올라가 방금 찾은 말풍선이 화면 밖으로 나간다. */}
                    {search.open ? (
                      <ChatRoomSearchBar
                        query={search.query}
                        onChangeQuery={search.setQuery}
                        total={search.matches.length}
                        cursor={search.cursor}
                        onPrev={search.goPrev}
                        onNext={search.goNext}
                        onClose={search.closeSearch}
                        testID="normal-1to1-search"
                      />
                    ) : (
                      <ChatRoomHeader
                        title={roomTitle}
                        dotColor={presenceDotColor}
                        // 목업의 제목 줄 표식 — 일반 1:1 은 자물쇠도 (ME) 도 없고 고정만 붙는다.
                        roomId={conversationId}
                        aiOn={lime.aiOn}
                        onToggleAi={lime.toggleAi}
                        {...(roomTranslate.supported && {
                          translateTarget: roomTranslate.target,
                          translatePreparing: roomTranslate.preparing,
                          onPressTranslate: roomTranslate.openMenu,
                        })}
                        onBack={() => router.back()}
                        onOpenSearch={search.openSearch}
                        onOpenSettings={() => setSettingsOpen(true)}
                      />
                    )}
                    {/* 친구가 아닌 사람 · 차단한 사람 안내 (2026-10-27). 검색 중에는 숨긴다 — 상단바를
              갈아끼우는 것과 같은 이유로, 한 줄이 더 얹히면 찾은 말풍선이 밀려 올라간다. */}
                    {gate.banner !== null && !search.open ? (
                      <NonFriendBanner peerUsername={peerUserId} kind={gate.banner} />
                    ) : null}
                    <KeyboardAvoidingView
                      style={[styles.flex, { paddingBottom: keyboardLift }]}
                      // 창이 리사이즈되지 않으므로(매니페스트에 `adjustResize` 가 있어도 이 앱에서는
                      // 안 줄어든다) 키보드만큼 밀어 올려야 한다.
                      //
                      // KAV 는 **두 플랫폼 모두 비활성**(behavior 미지정 = 그냥 View)이고, 밀어
                      // 올리는 일은 위 `keyboardLift` 가 한다. KAV 는 키보드를 내려도 패딩을 안
                      // 걷는 경우가 있어 입력창이 뜬 자리에 남았다(`useKeyboardLift` 주석의 실측).
                      //
                      // ⚠️ 둘은 한 쌍이다. KAV 만 끄고 `keyboardLift` 를 안 얹으면 입력창이 아예
                      // 안 올라온다(2026-09-02 에 그렇게 했다가 채팅이 불가능해졌다).
                      behavior={undefined}
                      keyboardVerticalOffset={0}
                    >
                      {/* 눌러서 보기 — 빈 곳을 탭하면 열어 둔 말풍선이 전부 다시 가려진다.
                공개된 게 하나라도 있을 때만 활성이라(`disabled`) 평소의 스크롤과
                버블 탭에는 간섭하지 않는다. 버블 자체의 Pressable 이 탭을 소비하므로
                여기로는 빈 곳 탭만 내려온다. (`chat-thread-view` 와 같은 규율 —
                레거시에만 있고 라이브 스레드로 넘어오지 않아 "가리기만 하고 다시
                못 숨기는" 상태였다.) */}
                      <TranslateRoomContext.Provider value={translateKey}>
                        <Pressable
                          style={styles.flex}
                          onPress={backgroundClearActive ? clearReveal : undefined}
                          disabled={!backgroundClearActive}
                        >
                          <FlatList
                            // 눌리는 것(가림 아이콘 · 미디어 · 링크)을 탭하면 키보드를 **그대로 두고** 바로 동작한다 —
                            // 기본값('never')은 첫 탭을 키보드 내리기에만 써서 가림 아이콘을 두 번 눌러야 했다.
                            // 빈 배경 탭은 여전히 키보드를 내린다('handled' 의 규칙).
                            keyboardShouldPersistTaps="handled"
                            onScroll={onListScroll}
                            scrollEventThrottle={250}
                            onMomentumScrollEnd={onListScrollEnd}
                            onScrollEndDrag={onListScrollEnd}
                            // 라임이 — 화면에 보이는 메시지만 분석한다(60% 이상 보임).
                            viewabilityConfig={lime.viewabilityConfig}
                            onViewableItemsChanged={lime.onViewableItemsChanged}
                            ref={listRef}
                            testID="normal-e2ee-list"
                            data={displayData}
                            inverted
                            keyExtractor={keyOf}
                            renderItem={renderItem}
                            contentContainerStyle={[
                              styles.listContent,
                              displayData.length === 0 ? styles.listContentEmpty : null,
                              // inverted 라 paddingTop 이 화면 맨 아래 — 라임이 · “!” · 말풍선 · 카드 자리.
                              lime.companion.inset > 0
                                ? { paddingTop: 8 + lime.companion.inset }
                                : null,
                            ]}
                            ListEmptyComponent={<ThreadEmptyState testID="normal-e2ee-empty" />}
                            onScrollToIndexFailed={onScrollToIndexFailed}
                            // 쪽 단위 읽기 — 맨 위(inverted 라 목록 끝)에 닿기 한참 전에 다음 쪽을 읽는다. 그래도
                            // 빠르게 올려 닿으면 그 자리를 말풍선 모양 틀이 메운다(`ThreadOlderSkeleton`).
                            onEndReached={hasOlder ? loadOlder : undefined}
                            onEndReachedThreshold={1.5}
                            ListFooterComponent={
                              hasOlder ? (
                                <ThreadOlderSkeleton testID="normal-e2ee-older-skeleton" />
                              ) : null
                            }
                            // 화면 근처만 올려 둔다 — 기본(위아래 10화면)은 쌓인 방에서 셀 수백 개가 떠 있었다.
                            initialNumToRender={15}
                            maxToRenderPerBatch={10}
                            windowSize={9}
                            // inverted 라 header 가 화면 **맨 아래**다 — '방금 나갔습니다' 가 놓일 자리.
                            // inverted 라 header 가 화면 **맨 아래**다 — 가장 최신 메시지보다 뒤에 생긴
                            // 알림만 여기서 그린다. 그보다 앞선 알림은 아래 ItemSeparatorComponent 가
                            // 해당 말풍선 **사이**에 놓는다(나간 뒤 온 메시지가 알림 아래로 쌓이도록).
                            ListHeaderComponent={
                              <>
                                {/* 보내는 중 동영상 — 카톡처럼 전송을 누른 순간 방 맨 아래에 뜬다.
                        진짜 말풍선은 업로드가 끝나야 생기므로(파일키 봉투가 그때 만들어진다)
                        그 빈 구간을 이 타일이 메운다. 목록에 가짜 row 를 넣지 않는 이유는
                        `SendingVideoBubble` 주석 참고. */}
                                <SendingVideoTile progressKey={sendProgressKey} />
                                {/* 가린 방에서 모듈 없이 보냈다는 안내 — 늘 맨 아래 한 줄(2026-11-03). */}
                                <ModuleGateNoticeLine roomId={conversationId} />
                                {/* 상대가 쓰는 중 — 맨 아래(header 의 끝)에 마스티콘 + 점 세 개. */}
                                <TypingIndicator
                                  typingKey={typingKey(false, peerUserId)}
                                  selfId={username}
                                  allow={[peerUserId]}
                                  onShowingChange={jumpJump.peerActivity}
                                />
                                <MotionSpacer roomId={motionKey} />
                              </>
                            }
                          />
                          {newMessage.message !== null ? (
                            <NewMessageNotice
                              preview={newMessagePreview(
                                newMessage.message.bodyText,
                                policy.tapToRevealEnabled,
                              )}
                              senderName={roomTitle}
                              onPress={newMessage.goToLatest}
                              testID="normal-e2ee-new-message"
                            />
                          ) : null}
                          <JumpJumpStage />
                          <CompanionStage />
                          <MotionStage roomId={motionKey} />
                        </Pressable>
                      </TranslateRoomContext.Provider>
                      {replyTarget !== null ? (
                        <ReplyComposerBar
                          quote={replyTarget}
                          onCancel={() => setReplyTarget(null)}
                          authorLabel={replyTarget.senderId === username ? undefined : roomTitle}
                        />
                      ) : null}
                      {/* 전송 진행률(사진·문서·동영상 전부) — 링 + 단계 + 퍼센트.
                말풍선 안이 아니라 입력창 위에 두는 이유: 옵티미스틱 row 가 업로드가
                **끝난 뒤에야** 삽입돼서, 봉인·업로드 중에는 그릴 말풍선이 아직 없다.
                (받는 쪽 링은 말풍선 안에 있다 — 그쪽은 row 가 이미 존재한다.) */}
                      {/* 동영상은 방 안 "보내는 중" 타일이 진행률을 보여 주므로 이 띠는 사진 · 문서만
                (`ComposerSendProgressBar` 주석 · 2026-10-21). */}
                      <ComposerSendProgressBar
                        progressKey={sendProgressKey}
                        fallback={largeVideo.progress}
                        style={[styles.progressBar, { backgroundColor: myColors.background }]}
                      />
                      {typingClash && !lime.aiOn ? (
                        <ScheduleOverlapBanner
                          overlap={typingClash}
                          onDismiss={scheduleCheck.dismiss}
                          onOpenSchedule={() => openCalendarTab({ event: typingClash.id })}
                        />
                      ) : null}
                      {sticker.draft && !composerLocked ? (
                        <StickerDraftBar
                          pack={sticker.draft.pack}
                          def={sticker.draft.def}
                          tint={sticker.tint}
                          onCancel={sticker.cancel}
                        />
                      ) : null}
                      <ComposerBar
                        focusKey={replyTarget?.messageId ?? null}
                        {...(scheduleCheck.visible &&
                          scheduleCheck.appointment && {
                            highlights: scheduleCheck.appointment.spans.filter(
                              (x) => x.kind === 'when',
                            ),
                          })}
                        testIDPrefix="normal-e2ee"
                        value={inputText}
                        onChangeText={setInputText}
                        onSend={sendNow}
                        // 보안 확인 — 걸리면 확인 창으로 한 번 묻는다(이번 누름은 보내지 않는다).
                        interceptSend={policyCheck.interceptSend}
                        hasPendingAttachment={sticker.draft !== null}
                        onAttachPress={openAttach}
                        attachBusy={attachBusy}
                        timer={
                          <DisappearTimerButton
                            value={ttlSec}
                            onChange={setTtlSec}
                            testID="normal-e2ee-timer"
                          />
                        }
                        timerActive={ttlSec > 0}
                        onStickerPress={sticker.toggle}
                        stickerOpen={sticker.open}
                        onInputFocus={sticker.close}
                        // 판이 열리면 홈 인디케이터 여백은 판이 진다 — 잠겨서 판이 안 그려지면 입력창이 진다.
                        bottomInset={sticker.open && !composerLocked ? 0 : composerBottomInset}
                        // 차단한 사람 · 승인 대기 · 친구 아닌 비공개 계정이면 입력창 대신 이유 한 줄
                        // (2026-10-27 · 2026-10-29).
                        {...(gate.composerDisabledLabel !== null && {
                          disabled: true,
                          disabledLabel: gate.composerDisabledLabel,
                        })}
                      />
                      {sticker.open && !composerLocked ? (
                        <StickerPanel onPick={sticker.pick} bottomInset={composerBottomInset} />
                      ) : null}
                    </KeyboardAvoidingView>
                    {photoViewer.openId !== null ? (
                      <MediaAlbumOverlay
                        visible
                        items={roomPhotos}
                        startIndex={photoViewer.startIndex}
                        allowSave={!policy.blockDownload}
                        onClose={photoViewer.close}
                        onIndexChange={photoViewer.onIndexChange}
                      />
                    ) : null}
                    <AttachSheet
                      visible={attachOpen}
                      options={attachOptions}
                      onClose={closeAttach}
                    />
                    {gameLaunch ? (
                      <GameScreen
                        launch={gameLaunch}
                        onSend={sendStickerBody}
                        onClose={closeGame}
                      />
                    ) : null}
                    <TranslateMenu
                      visible={roomTranslate.menuOpen}
                      target={roomTranslate.target}
                      lang={roomTranslate.lang}
                      preparing={roomTranslate.preparing}
                      onToggle={roomTranslate.toggle}
                      onChooseLang={roomTranslate.chooseLang}
                      onClose={roomTranslate.closeMenu}
                    />
                    {settingsOpen ? (
                      <ConversationSettingsSheet
                        roomId={conversationId}
                        isSecretRoom={false}
                        onOpenFiles={() => setFilesOpen(true)}
                        onClose={() => setSettingsOpen(false)}
                      />
                    ) : null}
                    {filesOpen ? (
                      <ChatFilesModal
                        items={chatFiles}
                        loadingOlder={hasOlder}
                        loadOlder={loadAllFiles}
                        senderLabelOf={() => roomTitle}
                        isHidden={(id) => policy.tapToRevealEnabled && revealedIds[id] !== true}
                        onReveal={reveal}
                        blockDownload={policy.blockDownload}
                        screenLocked={policy.screenLockRequired}
                        onClose={() => setFilesOpen(false)}
                      />
                    ) : null}
                    {/* 열릴 때만 마운트한다 — 이 모달이 친구 목록 쿼리를 들고 있어서, 항상
            렌더하면 방에 들어갈 때마다 쓰지도 않을 조회가 한 번씩 돈다. */}
                    {friendCardOpen ? (
                      <FriendSharePicker
                        onClose={() => setFriendCardOpen(false)}
                        // 2026-09-29 목업: 여러 명을 골라 한 번에 — 고른 순서대로 카드를 한 장씩 보낸다.
                        onSend={(picked) => {
                          setFriendCardOpen(false);
                          void (async () => {
                            for (const friend of picked) {
                              await sendCardBody(buildFriendCardBodyFromSummary(friend));
                            }
                          })();
                        }}
                      />
                    ) : null}
                    <NormalActionMenuHost
                      target={actionTarget}
                      conversationId={conversationId}
                      reactor={username}
                      composerLocked={composerLocked}
                      onClose={() => setActionTarget(null)}
                      onDeleteSelf={handleDeleteSelf}
                      onDeleteAll={handleDeleteAll}
                      onEditSubmit={handleEdit}
                      onComment={(m) => setCommentParentId(m.messageId)}
                    />
                    {/* 원래 메시지마다 새로 그린다(`key`) — 쓰던 글이 다른 메시지의 댓글로 넘어가지 않게
                  (2026-10-31). 입력창이 잠기면 댓글 화면도 입력창 대신 같은 이유 한 줄이고, 방의 화면
                  잠금은 댓글 화면에도 걸린다. */}
                    <CommentThreadSheet
                      key={commentParentId ?? 'none'}
                      parent={commentParent}
                      comments={sheetComments}
                      nameOf={(id) =>
                        id.toLowerCase() === peerUserId.toLowerCase() ? roomTitle : id
                      }
                      selfId={username}
                      onSend={(parent, text) => void handleComment(parent, text)}
                      onClose={() => setCommentParentId(null)}
                      onRetry={rowActions.retry}
                      onDeleteSelf={handleDeleteSelf}
                      onDeleteAll={handleDeleteAll}
                      masked={policy.tapToRevealEnabled}
                      parentRevealed={
                        commentParentId !== null && revealedIds[commentParentId] === true
                      }
                      screenLocked={policy.screenLockRequired}
                      {...(commentParentLocked
                        ? {
                            // 원래 메시지가 잠겼거나 깨졌다 — 보이지 않는 글에 댓글을 달지 않게 (2026-11-01 검토).
                            disabledLabel: t(
                              "You can't comment on a message that can't be opened.",
                              '열 수 없는 메시지에는 댓글을 달 수 없어요',
                            ),
                          }
                        : gate.composerDisabledLabel !== null && {
                            disabledLabel: gate.composerDisabledLabel,
                          })}
                    />
                  </MessagePullScope>
                </CompanionScope>
              </GameBoardProvider>
            </JumpJumpScope>
            {lime.introSheet}
            {policyCheck.sheet}
          </SafeAreaView>
        </LargeVideoViewerHost>
      </ScreenLockCover>
    </EdgeSwipeBack>
  );
}

/**
 * 액션 메뉴 호스트 — 리액션 훅은 Hook 규율상 매 렌더 호출돼야 해서 별도
 * 컴포넌트로 격리한다 (그룹 두 방과 같은 구조).
 *
 * 예전엔 이 파일 안에 메뉴 복사본이 인라인으로 있었는데, 그 복사본만 '모두에게
 * 삭제' 확인 단계가 없었다 — 롱프레스 → 탭 한 번에 즉시 양쪽 삭제 신호가 나갔다.
 * 공용 `SignalMessageActionMenu` 의 계약("확인 단계는 4방이 같다")을 그대로
 * 상속하도록 교체한다 (2026-08-08). 확인 pane · testID 도 공용 메뉴 것을 쓴다.
 *
 * 수정(edit)은 2026-10-30 부터 된다 — 수정본 메시지를 보내고 표시 단계에서 접는다
 * (`message-edit.ts`). 내 글(보낸 뒤)만 고칠 수 있다(`canEditMessage`).
 * 리액션 축은 **peer** 다 (정상 1:1 · P2-CD · conversationId ≡ peerUserId).
 *
 * '댓글' 은 메뉴가 완전히 사라진 뒤에 댓글 화면을 연다(`useLaunchAfterMenu` · 2026-10-31) — 메뉴는
 * 닫히면 언마운트되므로 미루기는 늘 떠 있는 이 호스트가 쥔다. 보내는 중 · 실패 · 3초 뒤 사라지는
 * 메시지에는 '댓글' 을 세우지 않는다(`canCommentOn`). 받은 3초펑은 껍질 없이 저장돼 본문으로는 모른다
 * — 이 기기의 3초펑 예약을 본다(`isTtlMessage`).
 *
 * 입력창이 잠긴 방(차단 · 승인 대기 · 친구 아닌 비공개 계정 · `peerChatGate`)에는 '수정' · '댓글' 을
 * 세우지 않는다 (2026-10-31) — 둘 다 상대에게 보내는 메시지라, 보내 봐야 서버가 버리거나(차단 · 보낸 쪽은
 * 보낸 것처럼 보인다) 403 으로 거절한다. 공감 · 삭제는 그대로다.
 */
function NormalActionMenuHost({
  target,
  conversationId,
  reactor,
  composerLocked,
  onClose,
  onDeleteSelf,
  onDeleteAll,
  onEditSubmit,
  onComment,
}: {
  target: NormalMessage | null;
  conversationId: string;
  reactor: string;
  /** 스레드 입력창이 잠겼다 — '수정' · '댓글' 을 안 그린다. */
  composerLocked: boolean;
  onClose: () => void;
  onDeleteSelf: (msg: NormalMessage) => void;
  onDeleteAll: (msg: NormalMessage) => void;
  onEditSubmit: (msg: NormalMessage, newBody: string) => Promise<void>;
  onComment: (msg: NormalMessage) => void;
}) {
  const messageId = target?.messageId ?? '';
  const reactions = useReactionsFor(messageId);
  // 정상 1:1 · P2-CD · signal · peer 축 (conversationId ≡ peerUserId).
  const toggle = useToggleReaction({ conversationId, messageId, reactor, signalAxis: 'peer' });
  const mine = target?.senderId.toLowerCase() === reactor.toLowerCase();
  const myReaction = summarize(reactions, reactor).mine;
  const commentLaunch = useLaunchAfterMenu(onComment);

  return (
    <SignalMessageActionMenu
      key={messageId || 'none'}
      target={target}
      onClose={onClose}
      mine={mine}
      myReaction={myReaction}
      onPickReaction={(emoji: ReactionEmoji) => {
        void toggle(emoji);
      }}
      onDeleteSelf={onDeleteSelf}
      onDeleteAll={onDeleteAll}
      canEdit={!composerLocked && target !== null && canEditMessage(target, reactor)}
      editText={(m) => editableTextOf(m.bodyText ?? '')}
      onEditSubmit={(m, body) => void onEditSubmit(m, body)}
      {...(!composerLocked &&
        target !== null &&
        canCommentOn(target, { ttl: isTtlMessage(conversationId, target.messageId) }) && {
          onComment: commentLaunch.run,
        })}
      onDismiss={commentLaunch.onDismiss}
      // 가려진 글(모듈 보호로 잠김 · 깨짐)은 '나에게서 삭제' 만 (2026-11-02 사용자 결정).
      veiled={
        target !== null && (target.lockedByAuthorId !== undefined || target.sealedBroken === true)
      }
      // 복사 — 말풍선에 보이는 글만(2026-11-09 · `copyableTextOf`).
      copyText={(m) => copyableTextOf(m.bodyText)}
      testIDPrefix="normal-msg-action"
    />
  );
}

function keyOf(message: NormalMessage): string {
  return message.messageId;
}

interface NormalMessageBubbleProps {
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(일반방만). */
  pullable?: boolean;
  /** 말풍선 아래 반응 칩을 눌렀을 때 — 그 이모지로 내 반응 추가/해제. */
  onToggleReaction?: (emoji: ReactionEmoji) => void;
  /**
   * 1:1 상대의 표시명. 파이프라인의 `rowToView` 가 `senderLabel` 을 한 번도 안 채우기
   * 때문에(sealed-sender relay 로 옮기며 서버 공급원을 잃었다) 스레드가 대신 내려 준다.
   */
  peerLabel: string;
  /** 이 대화 — 일반 1:1 은 상대 username. 대화에서 찾은 약속을 등록할 때 쓴다. */
  conversationId: string;
  /** 방 정책 '눌러서 보기' 로 본문을 가릴지. */
  hideBody: boolean;
  onReveal: () => void;
  /** 연 말풍선을 다시 가린다. '눌러서 보기' 가 켜진 방에서만 온다. */
  onHide?: () => void;
  /** 아직 안 읽은 인원 수. 내 메시지에만 그린다(0 이면 숨김). */
  unreadReaders: number;
  message: NormalMessage;
  selfId: string;
  onRetry: () => void;
  /** 방 정책 '다운 금지' — 미디어 뷰어의 [저장] 버튼이 이걸 보고 막는다. */
  blockDownload: boolean;
  /** 상대 메시지 · 연속 묶음 · 첫 버블 · 만 · true (카톡식). */
  showAvatar: boolean;
  /** 연속 묶음의 첫 행인가 — 묶음 사이 여백을 키우는 데만 쓴다(내 메시지에도 true 가 온다). */
  groupHead: boolean;
  /** 연속 묶음의 마지막 행인가 — 상대 시각을 이 행에만 붙인다. */
  groupTail: boolean;
  avatarUri: string | null;
  /** 보낸이가 접속 중인가 — 아바타 모서리 배지 색(라임/회색). */
  senderOnline: boolean;
  /**
   * 비밀채팅 바로가기 카드 탭. 발신자를 함께 넘긴다 — 방을 안 싣던 구버전 카드는
   * "보낸 사람이 방장" 이라는 규칙으로만 갈 방을 되찾을 수 있다.
   */
  onOpenSecretShortcut?: (payload: SecretShortcutCardPayload, senderId: string) => void;
  /** 답장 인용을 누르면 원본으로(스레드가 스크롤 · 강조). */
  onPressQuote?: (messageId: string) => void;
  /** 도전장 카드의 [도전하기]. */
  onPlayGame?: (challenge: GameChallenge, challengerName: string) => void;
  /** 친구 카드 탭 → 상대 프로필 열기. */
  onOpenFriendProfile?: (username: string) => void;
  /** 롱프레스 · 액션시트 열기 · 미디어/카드 자식 Pressable 에도 forward. */
  onLongPress?: () => void;
  /** 여러 장 사진 묶음의 대표 행이면 묶음 전체(고른 순서). 그리드로 그린다. */
  albumMembers?: NormalMessage[] | undefined;
  /** 그리드 칸을 길게 누르면 그 장의 액션시트. */
  onLongPressAlbumMember?: (member: NormalMessage) => void;
  /** 그리드에서 보내기 실패한 칸 재시도. */
  onRetryAlbumMember?: (messageId: string) => void;
  /** 방 전체 사진 뷰어로 연다. 그 사진이 방 목록에 없으면 false. */
  onOpenPhoto?: (messageId: string) => boolean;
  /** 고친 메시지 — 시각 앞에 '수정됨' (2026-10-30). */
  edited?: boolean;
  /** 달린 댓글 수와 '댓글 N' 을 눌렀을 때 (2026-10-30). */
  commentCount?: number;
  /** 못 보낸 내 댓글이 있다 — 칩에 '실패' 표시 (2026-10-31). */
  commentFailed?: boolean;
  onOpenComments?: () => void;
  /**
   * 원래 메시지가 사라져 흐름에 남은 댓글 (2026-10-31 · `orphanIds`) — 인용에 지운 글의 사본 대신
   * '원본 메시지를 찾을 수 없어요' 를 그리고, 인용을 눌러도 아무 데로 가지 않는다.
   */
  quoteMissing?: boolean;
  quoteVeiled?: boolean;
}

/**
 * 단일 버블 — 텍스트 · 미디어 sentinel · 실패 상태 라벨. 로직(내 것 판정 ·
 * 재시도 가능 여부) 은 순수 헬퍼 `messageOptions` 에 위임하므로 오프-render
 * 유닛 테스트로 검증된다.
 *
 * 렌더 분기 :
 *   • bodyText 가 · sentinel 프리픽스 → decode 후 · `NormalMediaMessageBubble`.
 *   • sentinel 파싱 실패 (예 : legacy 봉투 · corrupt) → 안전한 · 텍스트 fallback.
 *   • 그 외 → 기존 · 텍스트 라인.
 */
/**
 * 보내는 중 동영상 타일 — 진행률 스토어를 구독해 있을 때만 그린다.
 *
 * 훅을 조건부로 부를 수 없어 작은 컴포넌트로 뺐다(진행률이 없으면 null 을 그린다).
 * `label`·`bytesTotal` 은 전송 시작 때 스토어에 넣은 파일명·크기다.
 */
function SendingVideoTile({ progressKey }: { progressKey: string | null }) {
  const t = useT();
  const progress = useMediaProgress(progressKey);
  // 동영상 전송에만 뜬다 — 인라인 경로는 사진·문서도 같은 진행률 키를 쓴다.
  if (progress === null || progress.isVideo !== true) return null;
  return (
    <SendingVideoBubble
      progress={progress}
      name={progress.label ?? t('Video', '동영상')}
      size={progress.bytesTotal ?? 0}
    />
  );
}

type NormalChatBubbleProps = React.ComponentProps<typeof NormalMessageBubble>;

/** 말풍선 줄의 동작 한 벌 — 화면이 한 번 만들어 모든 줄에 같은 것을 넘긴다. */
interface NormalChatRowActions {
  openPhoto: (messageId: string) => boolean;
  reply: (message: NormalMessage) => void;
  /** 말풍선 아래 '댓글 N' — 그 메시지의 댓글 화면을 연다. */
  openComments: (messageId: string) => void;
  toggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
  retry: (messageId: string) => void;
  reveal: (messageId: string) => void;
  hide: (messageId: string) => void;
  longPress: (message: NormalMessage) => void;
  openSecretShortcut: NonNullable<NormalChatBubbleProps['onOpenSecretShortcut']>;
  /** 답장 인용을 누르면 원본 메시지로 올라간다. */
  jumpToQuote: (messageId: string) => void;
  /** 받은 도전장에 도전 — 같은 판으로 한 번. */
  playGame: (challenge: GameChallenge, challengerName: string) => void;
  openFriendProfile: (username: string) => void;
}

interface NormalChatRowProps {
  item: NormalMessage;
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(일반방만). */
  pullable: boolean;
  actions: NormalChatRowActions;
  selfId: string;
  blockDownload: boolean;
  showAvatar: boolean;
  groupHead: boolean;
  groupTail: boolean;
  showDateDivider: boolean;
  highlighted: boolean;
  unreadReaders: number;
  hideBody: boolean;
  /** '눌러서 보기' 가 켜진 방 — 연 말풍선을 다시 가릴 수 있다. */
  canHide: boolean;
  peerLabel: string;
  /** 이 대화 — 대화에서 찾은 약속(일정 칩)을 등록할 방. */
  conversationId: string;
  avatarUri: string | null;
  senderOnline: boolean;
  albumMembers: NormalMessage[] | undefined;
  onLongPressAlbumMember: (message: NormalMessage) => void;
  /** 고친 메시지 — 시각 앞에 '수정됨'. */
  edited: boolean;
  /** 이 메시지에 달린 댓글 수 — 0 이면 '댓글 N' 을 안 그린다. 못 보낸 내 댓글은 빼고 센다. */
  commentCount: number;
  /** 못 보낸 내 댓글이 있다 — 숫자가 0 이어도 칩을 세우고 '실패' 를 붙인다. */
  commentFailed: boolean;
  /** 원래 메시지가 사라져 흐름에 남은 댓글 — 인용 글을 가린다(`orphanIds`). */
  quoteMissing: boolean;
  /** 인용한 원래 메시지가 지금 가려져 있다 — 인용 블록도 가린다. */
  quoteVeiled: boolean;
}

/**
 * 말풍선 한 줄. 보이는 값이 같으면 다시 그리지 않는다(`sameThreadRowProps`) — 메시지 한 통이
 * 오거나 읽음 커서가 움직여도 그 줄만 다시 그린다.
 */
const NormalChatRow = memo(function NormalChatRow({
  item,
  pullable,
  actions,
  selfId,
  blockDownload,
  showAvatar,
  groupHead,
  groupTail,
  showDateDivider,
  highlighted,
  unreadReaders,
  hideBody,
  canHide,
  peerLabel,
  conversationId,
  avatarUri,
  senderOnline,
  albumMembers,
  onLongPressAlbumMember,
  edited,
  commentCount,
  commentFailed,
  quoteMissing,
  quoteVeiled,
}: NormalChatRowProps) {
  return (
    // 점프점프 발판 묶음 — 이 줄의 말풍선 · 시각 · 이름 · 날짜 칩이 같은 메시지로 묶인다.
    <JumpPerchGroup id={item.messageId}>
      {/* 검색이 가리키는 말풍선은 배경으로 표시한다 — 스크롤만 하면 여러 결과 중
          어느 것이 지금 것인지 알 수 없다. */}
      <View style={highlighted ? styles.searchHit : undefined}>
        <SwipeToReply
          onReply={() => actions.reply(item)}
          // 잠긴 · 깨진 봉인 메시지는 답장 · 메뉴를 막는다 — 비밀 채팅의 잠긴 말풍선과 같다.
          enabled={item.lockedByAuthorId === undefined && item.sealedBroken !== true}
        >
          {/* 탭 · 길게 누르기는 말풍선 상자(`NormalMessageBubble` 안)가 받는다 — 줄 전체를
              Pressable 로 감싸면 말풍선 옆 빈 곳 탭까지 삼켜서, 눌러서 보기의 "빈 곳 탭하면
              다시 가리기" 가 1:1 에서만 안 됐다(단톡은 처음부터 말풍선만 감쌌다). */}
          <NormalMessageBubble
            pullable={pullable}
            // 잠긴 · 깨진 보호 글은 공감 칩도 누를 수 없다(누가 공감했는지 보기는 그대로) — 2026-11-02.
            onToggleReaction={
              item.lockedByAuthorId === undefined && item.sealedBroken !== true
                ? (emoji: ReactionEmoji) => actions.toggleReaction(item.messageId, emoji)
                : undefined
            }
            message={item}
            selfId={selfId}
            onRetry={() => actions.retry(item.messageId)}
            blockDownload={blockDownload}
            showAvatar={showAvatar}
            groupHead={groupHead}
            groupTail={groupTail}
            unreadReaders={unreadReaders}
            hideBody={hideBody}
            onReveal={() => actions.reveal(item.messageId)}
            onHide={canHide ? () => actions.hide(item.messageId) : undefined}
            peerLabel={peerLabel}
            conversationId={conversationId}
            avatarUri={avatarUri}
            senderOnline={senderOnline}
            onOpenSecretShortcut={actions.openSecretShortcut}
            onPressQuote={actions.jumpToQuote}
            onPlayGame={actions.playGame}
            onOpenFriendProfile={actions.openFriendProfile}
            // 잠긴 · 깨진 봉인 메시지도 길게 누르면 메뉴가 뜬다 — '나에게서 삭제' 만(메뉴의 `veiled` · 2026-11-02).
            onLongPress={() => actions.longPress(item)}
            albumMembers={albumMembers}
            onLongPressAlbumMember={onLongPressAlbumMember}
            onRetryAlbumMember={actions.retry}
            onOpenPhoto={actions.openPhoto}
            edited={edited}
            commentCount={commentCount}
            commentFailed={commentFailed}
            onOpenComments={() => actions.openComments(item.messageId)}
            quoteMissing={quoteMissing}
            quoteVeiled={quoteVeiled}
          />
        </SwipeToReply>
      </View>
      {/* 시스템 알림 줄("OOO님이 나갔습니다" 등)은 일반 1:1 에서는 그리지 않는다 — 두 사람
          대화라 초대 · 나감 안내가 필요 없다(2026-10-21 사용자 결정). 단톡 · 비밀방은 그린다. */}
      {/* 스펙: "본문: 날짜 구분선과 메시지 목록" · "동일 날짜의 메시지는 날짜
          구분선 아래에 묶어 표시".

          ⚠️ **이 조각은 반드시 fragment 의 맨 끝이어야 한다.** `inverted` FlatList 의
          셀은 `flexDirection: 'column-reverse'` + `scaleY(-1)` 인데, 목록 자체의
          `scaleY(-1)` 이 셀의 뒤집기를 상쇄해서 **레이아웃 순서(column-reverse)만
          남는다** — 즉 나중에 선언한 자식일수록 화면에서 **위**에 그려진다
          (RN `VirtualizedListCellRenderer` 의 `cellStyle`). 처음엔 구분선을 맨 앞에
          뒀다가 날짜가 첫 메시지 **아래**로 내려갔다(2026-08-27 실기기 확인).
          이 목록은 위쪽이 과거이므로, 하루의 시작을 알리는 구분선은 셀에서 가장
          과거 쪽 = **맨 마지막 자식**이다.

          비교 축은 index + 1(시간상 바로 앞 = 더 오래된 메시지)이다. */}
      {showDateDivider ? <ThreadDateDivider label={dateDividerLabel(item.timestamp)} /> : null}
    </JumpPerchGroup>
  );
}, sameThreadRowProps);

function NormalMessageBubble({
  pullable = false,
  onToggleReaction,
  message,
  peerLabel,
  conversationId,
  selfId,
  onRetry,
  blockDownload,
  showAvatar,
  groupHead,
  groupTail,
  avatarUri,
  senderOnline,
  unreadReaders,
  hideBody,
  onReveal,
  onHide,
  onOpenSecretShortcut,
  onPressQuote,
  onPlayGame,
  onOpenFriendProfile,
  onLongPress,
  albumMembers,
  onLongPressAlbumMember,
  onRetryAlbumMember,
  onOpenPhoto,
  edited = false,
  commentCount = 0,
  commentFailed = false,
  onOpenComments,
  quoteMissing = false,
  quoteVeiled = false,
}: NormalMessageBubbleProps) {
  const t = useT();
  // 내 말풍선 색 = 설정에서 고른 마스티콘 색(글자색도 그 배경에 맞춘다).
  const myColors = useMyBubbleColors();
  const options = messageOptions(message, selfId);
  const reactions = useReactionsFor(message.messageId);
  const mine = !options.showSenderName;
  const time = formatNormalMessageTime(message.timestamp);
  // 일반 1:1 모듈 보호(2026-11-01) — 작성자 키가 없어 못 여는 봉인 메시지는 비밀 채팅의 잠긴 말풍선과
  // 같은 모자이크로, 깨진 봉투는 안내 한 줄로 그린다. 둘 다 본문 · 인용 · 미디어를 해석하지 않는다.
  const isLocked = message.lockedByAuthorId !== undefined;
  const isBroken = message.sealedBroken === true;
  // 가려졌거나 잠기면 문어 줄이 말풍선 자리를 대신한다(`TapToReveal` · `VeilBlock` · `BARE_VEIL_BUBBLE`).
  // 깨진 봉투는 '눌러서 보기' 를 무시한다 — 가릴 내용이 없고, 안내는 말풍선 안에 그린다.
  const bareVeil = (hideBody && !isBroken) || isLocked;
  // 답장이면 sentinel 을 벗겨 본문/인용으로 나눈다. 답장이 아니면 원문 그대로.
  const replyBody = useMemo(
    () => resolveReplyBody(stripTtlBodyText(message.bodyText)),
    [message.bodyText],
  );

  // 큰 동영상은 본문이 media_ref 봉투(작은 JSON)다 — 파싱 못 하면 사용자에게 날 JSON 이
  // 그대로 보인다. 텍스트로 그리기 전에 먼저 걸러 카드로 렌더한다.
  const largeVideo = useMemo(
    () => decodeMediaRefPayloadOrNull(message.bodyText),
    [message.bodyText],
  );

  const media = useMemo(() => {
    if (!isMediaBodyText(message.bodyText)) return null;
    try {
      const decoded = decodeMediaBodyText(message.bodyText);
      const idBytes = messageIdHexToBytes(message.messageId);
      if (idBytes === null) return null;
      return { ...decoded, messageIdBytes: idBytes };
    } catch (error) {
      console.warn('[normal-e2ee] media decode failed · id:', message.messageId, error);
      return null;
    }
  }, [message.bodyText, message.messageId]);

  // 사진 · 동영상은 말풍선 상자(라임/회색 배경 · 여백) 없이 그대로 올린다. 문서 · 음성 ·
  // 글은 예전처럼 상자 안이다.
  // 묶음은 그리드(사진 · 동영상)일 때만 상자 없이 선다 — 파일 묶음은 목록이라 문서 카드처럼 상자 안이다
  // (2026-11-07 · `mediaBundleLayout`).
  const bareMedia =
    albumMembers !== undefined
      ? mediaBundleLayout(albumMembers) === BUNDLE_LAYOUT.grid
      : largeVideo !== null ||
        (media !== null &&
          (mediaFileKindOf(media.body.contentType) === MEDIA_FILE_KIND.image ||
            mediaFileKindOf(media.body.contentType) === MEDIA_FILE_KIND.video));

  // 서버 라벨이 계정 아이디로 떨어진 행은 버리고 방 제목(=상대 표시명)을 쓴다.
  const shownSenderLabel = senderDisplayLabel(message.senderLabel, message.senderId, peerLabel);

  // 점프점프 발판 — 이 말풍선 상자(스코프 밖이면 undefined). 시각 · 이름 · 날짜 칩은 각
  // 컴포넌트가 스스로 단다 — 행을 감싼 `JumpPerchGroup` 으로 같은 메시지로 묶인다.
  const perchRef = useJumpPart('bubble', mine);
  // 끌어오기 — 이 말풍선이 막 붙은 새 메시지면 열이 화면 밖에서 미끄러져 들어온다.
  const pulling = useMessagePullClaim(pullable);
  const Column = pulling ? PullColumn : PlainColumn;

  // 이모티콘 — 상자 없이 그림만 선다(사진처럼). 미디어 봉투는 이모티콘이 아니다.
  const sticker =
    media === null && largeVideo === null && albumMembers === undefined
      ? parseStickerBody(replyBody.text)
      : null;
  // 게임 도전장 · 결과 — 이모티콘처럼 상자 없이 카드만 선다.
  const game =
    media === null && largeVideo === null && albumMembers === undefined
      ? parseGameBody(replyBody.text)
      : null;

  // 키보드 이모지만 보낸 글 — 몇 개든 말풍선 없이 이모지만 선다(2026-11-09 · `emoji-only.ts`).
  // 답장 · 가림 · 이모티콘 · 게임 카드는 제외한다.
  const emojiText =
    media === null &&
    largeVideo === null &&
    albumMembers === undefined &&
    sticker === null &&
    game === null &&
    replyBody.quote === null &&
    !bareVeil &&
    !isLocked
      ? emojiOnlyTextStyle(replyBody.text)
      : null;

  // 답장 말풍선은 목업 폭(78%)으로 고정 — `bubbleColumnWidthStyle` 주석 참고.
  const replyFixed = replyBody.quote !== null && !bareVeil;
  const { width: viewportWidth } = useWindowDimensions();
  // 시각은 묶음(같은 사람 · 같은 분)의 마지막 말풍선에만 — 카톡처럼(2026-10-23). 안읽음 수와
  // 보내는 중 · 실패 상태는 말풍선마다 붙는다(`BubbleMetaColumn`).
  const metaTime = groupTail ? time : null;

  const column = (
    <Column
      mine={mine}
      // 상대 말풍선 열은 [이름] 아래 [말풍선][시각] 줄 안이라, 화면 왼쪽까지의 거리를 따로 준다.
      edgeInset={mine ? 0 : THEIR_BUBBLE_INSET}
      style={[styles.bubbleColumn, bubbleColumnWidthStyle(viewportWidth, replyFixed)]}
    >
      <Pressable
        ref={perchRef}
        // 말풍선을 탭하면 키보드를 내린다(카톡처럼 · 2026-09-29). 목록이 `handled` 라 눌리는 것을
        // 탭하면 키보드가 남는데, 말풍선 감싸기도 길게 누르기용 Pressable 이라 그대로 두면 안 내려간다.
        // 가림 아이콘 · 미디어 · 카드처럼 안쪽에서 누름을 받는 것은 여기까지 안 온다(키보드 유지).
        // 말풍선 상자만 감싼다 — 옆 빈 곳 탭은 목록 배경으로 내려가 '눌러서 보기' 를 되돌린다.
        onPress={Keyboard.dismiss}
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        style={[
          styles.bubble,
          mine
            ? [styles.bubbleMine, { backgroundColor: myColors.background }]
            : styles.bubbleTheirs,
          // 가려지면 문어 줄이 말풍선을 대신한다(배경·여백 없음 · 세로 40 고정).
          (bareVeil || bareMedia || sticker !== null || game !== null || emojiText !== null) &&
            BARE_VEIL_BUBBLE,
        ]}
      >
        {/* 인용 원작자는 나 아니면 상대 둘뿐이다. 내 것이면 안 넘겨서 예전처럼
            senderId 로 두고(내 이름을 새로 조회하지 않는다), 상대 것일 때만 표시명을 준다. */}
        {replyBody.quote !== null && !bareVeil && !isBroken ? (
          <ReplyQuoteBlock
            quote={replyBody.quote}
            mine={mine}
            // 원래 메시지가 사라진 댓글의 인용은 갈 곳이 없다 — 누르지 못하게 한다(`quoteMissing`).
            {...(onPressQuote && !quoteMissing && { onPress: onPressQuote })}
            {...(onLongPress && { onLongPress })}
            authorLabel={replyBody.quote.senderId === selfId ? undefined : peerLabel}
            missing={quoteMissing}
            veiled={quoteVeiled}
          />
        ) : null}
        {/* '눌러서 보기' 는 말풍선 내용 전체를 감싼다 — 예전엔 `BubbleBody` 안에서만
            걸려서 사진·문서·대용량 동영상과 카드(연락처·친구 공유)는 정책을 켜도
            그대로 보였다. */}
        {/* 라임이가 이 메시지를 근거로 말할 때 라임색 테두리(AI 를 켠 방에서만 켜진다). 일반 보호로 가린 글
            (잠김 · 깨짐)은 라임이가 읽지 않으니 두르지 않는다. */}
        {isLocked || isBroken ? null : (
          <LimeGlowFrame messageId={message.messageId} radius={BUBBLE_RADIUS} />
        )}
        {isLocked ? (
          // 가릴 내용 자체가 없다(키가 없어 못 연다) — `TapToReveal` 로 감싸면 열리는 척하는 탭만 생긴다.
          <VeilBlock mine={mine} testID={`normal-e2ee-locked-${message.messageId}`} />
        ) : isBroken ? (
          <Text
            style={[
              styles.body,
              mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
            ]}
            testID={`normal-e2ee-broken-${message.messageId}`}
          >
            {t("This message can't be opened.", '열 수 없는 메시지예요')}
          </Text>
        ) : (
          <TapToReveal
            hidden={hideBody}
            onReveal={onReveal}
            onHide={onHide}
            cornerHide={largeVideo !== null || albumMembers !== undefined || media !== null}
            cornerInset={media !== null && !bareMedia}
            {...(onLongPress && { onLongPressRevealed: onLongPress })}
            mine={mine}
          >
            {albumMembers !== undefined ? (
              // 묶음이 먼저다 — 동영상 묶음의 대표 행이 큰 영상(`media_ref`)이어도 묶음으로 그린다.
              <MediaAlbumGrid
                members={albumMembers}
                mine={mine}
                blockDownload={blockDownload}
                {...(onOpenPhoto && { onOpenMember: onOpenPhoto })}
                {...(onLongPressAlbumMember && { onLongPressMember: onLongPressAlbumMember })}
                {...(mine && onRetryAlbumMember && { onRetryMember: onRetryAlbumMember })}
              />
            ) : largeVideo !== null ? (
              <LargeVideoBubble
                messageId={message.messageId}
                payload={largeVideo}
                // 상자가 없으니 이름 · 크기는 어두운 배경 글자색으로.
                mine={false}
                blockDownload={blockDownload}
                showPreview
                // 보호된 작성자(모듈 보호)의 포스터는 디스크 캐시에 남기지 않는다.
                ephemeral={message.protectedAuthor === true}
                {...(onLongPress && { onLongPress })}
              />
            ) : media !== null ? (
              <NormalMediaMessageBubble
                body={media.body}
                messageId={media.messageIdBytes}
                onOpenInRoom={() => onOpenPhoto?.(message.messageId) ?? false}
                mine={mine}
                blockDownload={blockDownload}
                // 보호된 작성자(모듈 보호)의 미디어는 평문을 디스크 캐시에 남기지 않는다.
                ephemeral={message.protectedAuthor === true}
                {...(media.filename !== undefined && { filename: media.filename })}
                {...(onLongPress && { onLongPress })}
              />
            ) : game !== null ? (
              <GameCard
                game={game}
                mine={mine}
                senderName={mine ? translate('Me', '나') : peerLabel}
                {...(onPlayGame && { onPlay: onPlayGame })}
                onLongPress={onLongPress}
                testID={`normal-e2ee-game-${message.messageId}`}
              />
            ) : sticker !== null ? (
              <StickerView
                sticker={sticker}
                senderId={message.senderId}
                {...(onLongPress && { onLongPress })}
                testID={`normal-e2ee-sticker-${message.messageId}`}
              />
            ) : (
              // hidden/onReveal 은 위 `TapToReveal` 이 가져갔다(이중으로 걸면 두 번 탭해야 한다).
              <MotionBubbleBody
                roomId={motionRoomKey(selfId, conversationId)}
                messageId={message.messageId}
                eligible={
                  !hideBody && onHide === undefined && !edited && message.status !== 'failed'
                }
                text={replyBody.text}
                linkify
                {...(onLongPress && { onLongPress })}
                mine={mine}
                textStyle={[
                  styles.body,
                  mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                  emojiText,
                ]}
                {...(onOpenSecretShortcut && {
                  onOpenSecretShortcut: (payload: SecretShortcutCardPayload) =>
                    onOpenSecretShortcut(payload, message.senderId),
                })}
                {...(onOpenFriendProfile && { onOpenFriendProfile })}
              />
            )}
          </TapToReveal>
        )}
        <View style={styles.metaRow}>
          {/* 묶음은 실패한 칸마다 그리드가 재시도를 띄운다. */}
          {options.canRetry && albumMembers === undefined ? (
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel={t('Retry', '재시도')}
              testID={`normal-e2ee-retry-${message.messageId}`}
              style={styles.retryButton}
            >
              <Text style={styles.retryLabel}>{t('Retry', '재시도')}</Text>
            </Pressable>
          ) : null}
        </View>
        {/* 실패 사유는 metaRow 안에 이어 붙이지 않는다 — 그 줄은 우측 정렬 작은 글자라
            한국어 문장이 줄바꿈되면 시각적으로 무너진다. 아래 별도 줄로 뺀다. */}
        {options.canRetry && message.errorMessage !== undefined ? (
          <Text
            style={[
              styles.failReason,
              mine ? [styles.metaMine, { color: myColors.body }] : styles.metaTheirs,
            ]}
            testID={`normal-e2ee-fail-reason-${message.messageId}`}
          >
            {sendFailureDisplayText(message.errorMessage, t)}
          </Text>
        ) : null}
      </Pressable>
    </Column>
  );

  return (
    <>
      <View
        style={[
          styles.bubbleRow,
          mine ? styles.rowMine : styles.rowTheirs,
          groupHead ? styles.bubbleRowGroupHead : null,
        ]}
        testID={`normal-e2ee-bubble-${message.messageId}`}
      >
        {mine ? (
          <>
            {/* 목업: 내 말풍선의 시각은 말풍선 **왼쪽 바깥** 바닥에 선다(묶음 끝에만). */}
            <BubbleMetaColumn time={metaTime} status={message.status} edited={edited}>
              <UnreadCountBadge count={unreadReaders} />
            </BubbleMetaColumn>
            {column}
          </>
        ) : (
          <>
            <ChatBubbleAvatar
              senderId={message.senderId}
              senderLabel={shownSenderLabel}
              avatarUri={avatarUri}
              online={senderOnline}
              hidden={!showAvatar}
            />
            {/* 목업: 보낸이 이름은 말풍선 **위 바깥**, 묶음당 한 번 · 상대 시각은 말풍선 **오른쪽
                바깥**, 묶음의 마지막 행에만. 판정은 아바타와 같은 `showsBubbleAvatar` 를 쓴다 —
                아바타가 뜬 행이 곧 묶음의 첫 행이다. */}
            <TheirBubbleStack
              name={
                showAvatar ? (
                  <BubbleSenderName
                    label={shownSenderLabel}
                    maxWidth={bubbleColumnMaxWidth(viewportWidth, replyFixed)}
                  />
                ) : null
              }
              meta={
                <BubbleMetaColumn
                  time={metaTime}
                  status={message.status}
                  side="right"
                  edited={edited}
                />
              }
            >
              {column}
            </TheirBubbleStack>
          </>
        )}
      </View>
      <ReactionRow
        reactions={reactions}
        selfId={selfId}
        mine={mine}
        onToggle={onToggleReaction}
        hidden={hideBody}
      />
      {onOpenComments ? (
        <CommentChip
          count={commentCount}
          failed={commentFailed}
          mine={mine}
          onPress={onOpenComments}
          testID={`normal-e2ee-comments-${message.messageId}`}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // 검색이 지금 가리키는 말풍선. 라임 계열 반투명 — 배경만 바꾸고 말풍선 자체는
  // 안 건드려서 어떤 종류의 버블에도 그대로 얹힌다.
  searchHit: { backgroundColor: 'rgba(216, 248, 89, 0.14)', borderRadius: 8 },
  container: { flex: 1, backgroundColor: redesignColors.background },
  // 대화가 하나도 없을 때만 — 빈 화면이 남은 높이를 다 먹고 그 안에서 가운데 선다.
  listContentEmpty: { flexGrow: 1 },
  // ⚠️ 좌우 여백은 **행**(`bubbleRow`)이 든다. 여기에 또 주면 20 + 12 = 32 가 되어
  // 목업(20)보다 말풍선이 안쪽으로 밀린다. 날짜 칩·빈 화면은 가운데 정렬이라
  // 좌우 여백이 필요 없다.
  listContent: { paddingVertical: 8 },
  // 시각 열이 말풍선 **바닥**에 눈을 맞춰야 한다 → flex-end.
  // 목업 실측: 같은 사람이 이어 보낸 말풍선 사이 10.8, 발신자가 바뀌면 24~26.
  // 행마다 위아래 절반씩 주고, 묶음의 **첫 행**에만 위 여백을 키운다.
  bubbleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    marginVertical: BUBBLE_GAP / 2,
    paddingHorizontal: THREAD_PAD_X,
  },
  bubbleRowGroupHead: { marginTop: BUBBLE_GROUP_GAP - BUBBLE_GAP / 2 },
  // 말풍선 열. `flexShrink` 가 있어야 옆의 아바타·시각이 자리를 차지해도 말풍선이 화면 밖으로
  // 밀리지 않는다. 폭 상한은 `bubbleColumnWidthStyle`(행 폭 × 66% · 답장은 78% 고정)이 얹는다.
  // `alignItems: 'flex-start'` — 기본값 stretch 면 말풍선이 열 폭만큼 늘어나 "ㅇ" 한 글자에도
  // 뒤에 빈칸이 생긴다(2026-10-22). 답장 말풍선만 stretch 로 되돌려 고정 폭을 채운다.
  bubbleColumn: {
    flexShrink: 1,
    alignItems: 'flex-start',
  },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  // 목업 실측: 좌우 78% 까지 늘어나고 모서리는 **네 귀가 같다**(꼬리 모서리 없음).
  // 260 고정이던 시절엔 큰 화면에서 말풍선이 화면 절반도 못 채웠다.
  // ⚠️ 모서리는 **네 귀가 다르다** — 보내는 쪽 위 모서리만 직각이다(목업 실측).
  // 폭 상한은 바깥 `bubbleColumn` 이 든다(시각이 말풍선 바깥으로 나가면서 78% 는 넘친다).
  bubble: {
    paddingHorizontal: BUBBLE_PAD_X,
    paddingVertical: BUBBLE_PAD_Y,
    borderRadius: BUBBLE_RADIUS,
  },
  // 리디자인 라임(#D8F859)이다. 레거시 `palette.binuLime`(#D6FE51) 과 다른 색이니
  // 섞지 마라 — 그쪽은 안드로이드 Color.kt 1:1 이식표다.
  bubbleMine: { backgroundColor: redesignColors.lime, borderTopRightRadius: BUBBLE_TAIL_RADIUS },
  bubbleTheirs: {
    backgroundColor: redesignColors.surface,
    borderTopLeftRadius: BUBBLE_TAIL_RADIUS,
  },
  // ⚠️ 글자색은 말풍선 배경에 따라 갈려야 한다. 예전엔 body 가 항상 '#111111'
  // (검정) 이라, 라임인 내 말풍선에서만 읽히고 **어두운 상대 말풍선에서는 검정 위
  // 검정이라 완전히 안 보였다.** 리디자인 색으로 옮기면서 그 축을 그대로 지킨다:
  // 라임 위에는 onLimeHeadline(#111111), 어두운 서피스(#232321) 위에는
  // onDarkPrimary(#FFFFFF) — 둘 다 대비 12:1 이상이다.
  body: { fontSize: BUBBLE_FONT_SIZE, lineHeight: BUBBLE_LINE_HEIGHT },
  bodyMine: { color: redesignColors.onLimeHeadline },
  bodyTheirs: { color: redesignColors.onDarkPrimary },
  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: 6 },
  meta: { fontSize: 11 },
  // 실패 사유 한 줄. meta 와 같은 크기지만 줄을 따로 써서 길어져도 안 깨진다.
  failReason: { fontSize: 11, marginTop: 2 },
  // 보조 글자도 같은 축 — 라임 위는 onLimeBody, 어두운 위는 onDarkSecondary.
  metaMine: { color: redesignColors.onLimeBody },
  metaTheirs: { color: redesignColors.onDarkSecondary },
  retryButton: { paddingHorizontal: 6, paddingVertical: 2 },
  // 재시도는 실패한 **내** 말풍선(라임)에만 붙는다 — 밝은 라임 위라 어두운 적색이
  // 가장 잘 읽혀서 색을 리디자인 팔레트로 옮기지 않았다(리디자인에는 에러색이 없다).
  retryLabel: { color: '#B00020', fontSize: 11, fontWeight: '600' },
  // 진행률 카드는 내 말풍선(라임) 위에 그리도록 만들어진 컴포넌트라, 같은 톤의
  // 밝은 배경을 깔아 준다.
  progressBar: {
    marginHorizontal: 12,
    marginBottom: 6,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.lime,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  // 아이콘 하나만 들어가므로 글자 폭에 기대던 padding 대신 고정 크기로 잡는다 —
  // 안 그러면 아이콘이 좌우로 붙어 원형이 찌그러져 보인다.
});

/** 끌지 않는 말풍선 열 — `PullColumn` 과 같은 모양의 그냥 View. */
function PlainColumn({
  style,
  children,
}: {
  mine: boolean;
  style: StyleProp<ViewStyle>;
  edgeInset?: number;
  children: ReactNode;
}) {
  return <View style={style}>{children}</View>;
}
