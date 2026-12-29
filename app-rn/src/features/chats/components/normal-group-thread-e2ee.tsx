import { useRouter } from 'expo-router';
import { inviteMembersRoute } from '@/features/chats/group-routes';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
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
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useOnlineResolver } from '@/features/friends/use-online-resolver';
import { displayName } from '@/features/friends/friends-model';
import { useRoomDisplayName } from '@/features/friends/use-display-name';
import { UiIcon } from '@/components/icons/ui-icons';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { redesignColors, redesignRadius } from '@/theme/redesign';
import { queryClient } from '@/lib/query-client';
import { useAuthStore } from '@/store/auth-store';
import { translate, useT } from '@/features/i18n/language-store';
import { SHARE_ROOM_KIND } from '@/features/share/share-intake-model';
import { useShareSend, useShareSending } from '@/features/share/use-share-send';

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
  isMineNormal,
  NORMAL_MESSAGE_STATUS,
  isBubbleGroupHead,
  isBubbleGroupTail,
  showsBubbleAvatar,
  type NormalMessageStatus,
} from '../normal-chat-model';
import { chatRowKey, toConversationRow } from '../chats-model';
import { CompanionScope, CompanionStage } from '@/features/assistant/companion/companion-scope';
import { typingClashText } from '@/features/assistant/companion/lime-copy';
import { LimeGlowFrame } from '@/features/assistant/companion/use-lime-glow';
import { useLimeRoom } from '@/features/assistant/companion/use-lime-room';
import { chatDraftKey, useChatDraft } from '../chat-draft-store';
import { isRoomOwnerSender } from '../secret-room-owner';
import type { NormalGroupMessage } from '../normal-group-message-db';
import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdHexToBytes,
} from '../normal-media-body-codec';
import { NormalGroupInviteError } from '../normal-group-lifecycle-client';
import { useNormalGroup } from '../use-normal-group';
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
import { latestTimestamp, peerMessagesOf, useReadReceipts } from '../use-read-receipts';
import { useNormalMediaSend } from '../use-normal-media-send';
import { useNormalLargeVideoSend } from '../use-normal-large-video-send';

import { encodeReplyBodyText, type ReplyQuoteWire } from '../normal-reply-body-codec';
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
  loadGroupRowWithEdit,
} from '../edit-row-cascade';
import { loadOlderUntilVisible, visibleRowCount } from '../load-older-until-visible';
import { listPreviewText } from '../list-preview-text';
import { CommentChip } from './comment-chip';
import { CommentThreadSheet } from './comment-thread-sheet';
import { buildFriendCardBodyFromSummary, type SecretShortcutCardPayload } from '../chat-card';
import { useSecretShortcut } from '../use-secret-shortcut';
import { useInviteRequestStore, type InvitePerson } from '@/features/chats/invite-request-store';
import { FriendSharePicker } from './friend-share-picker';
import { ReplyComposerBar, ReplyQuoteBlock } from './reply-quote';
import { SwipeToReply } from './swipe-to-reply';
import { DisappearTimerButton } from './disappear-timer-button';
import { ComposerBar } from './composer-bar';
import { COMPOSER_CONTROL_HEIGHT } from '../composer-metrics';
import {
  BubbleMetaColumn,
  BubbleSenderName,
  TheirBubbleStack,
  ThreadDateDivider,
  ThreadEmptyState,
} from './thread-chrome';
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
import { decodeReplyBodyText } from '../normal-reply-body-codec';
import { isSealedBodyText, SEALED_SNIPPET } from '../normal-sealed-envelope';
import { useAppForeground } from '../use-app-foreground';
import { AttachSheet } from './attach-sheet';
import { mediaSendScope, useMediaProgress } from '@/features/media/media-progress-store';
import { LargeVideoBubble, SendingVideoBubble } from './large-video-bubble';
import { ComposerSendProgressBar } from './media-send-progress';
import { BubbleBody } from './bubble-body';
import { limeBlocksMotion } from '@/features/pixel-character/motion/interaction-rules';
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
import { ModuleGateNoticeLine } from './module-gate-notice-line';
import { SystemNoticeStrip } from './system-notice-strip';
import { sendInviteNotice } from '../invite-notice-signal';
import { inviteNoticeText, useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { ConversationSettingsSheet } from './conversation-settings-sheet';
import { ChatFilesModal } from './chat-files-modal';
import { collectChatFiles, type ChatFileItem } from '../chat-files-model';
import { SignalMessageActionMenu, useLaunchAfterMenu } from './signal-message-action-menu';
import { UnreadCountBadge } from './unread-count-badge';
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
import { useReactionToggler, useReactionsFor, useToggleReaction } from '../use-message-reactions';
import { summarize, type ReactionEmoji } from '../reactions';
import { useNormalGroupStore } from '../normal-group-store-instance';
import { sameThreadRowProps } from '../thread-row-memo';
import { ThreadOlderSkeleton } from './thread-older-skeleton';
import { usePostSignal } from '@/api/hooks/useMessages';
import { EdgeSwipeBack } from './edge-swipe-back';
import { MEDIA_FILE_KIND, mediaFileKindOf } from '@/features/media/media-file-naming';
import { MediaAlbumOverlay } from '@/features/media/media-preview-overlay';
import { normalRoomPhotos } from '../room-photo-gallery';
import { useRoomPhotoViewer } from '../use-room-photo-viewer';
import { MediaAlbumGrid } from './media-album-grid';
import { BUNDLE_LAYOUT, mediaBundleLayout } from '../media-bundle';
import { NormalMediaMessageBubble } from './normal-media-message-bubble';
import { collapseMediaAlbums, type MediaAlbumTag } from '../media-album';
import { useExitOnBlast } from '../use-exit-on-blast';

/**
 * Phase 1 M9 · B3 + B5 — E2EE 일반 그룹 채팅 스레드. `NormalE2eeChatThread`
 * (1:1) 의 · shape 을 · 미러링하되 · G2 그룹 파이프라인 훅 (`useNormalGroup`)
 * 을 · 소비. `NORMAL_E2EE_ENABLED` 이 `true` 이고 · conversation.type ===
 * 'normal_group' (또는 · 서버 규격상 · 'group') 일 때 · 라우팅 · 그 전에는
 * · legacy `NormalChatThread` 가 · 그대로 · 활성.
 *
 * B5 (미디어) — 첨부 버튼 → `pickNormalImages()` → 한 장씩 `readPickedImage()` →
 *   `uploadNormalMedia()` (via
 * `useNormalMediaSend`) → `useNormalGroup.sendMediaMessage(...)`. 텍스트 발송
 * 경로는 · 손대지 않는다 (회귀 방지). 1:1 과 · 동일 · pipeline · sentinel
 * `\x1EMEDIA\x1E` 로 · body 인코딩.
 *
 * 이 컴포넌트가 지키는 규율:
 *   • G1/G2 소유 파일을 · 여기서 열지 않는다 — public API (`useNormalGroup`)
 *     만 import.
 *   • 복호화는 · pipeline 안에서 완료된 채로 · bodyText 를 · 받고 · 여기서
 *     · 다시 열어보지 않는다.
 *   • 텍스트 vs 미디어 판정은 · 순수 · sentinel 검사 (`isMediaBodyText`).
 */

/** 저장조차 못 하고 거절된 전송 — 비밀방 입력창과 같은 문구. */
const sendFailTitle = () => translate('Send failed', '전송 실패');
const sendFailNotReady = () =>
  translate(
    'The secure channel is not ready yet. Please try sending again in a moment.',
    '보안 채널이 아직 준비되지 않았습니다. 잠시 후 다시 보내 주세요.',
  );

export function NormalGroupThreadE2ee({
  conversationId,
  focused = true,
}: {
  conversationId: string;
  /** 이 방 화면이 지금 보이는가 — 라우트가 넘긴다. 아니면 사라지는 메시지를 세기 시작하지 않는다. */
  focused?: boolean;
}) {
  const myColors = useMyBubbleColors();
  const router = useRouter();
  const t = useT();
  // 방장이 이 방을 폭파하면 스스로 나간다 — 전역 핸들러는 어느 방이 열려 있는지
  // 모르므로 표식만 남기고, 자기 id 를 아는 이 화면이 퇴장을 담당한다.
  useExitOnBlast(conversationId);
  const { composerBottomInset, keyboardLift } = useKeyboardLift();
  const username = useAuthStore((s) => s.username);
  // ⚠️ `inviteMember` 를 반드시 같이 꺼낸다. 훅은 예전부터 이걸 돌려주고 있었는데
  // 스레드가 구조분해조차 하지 않아, 방을 만든 뒤에는 앱 어디에도 사람을 더 부를
  // 수단이 없었다(설정 시트에도 없다). 파이프라인이 아니라 UI 배선이 빠진 구멍이다
  // (비밀 그룹 스레드가 먼저 데인 자리 — 그쪽과 같은 배선).
  const {
    messages,
    members,
    sendMessage,
    sendMediaMessage,
    retryMessage,
    markRead,
    inviteMember,
    sendReady,
    checkSendChain,
  } = useNormalGroup(conversationId);
  // 알림창의 '다시 보내기' 는 나중에 눌린다 — 그때의 최신 재시도를 부른다(1:1 과 같다).
  const retryRef = useRef(retryMessage);
  useEffect(() => {
    retryRef.current = retryMessage;
  });
  const conversations = useConversationList();
  // 헤더 제목 — 예전엔 '단체 대화' 로 하드코딩돼 있어서, 어느 단톡방에 들어가도 제목이
  // 똑같았다(방을 여러 개 열어 두면 어디에 글을 쓰는지 구분이 안 됐다).
  // ⚠️ `useConversations()`(서버 목록)가 아니라 `useConversationList()`(캐시 포함)를 쓴다.
  // 서버 목록만 보면 오프라인에서 방 요약을 못 찾아 제목이 다시 폴백으로 떨어진다 —
  // 1:1 스레드가 peer 해석에서 똑같이 데였던 자리다.
  // 제목은 **목록과 같은 순수 함수**로 뽑는다(`toConversationRow`). 방 이름이 없는
  // 단톡방을 목록은 참여자 이름 나열로 보여 주는데, 헤더만 따로 `title` 하나만 보고
  // '단체 대화' 로 떨어뜨리면 같은 방이 목록에선 "user1, user2", 헤더에선 "단체 대화"
  // 로 갈린다 — 어느 방에 들어와 있는지가 헤더에서 사라진다.
  const summary = useMemo(
    () => conversations.list.find((c) => c.conversation_id === conversationId),
    [conversations.list, conversationId],
  );
  // 방장 — 말풍선 "Owner" 표시용. 서버는 `ctype == 'group'` 인 모든 방에 채워 내려준다
  // (`serialization.py:151`). 모르면 null 이고 그때는 표시를 안 그린다.
  const ownerUsername = summary?.owner_username ?? null;
  const roomTitle = useMemo(
    () =>
      summary === undefined
        ? t('Group Chat', '단체 대화')
        : toConversationRow(summary, username).title,
    [summary, username, t],
  );
  // 헤더 "N명" 은 **목록과 같은 출처**(서버 멤버 수 · `toConversationRow`)로 센다 (2026-10-20).
  // 예전엔 봉인 GroupState 의 멤버를 셌는데, 그 정본은 방장 기기만 고칠 수 있어서(방장이
  // 앱을 꺼 뒀거나 · 방장이 나간 뒤 · 초대 링크로 들어온 경우) 목록 · 그룹 정보와 숫자가
  // 갈렸다. 서버 멤버는 실제로 메시지를 받는 사람들이고 목록 · 그룹 정보도 이 값을 쓴다.
  // 목록을 아직 못 받았으면 예전처럼 GroupState 로 센다.
  const headerMemberCount =
    summary !== undefined
      ? (toConversationRow(summary, username).memberCount ?? members.length)
      : members.length;
  const uploadScope = mediaSendScope(username, conversationId);
  const {
    uploading,
    sendMedia,
    readLastError,
    beginPreflight,
    cancelPreflight,
    progressKey: inlineSendKey,
  } = useNormalMediaSend(members, undefined, uploadScope);
  // 큰 동영상 — 암호화 %/업로드 % 를 여기서 받아 입력창 위에 띄운다 (1:1 과 동일).
  const largeVideo = useNormalLargeVideoSend(uploadScope);
  // 인라인·대용량 둘 중 살아 있는 전송의 진행률 키 (1:1 과 동일 규율).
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
  // 공유 사진은 장 사이에 `uploading` 이 내려가므로 따로 본다(`useShareSending`).
  const shareSending = useShareSending(SHARE_ROOM_KIND.group, conversationId);
  const attachBusy = uploading || largeVideo.progress !== null || shareSending;
  // 발신자 프로필 사진 — 친구 목록 캐시에서 푼다(친구가 아닌 멤버는 이니셜 폴백).
  const resolveAvatarUri = useAvatarResolver();
  // 아바타 모서리 배지 — 접속 중이면 라임. 사진과 **같은 축**(친구 캐시)을 본다.
  const resolveOnline = useOnlineResolver();
  // 발신자 이름 — 예전엔 말풍선 위에 `message.senderId`(계정 아이디)를 날것 그대로
  // 찍었다. 단톡방은 발신자가 여럿이라 이 라벨이 늘 떠 있어서, 화면에도 화면 캡처에도
  // 방 참여자 전원의 아이디가 그대로 드러났다. 같은 캐시(친구 목록)를 쓰되 아바타와
  // 용도가 다르다: 이름은 표시용, 아바타 조회 키는 **계속 senderId** 다.
  // 방 멤버 명부(GET /conversations/{id}/members)를 친구 목록 위에 얹는다 — 단톡 멤버는
  // 대부분 내 친구가 아니라 친구 캐시만으로는 거의 전원이 raw username 으로 떨어졌다.
  const resolveDisplayName = useRoomDisplayName(conversationId);
  // 게임 순위표의 이름 — 나는 "나"(순위는 소문자 id 로 센다).
  const gameNameOf = useCallback(
    (userId: string) =>
      userId === (username ?? '').toLowerCase()
        ? translate('Me', '나')
        : resolveDisplayName(userId),
    [username, resolveDisplayName],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 파일 모아보기 — 설정 시트의 줄에서 연다(`ChatFilesModal`).
  const [filesOpen, setFilesOpen] = useState(false);
  // 롱프레스로 잡은 메시지 — 공감/삭제 메뉴 대상. 그룹에는 이 배선이 아예
  // 없었다 (1:1 두 방에만 있었다 · 2026-08-06).
  const [actionTarget, setActionTarget] = useState<NormalGroupMessage | null>(null);
  // 말풍선 아래 반응 칩을 누르면 그 이모지로 내 반응을 추가/해제한다(2026-09-29 목업).
  // 롱프레스 시트와 같은 판정 · 같은 신호 축이다.
  const toggleReaction = useReactionToggler({
    conversationId,
    reactor: username,
    signalAxis: 'room',
  });
  // 스와이프로 잡은 답장 대상. null 이면 일반 전송 (1:1 과 같은 제스처·계약).
  const [replyTarget, setReplyTarget] = useState<ReplyQuoteWire | null>(null);
  const [friendCardOpen, setFriendCardOpen] = useState(false);
  // 채팅 게임 — 새 도전(고르기 → 하기 → 도전장) · 받은 도전장에 도전.
  const [gameLaunch, setGameLaunch] = useState<GameLaunch | null>(null);
  // 고정된 함수 — 게임 화면(memo)이 대화방이 다시 그려질 때 함께 다시 그려지지 않게.
  const closeGame = useCallback(() => setGameLaunch(null), [setGameLaunch]);
  // 3초펑 — **이 한 통에만** 붙는 값. 보내고 나면 0 으로 되돌린다.
  const [ttlSec, setTtlSec] = useState<DisappearPreset>(0);
  const postSignal = usePostSignal();

  /**
   * 나에게만 삭제 — 내 기기 행만 지운다. 상대에게는 그대로 남는다. 작성자가 그 메시지를 고친 수정본
   * 줄도 함께 지운다 (2026-10-31 · `edit-row-cascade.ts` · 1:1 과 같다). 기억해 둔 사라질 시각도
   * 뺀다(`disappearRemainingSec`).
   */
  const handleDeleteSelf = useCallback(
    async (msg: NormalGroupMessage) => {
      try {
        await useNormalGroupStore.getState().deleteMessage(conversationId, msg.messageId);
        forgetDisappearDeadline(msg.messageId);
        await deleteEditRows(conversationId, msg.messageId, msg.senderId, true);
      } catch (err) {
        if (__DEV__) console.warn('[normal-group-e2ee] delete-self failed', err);
        Alert.alert(
          translate('Delete failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 다시 시도해 주세요.'),
        );
      }
    },
    [conversationId],
  );

  /**
   * 모두에게 삭제 — 방 축(room) 으로 `delete` 신호를 뿌리고 내 행도 지운다.
   * 신호 축이 1:1(peer) 과 다르다: 그룹은 받을 사람이 여럿이라 방 id 로 보낸다.
   *
   * 내가 그 메시지를 고친 수정본 줄도 줄마다 삭제 신호를 보내고 지운다 (2026-10-31) — 새 앱은 원본
   * 삭제만으로도 지우지만, 옛 앱은 수정본을 답장 말풍선으로 들고 있다.
   */
  const handleDeleteAll = useCallback(
    async (msg: NormalGroupMessage) => {
      try {
        const editIds = await findEditRowIds(conversationId, msg.messageId, msg.senderId, true);
        for (const id of [msg.messageId, ...editIds]) {
          postSignal.mutate({ type: 'delete', localMessageId: id, roomId: conversationId });
        }
        await useNormalGroupStore.getState().deleteMessage(conversationId, msg.messageId);
        forgetDisappearDeadline(msg.messageId);
        await deleteRowsLocally(conversationId, editIds, true);
      } catch (err) {
        if (__DEV__) console.warn('[normal-group-e2ee] delete-all failed', err);
        Alert.alert(
          translate('Delete failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 다시 시도해 주세요.'),
        );
      }
    },
    [conversationId, postSignal],
  );
  // 방 정책 — 설정 시트에서 저장하던 값들을 실제로 소비한다.
  const policy = useRoomPolicy(conversationId);
  // 방 설정의 '사라지는 메시지' — 보낸 뒤 N 초에 양쪽에서 로컬 삭제.
  const disappearOnSend = useDisappearOnSend(conversationId, false);
  // 눌러서 보기: 공개된 메시지 id 집합. 방을 나가면 사라진다(다시 들어오면 다시 가려짐).
  const {
    revealedIds,
    reveal,
    hide: hideRevealed,
    clearAll: clearReveal,
    backgroundClearActive,
  } = useTapToReveal(policy.tapToRevealEnabled);
  // 배경 탭 복구는 **공개된 게 있을 때만** 활성. 늘 켜 두면 빈 곳 탭이 항상 responder 를
  // 잡아 스크롤 시작이 둔해진다.
  // 방이 화면에 보이고 앱이 앞에 있다 — 이때만 읽음 커서를 올리고 사라지는 메시지를 세기 시작한다(1:1 과 같음).
  const appForeground = useAppForeground();
  const viewing = focused && appForeground;
  // 카카오식 안읽은 인원 수 — 읽음 커서를 주고받아 메시지별로 남은 인원을 센다.
  // 라이브 스택은 서버 무저장 relay 라 서버 영수증이 없어서, 커서 시그널이 유일한 출처다.
  const unreadReadersFor = useReadReceipts({
    conversationId,
    currentUser: username,
    latestSeenTs: latestTimestamp(messages),
    viewing,
    peerMessages: peerMessagesOf(messages, username),
    sendReadReceipts: policy.readReceiptEnabled,
    expectedReaders: Math.max(0, members.length - 1),
  });

  const sorted = useMemo(() => sortByTs(messages), [messages]);
  // FlatList `inverted` 는 · data[0] 를 · 화면 · 최하단에 · 렌더. 최신 메시지가 ·
  // 하단 (일반 채팅 UX) 에 · 오려면 · data 는 · 내림차순 (newest first) 이어야 함.
  // `sorted` 는 · 오래된순 (ascending) · 여기서 · 뒤집어 · FlatList 에 전달.
  // 1:1 (`NormalE2eeChatThread`) 과 · 동일 · 방침. 수정본(2026-10-30)은 원본에 접는다
  // (`message-edit.ts`) — 1:1 과 같다.
  const edits = useMemo(() => foldMessageEdits(sorted), [sorted]);
  // 지금 읽을 수 있는 메시지(일반 단톡 모듈 보호 · 2026-11-02) — 사라지는 메시지 타이머는 이것만 건다. 잠김 ·
  // 깨짐, 그리고 잠긴 수정본이 가린 원본(접은 흐름에서 잠김)은 아니다. id 묶음이 같으면 같은 집합을 돌려 타이머
  // 효과가 매번 다시 돌지 않게 한다(1:1 과 같음). 읽음 커서는 단톡이라 지금처럼 끝까지 간다(사용자 결정).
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
  // 아직 안 읽은 옛 쪽이 남았는지 — 묶음 접기(쪽 경계에 걸린 묶음은 다음 쪽까지 미룬다) · 댓글 접기 ·
  // 위로 더 읽기가 같이 쓴다.
  const hasOlder = useNormalGroupStore((s) => s.olderByGroup.get(conversationId) === true);
  // 댓글(2026-10-30)은 대화 흐름에서 빼 원래 메시지 아래 '댓글 N' 으로 모은다 — 1:1 과 같다.
  // 방을 끝까지 다 읽었는데도 원래 메시지가 없는 댓글은 흐름에 남긴다(2026-10-31 · `keepOrphans`) —
  // 인용 글(지운 원래 메시지의 사본)은 보이지 않는다(`orphanIds`). 옛 쪽이 남은 방에서는 원래 메시지가
  // 그 쪽에 있는지 몰라 그런 댓글도 방을 다 읽을 때까지 숨는다 — 알고 받아들인 한계다.
  const comments = useMemo(
    () => foldComments(edits.rows, { keepOrphans: !hasOlder }),
    [edits.rows, hasOlder],
  );
  const [commentParentId, setCommentParentId] = useState<string | null>(null);
  const commentParent = useMemo(
    () =>
      commentParentId === null
        ? null
        : (edits.rows.find((m) => m.messageId === commentParentId) ?? null),
    [edits.rows, commentParentId],
  );
  // 원래 메시지가 잠겼거나 깨졌다(모듈 보호) — 보이지 않는 글에 댓글을 달지 않게.
  const commentParentLocked =
    commentParent !== null &&
    (commentParent.lockedByAuthorId !== undefined || commentParent.sealedBroken === true);
  // 원래 메시지가 사라졌으면(모두에게서 삭제 · 사라지는 메시지) 댓글 화면을 닫는다 (2026-10-31).
  // 렌더 중에 바로 고친다 — 사라진 메시지의 댓글 화면이 한 번도 그려지지 않게.
  if (commentParentId !== null && commentParent === null) setCommentParentId(null);
  const displayAll = useMemo(() => [...comments.rows].reverse(), [comments.rows]);
  // 여러 장 사진 묶음은 대표 행(가장 최신 장) 하나로 접는다. 목록 · 검색 · 아바타/시각
  // 묶음 판정 · 날짜 구분이 전부 이 접힌 축을 써야 index 가 어긋나지 않는다.
  const albums = useMemo(
    () => collapseMediaAlbums(displayAll, undefined, { olderNotLoaded: hasOlder }),
    [displayAll, hasOlder],
  );
  const displayData = albums.rows;
  // '댓글 N' (2026-10-31) — 사진 묶음은 대표 행 하나로 그리지만 댓글은 꾹 누른 **그 장**에 달린다.
  // 묶음의 모든 장에 달린 댓글을 대표 행에서 센다. 못 보낸 내 댓글은 숫자에서 뺀다 — 1:1 과 같다.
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
  // 지금 화면 맨 아래(가장 최신) 말풍선. 내가 남기는 줄의 앵커는 **화면에서** 딴다 —
  // store 를 다시 뒤지면 정렬 규칙이 갈릴 여지가 생긴다(그래서 앵커가 한두 칸 위에
  // 박히는 버그가 있었다). displayData 는 inverted 라 index 0 이 가장 최신이다.
  const displayDataRef = useRef(displayData);
  useEffect(() => {
    displayDataRef.current = displayData;
  }, [displayData]);
  // ref 를 읽으므로 의존성이 없다 — `displayData` 를 직접 잡으면 렌더마다 identity 가
  // 바뀌어 아래 콜백들이 통째로 다시 만들어진다.
  const newestRenderedMessageTs = useCallback(
    () => displayDataRef.current[0]?.timestamp ?? null,
    [],
  );

  // 시스템 알림 자리는 `SystemNotice.sortTs`(알림이 생긴 순간의 마지막 메시지
  // timestamp)가 정한다 — 화면이 자리를 잡아 줄 필요가 없다. 줄을 그리는 것은
  // `SystemNoticeStrip` 이 store 를 직접 읽어 맡는다. 예전에는 앵커 메시지 id 를
  // 쓰느라 화면이 개입해야 했고, 그 보조 로직이 재진입 때 오작동해 멀쩡한 줄까지
  // 맨 아래로 끌어내렸다 (2026-09-27).

  // 방 안 내용 검색 — `displayData` 와 **같은 축**을 넘긴다(최신순). 매치 index 가 곧
  // FlatList index 라 스크롤이 바로 된다.
  const search = useRoomSearch(displayData);
  // 답장 인용을 누르면 원본으로 — 검색과 같은 스크롤 장치를 쓴다.
  const jump = useMessageJump(displayData);
  // ref 는 이 화면이 만들어 자기 FlatList 에 직접 꽂는다 — 훅이 들고 있으면 컴파일러가
  // 훅 반환값 전체를 ref 취급한다(`use-room-search` 주석).
  const listRef = useRef<FlatList<NormalGroupMessage>>(null);
  // 대화 번역 — 이 방 말풍선만 옮긴다(`TranslateRoomContext`). 번역문은 메모리에만 둔다.
  const translateKey = translateRoomKey(TRANSLATE_ROOM_KIND.group, conversationId);
  const roomTranslate = useRoomTranslate(translateKey);
  useScrollToLatestOnOwnSend(listRef, displayData[0], username);
  const newMessage = useNewMessageNotice(listRef, displayData[0], username);

  // 쪽 단위 읽기 (`message-page`) — 최근 쪽만 올려 두고, 위로 올리면(inverted 라 목록 끝) 한 쪽씩
  // 더 읽는다. 겹쳐 부르지 않게 한 번에 하나만.
  //
  // 읽은 쪽이 통째로 수정본 · 댓글 줄이면 보이는 말풍선이 안 늘어 목록이 다시 부르지 않는다 —
  // 보이는 것이 늘 때까지 몇 쪽 더 이어 읽는다 (2026-10-31 · `loadOlderUntilVisible` · 1:1 과 같다).
  const loadingOlderRef = useRef(false);
  const loadOlder = useCallback(() => {
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    const store = useNormalGroupStore;
    void loadOlderUntilVisible({
      loadPage: () =>
        store
          .getState()
          .loadOlderGroup(conversationId)
          .catch(() => 0),
      visibleCount: () =>
        visibleRowCount(store.getState().messagesByGroup.get(conversationId) ?? []),
      hasOlder: () => store.getState().olderByGroup.get(conversationId) === true,
    }).finally(() => {
      loadingOlderRef.current = false;
    });
  }, [conversationId]);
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
    void useNormalGroupStore
      .getState()
      .loadEntireGroup(conversationId)
      .catch(() => undefined);
  }, [search.open, hasOlder, conversationId]);
  // 파일 모아보기도 방 전체에서 모은다 — 여는 순간 남은 쪽까지 다 읽는다(검색과 같은 규율).
  // 실패하면 모아보기가 안내와 [다시 시도] 를 그린다 — 그래서 여기서 오류를 삼키지 않는다.
  const loadAllFiles = useCallback(
    () => useNormalGroupStore.getState().loadEntireGroup(conversationId),
    [conversationId],
  );
  const chatFiles = useMemo<ChatFileItem[]>(
    () => (filesOpen ? collectChatFiles(messages, username) : []),
    [filesOpen, messages, username],
  );
  // 방을 나가면 최근 쪽만 남긴다 — 다음에 열 때도 한 쪽부터.
  useEffect(
    () => () => useNormalGroupStore.getState().releaseOlderGroup(conversationId),
    [conversationId],
  );
  const { onScrollToIndexFailed } = useScrollToSearchHit(
    listRef,
    jump.targetIndex ?? search.targetIndex,
    search.scrollNonce + jump.nonce,
  );

  useEffect(() => {
    markRead();
    // 3초펑 · 받는 쪽 카운트는 방을 열어 읽은 순간부터 센다 — 아래 효과(잠긴 메시지는 열기 전에 사라지지
    // 않게 보이는 것만 건다 · 모듈 보호). 그룹의 "각자 읽은 시점" 도 자동 만족된다.
  }, [conversationId, messages.length, markRead]);

  // 3초펑 · 받은 메시지의 카운트 시작 — **지금 보이는 것만**, 방이 보이고 앱이 앞에 있을 때 (일반 단톡 모듈
  // 보호 · 2026-11-02 · 1:1 과 같음). 아직 화면 배열에 없는 메시지는 저장소에서 보고, 보호 글이 아니면 예전처럼
  // 건다. 보호 글이면 남겨 둔다 — 화면에 올라와 보이면 그때부터 센다.
  useEffect(() => {
    if (!viewing) return undefined;
    const now = Date.now();
    const unknown: string[] = [];
    for (const id of pendingTtlMessageIds(conversationId)) {
      if (readableIds.has(id)) startTtlForMessage(conversationId, id, now);
      else if (!unreadableIds.has(id)) unknown.push(id);
    }
    const dao = useNormalGroupStore.getState().dao;
    if (unknown.length === 0 || dao?.loadMessage === undefined) return undefined;
    let live = true;
    void (async () => {
      for (const id of unknown) {
        const row = await dao.loadMessage!(conversationId, id).catch(() => undefined);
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

  // 방을 나갈 때 대화 목록 무효화 — 읽음이 목록 배지에 반영되게. 배지는
  // `Math.max(서버 unread_count, 로컬)` 이라 서버 요약을 다시 받지 않으면 읽기 전
  // 숫자가 그대로 남는다. 레거시 스레드엔 있던 배선인데 E2EE 컷오버 때 빠졌다.
  useEffect(() => () => void queryClient.invalidateQueries({ queryKey: ['conversations'] }), []);

  // 보내지 않은 글은 방을 나갔다 들어와도 남는다 — 방별 임시 저장(`chat-draft-store`).
  const [inputText, setInputText] = useChatDraft(chatDraftKey('group', conversationId));
  // '작성 중' 표시(2026-10-30) — 쓰는 동안 나를 뺀 멤버에게 알린다(받는 쪽은 방 id 로 표시한다).
  useTypingSender(
    {
      peers: members.filter((m) => m.toLowerCase() !== username.toLowerCase()),
      conversationId,
      secret: false,
    },
    inputText,
  );
  // 보내기 전 일정 확인 — 입력 중인 약속이 내 일정과 겹치면 입력창 위에 알린다.
  const scheduleCheck = useComposerScheduleCheck(inputText);
  const typingClash = scheduleCheck.visible ? scheduleCheck.overlap : null;

  // 입력창이 넘겨 준 글(`sendText`)을 보낸다 — iOS 는 조합 중인 한글을 확정한 실제 글이라
  // state(`inputText`)보다 정확하다(`ComposerBar` · `text-composition`).
  const handleSend = useCallback(
    async (sendText?: string) => {
      const text = (sendText ?? inputText).trim();
      if (!text) return;
      setInputText('');
      // 답장이면 인용 스냅샷을 본문 sentinel 로 감싼다 (1:1 과 같은 규약).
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
      } catch (error) {
        console.warn('[normal-group-e2ee] sendMessage failed', error);
        // ⚠️ 여기까지 예외가 왔다 = 저장조차 안 됐다(앱을 켠 직후 암호 저장소가 아직 여는 중
        // 등). 파이프라인 실패는 'failed' 버블로 남지만 이건 아무 흔적이 없어, 입력창을 먼저
        // 비운 탓에 **쓴 글이 그냥 사라졌다**(2026-10-21 · 에뮬 실측). 비밀방 입력창처럼
        // 글을 되돌리고 알린다.
        setInputText(text);
        if (replyTarget !== null) setReplyTarget(replyTarget);
        if (sentTtl > 0) setTtlSec(sentTtl);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
      // ⚠️ `disappearOnSend` · `policy.disappearAfterSec` 이 빠지면 stale closure 다.
      // 이 콜백은 inputText 가 바뀔 때만 다시 만들어지는데, 방 설정에서 '사라지는
      // 메시지' 를 켜도 그 뒤에 **입력 내용이 바뀌지 않은 채** 보내면 켜기 전 값
      // (대개 0 = 안 사라짐)을 그대로 붙들고 나간다 — 설정을 켰는데 메시지가 남는다.
    },
    [
      inputText,
      sendMessage,
      disappearOnSend,
      policy.disappearAfterSec,
      replyTarget,
      ttlSec,
      conversationId,
      setInputText,
    ],
  );

  // 이모티콘 — 본문(태그 + 이름표)을 글 메시지와 같은 길로 보낸다(E2EE · 사라지는 메시지 타이머).
  // 답장 인용은 싣지 않는다 — 고른 답장 대상은 다음 글에 그대로 남는다.
  const sendStickerBody = useCallback(
    async (body: string) => {
      const wire = encodeTtlBodyText(ttlSec, body);
      const sentTtl = ttlSec;
      setTtlSec(0);
      try {
        const sentId = await sendMessage(wire);
        scheduleTtlDelete(conversationId, sentId, sentTtl);
        disappearOnSend(sentId, policy.disappearAfterSec);
      } catch (error) {
        console.warn('[normal-group-e2ee] sticker send failed', error);
        if (sentTtl > 0) setTtlSec(sentTtl);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
    },
    [ttlSec, sendMessage, conversationId, disappearOnSend, policy.disappearAfterSec],
  );
  const sticker = useStickerComposer(sendStickerBody);

  // 내 메시지 수정 (2026-10-30) — 1:1 과 같다(수정본을 보통 메시지로 보내고 목록이 접는다).
  // 2026-10-31 — 원격 알림 없이(`silent`) · 수정본에 방 타이머를 따로 걸지 않고(원본이 사라질 때 같이
  // 지운다) · 사라지는 원본이면 원본이 남은 시간만 걸고(`disappearRemainingSec` · 옛 앱용) · 못
  // 보냈으면 알린다. 이유는 1:1 의 같은 자리 주석.
  const handleEdit = useCallback(
    async (msg: NormalGroupMessage, newBody: string) => {
      try {
        const sentId = await sendMessage(
          encodeEditBodyText(msg, editableTextOf(msg.bodyText ?? ''), newBody),
          { silent: true },
        );
        const remainingSec = disappearRemainingSec(msg.messageId);
        if (remainingSec > 0) disappearOnSend(sentId, remainingSec);
        const sent = (
          useNormalGroupStore.getState().messagesByGroup.get(conversationId) ?? []
        ).find((m) => m.messageId === sentId);
        if (sent?.status === 'failed') {
          Alert.alert(
            sendFailTitle(),
            translate("Couldn't send your edit.", '고친 글을 보내지 못했어요.'),
            [
              { text: translate('Cancel', '취소'), style: 'cancel' },
              {
                text: translate('Retry', '다시 보내기'),
                onPress: () => void retryRef.current(sentId),
              },
            ],
          );
        }
      } catch (error) {
        console.warn('[normal-group-e2ee] edit send failed', error);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
    },
    [sendMessage, conversationId, disappearOnSend],
  );

  // 댓글 보내기 (2026-10-30) — 1:1 과 같다(보통 메시지로 보내고 흐름에서는 원래 메시지 아래로 모은다).
  const handleComment = useCallback(
    async (parent: NormalGroupMessage, text: string) => {
      try {
        const sentId = await sendMessage(
          encodeCommentBodyText(
            parent,
            // 보호된 작성자의 글이면 스냅샷을 비운다 — 내 댓글에 남의 보호 글이 사본으로 남지 않게.
            parent.protectedAuthor === true ? SEALED_SNIPPET : listPreviewText(parent.bodyText),
            text,
          ),
        );
        disappearOnSend(sentId, policy.disappearAfterSec);
      } catch (error) {
        console.warn('[normal-group-e2ee] comment send failed', error);
        Alert.alert(sendFailTitle(), sendFailNotReady());
      }
    },
    [sendMessage, disappearOnSend, policy.disappearAfterSec],
  );

  // 첨부 — 봉인/업로드/전송 한 묶음. 첨부 메뉴의 사진 · 동영상 · 문서가 모두 이 경로를 탄다.
  //
  // ⚠️ 반드시 `uploaded.messageId` 를 그대로 쓴다. sendMedia 가 mediaSeal AD 에 이미
  // 그 값을 심었으므로, 새 id 를 만들면 봉투와 AD 가 어긋나 아무도 못 연다.
  const sendPickedFile = useCallback(
    async (picked: PickedFile, album?: MediaAlbumTag, say: AttachAlert = Alert.alert) => {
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
    [attachBusy, sendMedia, sendMediaMessage, readLastError],
  );

  // 카드(연락처 등)는 본문 sentinel 이라 텍스트 경로 그대로.
  const sendCardBody = useCallback(
    async (body: string) => {
      await sendMessage(body);
    },
    [sendMessage],
  );

  // 동영상 — 작은 건 기존 인라인 경로 그대로, 큰 건 청크 암호화·업로드 경로
  // (2026-08-06 · 1:1 에만 있던 갈림길을 그룹에도 배선 · 4 방 유형 패리티).
  //
  // 갈림길을 여기 두는 이유: 인라인 경로는 파일을 통째로 메모리에 올리므로 큰 동영상에서
  // 앱이 죽고, 한 덩어리라 진행률을 만들 지점도 없다. 예전엔 이 훅에 `sendVideo` 를 아예
  // 안 넘겨서 첨부 메뉴의 '동영상' 이 인라인 픽커로 떨어졌고, 100MB 상한에 걸려 단톡방에는
  // 조금만 긴 영상도 못 올렸다(1:1 은 이미 이 경로가 있었다).
  //
  // ⚠️ 1:1 에 있는 `peerUserId === ''` 가드는 여기 없다 — 단톡방은 상대가 한 명으로
  // 특정되지 않아 peer 개념 자체가 없고, 그룹 세션은 방 id 만으로 성립한다.
  // conversationId 가 그룹 방 id 라 서버 인가는 기존 RoomMember 축 그대로.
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
        // 안 실으면 동영상이 전부 `📄 clip.mp4` 로만 보인다.
        //
        // ⚠️ 파일명도 같이 싣는다. 이 분기만 `fileName` 을 빼먹어서, 받는 쪽은 이름을
        // MIME 으로 지어냈다 — 저장하면 원본이 `clip_2026.mp4` 인데 `video.mp4` 로
        // 떨어지고, 기기가 컨테이너를 octet-stream 으로 보고하면 확장자까지 잃었다.
        // 대용량 경로(`media_ref` 봉투)는 `picked.name` 을 원래부터 싣고 있어서, 같은
        // 파일이 크기에 따라 이름이 남거나 사라지는 상태였다.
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
    // 한 개씩 차례로 보낸다 — 작은 영상은 파일 전체를 메모리에 올려서 동시에 돌리면 안 된다.
    await runVideoBatch({
      videos,
      send: sendOneVideo,
      alert: Alert.alert,
      // 보내기 전에 한 번 묻고(2026-11-07), 두 개 이상이면 한 묶음으로 보낸다.
      confirm: confirmAttachSend(MEDIA_ALBUM_KIND.video),
      newAlbumId: newMediaAlbumId,
    });
  }, [attachBusy, sendOneVideo]);

  const { attachOpen, openAttach, closeAttach, attachOptions, attachRunning } = useAttachActions({
    sendPickedFile,
    sendBody: sendCardBody,
    sendVideo,
    onOpenFriendCard: () => setFriendCardOpen(true),
    onOpenGame: () => setGameLaunch({ mode: 'new' }),
    // '비밀채팅 바로가기' 는 넘기지 않는다 — 단톡방은 상대가 한 명으로 특정되지 않아
    // 가리킬 비밀방 자체가 없다. 예전엔 기본값이 켜짐이라 항목이 떴지만, 눌러도 갈 곳
    // 없는 카드만 나갔다.
  });
  // 사진 앱에서 공유한 사진 — 고른 방이 이 방이면 여기서 보낸다. 단톡에는 1:1 같은 입력창 잠금이 없다.
  useShareSend({
    kind: SHARE_ROOM_KIND.group,
    roomId: conversationId,
    viewing,
    ready: sendReady,
    checkReady: checkSendChain,
    busy: attachBusy || attachRunning,
    send: sendPickedFile,
  });

  // 받은 '비밀채팅 바로가기' 카드 탭 — **보내는** 쪽만 위처럼 막고 받는 쪽은 살린다.
  // 1:1 에서 온 카드가 이 방으로 전달돼 올 수 있는데, `onOpenSecretShortcut` 을 안
  // 넘기면 `BubbleBody` 가 카드를 Pressable 없이 그리기만 해 눌러도 아무 일이 없다
  // (비밀 그룹 스레드와 같은 배선).
  //
  // 그룹엔 단일 peer 가 없으므로 인자는 null. ⚠️ 이 null 은 "안 쓰는 값" 이 아니다 —
  // `open` 이 이 값을 threadPeer 로 받아, **내가 보낸 카드**를 탭했을 때 갈 곳을 정하는
  // 축으로 쓴다(1:1 이면 그 상대, 그룹이면 상대가 여럿이라 정할 수 없어 안내로 막는다).
  // 여기에 대표 peer 같은 값을 넣으면 내가 그룹에 뿌린 카드가 엉뚱한 1:1 로 들어간다.
  // 상대가 보낸 카드는 threadPeer 와 무관하게 **봉투가 인증한 발신자**가 축이라,
  // 그룹에서 받은 카드도 1:1 과 똑같이 "카드를 보낸 사람이 방장인 방" 으로 들어간다.
  const { open: openSecretShortcut } = useSecretShortcut(null);

  // ── 멤버 초대 (비밀 그룹 스레드와 같은 배선) ────────────────────────────────
  //
  // 진입점을 **헤더가 아니라 입력창**에 둔 이유: 헤더의 오른쪽 자리는 이미 톱니(방 설정
  // 시트)가 쓰고 있고, `ChatRoomHeader` 는 네 스레드가 공유하는 컴포넌트라 여기서
  // 액션 슬롯을 새로 뚫으면 나머지 세 방의 상단바까지 같이 바뀐다.
  //
  // 친구 고르기는 `Invite Members` 화면이다 — 여러 명을 고른 뒤 `초대 보내기` 로 확정한다. 누르는 즉시
  // 초대가 나가던 시트는 잘못 누르면 되돌릴 수 없었다. 고른 사람은 `invite-request-store` 로 돌아온다.
  const [inviting, setInviting] = useState(false);

  const handleInvite = useCallback(
    async (
      friend: InvitePerson,
      // 여러 명을 한 번에 초대할 때(`inviteBatch`)는 사람마다 알림을 띄우지 않고 모은다.
      say: (title: string, message?: string) => void = Alert.alert,
    ): Promise<boolean> => {
      if (inviting) return false;
      setInviting(true);
      // 멤버 식별자는 이 레포 전체에서 **username** 이다(서버 participant_user_ids ·
      // auth store 의 username · 아바타 조회 키가 전부 같은 값). `friend.user_id` 를
      // 넘기면 서버는 받아도 sender key 봉인 상대를 못 찾는다.
      const inviteeId = friend.username;
      const label = displayName(friend);
      try {
        const { delivered } = await inviteMember(inviteeId);
        // ⚠️ `delivered` 는 sender key **배포 봉투가 실제로 큐에 들어간** 사람 목록이다
        // (server-api.ts 의 SenderKeyDistributionResponse). 초대 API 자체는 성공해
        // 서버 멤버 목록에는 들어갔는데 여기 이름이 없으면, 그 사람은 방에는 있지만
        // 내 메시지를 **하나도 못 푼다**. 조용히 '초대 완료' 라고 하면 사용자는 상대가
        // 침묵하는 이유를 영영 모른다 — 부분 성공은 부분 성공이라고 말한다.
        if (delivered.includes(inviteeId)) {
          // 방 안에 "OOO님이 초대되었습니다" 를 남긴다 — 나감 줄과 같은 방식이다.
          // 키까지 갔을 때만 보낸다: 서버 멤버로는 들어갔는데 키가 없으면 그 사람은
          // 아무 메시지도 못 읽으므로, 들어왔다고 알리는 것이 이르다.
          sendInviteNotice({ roomId: conversationId, inviteeId, displayName: label });
          // ⚠️ 내 화면에는 **직접** 남긴다. 방 축 신호가 나에게 되돌아오는지는
          // 서버 구현에 달렸고, 돌아오더라도 늦으면 스토어의 ±3초 중복 창을 벗어나
          // 두 줄이 된다. 초대한 사람이 자기가 부른 사람이 들어온 것을 보는 건
          // 이 기능의 핵심이라, 남의 응답에 기대지 않는다(수신 핸들러는 내 echo 를
          // 무시한다).
          useSystemNoticeStore.getState().addOwn(conversationId, {
            text: inviteNoticeText({ displayName: label }),
            ts: Date.now(),
            sortTs: newestRenderedMessageTs() ?? Date.now(),
            byUserId: null,
          });
          say(
            translate('Invited', '초대 완료'),
            translate(`You invited ${label}.`, `${label} 님을 초대했어요.`),
          );
          return true;
        } else {
          say(keyDistributionFailTitle(), keyDistributionRetryMessage(label));
        }
      } catch (error) {
        // 개발자용 원문(`error.message`)은 화면에 올리지 않는다 — "no sender chain for
        // group grp-a" 같은 문장은 사용자에게 아무 정보가 아니다. 원문은 개발 로그로만.
        if (__DEV__) {
          console.warn('[normal-group-e2ee] inviteMember failed', error);
        }
        // 2단계 연산이라 실패를 한 덩어리로 알리면 안 된다: ②③ 에서 던졌으면 그
        // 사람은 **이미 서버 방 멤버**인데 키만 없다. 여기서 "초대 실패" 라고 하면
        // 사용자는 안 들어갔다고 믿고, 실제로는 아무 메시지도 못 읽는 유령 멤버가 남는다.
        const stage = error instanceof NormalGroupInviteError ? error.stage : null;
        if (stage === 'key-distribution') {
          say(keyDistributionFailTitle(), keyDistributionRetryMessage(label));
        } else if (stage === 'not-ready') {
          say(
            translate("Can't invite yet", '아직 초대할 수 없어요'),
            translate(
              `This chat's encryption key isn't ready yet, so ${label} couldn't be invited. Try again after a few messages have been exchanged.`,
              `이 방의 암호 키가 아직 준비되지 않아 ${label} 님을 초대하지 못했어요. 대화가 한 번 오간 뒤 다시 시도해 주세요.`,
            ),
          );
        } else {
          say(
            translate('Invite failed', '초대 실패'),
            translate(
              `Couldn't invite ${label}. Check your network connection and try again.`,
              `${label} 님을 초대하지 못했어요. 네트워크 상태를 확인하고 다시 시도해 주세요.`,
            ),
          );
        }
      } finally {
        setInviting(false);
      }
      return false;
    },
    [inviteMember, inviting],
  );

  // 참여자 화면 → `Invite Members` 화면에서 고른 사람들(`invite-request-store`) — 방으로 돌아오면
  // 한 명씩 차례로 초대하고 결과를 한 번에 알린다(2026-11-03 · Figma 3593:40379).
  const inviteBatch = useCallback(
    async (people: readonly InvitePerson[]) => {
      const invited: string[] = [];
      const problems: [string, string | undefined][] = [];
      for (const person of people) {
        const failed: [string, string | undefined][] = [];
        const ok = await handleInvite(person, (title, message) => failed.push([title, message]));
        if (ok) invited.push(displayName(person));
        else problems.push(...failed);
      }
      const [first] = problems;
      if (first === undefined) {
        if (invited.length > 0) {
          Alert.alert(
            translate('Invited', '초대 완료'),
            translate(
              `You invited ${invited.join(', ')}.`,
              `${invited.join(', ')} 님을 초대했어요.`,
            ),
          );
        }
        return;
      }
      // 실패가 하나라도 있으면 사람마다 이유를 그대로 보여 준다 — 부분 성공은 부분 성공이라고 말한다.
      const done =
        invited.length > 0
          ? translate(`Invited: ${invited.join(', ')}\n\n`, `초대함: ${invited.join(', ')}\n\n`)
          : '';
      const reasons = [...new Set(problems.map(([, message]) => message ?? ''))].join('\n\n');
      Alert.alert(first[0], `${done}${reasons}`);
    },
    [handleInvite],
  );
  const inviteRequested = useInviteRequestStore((s) => s.roomId === conversationId);
  useEffect(() => {
    // 앞 초대가 끝나기 전에는 꺼내지 않는다 — 꺼내면 `handleInvite` 가 막혀 알림 없이 사라진다.
    if (!inviteRequested || inviting) return;
    const people = useInviteRequestStore.getState().consume(conversationId);
    // 다음 틱에 — 초대는 상태(초대 중 표시)를 바꾸므로 effect 본문에서 바로 돌리지 않는다.
    if (people !== null && people.length > 0) queueMicrotask(() => void inviteBatch(people));
  }, [inviteRequested, inviting, conversationId, inviteBatch]);

  // 메시지 끌어오기 — 새 메시지가 하나 붙으면 마스티콘이 화면 밖에서 끌고 들어온다(일반방만).
  const messageIds = useMemo(() => displayData.map((m) => m.messageId), [displayData]);
  // 라임이에게 넘기는 목록 — 일반 보호로 가린 글(작성자 모듈이 떨어져 잠김 · 깨진 봉투)은 본문을 비운다. 사진처럼
  // 분석하지 않고, 근거가 될 수 없어 테두리 · 카드도 붙지 않는다(본문이 비면 라임이는 그 글을 잊는다). 판정은
  // 말풍선이 가리는 것(`isLocked` · `isBroken`)과 같다. 가린 글이 없으면 같은 배열을 넘긴다 — 메모가 깨지지 않게.
  const limeMessages = useMemo(() => {
    const veiled = (m: NormalGroupMessage) =>
      m.lockedByAuthorId !== undefined || m.sealedBroken === true;
    if (!displayData.some(veiled)) return displayData;
    return displayData.map((m) => (veiled(m) ? { ...m, bodyText: null } : m));
  }, [displayData]);
  // 대화 캐릭터 모션 (2026-11-10 · 단톡도) — 1:1 과 같은 규칙. 내가 보낸 글의 상대는 최근에 말한 멤버,
  // 아직 아무도 말하지 않았으면 방 id 로 정한 기본 모습이다.
  const motionKey = motionRoomKey(username, conversationId);
  const motionPlaying = useMotionStore((s) => (s.rooms[motionKey] ?? EMPTY_ROOM).playing !== null);
  const motionPeerId = useMemo(
    () => displayData.find((m) => !isMineNormal(m.senderId, username))?.senderId ?? conversationId,
    [displayData, username, conversationId],
  );
  // 라임이가 지금 목록(최근 쪽)에 없는 옛 메시지를 읽는다 — 열린 약속 이야기의 앞 줄(`storedTexts`).
  const loadLimeRow = useCallback(
    (messageId: string) => loadGroupRowWithEdit(conversationId, messageId),
    [conversationId],
  );
  // 라임이(AI 비서) — 헤더 AI 버튼으로 켠 일반 방에서만. 늘 보이는 방에서는 점프점프를 쉰다.
  const lime = useLimeRoom({
    roomId: conversationId,
    rowKey: chatRowKey({
      id: conversationId,
      isSecret: false,
      isSecretGroup: false,
      isGroup: true,
    }),
    roomTitle,
    messages: limeMessages,
    editedAt: edits.editedAt,
    selfId: username,
    paused: search.open || motionPlaying,
    group: headerMemberCount > 2,
    loadMessage: loadLimeRow,
  });
  const limePhase = lime.companion.api?.phase ?? 'home';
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
  // 라임이가 “!” · 말 · 카드를 보이는 동안은 끌어오기를 쉰다.
  const limeBusy = limePhase === 'alert' || limePhase === 'say' || limePhase === 'present';
  const pull = useMessagePullDirector({
    enabled: !search.open && !limeBusy && !motionPlaying,
    ids: messageIds,
  });
  const otherMascotBusy = useCallback(() => pull.director.isBusy(Date.now()), [pull.director]);
  const motions = useChatMotions({
    roomId: motionKey,
    selfId: username,
    peerId: motionPeerId,
    messages: displayData,
    editedIds: edits.editedIds,
    viewing,
    searching: search.open,
    tapToReveal: policy.tapToRevealEnabled,
    limeBusy: limeBlocksMotion(limeApi),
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
  const onMotionScroll = motions.onScroll;
  const onListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      jumpJump.onScroll();
      pull.onScroll(e);
      lime.companion.signal();
      newMessage.onScroll(e);
      onMotionScroll(e);
    },
    [jumpJump, pull, lime.companion, newMessage.onScroll, onMotionScroll],
  );

  // 말풍선 줄에 넘기는 동작 — 줄마다 새 콜백을 만들면 `memo` 가 늘 깨진다(`thread-row-memo`).
  // 한 벌만 넘기고, 실제 동작은 누르는 순간 최신 것을 부른다. 누를 때만 불리므로 effect 로
  // 갱신해도 늦지 않다.
  const rowActionsRef = useRef<NormalGroupRowActions | null>(null);
  useEffect(() => {
    rowActionsRef.current = {
      playGame: (challenge, challengerName) =>
        setGameLaunch({ mode: 'answer', challenge, challengerName }),
      jumpToQuote: (messageId) => {
        if (jump.jumpTo(messageId)) return;
        // 옛 앱이 댓글 · 수정본 줄을 인용해 답장했으면 그 줄은 흐름에 없다 (2026-10-31) — 댓글이면
        // 원래 메시지의 댓글 화면을, 수정본이면 고친 원본을 연다(1:1 과 같다).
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
      // 보호된 작성자의 글을 인용하면 스냅샷을 비운다 — 내 답장에 남의 보호 글이 사본으로 남지 않게
      // (일반 단톡 모듈 보호 · 2026-11-02 · 1:1 과 같음).
      reply: (m) => {
        const quote = quoteFromMessage({ ...m, bodyText: m.bodyText ?? '' });
        setReplyTarget(m.protectedAuthor === true ? { ...quote, snippet: SEALED_SNIPPET } : quote);
      },
      openComments: (messageId) => setCommentParentId(messageId),
      openPhoto: photoViewer.tryOpen,
      toggleReaction: (messageId, emoji) => void toggleReaction(messageId, emoji),
      retry: (messageId) => void retryMessage(messageId),
      reveal,
      hide: hideRevealed,
      longPress: (m) => setActionTarget(m),
      openSecretShortcut,
    };
  });
  const rowActions = useMemo<NormalGroupRowActions>(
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
    ({ item, index }: ListRenderItemInfo<NormalGroupMessage>) => (
      <NormalGroupRow
        item={item}
        // 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(일반방만).
        pullable={index === 0 && item.messageId === pullCandidate}
        actions={rowActions}
        selfId={username}
        roomId={conversationId}
        // 대화에서 찾은 약속(일정 칩) — 내가 쓴 약속의 기본 제목에 방 이름을 쓴다.
        roomTitle={roomTitle}
        noticeToTs={index > 0 ? displayData[index - 1]?.timestamp : undefined}
        blockDownload={policy.blockDownload}
        // inverted 리스트라 시간상 바로 앞(더 오래된) 메시지는 index + 1. 단톡은
        // 발신자가 여럿이라 이 묶음 판정이 1:1 보다 훨씬 자주 갈린다.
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
        // ⚠️ 이름은 여기서 풀어 prop 으로 내린다. 말풍선이 직접 훅을 부르면 이 스위트가
        // (`QueryClientProvider` 를 일부러 안 씌우는 규율) 렌더 단계에서 통째로 죽고,
        // 셀 하나당 쿼리 구독이 하나씩 붙는다.
        // ⚠️ 아바타 조회 키는 계속 senderId — 리졸버가 username 으로 찾으므로 닉네임을
        // 넘기면 아무도 못 찾아 전원이 이니셜 폴백으로 떨어진다.
        senderName={resolveDisplayName(item.senderId)}
        // 방장에게는 이름 옆에 "Owner"(`isRoomOwnerSender` 주석).
        senderIsOwner={isRoomOwnerSender(item.senderId, ownerUsername)}
        avatarUri={resolveAvatarUri(item.senderId)}
        senderOnline={resolveOnline(item.senderId)}
        resolveName={resolveDisplayName}
        albumMembers={albums.membersOf.get(item.messageId)}
        onLongPressAlbumMember={setActionTarget}
        edited={edits.editedIds.has(item.messageId)}
        commentCount={commentStats.get(item.messageId)?.count ?? 0}
        commentFailed={commentStats.get(item.messageId)?.failed ?? false}
        quoteMissing={comments.orphanIds.has(item.messageId)}
        quoteVeiled={quoteVeiledFor(item.bodyText)}
      />
    ),
    // ⚠️ `unreadReadersFor` 누락 = 읽음 표시가 화면에 안 나타난다(PureComponent 셀).
    // 자세한 이유는 normal-chat-thread-e2ee.tsx 의 같은 자리 주석 참조. 이 함수가 새로
    // 만들어져도 줄은 보이는 값이 바뀐 것만 다시 그린다(`NormalGroupRow`).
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
      resolveDisplayName,
      policy.tapToRevealEnabled,
      policy.blockDownload,
      revealedIds,
      unreadReadersFor,
      search.highlightedId,
      jump.flashId,
      conversationId,
      // 말풍선 일정 칩 — 내가 쓴 약속의 기본 제목.
      roomTitle,
      // 방장 위임 뒤 "Owner" 표시가 옛 방장 말풍선에 남지 않게 한다.
      ownerUsername,
      quoteVeiledFor,
    ],
  );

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
          <SafeAreaView style={styles.container} edges={['top']} testID="normal-group-e2ee-thread">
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
                        testID="normal-group-search"
                      />
                    ) : (
                      <ChatRoomHeader
                        title={roomTitle}
                        subtitle={
                          headerMemberCount > 0
                            ? t(
                                headerMemberCount === 1
                                  ? '1 member'
                                  : `${headerMemberCount} members`,
                                `${headerMemberCount}명`,
                              )
                            : null
                        }
                        roomId={conversationId}
                        isGroupRoom
                        aiOn={lime.aiOn}
                        onToggleAi={lime.toggleAi}
                        {...(roomTranslate.supported && {
                          translateTarget: roomTranslate.target,
                          translatePreparing: roomTranslate.preparing,
                          onPressTranslate: roomTranslate.openMenu,
                        })}
                        ownedByMe={
                          ownerUsername !== null &&
                          ownerUsername.toLowerCase() === username.toLowerCase()
                        }
                        onBack={() => router.back()}
                        onOpenSearch={search.openSearch}
                        onOpenSettings={() => setSettingsOpen(true)}
                      />
                    )}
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
                            // 라임이 — 화면에 보이는 메시지만 분석한다(60% 이상 보임).
                            viewabilityConfig={lime.viewabilityConfig}
                            onViewableItemsChanged={lime.onViewableItemsChanged}
                            scrollEventThrottle={250}
                            onMomentumScrollEnd={newMessage.onScroll}
                            onScrollEndDrag={newMessage.onScroll}
                            ref={listRef}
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
                            ListEmptyComponent={
                              <ThreadEmptyState testID="normal-group-e2ee-empty" />
                            }
                            onScrollToIndexFailed={onScrollToIndexFailed}
                            // 쪽 단위 읽기 — 맨 위(inverted 라 목록 끝)에 닿기 한참 전에 다음 쪽을 읽는다. 그래도
                            // 빠르게 올려 닿으면 그 자리를 말풍선 모양 틀이 메운다(`ThreadOlderSkeleton`).
                            onEndReached={hasOlder ? loadOlder : undefined}
                            onEndReachedThreshold={1.5}
                            ListFooterComponent={
                              hasOlder ? (
                                <ThreadOlderSkeleton testID="normal-group-older-skeleton" />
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
                                {/* 보내는 중 동영상 — 전송 즉시 방 맨 아래에 뜬다. */}
                                <SendingVideoTile progressKey={sendProgressKey} />
                                <SystemNoticeStrip
                                  roomId={conversationId}
                                  isBottom
                                  newestTs={displayData[0]?.timestamp}
                                />
                                {/* 가린 방에서 모듈 없이 보냈다는 안내 — 늘 맨 아래 한 줄(2026-11-03). */}
                                <ModuleGateNoticeLine roomId={conversationId} />
                                {/* 멤버가 쓰는 중 — 맨 아래(header 의 끝)에 마스티콘(여럿이면 겹쳐) + 점 세 개. */}
                                <TypingIndicator
                                  typingKey={typingKey(false, conversationId)}
                                  selfId={username}
                                  allow={members}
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
                              senderName={resolveDisplayName(newMessage.message.senderId)}
                              onPress={newMessage.goToLatest}
                              testID="normal-group-e2ee-new-message"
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
                          authorLabel={resolveDisplayName(replyTarget.senderId)}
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
                      {sticker.draft ? (
                        <StickerDraftBar
                          pack={sticker.draft.pack}
                          def={sticker.draft.def}
                          tint={sticker.tint}
                          onCancel={sticker.cancel}
                        />
                      ) : null}
                      <ComposerBar
                        {...(scheduleCheck.visible &&
                          scheduleCheck.appointment && {
                            highlights: scheduleCheck.appointment.spans.filter(
                              (x) => x.kind === 'when',
                            ),
                          })}
                        focusKey={replyTarget?.messageId ?? null}
                        testIDPrefix="normal-group-e2ee"
                        value={inputText}
                        onChangeText={setInputText}
                        // 이모티콘을 골랐으면 그것부터, 글이 있으면 글도 이어서 보낸다.
                        onSend={(text) => {
                          sticker.sendDraft();
                          void handleSend(text);
                        }}
                        hasPendingAttachment={sticker.draft !== null}
                        onAttachPress={openAttach}
                        attachBusy={attachBusy}
                        leading={
                          <Pressable
                            onPress={() => router.push(inviteMembersRoute(conversationId))}
                            accessibilityRole="button"
                            accessibilityLabel={t('Invite member', '멤버 초대')}
                            testID="normal-group-e2ee-invite"
                            disabled={inviting}
                            hitSlop={{ top: 10, bottom: 10, left: 5, right: 5 }}
                            style={styles.composerExtra}
                          >
                            {inviting ? (
                              <ActivityIndicator size="small" color={myColors.background} />
                            ) : (
                              <UiIcon
                                name="users"
                                size={20}
                                color={redesignColors.onDarkSecondary}
                              />
                            )}
                          </Pressable>
                        }
                        timer={
                          <DisappearTimerButton
                            value={ttlSec}
                            onChange={setTtlSec}
                            testID="normal-group-e2ee-timer"
                          />
                        }
                        timerActive={ttlSec > 0}
                        onStickerPress={sticker.toggle}
                        stickerOpen={sticker.open}
                        onInputFocus={sticker.close}
                        // 판이 열리면 홈 인디케이터 여백은 판이 진다.
                        bottomInset={sticker.open ? 0 : composerBottomInset}
                      />
                      {sticker.open ? (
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
                        senderLabelOf={resolveDisplayName}
                        isHidden={(id) => policy.tapToRevealEnabled && revealedIds[id] !== true}
                        onReveal={reveal}
                        blockDownload={policy.blockDownload}
                        screenLocked={policy.screenLockRequired}
                        onClose={() => setFilesOpen(false)}
                      />
                    ) : null}
                    {/* 열릴 때만 마운트 — 이 모달이 친구 목록 쿼리를 들고 있어서, 항상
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
                    <GroupActionMenuHost
                      target={actionTarget}
                      conversationId={conversationId}
                      reactor={username}
                      onClose={() => setActionTarget(null)}
                      onDeleteSelf={handleDeleteSelf}
                      onDeleteAll={handleDeleteAll}
                      onEditSubmit={handleEdit}
                      onComment={(m) => setCommentParentId(m.messageId)}
                    />
                    {/* 원래 메시지마다 새로 그린다(`key`) — 쓰던 글이 다른 메시지의 댓글로 넘어가지 않게
                  (2026-10-31). 방의 화면 잠금은 댓글 화면에도 걸린다(다른 창이라 위 가림막이 안 닿는다). */}
                    <CommentThreadSheet
                      key={commentParentId ?? 'none'}
                      parent={commentParent}
                      comments={sheetComments}
                      nameOf={resolveDisplayName}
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
                      {...(commentParentLocked && {
                        disabledLabel: t(
                          "You can't comment on a message that can't be opened.",
                          '열 수 없는 메시지에는 댓글을 달 수 없어요',
                        ),
                      })}
                    />
                  </MessagePullScope>
                </CompanionScope>
              </GameBoardProvider>
            </JumpJumpScope>
            {lime.introSheet}
          </SafeAreaView>
        </LargeVideoViewerHost>
      </ScreenLockCover>
    </EdgeSwipeBack>
  );
}

/**
 * 액션 메뉴 호스트 — 리액션 훅은 Hook 규율상 매 렌더 호출돼야 해서 별도
 * 컴포넌트로 격리한다 (1:1 두 방과 같은 구조).
 *
 * 리액션 축은 **room** 이다. 그룹은 받을 사람이 여럿이라 peer 축이 성립하지 않는다.
 * 수정은 2026-10-30 부터 된다 — 1:1 과 같은 수정본 메시지(`message-edit.ts`).
 * '댓글' 은 메뉴가 완전히 사라진 뒤에 연다 · 보내는 중 · 실패 · 3초 뒤 사라지는 메시지에는 세우지
 * 않는다 (2026-10-31 · 1:1 `NormalActionMenuHost` 와 같다).
 */
/**
 * 보내는 중 동영상 타일 — 진행률 스토어를 구독해 있을 때만 그린다.
 * 훅을 조건부로 부를 수 없어 작은 컴포넌트로 뺐다. 자세한 사정은
 * `SendingVideoBubble` 주석 참고.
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

function GroupActionMenuHost({
  target,
  conversationId,
  reactor,
  onClose,
  onDeleteSelf,
  onDeleteAll,
  onEditSubmit,
  onComment,
}: {
  target: NormalGroupMessage | null;
  conversationId: string;
  reactor: string;
  onClose: () => void;
  onDeleteSelf: (msg: NormalGroupMessage) => void;
  onDeleteAll: (msg: NormalGroupMessage) => void;
  onEditSubmit: (msg: NormalGroupMessage, newBody: string) => Promise<void>;
  onComment: (msg: NormalGroupMessage) => void;
}) {
  const messageId = target?.messageId ?? '';
  const reactions = useReactionsFor(messageId);
  const toggle = useToggleReaction({ conversationId, messageId, reactor, signalAxis: 'room' });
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
      canEdit={target !== null && canEditMessage(target, reactor)}
      editText={(m) => editableTextOf(m.bodyText ?? '')}
      onEditSubmit={(m, body) => void onEditSubmit(m, body)}
      // 받은 3초펑은 껍질 없이 저장돼 본문으로는 모른다 — 이 기기의 3초펑 예약을 본다(1:1 과 같다).
      {...(target !== null &&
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
      testIDPrefix="normal-group-msg-action"
    />
  );
}

/**
 * "서버 방엔 들어갔는데 키만 못 갔다" 를 사용자 말로 옮긴 문구. 성공 응답에서
 * `delivered` 가 비었을 때와, ②③ 이 던졌을 때가 **같은 상태**라 문구도 하나로 둔다.
 *
 * 다음에 뭘 할지를 말해 주는 것이 핵심이다: 다시 누르면 중복 초대가 아니라 키만
 * 다시 배포된다(`use-normal-group.ts` 의 `inviteMember` 래퍼가 이미 멤버인 것을 보고
 * `keyDistributionOnly` 로 재시도한다). 비밀 그룹 스레드의 같은 이름 헬퍼와 문구를
 * 맞춘다 — 같은 상태에 다른 안내가 나가면 사용자가 두 방에서 다른 규칙을 배운다.
 */
function keyDistributionRetryMessage(label: string): string {
  return translate(
    `${label} joined the chat, but the encryption key wasn't delivered, so they can't read messages yet. Tap invite once more — it won't invite them again, it only resends the key.`,
    `${label} 님이 방에는 들어왔지만 암호 키가 전달되지 않아 아직 메시지를 읽을 수 없어요. 초대를 한 번 더 눌러 주세요 — 다시 초대되지 않고 키만 다시 보냅니다.`,
  );
}

function keyDistributionFailTitle(): string {
  return translate('Invited, but key delivery failed', '초대는 됐지만 키 전달 실패');
}

function keyOf(message: NormalGroupMessage): string {
  return message.messageId;
}

/** timestamp ASC · messageId ASC · reversed FlatList 에서 · 최신이 · 위. */
function sortByTs(messages: NormalGroupMessage[]): NormalGroupMessage[] {
  return [...messages].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
  });
}

interface NormalGroupMessageBubbleProps {
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(일반방만). */
  pullable?: boolean;
  /** 말풍선 아래 반응 칩을 눌렀을 때 — 그 이모지로 내 반응 추가/해제. */
  onToggleReaction?: (emoji: ReactionEmoji) => void;
  /**
   * username → 표시명. **인용 블록의 원작자**는 이 말풍선의 발신자와 다른 사람이라
   * `senderName`/`senderLabel` 로는 못 푼다. 훅이 아니라 이미 풀린 함수를 내려받는 것이라
   * 셀마다 쿼리 구독이 붙지도, 이 스위트가 QueryClientProvider 없이 죽지도 않는다.
   */
  resolveName: (username: string) => string;

  /** 이 단톡방 id(`g_…`) — 대화에서 찾은 약속을 등록할 때 쓴다. */
  conversationId: string;
  /** 방 이름 — 내가 쓴 약속을 등록할 때 기본 제목("○○와의 약속")에 쓴다. */
  roomTitle: string;
  /** 방 정책 '눌러서 보기' 로 본문을 가릴지. */
  hideBody: boolean;
  onReveal: () => void;
  /** 연 말풍선을 다시 가린다. '눌러서 보기' 가 켜진 방에서만 온다. */
  onHide?: () => void;
  /** 아직 안 읽은 인원 수. 내 메시지에만 그린다(0 이면 숨김). */
  unreadReaders: number;
  message: NormalGroupMessage;
  selfId: string;
  /** 방 정책 '다운 금지' — 미디어 뷰어의 [저장] 버튼이 이걸 보고 막는다. */
  blockDownload: boolean;
  onRetry: () => void;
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
   * 말풍선 위에 그릴 발신자 이름(닉네임). 스레드가 풀어서 내려 준다 —
   * 여기서 훅을 부르면 안 되는 이유는 호출부 주석 참조. 친구가 아니면 username 그대로다.
   */
  senderName: string;
  /** 발신자가 방장이면 이름 옆에 "Owner" 를 그린다. */
  senderIsOwner?: boolean;
  /** 롱프레스 → 공감/삭제 메뉴. 1:1 과 같은 제스처다. */
  onLongPress: () => void;
  /**
   * 받은 '비밀채팅 바로가기' 카드 탭 — 카드 발신자(봉투 senderId)와의 비밀 1:1 로.
   * 안 넘기면 `BubbleBody` 는 카드를 Pressable 없이 그리기만 한다 (1:1 과 같은 배선).
   */
  onOpenSecretShortcut: (payload: SecretShortcutCardPayload, cardSender: string | null) => void;
  /** 답장 인용을 누르면 원본으로(스레드가 스크롤 · 강조). */
  onPressQuote?: (messageId: string) => void;
  /** 도전장 카드의 [도전하기]. */
  onPlayGame?: (challenge: GameChallenge, challengerName: string) => void;
  /** 여러 장 사진 묶음의 대표 행이면 묶음 전체(고른 순서). 그리드로 그린다. */
  albumMembers?: NormalGroupMessage[] | undefined;
  /** 그리드 칸을 길게 누르면 그 장의 액션시트. */
  onLongPressAlbumMember?: (member: NormalGroupMessage) => void;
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
   * '원본 메시지를 찾을 수 없어요' 를 그리고, 인용을 눌러도 아무 데로 가지 않는다(1:1 과 같다).
   */
  quoteMissing?: boolean;
  quoteVeiled?: boolean;
}

/**
 * 단일 버블 — 텍스트 · 미디어 sentinel · 실패 상태 라벨.
 *
 * 렌더 분기 (1:1 `NormalMessageBubble` 과 · 동일 · 재사용):
 *   • bodyText 가 · sentinel 프리픽스 → decode 후 · `NormalMediaMessageBubble`.
 *   • sentinel 파싱 실패 → 텍스트 fallback.
 *   • 그 외 → 기존 · 텍스트 라인.
 */
type NormalGroupBubbleProps = React.ComponentProps<typeof NormalGroupMessageBubble>;

/** 말풍선 줄의 동작 한 벌 — 화면이 한 번 만들어 모든 줄에 같은 것을 넘긴다. */
interface NormalGroupRowActions {
  openPhoto: (messageId: string) => boolean;
  reply: (message: NormalGroupMessage) => void;
  /** 말풍선 아래 '댓글 N' — 그 메시지의 댓글 화면을 연다. */
  openComments: (messageId: string) => void;
  toggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
  retry: (messageId: string) => void;
  reveal: (messageId: string) => void;
  hide: (messageId: string) => void;
  longPress: (message: NormalGroupMessage) => void;
  openSecretShortcut: NonNullable<NormalGroupBubbleProps['onOpenSecretShortcut']>;
  /** 답장 인용을 누르면 원본 메시지로 올라간다. */
  jumpToQuote: (messageId: string) => void;
  /** 받은 도전장에 도전 — 같은 판으로 한 번. */
  playGame: (challenge: GameChallenge, challengerName: string) => void;
}

interface NormalGroupRowProps {
  item: NormalGroupMessage;
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(일반방만). */
  pullable: boolean;
  actions: NormalGroupRowActions;
  selfId: string;
  roomId: string;
  /** 방 이름 — 내가 쓴 약속을 등록할 때 기본 제목("○○와의 약속")에 쓴다. */
  roomTitle: string;
  /** 이 말풍선 바로 아래(더 최신) 말풍선의 시각 — 그 사이 알림 줄의 구간 끝. */
  noticeToTs: number | undefined;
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
  senderName: string;
  senderIsOwner: boolean;
  avatarUri: string | null;
  senderOnline: boolean;
  resolveName: (username: string) => string;
  albumMembers: NormalGroupMessage[] | undefined;
  onLongPressAlbumMember: (message: NormalGroupMessage) => void;
  /** 고친 메시지 — 시각 앞에 '수정됨' (2026-10-30). */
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
const NormalGroupRow = memo(function NormalGroupRow({
  item,
  pullable,
  actions,
  selfId,
  roomId,
  roomTitle,
  noticeToTs,
  blockDownload,
  showAvatar,
  groupHead,
  groupTail,
  showDateDivider,
  highlighted,
  unreadReaders,
  hideBody,
  canHide,
  senderName,
  senderIsOwner,
  avatarUri,
  senderOnline,
  resolveName,
  albumMembers,
  onLongPressAlbumMember,
  edited,
  commentCount,
  commentFailed,
  quoteMissing,
  quoteVeiled,
}: NormalGroupRowProps) {
  return (
    // 점프점프 발판 묶음 — 이 줄의 말풍선 · 시각 · 이름 · 날짜 칩이 같은 메시지로 묶인다.
    <JumpPerchGroup id={item.messageId}>
      {/* 이 말풍선 **바로 아래**(= 더 최신 쪽)에 놓일 시스템 알림.
        inverted 라 index 0 이 화면 맨 아래고, index 가 커질수록 위다. 그래서
        이 자리가 맡는 구간은 (내 시각, 나보다 한 칸 최신인 말풍선의 시각] 이다.
        index 0 뒤의 알림은 ListHeaderComponent(화면 맨 아래)가 맡는다 —
        구간이 겹치지 않아야 같은 줄이 두 번 안 그려진다.
        ⚠️ **fragment 의 맨 앞이어야 한다.** 셀은 column-reverse 라(아래 날짜 구분선
        주석) 먼저 선언한 자식이 화면 **아래**다. 말풍선 뒤에 두었더니 줄이 한 칸 위,
        즉 이 말풍선 **위**에 그려졌다 — 초대 뒤 대화가 이어진 방에서 "초대되었습니다"
        가 초대 전 메시지보다 위에 떴다(2026-10-21 실기기 확인).
        ⚠️ ItemSeparatorComponent 로 하면 안 된다: RN 은 separator 에
        `{highlighted, leadingItem}` 만 넘기고 **trailingItem 은 안 준다** —
        그걸 모르고 쓰면 구간이 (-∞, +∞] 가 되어 **모든 말풍선마다** 같은
        알림이 반복해 떴다(2026-08-16 실제 발생). */}
      <SystemNoticeStrip roomId={roomId} fromTs={item.timestamp} toTs={noticeToTs} />
      <View style={highlighted ? styles.searchHit : undefined}>
        <SwipeToReply
          onReply={() => actions.reply(item)}
          // 잠긴 · 깨진 보호 글은 답장을 막는다 — 길게 누르면 '나에게서 삭제' 만 뜬다.
          enabled={item.lockedByAuthorId === undefined && item.sealedBroken !== true}
        >
          <NormalGroupMessageBubble
            pullable={pullable}
            // 잠긴 · 깨진 보호 글은 공감 칩도 누를 수 없다(누가 공감했는지 보기는 그대로) — 2026-11-02.
            onToggleReaction={
              item.lockedByAuthorId === undefined && item.sealedBroken !== true
                ? (emoji: ReactionEmoji) => actions.toggleReaction(item.messageId, emoji)
                : undefined
            }
            message={item}
            selfId={selfId}
            blockDownload={blockDownload}
            onRetry={() => actions.retry(item.messageId)}
            showAvatar={showAvatar}
            groupHead={groupHead}
            groupTail={groupTail}
            unreadReaders={unreadReaders}
            conversationId={roomId}
            roomTitle={roomTitle}
            hideBody={hideBody}
            onReveal={() => actions.reveal(item.messageId)}
            onHide={canHide ? () => actions.hide(item.messageId) : undefined}
            senderName={senderName}
            senderIsOwner={senderIsOwner}
            avatarUri={avatarUri}
            senderOnline={senderOnline}
            resolveName={resolveName}
            onLongPress={() => actions.longPress(item)}
            onOpenSecretShortcut={actions.openSecretShortcut}
            onPressQuote={actions.jumpToQuote}
            onPlayGame={actions.playGame}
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

function NormalGroupMessageBubble({
  pullable = false,
  onToggleReaction,
  message,
  selfId,
  blockDownload,
  onRetry,
  showAvatar,
  groupHead,
  groupTail,
  avatarUri,
  senderOnline,
  senderName,
  senderIsOwner = false,
  resolveName,
  unreadReaders,
  conversationId,
  roomTitle,
  hideBody,
  onReveal,
  onHide,
  onLongPress,
  onOpenSecretShortcut,
  onPressQuote,
  onPlayGame,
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
}: NormalGroupMessageBubbleProps) {
  const t = useT();
  // 내 말풍선 색 = 설정에서 고른 마스티콘 색(글자색도 그 배경에 맞춘다).
  const myColors = useMyBubbleColors();
  const mine = isMineNormal(message.senderId, selfId);
  const time = formatNormalMessageTime(message.timestamp);
  // 일반 단톡 모듈 보호(2026-11-02) — 작성자 모듈이 떨어져 못 보여 주는 글은 가려진 말풍선과 같은 무늬로,
  // 깨진 봉투는 안내 한 줄로 그린다. 둘 다 본문 · 인용 · 미디어를 해석하지 않는다(1:1 과 같음).
  const isLocked = message.lockedByAuthorId !== undefined;
  const isBroken = message.sealedBroken === true;
  // 가려졌거나 잠기면 문어 줄이 말풍선 자리를 대신한다(`TapToReveal` · `VeilBlock` · `BARE_VEIL_BUBBLE`).
  // 깨진 봉투는 '눌러서 보기' 를 무시한다 — 가릴 내용이 없고, 안내는 말풍선 안에 그린다.
  const bareVeil = (hideBody && !isBroken) || isLocked;
  const canRetry = viewableAsFailed(message.status);
  const reactions = useReactionsFor(message.messageId);
  // 답장 봉투면 인용 + 본문으로 갈라 그린다. 아니면 quote=null · text=원문.
  // ⚠️ 여기 `bodyText` 는 1:1 과 달리 `string | null` 이다(그룹 DB 스키마) — null 방어 필수.
  const replyBody = useMemo(
    () => resolveReplyBody(stripTtlBodyText(message.bodyText ?? '')),
    [message.bodyText],
  );

  // 큰 동영상은 본문이 media_ref 봉투(작은 JSON)다 — 텍스트로 그리기 전에 먼저 걸러야
  // 한다. 안 그러면 받는 쪽 말풍선에 `{"kind":"media_ref",...}` 가 날 JSON 그대로 찍힌다.
  const largeVideo = useMemo(
    () => (message.bodyText === null ? null : decodeMediaRefPayloadOrNull(message.bodyText)),
    [message.bodyText],
  );

  const media = useMemo(() => {
    if (message.bodyText === null) return null;
    if (!isMediaBodyText(message.bodyText)) return null;
    try {
      const decoded = decodeMediaBodyText(message.bodyText);
      const idBytes = messageIdHexToBytes(message.messageId);
      if (idBytes === null) return null;
      return { ...decoded, messageIdBytes: idBytes };
    } catch (error) {
      if (__DEV__) {
        console.warn('[normal-group-e2ee] media decode failed · id:', message.messageId, error);
      }
      return null;
    }
  }, [message.bodyText, message.messageId]);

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

  // 답장 말풍선은 목업 폭(78%)으로 고정 — `bubbleColumnWidthStyle` 주석 참고.
  const replyFixed = replyBody.quote !== null && !bareVeil;
  const { width: viewportWidth } = useWindowDimensions();
  // 시각은 묶음(같은 사람 · 같은 분)의 마지막 말풍선에만 — 카톡처럼(2026-10-23). 안읽음 인원과
  // 보내는 중 · 실패 상태는 말풍선마다 붙는다(`BubbleMetaColumn`).
  const metaTime = groupTail ? time : null;
  // 안읽은 인원 — **내 메시지든 남의 메시지든** 표시한다 (2026-08-17). 단톡방에서 "이 말을 아직
  // 몇 명이 안 봤나" 는 누가 썼든 같은 정보다. `unreadReadersFor` 는 발신자를 빼고 세므로 남의
  // 메시지에도 그대로 맞고, 0 이면 배지 자체가 안 그려진다.
  const meta = (
    <BubbleMetaColumn
      time={metaTime}
      status={message.status}
      side={mine ? 'left' : 'right'}
      edited={edited}
    >
      <UnreadCountBadge count={unreadReaders} />
    </BubbleMetaColumn>
  );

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
        onPress={Keyboard.dismiss}
        onLongPress={onLongPress}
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
        {replyBody.quote !== null && !bareVeil && !isBroken ? (
          <ReplyQuoteBlock
            quote={replyBody.quote}
            mine={mine}
            // 원래 메시지가 사라진 댓글의 인용은 갈 곳이 없다 — 누르지 못하게 한다(`quoteMissing`).
            {...(onPressQuote && !quoteMissing && { onPress: onPressQuote })}
            onLongPress={onLongPress}
            authorLabel={resolveName(replyBody.quote.senderId)}
            missing={quoteMissing}
            veiled={quoteVeiled}
          />
        ) : null}
        {/* '눌러서 보기' 는 말풍선 내용 전체를 감싼다 — 예전엔 `BubbleBody` 안에서만
            걸려서 사진·문서·대용량 동영상은 정책을 켜도 그대로 보였다. */}
        {/* ⚠️ `onLongPress` 는 세 자식 모두에 forward 한다 (1:1 과 동일). 미디어·대용량
            동영상·카드 말풍선은 **자체 Pressable** 이 터치 responder 를 가져가므로,
            바깥 버블 Pressable 의 onLongPress 만으로는 공감/삭제 메뉴를 열 수 없다 —
            그룹만 이 forward 가 빠져 텍스트 말풍선에서만 롱프레스가 동작했다. */}
        {/* 라임이가 이 메시지를 근거로 말할 때 라임색 테두리(AI 를 켠 방에서만 켜진다). 일반 보호로 가린 글은
            라임이가 읽지 않으므로 근거가 될 수 없다 — 테두리도 달지 않는다. */}
        {isLocked || isBroken ? null : (
          <LimeGlowFrame messageId={message.messageId} radius={BUBBLE_RADIUS} />
        )}
        {isLocked ? (
          // 가릴 내용 자체가 없다(작성자 모듈이 떨어져 있다) — `TapToReveal` 로 감싸면 열리는 척하는 탭만 생긴다.
          <VeilBlock mine={mine} testID={`normal-group-e2ee-locked-${message.messageId}`} />
        ) : isBroken ? (
          <Text
            style={[
              styles.body,
              mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
            ]}
            testID={`normal-group-e2ee-broken-${message.messageId}`}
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
            onLongPressRevealed={onLongPress}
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
                onLongPress={onLongPress}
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
                onLongPress={onLongPress}
                {...(media.filename !== undefined && { filename: media.filename })}
              />
            ) : game !== null ? (
              <GameCard
                game={game}
                mine={mine}
                senderName={mine ? translate('Me', '나') : resolveName(message.senderId)}
                {...(onPlayGame && { onPlay: onPlayGame })}
                onLongPress={onLongPress}
                testID={`normal-group-game-${message.messageId}`}
              />
            ) : sticker !== null ? (
              <StickerView
                sticker={sticker}
                senderId={message.senderId}
                onLongPress={onLongPress}
                testID={`normal-group-sticker-${message.messageId}`}
              />
            ) : (
              // hidden/onReveal 은 위 `TapToReveal` 이 가져갔다(이중으로 걸면 두 번 탭해야 한다).
              // text 는 TTL·답장 봉투를 벗긴 `replyBody.text` 다 — 날 bodyText 를 그리면
              // sentinel 이 그대로 보인다.
              <BubbleBody
                text={replyBody.text}
                linkify
                mine={mine}
                textStyle={[
                  styles.body,
                  mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                  emojiText,
                ]}
                onLongPress={onLongPress}
                // 발신자는 **봉투가 인증한 senderId** 를 그대로 넘긴다 — 카드 본문에
                // 적힌 값을 쓰면 보내는 쪽이 방장을 위조할 수 있다. 내가 그룹에 뿌린
                // 카드를 내가 탭하면 갈 상대가 하나로 좁혀지지 않으므로 훅이 안내로 막는다
                // (1:1 에서 내 카드를 탭하면 그 상대와의 방으로, 내가 방장으로 들어간다).
                onOpenSecretShortcut={(payload: SecretShortcutCardPayload) =>
                  onOpenSecretShortcut(payload, message.senderId)
                }
              />
            )}
          </TapToReveal>
        )}
        <View style={styles.metaRow}>
          {/* 묶음은 실패한 칸마다 그리드가 재시도를 띄운다. */}
          {canRetry && albumMembers === undefined ? (
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel={t('Retry', '재시도')}
              testID={`normal-group-e2ee-retry-${message.messageId}`}
              style={styles.retryButton}
            >
              <Text style={styles.retryLabel}>{t('Retry', '재시도')}</Text>
            </Pressable>
          ) : null}
        </View>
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
        testID={`normal-group-e2ee-bubble-${message.messageId}`}
      >
        {mine ? (
          <>
            {/* 목업: 내 말풍선의 시각은 말풍선 **왼쪽 바깥** 바닥에 선다(묶음 끝에만). */}
            {meta}
            {column}
          </>
        ) : (
          <>
            {/* senderId 는 그대로 넘긴다 — 아바타 배경색 seed 와 testID 가 계정 기준이어야
                닉네임을 바꿔도 색이 튀지 않는다. 이니셜만 표시 이름에서 뽑는다. */}
            <ChatBubbleAvatar
              senderId={message.senderId}
              senderLabel={senderName}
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
                    label={senderName}
                    owner={senderIsOwner}
                    maxWidth={bubbleColumnMaxWidth(viewportWidth, replyFixed)}
                  />
                ) : null
              }
              meta={meta}
            >
              {column}
            </TheirBubbleStack>
          </>
        )}
      </View>
      <ReactionRow
        hidden={hideBody}
        reactions={reactions}
        selfId={selfId}
        mine={mine}
        onToggle={onToggleReaction}
        nameOf={resolveName}
      />
      {onOpenComments ? (
        <CommentChip
          count={commentCount}
          failed={commentFailed}
          mine={mine}
          onPress={onOpenComments}
          testID={`normal-group-comments-${message.messageId}`}
        />
      ) : null}
    </>
  );
}

function viewableAsFailed(status: string): boolean {
  return status === (NORMAL_MESSAGE_STATUS.failed as unknown as NormalMessageStatus);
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
  // 푸터 알약 안의 추가 버튼(멤버 초대) — 첨부/전송 아이콘 버튼과 같은 사각 히트영역.
  // 입력칸의 다른 아이콘 버튼과 같은 24×24(Figma 2537:15667) — 더 크면 바 높이가 44 를 넘는다.
  composerExtra: {
    width: COMPOSER_CONTROL_HEIGHT,
    height: COMPOSER_CONTROL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
