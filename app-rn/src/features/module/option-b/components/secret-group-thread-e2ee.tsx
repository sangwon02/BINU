import { useRouter } from 'expo-router';
import { copyableTextOf } from '@/features/chats/message-edit';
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
import { usePostSignal } from '@/api/hooks/useMessages';
import type { MediaBody } from '@/crypto/normal/media';
import { INLINE_MEDIA_MAX_BYTES, MEDIA_MAX_SIZE } from '@/crypto/normal/media/media';
import { describeMediaSendFailure } from '@/features/media/media-failure-message';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import {
  MEDIA_FILE_KIND,
  mediaBubbleLabel,
  mediaFileKindOf,
} from '@/features/media/media-file-naming';
import {
  runVideoBatch,
  type AttachAlert,
  type VideoBatchTurn,
  confirmAttachSend,
  sendBatchedFile,
} from '@/features/chats/attach-actions-model';
import {
  pickNormalVideoRefs,
  previewWithinWait,
  type PickedFile,
  type PickedVideoRef,
} from '@/features/media/normal-media-picker';
import { useSecretPlaintextCache } from '@/features/media/secret-plaintext-cache';
import { readPickedBytes } from '@/features/media/read-picked-bytes';
import { SECRET_GROUP_CHAT_CAPTURE_TAG } from '@/features/media/screen-capture-guard';
import { useScreenCaptureGuard } from '@/features/media/use-screen-capture-guard';
import { AttachSheet } from '@/features/chats/components/attach-sheet';
import {
  encodeReplyBodyText,
  isReplyBodyText,
  type ReplyQuoteWire,
} from '@/features/chats/normal-reply-body-codec';
import { toBase64 } from '@/crypto/encoding';
import { aeadEncrypt } from '@/crypto/normal/primitives/aead';
import { randomBytes } from '@/crypto/normal/primitives/random';
import { useGroupKAuthorSessionStore } from '../group-kauthor-session-store';
import { quoteFromMessage, resolveReplyBody } from '@/features/chats/reply-view-model';
import { chatDraftKey, useChatDraft } from '@/features/chats/chat-draft-store';
import {
  buildFriendCardBodyFromSummary,
  parseBubblePayload,
  type SecretShortcutCardPayload,
} from '@/features/chats/chat-card';
import { useSecretShortcut } from '@/features/chats/use-secret-shortcut';
import { FriendCardModal } from '@/features/chats/components/friend-card-modal';
import { FriendSharePicker } from '@/features/chats/components/friend-share-picker';
import { ReplyComposerBar, ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { SwipeToReply } from '@/features/chats/components/swipe-to-reply';
import { DisappearTimerButton } from '@/features/chats/components/disappear-timer-button';
import { ComposerBar } from '@/features/chats/components/composer-bar';
import { useInviteRequestStore, type InvitePerson } from '@/features/chats/invite-request-store';
import { COMPOSER_CONTROL_HEIGHT } from '@/features/chats/composer-metrics';
import {
  BubbleMetaColumn,
  BubbleSenderName,
  TheirBubbleStack,
  ThreadDateDivider,
  ThreadEmptyState,
} from '@/features/chats/components/thread-chrome';
import { TypingIndicator } from '@/features/chats/components/typing-indicator';
import { typingKey, useTypingSender } from '@/features/chats/typing';
import { dateDividerLabel, shouldShowDateDivider } from '@/features/chats/chat-date-separators';
import type { DisappearPreset } from '@/features/chats/disappear-presets';
import { encodeTtlBodyText, stripTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { scheduleTtlDelete, startTtlForRead } from '@/features/chats/ttl-schedule';
import { BubbleBody } from '@/features/chats/components/bubble-body';
import { ChatBubbleAvatar } from '@/features/chats/components/chat-bubble-avatar';
import { buildThreadNoticeRows, type ThreadNoticeRow } from '@/features/chats/thread-notice-rows';
import { ChatRoomHeader } from '@/features/chats/components/chat-room-header';
import { TRANSLATE_ROOM_KIND, translateRoomKey } from '@/features/translate/translate-store';
import { TranslateMenu } from '@/features/translate/translate-menu';
import { useRoomTranslate } from '@/features/translate/use-room-translate';
import { TranslateRoomContext } from '@/features/translate/use-translated-text';
import { ScreenLockCover } from '@/features/chats/components/screen-lock-cover';
import {
  canShowLargeVideo,
  LargeVideoViewerHost,
} from '@/features/chats/components/large-video-viewer-host';
import {
  BARE_VEIL_BUBBLE,
  TapToReveal,
  VeilBlock,
} from '@/features/chats/components/tap-to-reveal';
import { ChatRoomSearchBar } from '@/features/chats/components/chat-room-search-bar';
import { sendInviteNotice } from '@/features/chats/invite-notice-signal';
import {
  inviteNoticeText,
  systemNoticeDisplayText,
  useSystemNoticeStore,
} from '@/features/chats/system-notice-store';
import { useRoomSearch, useScrollToSearchHit } from '@/features/chats/use-room-search';
import { notifyQuoteMissing, useMessageJump } from '@/features/chats/use-message-jump';
import { useNewMessageNotice } from '@/features/chats/use-new-message-notice';
import { useScrollToLatestOnOwnSend } from '@/features/chats/use-scroll-to-latest-on-own-send';
import { NewMessageNotice } from '@/features/chats/components/new-message-notice';
import { useTapToReveal } from '@/features/chats/use-tap-to-reveal';
import { translate, useT } from '@/features/i18n/language-store';
import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { UnreadCountBadge } from '@/features/chats/components/unread-count-badge';
import { ReactionRow } from '@/features/chats/components/reaction-row';
import { SignalMessageActionMenu } from '@/features/chats/components/signal-message-action-menu';
import {
  useReactionToggler,
  useReactionsFor,
  useToggleReaction,
} from '@/features/chats/use-message-reactions';
import { summarize, type ReactionEmoji } from '@/features/chats/reactions';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import { ThreadOlderSkeleton } from '@/features/chats/components/thread-older-skeleton';
import { sameThreadRowProps } from '@/features/chats/thread-row-memo';
import { EdgeSwipeBack } from '@/features/chats/components/edge-swipe-back';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useOnlineResolver } from '@/features/friends/use-online-resolver';
import { displayName } from '@/features/friends/friends-model';
import { useRoomDisplayName } from '@/features/friends/use-display-name';
import { UiIcon } from '@/components/icons/ui-icons';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { redesignColors } from '@/theme/redesign';
import { queryClient } from '@/lib/query-client';
import { useAuthStore } from '@/store/auth-store';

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
} from '@/features/chats/bubble-metrics';
import {
  formatNormalMessageTime,
  isMineNormal,
  isBubbleGroupHead,
  isBubbleGroupTail,
  showsBubbleAvatar,
  NORMAL_MESSAGE_STATUS,
  type NormalMessageStatus,
} from '@/features/chats/normal-chat-model';
import { toConversationRow } from '@/features/chats/chats-model';
import { canManageGroup } from '@/features/chats/group-model';
import { isRoomOwnerSender } from '@/features/chats/secret-room-owner';
import type { NormalGroupMessage } from '@/features/chats/normal-group-message-db';
import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdBytesToHex,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
import { NormalGroupInviteError } from '@/features/chats/normal-group-lifecycle-client';
import { MEDIA_ALBUM_KIND, MEDIA_ALBUM_MAX, newMediaAlbumId } from '@/features/chats/media-album';
import { isEpochGroupId } from '@/crypto/group/group-identity';
import { beginEpochMediaPicker } from '@/features/chats/epoch/epoch-media-picker-lease';
import { getGroupEpochChat } from '@/features/chats/epoch/use-epoch-conversation';
import { useAttachActions } from '@/features/chats/use-attach-actions';
import { playSendSound } from '@/features/chats/send-sound';
import { useRoomPolicy } from '@/features/chats/use-room-policy';
import { useDisappearOnSend } from '@/features/chats/disappearing-messages';
import {
  latestTimestamp,
  peerMessagesOf,
  useReadReceipts,
} from '@/features/chats/use-read-receipts';
import { useNormalMediaSend } from '@/features/chats/use-normal-media-send';
import { useNormalLargeVideoSend } from '@/features/chats/use-normal-large-video-send';
import { mediaSendScope } from '@/features/media/media-progress-store';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';

import { LargeVideoBubble } from '@/features/chats/components/large-video-bubble';
import { MediaSendProgressCard } from '@/features/chats/components/media-send-progress';
import { NormalMediaMessageBubble } from '@/features/chats/components/normal-media-message-bubble';
import { collapseMediaAlbums, type MediaAlbumTag } from '@/features/chats/media-album';
import { useRoomPhotoViewer } from '@/features/chats/use-room-photo-viewer';

import { useCopresenceStore } from '@/features/chats/copresence-lock-store';

import { useSecretGroup } from '../use-secret-group';
import { useRoomKAuthorPresence } from '../use-room-presence';
import {
  SecretAlbumBubble,
  SecretAlbumModal,
  secretAlbumItems,
  secretRoomPhotos,
  type SecretOpenMedia,
  canGroupSecretBundle,
  isSecretPhotoAlbum,
} from './secret-album-modal';
import { SecretBundleBubble } from './secret-bundle-bubble';
import { SecretMediaModal } from './secret-media-modal';
import { SecretChatFileViewer } from './secret-chat-file-viewer';
import { ChatFilesModal } from '@/features/chats/components/chat-files-modal';
import { collectChatFiles, type ChatFileItem } from '@/features/chats/chat-files-model';
import { secretSendFailureMessage } from '../secret-send-failure-message';
import { useExitOnBlast } from '@/features/chats/use-exit-on-blast';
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
import { dsColor } from '@/theme/design-system';

/**
 * 전송 실패 문구 — 텍스트·카드·대용량 동영상이 **같은 말**을 하도록 한 군데 모은다
 * (비밀 1:1 과 같은 규율 · 같은 문구).
 *
 * `useSecretGroup` 의 파이프라인 미준비 fallback(`noopSendMessage`)은 throw 가 아니라
 * **빈 messageId('')를 정상 반환**한다 — 재로그인 크립토 재부팅·vault 미오픈에서 실제로
 * 타는 경로다. 검사하지 않으면 텍스트·카드·2GB 대용량 동영상이 사용자에게 아무 표시
 * 없이 증발한다(입력창은 이미 비워진 뒤다).
 */
// 문구는 알림을 띄우는 순간의 언어로 고른다(모듈 로드 시점에 고정하지 않는다).
const sendFailTitle = () => translate('Send Failed', '전송 실패');
/** 파이프라인 미준비(noop fallback) — 빈 messageId 로만 드러난다. */
const sendFailNotReady = () =>
  translate(
    'The secure channel isn’t ready yet. Please try sending again in a moment.',
    '보안 채널이 아직 준비되지 않았습니다. 잠시 후 다시 보내 주세요.',
  );
/** 이전 첨부가 아직 올라가는 중. */
const attachBusyMessage = () =>
  translate(
    'The previous file is still being sent. Please try again in a moment.',
    '이전 파일을 아직 보내는 중입니다. 잠시 후 다시 시도해 주세요.',
  );

/**
 * SecretE2eeGroupThread · Option B · 비밀 그룹 채팅 UI.
 * `NormalGroupThreadE2ee` 와 · 동일 UX · Signal Sender Keys 재사용. useSecretGroup
 * · vault sessionStore + prekeyStore 소비.
 */
export function SecretE2eeGroupThread({ conversationId }: { conversationId: string }) {
  const t = useT();
  const myColors = useMyBubbleColors();
  // FLAG_SECURE parity: block screenshots/recording while the secret group
  // E2EE thread is focused. Android fully prevents capture; iOS can only
  // DETECT a screenshot after the fact (expo-screen-capture limitation) — we
  // do not add the iOS listener here, matching legacy behavior. The shared
  // hook pairs prevent/allow via a distinct tag so a nested media viewer's
  // guard cannot release this room's block on blur.
  useScreenCaptureGuard(SECRET_GROUP_CHAT_CAPTURE_TAG);

  const router = useRouter();
  // 방장이 이 방을 폭파하면 스스로 나간다 — 전역 핸들러는 어느 방이 열려 있는지
  // 모르므로 표식만 남기고, 자기 id 를 아는 이 화면이 퇴장을 담당한다.
  useExitOnBlast(conversationId);
  const { composerBottomInset, keyboardLift } = useKeyboardLift();
  const username = useAuthStore((s) => s.username);
  // ⚠️ `inviteMember` 를 반드시 같이 꺼낸다. 훅은 예전부터 이걸 돌려주고 있었는데
  // 스레드가 구조분해조차 하지 않아, 방을 만든 뒤에는 앱 어디에도 사람을 더 부를
  // 수단이 없었다(설정 시트에도 없다). 파이프라인이 아니라 UI 배선이 빠진 구멍이다.
  const { messages, members, sendMessage, sendMediaMessage, retryMessage, markRead, inviteMember } =
    useSecretGroup(conversationId);
  // "내 메시지 잠금" 을 켠 방이면, 이 화면을 벗어나는 순간 멤버들 화면에서 내
  // 메시지가 잠긴다 (자석을 뗀 것과 같은 상태). 안 켠 방은 아무 일도 안 한다.
  //
  // 비밀 그룹에는 1:1 과 달리 서버 정책 행이 없다 (그룹 K_author 는 relay 축이라
  // peer_kauthor_meta 를 안 쓴다). 그래서 이 방의 잠금 설정은 로컬이 정본이다.
  const epochRoom = isEpochGroupId(conversationId);
  const lockOn = useCopresenceStore((s) => s.mine[conversationId] === true) && !epochRoom;
  const setMine = useCopresenceStore((s) => s.setMine);
  useRoomKAuthorPresence({
    roomId: conversationId,
    selfId: username,
    peers: members,
    enabled: !epochRoom,
  });
  const uploadScope = mediaSendScope(username, conversationId, true);
  const {
    uploading,
    sendMedia,
    readLastError,
    beginPreflight,
    cancelPreflight,
    progressKey: inlineSendKey,
  } = useNormalMediaSend(
    members,
    epochRoom
      ? {
          kind: 'epoch',
          conversationId,
          authorId: username,
          isOpen: () => getGroupEpochChat()?.isOpen(conversationId) ?? false,
        }
      : { kind: 'group', conversationId, authorId: username },
    uploadScope,
  );
  // 큰 동영상 — 암호화 %/업로드 % 를 여기서 받아 입력창 위에 띄운다 (다른 스레드와 동일).
  const largeVideoSend = useNormalLargeVideoSend(uploadScope);
  // 인라인·대용량 둘 중 살아 있는 전송의 진행률 키 (다른 스레드와 동일 규율).
  const sendProgressKey = inlineSendKey ?? largeVideoSend.progressKey ?? null;
  // `readFailureReason` 은 ref 기반이라 await 직후에 읽어도 최신값이다(state 였다면
  // 아직 갱신 전 null 이 잡혀 사유를 못 보여 준다).
  const { prepareLargeVideo, readFailureReason: readLargeVideoFailure } = largeVideoSend;
  // 헤더에 실제 방 이름. 예전엔 '🔒 비밀 단체 대화' 가 하드코딩이라 어느 방에 들어가도
  // 제목이 같아, 방이 여러 개면 어디에 있는지 화면만 보고는 구분할 수 없었다.
  // ⚠️ `useConversations()`(서버 목록)가 아니라 캐시까지 포함한 `useConversationList()`
  // 를 쓴다 — 서버 목록만 보면 오프라인에서 방을 못 찾아 제목이 폴백으로 돌아간다.
  // 비밀방은 특히 오프라인 진입이 잦다(1:1 스레드가 peer 해석에서 겪은 것과 같은 함정).
  const conversations = useConversationList();
  // 제목은 **목록과 같은 순수 함수**로 뽑는다(`toConversationRow`). 방 이름이 없는
  // 단톡방을 목록은 참여자 이름 나열로 보여 주는데, 헤더만 따로 `title` 하나만 보고
  // '비밀 단체 대화' 로 떨어뜨리면 같은 방이 목록에선 "user1, user2", 헤더에선
  // "비밀 단체 대화" 로 갈린다 — 어느 방에 들어와 있는지가 헤더에서 사라진다.
  const summary = useMemo(
    () => conversations.list.find((c) => c.conversation_id === conversationId),
    [conversations.list, conversationId],
  );
  // 방장 — 말풍선 "Owner" 표시용. 비밀 그룹도 서버에 방이 있어(`POST /conversations/group`)
  // `owner_username` 이 그대로 내려온다. 모르면 null 이고 그때는 표시를 안 그린다.
  const ownerUsername = summary?.owner_username ?? null;
  const ownedByMe =
    ownerUsername !== null && ownerUsername.toLowerCase() === username.toLowerCase();
  // 비밀 단톡 초대는 방장 · 부방장만 (2026-10-21). 서버도 같은 검사를 한다(`POST /members`
  // 가 sg_ 방은 owner · admin 만 받는다) — 버튼을 숨기는 건 눌러 봐야 실패하기 때문이다.
  // `my_role` 을 모르면(서버 행이 아직 없는 첫 진입 · 오프라인) 방장 이름으로만 판단한다.
  const canInvite = summary?.my_role != null ? canManageGroup(summary.my_role) : ownedByMe;
  // 자물쇠는 ChatRoomHeader 가 `isSecretRoom` 으로 아이콘을 그린다 — 제목 문자열에 🔒 이모지를
  // 또 붙이면 머리말에 자물쇠가 두 개 찍힌다(비밀 1:1 머리말 · 채팅 목록 행과 같은 규율).
  const roomTitle = useMemo(
    () =>
      summary === undefined
        ? t('Secret Group Chat', '비밀 단체 대화')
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
  // 공지 — 비밀 그룹도 서버에 방이 있어(`POST /conversations/group` · sg_ 접두)
  // 공지는 일반 그룹과 **같은 REST** 를 탄다. 공지가 없으면 자리를 차지하지 않는다.
  // 발신자 프로필 사진 — 친구 목록 캐시에서 푼다(친구가 아닌 멤버는 이니셜 폴백).
  const resolveAvatarUri = useAvatarResolver();
  // 아바타 모서리 배지 — 접속 중이면 라임. 사진과 **같은 축**(친구 캐시)을 본다.
  const resolveOnline = useOnlineResolver();
  // 발신자 이름 — 예전엔 말풍선이 `message.senderId`(계정 아이디)를 그대로 찍어서,
  // 화면에도 화면 캡처에도 멤버들의 실제 아이디가 노출됐다. 비밀방에서 특히 나쁘다.
  // ⚠️ 아바타 조회 키는 계속 senderId 다(`useAvatarResolver` 는 username 으로 찾는다).
  // 이름은 표시용일 뿐이라 두 값을 섞으면 아바타가 통째로 안 뜬다.
  // ⚠️ 훅은 **여기서만** 부른다 — 말풍선 안에서 부르면 그 스위트가
  // `QueryClientProvider` 없이 렌더되는 규율 때문에 통째로 죽는다. 풀어서 prop 으로 내린다.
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
  // 파일 모아보기 — 설정 시트의 줄에서 연다. 스레드 안 모달이라 비밀방 관문 안에 남는다.
  const [filesOpen, setFilesOpen] = useState(false);
  // 롱프레스로 잡은 메시지 — 공감/수정/삭제 메뉴 대상.
  const [actionTarget, setActionTarget] = useState<NormalGroupMessage | null>(null);
  // 말풍선 아래 반응 칩을 누르면 그 이모지로 내 반응을 추가/해제한다(2026-09-29 목업).
  // 롱프레스 시트와 같은 판정 · 같은 신호 축이다.
  const toggleReaction = useReactionToggler({
    conversationId,
    reactor: username,
    signalAxis: 'room',
  });
  // 스와이프로 잡은 답장 대상 · 친구 카드 모달 (다른 세 방과 같은 계약).
  const [replyTarget, setReplyTarget] = useState<ReplyQuoteWire | null>(null);
  const [friendCardOpen, setFriendCardOpen] = useState(false);
  // 채팅 게임 — 새 판(첨부 메뉴) 또는 받은 도전장에 도전. 열려 있을 때만 게임 화면을 띄운다.
  const [gameLaunch, setGameLaunch] = useState<GameLaunch | null>(null);
  // 고정된 함수 — 게임 화면(memo)이 대화방이 다시 그려질 때 함께 다시 그려지지 않게.
  const closeGame = useCallback(() => setGameLaunch(null), [setGameLaunch]);
  // 3초펑 — **이 한 통에만** 붙는 값. 보내고 나면 0 으로 되돌린다.
  const [ttlSec, setTtlSec] = useState<DisappearPreset>(0);
  // 방 정책 — 설정 시트에서 저장하던 값들을 실제로 소비한다.
  const policy = useRoomPolicy(conversationId);
  // 방 설정의 '사라지는 메시지' — 보낸 뒤 N 초에 양쪽에서 로컬 삭제.
  const disappearOnSend = useDisappearOnSend(conversationId, true);
  // 눌러서 보기: 공개된 메시지 id 집합. 방을 나가면 사라진다(다시 들어오면 다시 가려짐).
  const {
    revealedIds,
    reveal,
    hide: hideRevealed,
    clearAll: clearReveal,
    backgroundClearActive,
  } = useTapToReveal(policy.tapToRevealEnabled);
  // 카카오식 안읽은 인원 수 — 읽음 커서를 주고받아 메시지별로 남은 인원을 센다.
  // 라이브 스택은 서버 무저장 relay 라 서버 영수증이 없어서, 커서 시그널이 유일한 출처다.
  const unreadReadersFor = useReadReceipts({
    conversationId,
    currentUser: username,
    latestSeenTs: latestTimestamp(messages),
    peerMessages: peerMessagesOf(messages, username),
    sendReadReceipts: policy.readReceiptEnabled,
    expectedReaders: Math.max(0, members.length - 1),
  });

  const postSignal = usePostSignal();

  // 같은 시점에 이 방 미디어 평문(RAM)도 폐기한다 — 캐시 수명 = 방에 머무는 동안.
  useEffect(
    () => () => useSecretPlaintextCache.getState().clearConversation(conversationId),
    [conversationId],
  );

  // 인라인 미디어 Modal 뷰어 · 1:1 과 같은 컴포넌트 · room 축.
  const [openMedia, setOpenMedia] = useState<{
    body: MediaBody;
    messageIdBytes: Uint8Array;
    messageIdHex: string;
    senderId: string;
    filename?: string;
  } | null>(null);
  // 사진 묶음 뷰어 — 열 장 목록(고른 순서).
  const [openAlbum, setOpenAlbum] = useState<SecretOpenMedia[] | null>(null);

  const sorted = useMemo(() => sortByTs(messages), [messages]);
  const displayAll = useMemo(() => [...sorted].reverse(), [sorted]);
  // 여러 장 사진 묶음은 대표 행(가장 최신 장) 하나로 접는다 — 비밀방은 잠기지 않은 DRM
  // 사진만. 알림 행 · 검색 · 아바타/시각 묶음 판정이 전부 이 접힌 축 위에 선다.
  // 아직 안 읽은 옛 쪽이 남았는지 — 묶음 접기(쪽 경계에 걸린 묶음은 다음 쪽까지 미룬다)와
  // 위로 더 읽기가 같이 쓴다.
  const hasOlder = useSecretGroupMessageStore((s) => s.olderByGroup.get(conversationId) === true);
  const albums = useMemo(
    () => collapseMediaAlbums(displayAll, canGroupSecretBundle, { olderNotLoaded: hasOlder }),
    [displayAll, hasOlder],
  );
  const displayData = albums.rows;
  // 맨 아래 자리가 **미아 알림**(앵커 메시지가 목록에 없는 것)을 맡기 위한 집합.
  // 아무도 안 맡으면 나갔다는 줄이 조용히 사라진다.

  // 지금 화면 맨 아래(가장 최신) 말풍선. 내가 남기는 줄의 앵커는 **화면에서** 딴다 —
  // store 를 다시 뒤지면 정렬 규칙이 갈릴 여지가 생긴다. displayData 는 inverted 라
  // index 0 이 가장 최신이다. (렌더 중 ref 쓰기는 금지라 effect 로 옮겼다.)
  const displayDataRef = useRef(displayData);
  useEffect(() => {
    displayDataRef.current = displayData;
  }, [displayData]);
  const newestRenderedMessageTs = useCallback(
    () => displayDataRef.current[0]?.timestamp ?? null,
    [],
  );

  // 시스템 알림 자리는 `SystemNotice.sortTs`(알림이 생긴 순간의 마지막 메시지
  // timestamp)가 정한다 — 화면이 자리를 잡아 줄 필요가 없다. 예전에는 앵커 메시지
  // id 를 쓰느라 화면이 개입해야 했고, 그 보조 로직이 재진입 때 오작동해 멀쩡한
  // 줄까지 맨 아래로 끌어내렸다 (2026-09-27).
  const roomNotices = useSystemNoticeStore((s) => s.byRoom[conversationId]);
  // 내가 한 강퇴 · 초대 줄은 서버가 다시 보내 주지 않는다 — 저장해 둔 것을 되살린다.
  useEffect(() => {
    void useSystemNoticeStore.getState().restoreOwn(conversationId);
  }, [conversationId]);

  // 방 안 검색. 잠긴 행(K_author 회수)은 `chat-room-search-model` 이 알아서 제외한다.
  // ⚠️ 검색은 '눌러서 보기' 로 가려 둔 말풍선을 **열지 않는다** — 위치만 알려 준다.
  //    열어 버리면 검색창이 가림을 우회하는 통로가 된다.
  /**
   * 화면에 그릴 행들 — 메시지와 시스템 알림이 섞인 하나의 목록.
   *
   * `displayData` 는 최신순(index 0 = 가장 최신)이다. 알림은 자기 앵커 메시지보다
   * **더 최신**이므로 그 메시지 바로 앞에 넣는다. 앵커가 없는(아직 못 잡은) 알림은
   * 무엇보다 최신이므로 맨 앞에 둔다.
   */
  // 아직 안 읽은 옛 쪽이 남아 있으면 그보다 오래된 알림은 잠시 감춘다 — 안 그러면 읽은 구간
  // 맨 위에 몰려 붙었다가, 위로 올려 그 쪽을 읽으면 제자리로 내려간다.
  const oldestLoadedTs = hasOlder ? (displayData[displayData.length - 1]?.timestamp ?? null) : null;
  const visibleNotices = useMemo(
    () =>
      oldestLoadedTs === null || roomNotices === undefined
        ? roomNotices
        : roomNotices.filter((n) => n.sortTs >= oldestLoadedTs),
    [roomNotices, oldestLoadedTs],
  );
  const listRows = useMemo<ThreadRow[]>(
    () => buildThreadNoticeRows(displayData, visibleNotices),
    [displayData, visibleNotices],
  );

  /**
   * 검색은 `displayData`(메시지만) 인덱스를 돌려준다. 알림 행이 끼면서 자리가
   * 밀리므로 행 인덱스로 옮겨 준다 — 안 옮기면 검색이 엉뚱한 줄로 스크롤한다.
   */
  const messageRowIndex = useMemo(() => {
    const map: number[] = [];
    listRows.forEach((row, i) => {
      if (row.kind === 'msg') map.push(i);
    });
    return map;
  }, [listRows]);
  /**
   * 반대 방향 — 행 번호 → 메시지 번호(알림 행은 -1). 말풍선 묶음(이름 · 시각) · 날짜선은
   * **메시지** 이웃(`displayData[i ± 1]`)을 봐야 하는데, 목록이 넘겨 주는 번호는 알림이 낀 행
   * 번호라 알림보다 위의 말풍선은 엉뚱한 이웃(자기 자신 포함)을 봤다(2026-10-23).
   */
  const rowMessageIndex = useMemo(() => {
    let next = 0;
    return listRows.map((row) => (row.kind === 'msg' ? next++ : -1));
  }, [listRows]);

  const search = useRoomSearch(displayData);
  // 답장 인용을 누르면 원본으로 — 검색과 같은 스크롤 장치를 쓴다.
  const jump = useMessageJump(displayData);
  const listRef = useRef<FlatList<ThreadRow>>(null);
  // 대화 번역 — 기기 안에서만 옮기고, 번역문은 이 방 칸에만 메모리로 둔다(방을 나가면 버린다:
  // `clearRoomTranslations`). 가려진 말풍선은 본문을 그리지 않아 옮기지도 않는다.
  const translateKey = translateRoomKey(TRANSLATE_ROOM_KIND.secretGroup, conversationId);
  const roomTranslate = useRoomTranslate(translateKey);
  useScrollToLatestOnOwnSend(listRef, displayData[0], username);
  const newMessage = useNewMessageNotice(listRef, displayData[0], username);

  // 쪽 단위 읽기 (`message-page`) — 최근 쪽만 풀어 두고, 위로 올리면(inverted 라 목록 끝) 한 쪽씩
  // 더 푼다. 겹쳐 부르지 않게 한 번에 하나만.
  const loadingOlderRef = useRef(false);
  const loadOlder = useCallback(() => {
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    void useSecretGroupMessageStore
      .getState()
      .loadOlderGroup(conversationId)
      .catch(() => 0)
      .finally(() => {
        loadingOlderRef.current = false;
      });
  }, [conversationId]);
  // 사진 뷰어 — 묶음 경계를 넘어 전에 보낸 사진까지 옆으로 이어 본다. 목록에 없는 첨부(문서 ·
  // DRM 이 아닌 형식 · 보내는 중인 사진)는 예전처럼 한 장 · 그 묶음만 연다.
  const roomPhotos = useMemo(
    () =>
      secretRoomPhotos(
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
  const { tryOpen: tryOpenPhoto } = photoViewer;
  const openMediaInRoom = useCallback(
    (media: SecretOpenMedia) => {
      if (!tryOpenPhoto(media.messageIdHex)) setOpenMedia(media);
    },
    [tryOpenPhoto],
  );
  const openAlbumInRoom = useCallback(
    (items: SecretOpenMedia[]) => {
      if (!items.some((item) => tryOpenPhoto(item.messageIdHex))) setOpenAlbum(items);
    },
    [tryOpenPhoto],
  );
  // 방 안 검색은 예전처럼 방 전체에서 찾는다 — 검색을 여는 순간 남은 쪽까지 다 읽는다.
  useEffect(() => {
    if (!search.open || !hasOlder) return;
    void useSecretGroupMessageStore
      .getState()
      .loadEntireGroup(conversationId)
      .catch(() => undefined);
  }, [search.open, hasOlder, conversationId]);
  // 파일 모아보기도 방 전체에서 모은다 — 여는 순간 남은 쪽까지 다 읽는다(검색과 같은 규율).
  // 잠긴 행(K_author 부재)은 `collectChatFiles` 가 뺀다.
  // 실패하면 모아보기가 안내와 [다시 시도] 를 그린다 — 그래서 여기서 오류를 삼키지 않는다.
  const loadAllFiles = useCallback(
    () => useSecretGroupMessageStore.getState().loadEntireGroup(conversationId),
    [conversationId],
  );
  const chatFiles = useMemo<ChatFileItem[]>(
    () => (filesOpen ? collectChatFiles(messages, username) : []),
    [filesOpen, messages, username],
  );
  // 방을 나가면 최근 쪽만 남기고 푼 평문을 메모리에서 내린다 — 다음에 열 때도 한 쪽부터.
  useEffect(
    () => () => useSecretGroupMessageStore.getState().releaseOlderGroup(conversationId),
    [conversationId],
  );
  // 답장 인용 이동이 있으면 그것, 없으면 검색 결과.
  const scrollMessageIndex = jump.targetIndex ?? search.targetIndex;
  const { onScrollToIndexFailed } = useScrollToSearchHit(
    listRef,
    // 알림 행이 끼어 자리가 밀리므로 메시지 인덱스 → 행 인덱스로 옮긴다.
    scrollMessageIndex === null ? null : (messageRowIndex[scrollMessageIndex] ?? null),
    search.scrollNonce + jump.nonce,
  );

  useEffect(() => {
    markRead();
    // 3초펑 · 받는 쪽 카운트는 **여기서** 시작한다. 받은 순간이 아니라 방을 열어
    // 읽은 순간부터여야 안 읽고 있는 사이에 사라지지 않는다. 그룹의 "각자 읽은
    // 시점" 도 이걸로 자동 만족된다 — 각자 자기 폰에서 자기가 연 때부터 센다.
    startTtlForRead(conversationId);
  }, [conversationId, messages.length, markRead]);

  // 방을 나갈 때 대화 목록 무효화 — 읽음이 목록 배지에 반영되게. 배지는
  // `Math.max(서버 unread_count, 로컬)` 이라 서버 요약을 다시 받지 않으면 읽기 전
  // 숫자가 그대로 남는다. 레거시 스레드엔 있던 배선인데 E2EE 컷오버 때 빠졌다.
  useEffect(() => () => void queryClient.invalidateQueries({ queryKey: ['conversations'] }), []);

  // 보내지 않은 글은 방을 나갔다 들어와도 남는다 — 방별 임시 저장(`chat-draft-store`).
  const [inputText, setInputText] = useChatDraft(chatDraftKey('secret-group', conversationId));
  // '작성 중' 표시(2026-10-30) — 쓰는 동안 나를 뺀 멤버에게 알린다(비밀 규칙 게이트 · 글자는 없다).
  useTypingSender(
    {
      peers: members.filter((m) => m.toLowerCase() !== username.toLowerCase()),
      conversationId,
      secret: true,
    },
    inputText,
  );

  // 입력창이 넘겨 준 글(`sendText`)을 보낸다 — iOS 는 조합 중인 한글을 확정한 실제 글이라
  // state(`inputText`)보다 정확하다(`ComposerBar` · `text-composition`).
  const handleSend = useCallback(
    async (sendText?: string) => {
      const text = (sendText ?? inputText).trim();
      if (!text) return;
      setInputText('');
      const replied = replyTarget === null ? text : encodeReplyBodyText(replyTarget, text);
      // 타이머는 **가장 바깥**이다 — 답장·미디어 봉투를 감싸므로 받는 쪽이 껍질을
      // 벗기면 기존 코덱이 아는 그대로가 남는다.
      const wire = encodeTtlBodyText(ttlSec, replied);
      const sentTtl = ttlSec;
      setReplyTarget(null);
      setTtlSec(0); // 다음 메시지는 기본이 '끄기' — 실수로 계속 사라지지 않게.
      // 낙관적 버블조차 안 남는 실패(파이프라인 미준비 · DAO 봉인 실패)에서 쓰는 복구.
      // 입력창을 이미 비운 뒤라 이걸 안 하면 사용자가 친 글이 통째로 증발한다 (1:1 과
      // 같은 규율). 답장 대상·⏱ 타이머도 함께 되돌린다 — 이미 지운 뒤다.
      const restoreComposer = () => {
        setInputText(text);
        if (replyTarget !== null) setReplyTarget(replyTarget);
        if (sentTtl > 0) setTtlSec(sentTtl);
      };
      try {
        const sentId = await sendMessage(wire);
        // 빈 id = 파이프라인 미준비 fallback(`noopSendMessage`). throw 가 아니라서
        // 여기까지 성공처럼 흘러오는데, 실제로는 아무것도 안 나갔고 낙관적 버블도
        // 없다. TTL·자동삭제 등록 **전에** 끊는다 — 빈 id 로 등록하면 안 된다.
        if (sentId.length === 0) {
          restoreComposer();
          Alert.alert(sendFailTitle(), sendFailNotReady());
          return;
        }
        // 보낸 쪽은 **보낸 순간부터** 센다 (받는 쪽은 자기가 읽은 순간부터).
        scheduleTtlDelete(conversationId, sentId, sentTtl);
        disappearOnSend(sentId, policy.disappearAfterSec);
      } catch (error) {
        // 1:1 과 같은 규율 — 실패는 반드시 보인다. 예전엔 `__DEV__` 안에서만 로그를
        // 찍어서 **릴리스 빌드에서는 완전히 무음**이었다. 모듈이 빠진 상태로 보내면
        // 사용자 눈에는 아무 일도 안 일어난다 (2026-08-06 실기기 · 1:1 에서 같은
        // 증상으로 원인 찾는 데 logcat 을 뒤져야 했다). 여기까지 예외가 올라온 건
        // 낙관적 insert 자체가 실패했다는 뜻이라 실패 버블도 없다 — 입력을 되돌린다.
        console.warn('[secret-group-e2ee] sendMessage failed', error);
        restoreComposer();
        Alert.alert(sendFailTitle(), secretSendFailureMessage(error));
      }
      // disappearOnSend · policy 누락 시 stale closure 로 옛 타이머 값이 쓰인다.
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

  // 이모티콘 · 게임 도전장 — 본문(태그 + 이름표)을 글 메시지와 **같은 길**로 보낸다(Sender Keys +
  // K_author 봉인 · 3초펑 타이머). 답장 인용은 싣지 않는다 — 고른 답장 대상과 입력창의 글은 다음
  // 글에 그대로 남는다. 실패 알림은 `handleSend` 와 같은 규율(빈 id = 파이프라인 미준비).
  const sendStickerBody = useCallback(
    async (body: string) => {
      const wire = encodeTtlBodyText(ttlSec, body);
      const sentTtl = ttlSec;
      setTtlSec(0);
      try {
        const sentId = await sendMessage(wire);
        // 빈 id 로 TTL·자동삭제를 등록하면 안 된다 — `handleSend` 의 같은 자리 주석.
        if (sentId.length === 0) {
          if (sentTtl > 0) setTtlSec(sentTtl);
          Alert.alert(sendFailTitle(), sendFailNotReady());
          return;
        }
        scheduleTtlDelete(conversationId, sentId, sentTtl);
        disappearOnSend(sentId, policy.disappearAfterSec);
      } catch (error) {
        console.warn('[secret-group-e2ee] sticker send failed', error);
        if (sentTtl > 0) setTtlSec(sentTtl);
        Alert.alert(sendFailTitle(), secretSendFailureMessage(error));
      }
    },
    [ttlSec, sendMessage, conversationId, disappearOnSend, policy.disappearAfterSec],
  );
  const sticker = useStickerComposer(sendStickerBody);

  // 첨부 잠금 조건. `uploading` 은 **인라인 경로 state 뿐**이라, 2GB 대용량 업로드가
  // 도는 동안에는 계속 false 였다 — `+` 가 멀쩡히 눌리고 `sendVideo` 재진입이 가능했다.
  // 대용량 진행률(`largeVideoSend.progress`)이 살아 있는 동안에도 같이 잠근다.
  const attachBusy = uploading || largeVideoSend.progress !== null;

  // 첨부 — 봉인/업로드/전송 한 묶음. 첨부 메뉴의 사진 · 동영상 · 문서가 모두 이 경로를 탄다.
  //
  // ⚠️ 반드시 `uploaded.messageId` 를 그대로 쓴다. sendMedia 가 mediaSeal AD 에 이미
  // 그 값을 심었으므로, 새 id 를 만들면 봉투와 AD 가 어긋나 아무도 못 연다.
  const sendPickedFile = useCallback(
    async (picked: PickedFile, album?: MediaAlbumTag, say: AttachAlert = Alert.alert) => {
      // 여러 장이면 알림 대신 throw — 묶음 전송이 모아서 한 번만 알린다(`runAttachImages`).
      if (attachBusy) {
        // 조용한 return 이면 사용자는 "눌러도 아무 일이 없다" 만 겪는다.
        if (album) throw new Error(attachBusyMessage());
        say(translate('Attaching', '첨부 중'), attachBusyMessage());
        return;
      }
      const uploaded = await sendMedia(picked);
      if (uploaded === null) {
        const reason = describeMediaSendFailure(readLastError());
        if (album) throw new Error(reason);
        say(translate('Attachment Failed', '첨부 실패'), reason);
        return;
      }
      // 원본 파일명을 봉투에 실어야 수신측 문서 버블이 이름을 그린다(1:1 과 같은 규율).
      await sendMediaMessage({
        mediaBody: uploaded.mediaBody,
        messageId: uploaded.messageId,
        ...(uploaded.fileName !== undefined && { filename: uploaded.fileName }),
        ...(album !== undefined && { album }),
      });
      // 미디어도 텍스트와 동일하게 방 설정 '사라지는 메시지' 를 따른다 (비밀 1:1 과
      // 같은 규율 · 2026-08-06 패리티). row id = outer messageId 의 hex.
      disappearOnSend(messageIdBytesToHex(uploaded.messageId), policy.disappearAfterSec);
    },
    [
      attachBusy,
      sendMedia,
      readLastError,
      sendMediaMessage,
      disappearOnSend,
      policy.disappearAfterSec,
    ],
  );

  // 카드(연락처 등)는 본문 sentinel 이라 텍스트 경로 그대로.
  //
  // ⚠️ 실패를 반드시 알린다 (비밀 1:1 과 같은 규율). 이 경로를 타는 것이 연락처 ·
  // 친구 공유 · **대용량 동영상**이라, 검사 없이는 사용자가 2GB 짜리 영상을 암호화·
  // 업로드까지 다 끝내고도 아무 일 없이 화면이 돌아오는 것만 겪는다. 호출부가
  // `void sendCardBody(...)` 라 throw 를 여기서 안 잡으면 unhandled rejection 이다.
  // (입력창이 없는 경로라 복원할 것은 없다.)
  const sendCardBody = useCallback(
    async (body: string) => {
      try {
        const sentId = await sendMessage(body);
        if (sentId.length === 0) {
          Alert.alert(sendFailTitle(), sendFailNotReady());
        }
      } catch (error) {
        console.warn('[secret-group-e2ee] sendCardBody failed', error);
        Alert.alert(sendFailTitle(), secretSendFailureMessage(error));
      }
    },
    [sendMessage],
  );

  // 동영상 — 작은 건 기존 인라인 경로 그대로, 큰 건 청크 암호화·업로드 경로
  // (2026-08-06 · 4 방 유형 패리티). media_ref 봉투(파일키 포함)는 텍스트 경로로
  // 나가므로 Sender Keys + K_author 봉인을 자동으로 받는다. 서버 인가는 sg_ 방
  // RoomMember 축 그대로 — 서버가 보는 건 블롭 암호문과 봉투 암호문뿐이라 비밀방의
  // 전제(서버는 내용을 모른다)는 그대로다.
  const sendOneVideo = useCallback(
    async (picked: PickedVideoRef, turn: VideoBatchTurn) => {
      const { sound, say, album } = turn;
      // 인라인(파일 전체를 메모리에 올리는 길)은 힙이 버티는 크기까지만 —
      // 넘으면 아래 스트리밍 경로(`media_ref`)로 간다. 예전엔 여기가
      // `MEDIA_MAX_SIZE.video`(200MiB)라 큰 동영상이 인라인으로 새어
      // OOM 으로 죽었다(2026-09-02 노트8 · 377MB).
      if (picked.size > 0 && picked.size <= INLINE_MEDIA_MAX_BYTES) {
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
          say(sendFailTitle(), translate('Couldn’t read the video.', '동영상을 읽지 못했어요.'));
          return;
        }
        // ⚠️ `fileName` 을 빠뜨리지 마라. 픽커(`pickNormalVideoRef`)는 이름을 이미 들고
        // 있고(`name`), `useNormalMediaSend` 는 `picked.fileName` 이 있을 때만 결과에
        // 실어 준다. 여기서 안 넘기면 봉투의 filename 칸이 비어 수신측이 MIME 추측으로
        // 이름을 만들어 낸다 — 문서가 `.bin` 으로 떨어지던 것과 정확히 같은 계열의 구멍이고,
        // 대용량 경로는 `media_ref` 카드에 이름을 싣기 때문에 **작은 동영상에서만** 났다.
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
      const bodyTask = prepareLargeVideo(
        conversationId,
        picked,
        album === undefined ? undefined : { album },
      );
      if (sound) playSendSound();
      const body = await bodyTask;
      if (body === null) {
        // 사유가 있으면 그대로 보여 준다 — "저장공간이 부족해요…" · "최대 2GB…" 처럼
        // 사용자가 **할 수 있는 게 있는** 안내가, 뭉뚱그린 기본 문구보다 낫다.
        say(
          sendFailTitle(),
          readLargeVideoFailure() ??
            translate('Couldn’t send the video.', '동영상을 보내지 못했어요.'),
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

  const { attachOpen, openAttach, closeAttach, attachOptions } = useAttachActions({
    protectWithDrm: true,
    ...(epochRoom && { beginPickerLease: beginEpochMediaPicker }),
    sendPickedFile,
    sendBody: sendCardBody,
    sendVideo,
    onOpenFriendCard: () => setFriendCardOpen(true),
    onOpenGame: () => setGameLaunch({ mode: 'new' }),
    // 비밀방 안에서 '비밀채팅 바로가기' 는 의미가 없다 — 카드 본문을 만드는 쪽을 안
    // 넘기면 항목 자체가 뜨지 않는다.
  });

  // 받은 '비밀채팅 바로가기' 카드 탭 — 봉투가 인증한 **카드 발신자**와의 비밀 1:1 로
  // 이동한다. 보내는 쪽(buildCardBody)은 위처럼 계속 막지만, 받는 쪽은 다르다:
  // 일반방에서 온 카드가 전달돼 올 수 있으므로 탭은 살린다 (비밀 1:1 과 같은 규율).
  // 그룹엔 단일 peer 가 없으므로 인자는 null. ⚠️ `open` 은 이 값을 threadPeer 로 써서
  // **내가 보낸 카드**의 목적지를 정한다 — 그룹은 상대가 여럿이라 정할 수 없어 안내로
  // 막힌다. 대표 peer 를 넣으면 엉뚱한 1:1 로 들어가니 null 을 유지할 것.
  // (상대가 보낸 카드는 봉투가 인증한 발신자가 축이라 threadPeer 와 무관하다.)
  const { open: openSecretShortcut } = useSecretShortcut(null);

  // 롱프레스 → 공감/수정/삭제 메뉴. 잠긴(K_author 회수) 메시지 **만** skip — 본문을
  // 못 읽는 행은 재봉인(수정)도 인용(답장)도 성립하지 않는다 (1:1 handleLongPress 와
  // 같은 규율).
  const handleLongPress = useCallback((msg: NormalGroupMessage) => {
    if (msg.lockedByAuthorId !== undefined) return;
    setActionTarget(msg);
  }, []);

  // ── 멤버 초대 ──────────────────────────────────────────────────────────────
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
            translate(`Invited ${label}.`, `${label} 님을 초대했어요.`),
          );
          return true;
        } else {
          say(keyDistributionFailedTitle(), keyDistributionRetryMessage(label));
        }
      } catch (error) {
        // 개발자용 원문(`error.message`)은 화면에 올리지 않는다. 예전엔 그대로 띄워서
        // "no sender chain for group sg-a" 같은 문장이 사용자에게 갔다 — 무슨 일이
        // 났는지도, 다음에 뭘 해야 하는지도 알 수 없는 문구다. 원문은 개발 로그로만.
        if (__DEV__) {
          console.warn('[secret-group-e2ee] inviteMember failed', error);
        }
        // 2단계 연산이라 실패를 한 덩어리로 알리면 안 된다: ②③ 에서 던졌으면 그
        // 사람은 **이미 서버 방 멤버**인데 키만 없다. 여기서 "초대 실패" 라고 하면
        // 사용자는 안 들어갔다고 믿고, 실제로는 아무 메시지도 못 읽는 유령 멤버가 남는다.
        const stage = error instanceof NormalGroupInviteError ? error.stage : null;
        if (stage === 'key-distribution') {
          say(keyDistributionFailedTitle(), keyDistributionRetryMessage(label));
        } else if (stage === 'not-ready') {
          say(
            translate('Can’t Invite Yet', '아직 초대할 수 없어요'),
            translate(
              `This chat’s encryption key isn’t ready yet, so ${label} couldn’t be invited. Try again after a message has been exchanged.`,
              `이 방의 암호 키가 아직 준비되지 않아 ${label} 님을 초대하지 못했어요. 대화가 한 번 오간 뒤 다시 시도해 주세요.`,
            ),
          );
        } else {
          say(
            translate('Invite Failed', '초대 실패'),
            translate(
              `Couldn’t invite ${label}. Check your network and try again.`,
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
    if (!inviteRequested || !canInvite || inviting) return;
    const people = useInviteRequestStore.getState().consume(conversationId);
    // 다음 틱에 — 초대는 상태(초대 중 표시)를 바꾸므로 effect 본문에서 바로 돌리지 않는다.
    if (people !== null && people.length > 0) queueMicrotask(() => void inviteBatch(people));
  }, [inviteRequested, canInvite, inviting, conversationId, inviteBatch]);

  /** 나에게만 삭제 — 내 기기의 봉인 행만 지운다. */
  const handleDeleteSelf = useCallback(
    async (msg: NormalGroupMessage) => {
      try {
        await useSecretGroupMessageStore.getState().deleteMessage(conversationId, msg.messageId);
      } catch (err) {
        if (__DEV__) console.warn('[secret-group-e2ee] delete-self failed', err);
        Alert.alert(
          translate('Delete Failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 다시 시도해 주세요.'),
        );
      }
    },
    [conversationId],
  );

  /** 모두에게 삭제 — 방 축 `delete` 신호 + 내 행 삭제. */
  const handleDeleteAll = useCallback(
    async (msg: NormalGroupMessage) => {
      try {
        postSignal.mutate({
          type: 'delete',
          localMessageId: msg.messageId,
          roomId: conversationId,
        });
        await useSecretGroupMessageStore.getState().deleteMessage(conversationId, msg.messageId);
      } catch (err) {
        if (__DEV__) console.warn('[secret-group-e2ee] delete-all failed', err);
        Alert.alert(
          translate('Delete Failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 다시 시도해 주세요.'),
        );
      }
    },
    [conversationId, postSignal],
  );

  /**
   * 내 메시지 수정 (2026-10-18 되살림). 새 본문을 그룹 K_author 로 다시 봉인해 로컬을
   * 고치고, 같은 암호문 · nonce 를 방 축 `edit` 신호로 보낸다. 비밀 1:1 과 같은 규율이고
   * 축만 다르다 (AAD 는 `groupId|authorId|messageId` · secret-group-message-db 의
   * buildAad 와 바이트가 같아야 한다).
   */
  const handleEdit = useCallback(
    async (msg: NormalGroupMessage, newBody: string) => {
      try {
        const kAuthor = useGroupKAuthorSessionStore.getState().peek(conversationId, username);
        if (kAuthor === null) {
          Alert.alert(
            translate('Edit Failed', '수정 실패'),
            translate(
              'K_author isn’t available. Check the module connection.',
              'K_author 를 사용할 수 없습니다. 모듈 연결을 확인해 주세요.',
            ),
          );
          return;
        }
        const nonce = randomBytes(12);
        const aad = new TextEncoder().encode(`${conversationId}|${username}|${msg.messageId}`);
        const plaintext = new TextEncoder().encode(newBody);
        let ciphertext: Uint8Array;
        try {
          ciphertext = aeadEncrypt(kAuthor.bytes, nonce, plaintext, aad);
        } finally {
          plaintext.fill(0);
        }
        await useSecretGroupMessageStore
          .getState()
          .updateMessageBody(conversationId, msg.messageId, ciphertext, nonce);
        postSignal.mutate({
          type: 'edit',
          localMessageId: msg.messageId,
          roomId: conversationId,
          payload: {
            ciphertext_kauthor_b64: toBase64(ciphertext),
            nonce_kauthor_b64: toBase64(nonce),
          },
        });
      } catch (err) {
        if (__DEV__) console.warn('[secret-group-e2ee] edit failed', err);
        Alert.alert(
          translate('Edit Failed', '수정 실패'),
          err instanceof Error
            ? err.message
            : translate('Unknown error.', '알 수 없는 오류입니다.'),
        );
      }
    },
    [conversationId, username, postSignal],
  );

  // 메시지 끌어오기 — 새 메시지가 하나 붙으면 마스티콘이 화면 밖에서 끌고 들어온다(일반 단톡과 같다).
  // 후보는 **메시지**만 센다 — 알림 행은 끌 말풍선이 없다.
  const messageIds = useMemo(() => displayData.map((m) => m.messageId), [displayData]);
  const pull = useMessagePullDirector({ enabled: !search.open, ids: messageIds });
  const pullCandidate = pull.director.candidate(messageIds);
  // 목록 맨 아래 행이 그 후보 메시지일 때만 끈다. 알림 행이 더 아래에 깔려 있으면 말풍선이 바닥에
  // 붙어 있지 않아 끌고 들어오는 그림이 맞지 않는다.
  const bottomRow = listRows[0];
  const pullableId =
    bottomRow?.kind === 'msg' && bottomRow.msg.messageId === pullCandidate ? pullCandidate : null;
  // 끄는 마스티콘이 나와 있으면 점프점프는 쉰다. 함수가 렌더마다 바뀌면 점프점프 시계가 매번
  // 다시 만들어지므로 고정한다.
  const pullBusy = useCallback(
    (now: number, peerWait: boolean) => pull.director.isBusy(now, peerWait ? 0 : undefined),
    [pull.director],
  );

  // 점프점프용 — 댓글 · 수정까지 센 상대 메시지 수. 목록이 비면 null(방을 열어 처음 채우는 중).
  const peerCount = useMemo(
    () =>
      messages.length === 0
        ? null
        : messages.reduce((n, m) => (isMineNormal(m.senderId, username) ? n : n + 1), 0),
    [messages, username],
  );
  // 점프점프 — 화면을 4초 안 만지면 마스티콘이 말풍선 위를 깡충깡충(일반 단톡과 같다). signature 가
  // 바뀌면(목록 · 입력 · 키보드 · 답장 대상) 화면이 움직인 것으로 본다.
  const jumpJump = useJumpJumpController({
    isBusy: pullBusy,
    enabled: !search.open,
    signature: `${displayData.length}|${displayData[0]?.messageId ?? ''}|${displayData[0]?.status ?? ''}|${inputText.length}|${keyboardLift}|${replyTarget?.messageId ?? ''}`,
    // 상대가 보낸 메시지 수 — 늘면 숨었다가 2초 뒤 다시(2026-11-12).
    peerCount,
  });
  const onListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      jumpJump.onScroll();
      pull.onScroll(e);
      newMessage.onScroll(e);
    },
    [jumpJump, pull, newMessage.onScroll],
  );

  // 말풍선 줄에 넘기는 동작 — 줄마다 새 콜백을 만들면 `memo` 가 늘 깨진다(`thread-row-memo`).
  // 한 벌만 넘기고, 실제 동작은 누르는 순간 최신 것을 부른다. 누를 때만 불리므로 effect 로
  // 갱신해도 늦지 않다.
  const rowActionsRef = useRef<SecretGroupRowActions | null>(null);
  useEffect(() => {
    rowActionsRef.current = {
      playGame: (challenge, challengerName) =>
        setGameLaunch({ mode: 'answer', challenge, challengerName }),
      jumpToQuote: (messageId) => {
        if (!jump.jumpTo(messageId)) notifyQuoteMissing();
      },
      reply: (m) => setReplyTarget(quoteFromMessage({ ...m, bodyText: m.bodyText ?? '' })),
      toggleReaction: (messageId, emoji) => void toggleReaction(messageId, emoji),
      retry: (messageId) => void retryMessage(messageId),
      reveal,
      hide: hideRevealed,
      longPress: handleLongPress,
      openSecretShortcut,
    };
  });
  const rowActions = useMemo<SecretGroupRowActions>(
    () => ({
      playGame: (challenge, name) => rowActionsRef.current?.playGame(challenge, name),
      jumpToQuote: (messageId) => rowActionsRef.current?.jumpToQuote(messageId),
      reply: (m) => rowActionsRef.current?.reply(m),
      toggleReaction: (messageId, emoji) => rowActionsRef.current?.toggleReaction(messageId, emoji),
      retry: (messageId) => rowActionsRef.current?.retry(messageId),
      reveal: (messageId) => rowActionsRef.current?.reveal(messageId),
      hide: (messageId) => rowActionsRef.current?.hide(messageId),
      longPress: (m) => rowActionsRef.current?.longPress(m),
      openSecretShortcut: (payload, cardSender) =>
        rowActionsRef.current?.openSecretShortcut(payload, cardSender),
    }),
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<NormalGroupMessage>) => (
      <SecretGroupRow
        item={item}
        // 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보(`pullableId`).
        pullable={index === 0 && item.messageId === pullableId}
        actions={rowActions}
        selfId={username}
        roomId={conversationId}
        blockDownload={policy.blockDownload}
        onOpenMedia={openMediaInRoom}
        onOpenAlbum={openAlbumInRoom}
        albumMembers={albums.membersOf.get(item.messageId)}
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
        avatarUri={resolveAvatarUri(item.senderId)}
        senderOnline={resolveOnline(item.senderId)}
        resolveName={resolveDisplayName}
        senderLabel={resolveDisplayName(item.senderId)}
        // 방장 "Owner" 표시 — 일반 단톡방과 같은 관례 (`isRoomOwnerSender` 주석 참고).
        senderIsOwner={isRoomOwnerSender(item.senderId, ownerUsername)}
      />
    ),
    // ⚠️ `unreadReadersFor` 누락 = 읽음 표시가 화면에 안 나타난다(PureComponent 셀).
    // 자세한 이유는 normal-chat-thread-e2ee.tsx 의 같은 자리 주석 참조. 이 함수가 새로
    // 만들어져도 줄은 보이는 값이 바뀐 것만 다시 그린다(`SecretGroupRow`).
    [
      pullableId,
      username,
      rowActions,
      displayData,
      hasOlder,
      albums,
      resolveAvatarUri,
      resolveOnline,
      resolveDisplayName,
      policy.tapToRevealEnabled,
      openMediaInRoom,
      openAlbumInRoom,
      policy.blockDownload,
      revealedIds,
      unreadReadersFor,
      search.highlightedId,
      jump.flashId,
      conversationId,
      // 방장 위임 뒤 "Owner" 표시가 옛 방장 말풍선에 남지 않게 한다.
      ownerUsername,
    ],
  );

  /**
   * 행 하나. 알림 행은 말풍선과 **같은 목록의 한 줄**이라, 자리는 리스트 순서만으로
   * 정해진다(셀 안 방향을 신경 쓸 필요가 없다).
   */
  const renderRow = useCallback(
    (info: ListRenderItemInfo<ThreadRow>) => {
      const row = info.item;
      if (row.kind === 'notice') {
        return (
          <View style={styles.noticeRow} testID="system-notice-row">
            <Text style={styles.noticeText} numberOfLines={2}>
              {systemNoticeDisplayText(row.notice.text, t)}
            </Text>
          </View>
        );
      }
      return renderItem({
        ...info,
        item: row.msg,
        index: rowMessageIndex[info.index] ?? info.index,
      } as ListRenderItemInfo<NormalGroupMessage>);
    },
    [renderItem, rowMessageIndex, t],
  );

  return (
    <EdgeSwipeBack onBack={() => router.back()}>
      <ScreenLockCover enabled={policy.screenLockRequired}>
        <LargeVideoViewerHost
          canShow={(messageId) =>
            canShowLargeVideo(messageId, messages, {
              enabled: policy.tapToRevealEnabled,
              revealedIds,
              membersOf: albums.membersOf,
            })
          }
        >
          {/* edges=top · 상단바가 상태바 밑으로 파고들지 않게 (비밀 1:1 과 같은 규율) */}
          <SafeAreaView style={styles.container} edges={['top']} testID="secret-group-e2ee-thread">
            <JumpJumpScope controller={jumpJump}>
              <GameBoardProvider messages={messages} nameOf={gameNameOf}>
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
                      testID="secret-group-search"
                    />
                  ) : (
                    <ChatRoomHeader
                      title={roomTitle}
                      subtitle={
                        headerMemberCount > 0
                          ? t(
                              `${headerMemberCount} ${headerMemberCount === 1 ? 'member' : 'members'}`,
                              `${headerMemberCount}명`,
                            )
                          : null
                      }
                      roomId={conversationId}
                      isSecretRoom
                      isGroupRoom
                      ownedByMe={ownedByMe}
                      onBack={() => router.back()}
                      onOpenSearch={search.openSearch}
                      onOpenSettings={() => setSettingsOpen(true)}
                      // 스위치는 채팅 설정 시트에 있다 — 상단바에는 상태 문구만 남긴다.
                      lockOn={lockOn}
                      {...(roomTranslate.supported && {
                        translateTarget: roomTranslate.target,
                        translatePreparing: roomTranslate.preparing,
                        onPressTranslate: roomTranslate.openMenu,
                      })}
                    />
                  )}
                  <TranslateRoomContext.Provider value={translateKey}>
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
                      {/* 목록 + 점프점프 무대 — 무대는 목록 위에만 덮인다(입력창은 덮지 않는다). 일반 단톡은
                '눌러서 보기' 배경 Pressable 이 이 자리를 맡는다. */}
                      <View style={styles.flex}>
                        <FlatList
                          // 눌리는 것(가림 아이콘 · 미디어 · 링크)을 탭하면 키보드를 **그대로 두고** 바로 동작한다 —
                          // 기본값('never')은 첫 탭을 키보드 내리기에만 써서 가림 아이콘을 두 번 눌러야 했다.
                          // 빈 배경 탭은 여전히 키보드를 내린다('handled' 의 규칙).
                          keyboardShouldPersistTaps="handled"
                          onScroll={onListScroll}
                          scrollEventThrottle={250}
                          onMomentumScrollEnd={newMessage.onScroll}
                          onScrollEndDrag={newMessage.onScroll}
                          ref={listRef}
                          data={listRows}
                          inverted
                          keyExtractor={rowKeyOf}
                          renderItem={renderRow}
                          contentContainerStyle={[
                            styles.listContent,
                            displayData.length === 0 ? styles.listContentEmpty : null,
                          ]}
                          ListEmptyComponent={<ThreadEmptyState testID="secret-group-e2ee-empty" />}
                          // inverted 라 header 가 화면 **맨 아래**다 — 멤버가 쓰는 중이면 마스티콘 + 점 세 개.
                          // 멤버 말고는 그리지 않는다(방 id 는 보낸 사람이 정한다 · 2026-10-31).
                          ListHeaderComponent={
                            <TypingIndicator
                              typingKey={typingKey(true, conversationId)}
                              selfId={username}
                              allow={members}
                              onShowingChange={jumpJump.peerActivity}
                            />
                          }
                          onScrollToIndexFailed={onScrollToIndexFailed}
                          // 쪽 단위 읽기 — 맨 위(inverted 라 목록 끝)에 닿기 한참 전에 다음 쪽을 푼다. 그래도
                          // 빠르게 올려 닿으면 그 자리를 말풍선 모양 틀이 메운다(`ThreadOlderSkeleton`).
                          onEndReached={hasOlder ? loadOlder : undefined}
                          onEndReachedThreshold={1.5}
                          ListFooterComponent={
                            hasOlder ? (
                              <ThreadOlderSkeleton testID="secret-group-older-skeleton" />
                            ) : null
                          }
                          // 화면 근처만 올려 둔다 — 기본(위아래 10화면)은 쌓인 방에서 셀 수백 개가 떠 있었다.
                          initialNumToRender={15}
                          maxToRenderPerBatch={10}
                          windowSize={9}
                        />
                        {/* 비밀방은 내용도 보낸 사람도 알리지 않는다. */}
                        {newMessage.message !== null ? (
                          <NewMessageNotice
                            preview=""
                            onPress={newMessage.goToLatest}
                            testID="secret-group-e2ee-new-message"
                          />
                        ) : null}
                        <JumpJumpStage />
                      </View>
                      {/* '답장 중' 바 — 반드시 KAV **안** · 입력창 **위** 다 (나머지 세 스레드와
                같은 자리). 예전엔 KAV 밖 · 화면 최하단이라, 키보드가 열리면(=답장을
                입력하는 바로 그 순간) 완전히 가려져 인용 대상 확인도 취소도 불가능했다. */}
                      {replyTarget !== null ? (
                        <ReplyComposerBar
                          quote={replyTarget}
                          onCancel={() => setReplyTarget(null)}
                          authorLabel={resolveDisplayName(replyTarget.senderId)}
                        />
                      ) : null}
                      {/* 전송 진행률 링 — 입력창 위 (다른 스레드와 같은 자리 · 같은 이유). */}
                      {sendProgressKey !== null || largeVideoSend.progress !== null ? (
                        <View
                          testID="secret-group-large-video-progress"
                          style={[styles.progressBar, { backgroundColor: myColors.background }]}
                        >
                          <MediaSendProgressCard
                            progressKey={sendProgressKey}
                            fallback={largeVideoSend.progress}
                          />
                        </View>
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
                        focusKey={replyTarget?.messageId ?? null}
                        testIDPrefix="secret-group-e2ee"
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
                          canInvite ? (
                            <Pressable
                              onPress={() => router.push(inviteMembersRoute(conversationId))}
                              accessibilityRole="button"
                              accessibilityLabel={t('Invite Members', '멤버 초대')}
                              testID="secret-group-e2ee-invite"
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
                          ) : undefined
                        }
                        timer={
                          <DisappearTimerButton
                            value={ttlSec}
                            onChange={setTtlSec}
                            testID="secret-group-e2ee-timer"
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
                  </TranslateRoomContext.Provider>
                  {photoViewer.openId !== null ? (
                    <SecretAlbumModal
                      items={roomPhotos}
                      startIndex={photoViewer.startIndex}
                      onIndexChange={photoViewer.onIndexChange}
                      isAllowed={(messageIdHex) =>
                        messages.some(
                          (message) =>
                            message.messageId === messageIdHex &&
                            message.lockedByAuthorId === undefined,
                        )
                      }
                      conversationId={conversationId}
                      signalAxis="room"
                      onClose={photoViewer.close}
                    />
                  ) : null}
                  {openAlbum !== null ? (
                    <SecretAlbumModal
                      items={openAlbum}
                      isAllowed={(messageIdHex) =>
                        messages.some(
                          (message) =>
                            message.messageId === messageIdHex &&
                            message.lockedByAuthorId === undefined,
                        )
                      }
                      conversationId={conversationId}
                      signalAxis="room"
                      onClose={() => setOpenAlbum(null)}
                    />
                  ) : null}
                  {openMedia !== null ? (
                    <SecretMediaModal
                      accessAllowed={messages.some(
                        (message) =>
                          message.messageId === openMedia.messageIdHex &&
                          message.lockedByAuthorId === undefined,
                      )}
                      body={openMedia.body}
                      messageIdBytes={openMedia.messageIdBytes}
                      messageIdHex={openMedia.messageIdHex}
                      senderId={openMedia.senderId}
                      {...(openMedia.filename !== undefined && { filename: openMedia.filename })}
                      conversationId={conversationId}
                      selfId={username}
                      signalAxis="room"
                      onClose={() => setOpenMedia(null)}
                    />
                  ) : null}
                  <AttachSheet visible={attachOpen} options={attachOptions} onClose={closeAttach} />
                  {gameLaunch ? (
                    <GameScreen launch={gameLaunch} onSend={sendStickerBody} onClose={closeGame} />
                  ) : null}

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
                      isSecretRoom={true}
                      // ⚠️ "비밀 그룹은 서버에 RoomMember 행이 없다" 는 **사실이 아니다**
                      // (2026-08-16 감사에서 정정). sg_ 방도 `POST /conversations/group`
                      // 으로 만들어져 Room + RoomMember 행이 실재한다
                      // (`services/group_conversations.py:194-211`). 그래서 강퇴 REST ·
                      // 방 축 릴레이 · 멤버 목록 · 공지가 sg_ 에서도 그대로 성립한다.
                      //
                      // 실제로 없는 것은 `SecretConversationKey` 다 — 비밀 그룹은 GKEK +
                      // K_author 재봉인으로 재설계돼 그 리소스를 안 쓴다. `/secret-key-meta`
                      // 는 410 Gone 이라 여기서 false 를 넘긴다.
                      hasSecretKeyMeta={false}
                      {...(!epochRoom && {
                        myMessageLock: {
                          on: lockOn,
                          onToggle: () => setMine(conversationId, !lockOn),
                        },
                      })}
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
                      secret={{ conversationId, axis: 'room' }}
                      renderViewer={(item, close) => (
                        <SecretChatFileViewer
                          item={item}
                          accessAllowed={messages.some(
                            (message) =>
                              message.messageId === item.messageId &&
                              message.lockedByAuthorId === undefined,
                          )}
                          conversationId={conversationId}
                          selfId={username}
                          signalAxis="room"
                          onClose={close}
                        />
                      )}
                      screenLocked={policy.screenLockRequired}
                      onClose={() => setFilesOpen(false)}
                    />
                  ) : null}
                  <SecretGroupActionMenuHost
                    target={actionTarget}
                    conversationId={conversationId}
                    reactor={username}
                    onClose={() => setActionTarget(null)}
                    onEditSubmit={handleEdit}
                    onDeleteSelf={handleDeleteSelf}
                    onDeleteAll={handleDeleteAll}
                  />
                </MessagePullScope>
              </GameBoardProvider>
            </JumpJumpScope>
          </SafeAreaView>
        </LargeVideoViewerHost>
      </ScreenLockCover>
    </EdgeSwipeBack>
  );
}

/**
 * "서버 방엔 들어갔는데 키만 못 갔다" 를 사용자 말로 옮긴 문구. 성공 응답에서
 * `delivered` 가 비었을 때와, ②③ 이 던졌을 때가 **같은 상태**라 문구도 하나로 둔다.
 *
 * 다음에 뭘 할지를 말해 주는 것이 핵심이다: 다시 누르면 중복 초대가 아니라 키만
 * 다시 배포된다(`use-normal-group.ts` 의 `inviteMember` 래퍼가 이미 멤버인 것을 보고
 * `keyDistributionOnly` 로 재시도한다).
 */
function keyDistributionRetryMessage(label: string): string {
  return translate(
    `${label} joined the chat, but the encryption key wasn’t delivered, so they can’t read messages yet. Tap invite once more — they won’t be invited again; only the key is resent.`,
    `${label} 님이 방에는 들어왔지만 암호 키가 전달되지 않아 아직 메시지를 읽을 수 없어요. 초대를 한 번 더 눌러 주세요 — 다시 초대되지 않고 키만 다시 보냅니다.`,
  );
}

function keyDistributionFailedTitle(): string {
  return translate('Invited, but Key Delivery Failed', '초대는 됐지만 키 전달 실패');
}

/**
 * 스레드의 한 행 — 말풍선이거나 시스템 알림이다.
 *
 * 알림을 별도 레이어(셀 위에 얹는 strip)로 두지 않고 **같은 목록의 행**으로 만든
 * 이유는, 자리를 정하는 규칙을 하나로 줄이기 위해서다. 두 레이어를 쓰면 "앵커가
 * 맞는가" 와 "셀 안에서 어느 쪽에 그리는가" 가 동시에 맞아야 하고, 하나만 어긋나도
 * 한 칸이 밀린다 — 실제로 그 버그를 네 번 겪었다.
 */
type ThreadRow = ThreadNoticeRow<NormalGroupMessage>;

function rowKeyOf(row: ThreadRow): string {
  return row.kind === 'msg' ? keyOf(row.msg) : `notice:${row.notice.ts}:${row.notice.text}`;
}

function keyOf(message: NormalGroupMessage): string {
  return message.messageId;
}

function sortByTs(messages: NormalGroupMessage[]): NormalGroupMessage[] {
  return [...messages].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
  });
}

/** 말풍선 줄의 동작 한 벌 — 화면이 한 번 만들어 모든 줄에 같은 것을 넘긴다. */
interface SecretGroupRowActions {
  reply: (message: NormalGroupMessage) => void;
  toggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
  retry: (messageId: string) => void;
  reveal: (messageId: string) => void;
  hide: (messageId: string) => void;
  longPress: (message: NormalGroupMessage) => void;
  openSecretShortcut: (payload: SecretShortcutCardPayload, cardSender: string | null) => void;
  /** 답장 인용을 누르면 원본 메시지로 올라간다. */
  jumpToQuote: (messageId: string) => void;
  /** 받은 도전장에 도전 — 같은 판으로 한 번. */
  playGame: (challenge: GameChallenge, challengerName: string) => void;
}

interface SecretGroupRowProps {
  item: NormalGroupMessage;
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보. */
  pullable: boolean;
  actions: SecretGroupRowActions;
  selfId: string;
  roomId: string;
  blockDownload: boolean;
  onOpenMedia: SecretGroupBubbleProps['onOpenMedia'];
  onOpenAlbum: (items: SecretOpenMedia[]) => void;
  albumMembers: NormalGroupMessage[] | undefined;
  showAvatar: boolean;
  groupHead: boolean;
  groupTail: boolean;
  showDateDivider: boolean;
  highlighted: boolean;
  unreadReaders: number;
  hideBody: boolean;
  /** '눌러서 보기' 가 켜진 방 — 연 말풍선을 다시 가릴 수 있다. */
  canHide: boolean;
  avatarUri: string | null;
  senderOnline: boolean;
  resolveName: (username: string) => string;
  senderLabel: string;
  senderIsOwner: boolean;
}

/**
 * 말풍선 한 줄. 보이는 값이 같으면 다시 그리지 않는다(`sameThreadRowProps`) — 메시지 한 통이
 * 오거나 읽음 커서가 움직여도 그 줄만 다시 그린다.
 */
const SecretGroupRow = memo(function SecretGroupRow({
  item,
  pullable,
  actions,
  selfId,
  roomId,
  blockDownload,
  onOpenMedia,
  onOpenAlbum,
  albumMembers,
  showAvatar,
  groupHead,
  groupTail,
  showDateDivider,
  highlighted,
  unreadReaders,
  hideBody,
  canHide,
  avatarUri,
  senderOnline,
  resolveName,
  senderLabel,
  senderIsOwner,
}: SecretGroupRowProps) {
  return (
    // 점프점프 발판 묶음 — 이 줄의 말풍선 · 시각 · 이름 · 날짜 칩이 같은 메시지로 묶인다.
    // 알림 행은 이 컴포넌트를 타지 않으므로 발판이 되지 않는다.
    <JumpPerchGroup id={item.messageId}>
      <View style={highlighted ? styles.searchHit : undefined}>
        <SwipeToReply
          onReply={() => actions.reply(item)}
          // 잠긴 메시지(K_author 회수)는 답장을 잡을 수 없다 (1:1 과 같은 게이트).
          // 잠긴 row 는 bodyText 가 null → 인용 스니펫이 비고, 그러면 인용 블록이
          // 텍스트 메시지를 **'미디어'** 라고 잘못 안내한다.
          enabled={item.lockedByAuthorId === undefined}
        >
          <SecretGroupBubble
            pullable={pullable}
            onToggleReaction={(emoji: ReactionEmoji) =>
              actions.toggleReaction(item.messageId, emoji)
            }
            message={item}
            selfId={selfId}
            // 비밀 그룹은 room 축 — 방 id 가 곧 신호 목적지다.
            saveRoomId={roomId}
            blockDownload={blockDownload}
            onRetry={() => actions.retry(item.messageId)}
            onOpenMedia={onOpenMedia}
            albumMembers={albumMembers}
            onOpenAlbum={onOpenAlbum}
            onRetryMessage={actions.retry}
            showAvatar={showAvatar}
            groupHead={groupHead}
            groupTail={groupTail}
            unreadReaders={unreadReaders}
            hideBody={hideBody}
            onReveal={() => actions.reveal(item.messageId)}
            onHide={canHide ? () => actions.hide(item.messageId) : undefined}
            avatarUri={avatarUri}
            senderOnline={senderOnline}
            resolveName={resolveName}
            senderLabel={senderLabel}
            senderIsOwner={senderIsOwner}
            onLongPress={() => actions.longPress(item)}
            onLongPressMember={actions.longPress}
            onOpenSecretShortcut={actions.openSecretShortcut}
            onPressQuote={actions.jumpToQuote}
            onPlayGame={actions.playGame}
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

interface SecretGroupBubbleProps {
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보. */
  pullable?: boolean;
  /** 말풍선 아래 반응 칩을 눌렀을 때 — 그 이모지로 내 반응 추가/해제. */
  onToggleReaction?: (emoji: ReactionEmoji) => void;
  /**
   * 대용량 동영상 저장 승인 신호가 나갈 방 id. 비밀 그룹은 room 축이라 방 id 가 곧
   * 라우팅 목적지다(1:1 과 달리 축과 id 가 같다 — `SecretMediaModal` 과 같은 계약).
   */
  saveRoomId: string;
  /**
   * username → 표시명. **인용 블록의 원작자**는 이 말풍선의 발신자와 다른 사람이라
   * `senderName`/`senderLabel` 로는 못 푼다. 훅이 아니라 이미 풀린 함수를 내려받는 것이라
   * 셀마다 쿼리 구독이 붙지도, 이 스위트가 QueryClientProvider 없이 죽지도 않는다.
   */
  resolveName: (username: string) => string;

  /** 방 정책 '눌러서 보기' 로 본문을 가릴지. */
  hideBody: boolean;
  onReveal: () => void;
  /** 연 말풍선을 다시 가린다. '눌러서 보기' 가 켜진 방에서만 온다. */
  onHide?: () => void;
  /** 아직 안 읽은 인원 수. 내 메시지에만 그린다(0 이면 숨김). */
  unreadReaders: number;
  message: NormalGroupMessage;
  selfId: string;
  /**
   * 방 정책 '다운 금지' — 미디어 뷰어의 [저장] 버튼이 이걸 보고 막는다.
   * 저장 버튼은 내 미디어에만 붙으므로(아래 호출부 주석 참조) 이 값도 그때만 쓰이지만,
   * prop 은 그대로 둔다 — 방 정책은 버튼이 있는 모든 자리에서 계속 존중해야 한다.
   */
  blockDownload: boolean;
  onRetry: () => void;
  /** 미디어 탭 · 인라인 Modal 뷰어 열기 (1:1 과 같은 계약). */
  onOpenMedia: (media: {
    body: MediaBody;
    messageIdBytes: Uint8Array;
    messageIdHex: string;
    senderId: string;
    filename?: string;
  }) => void;
  /** 여러 장 사진 묶음의 대표 행이면 묶음 전체(고른 순서). "사진 N장" 으로 그린다. */
  albumMembers?: NormalGroupMessage[] | undefined;
  /** 묶음 탭 → 한 장씩 넘겨 보는 보호 뷰어. */
  onOpenAlbum?: (items: SecretOpenMedia[]) => void;
  /** 묶음에서 보내기 실패한 장 재시도. */
  onRetryMessage?: (messageId: string) => void;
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
   * 화면에 찍을 발신자 이름(닉네임). 스레드가 `useDisplayName()` 으로 풀어서 내려 준다.
   * 말풍선이 직접 훅을 부르면 안 된다 — 말풍선을 렌더하는 스위트들은 규율상
   * `QueryClientProvider` 를 안 씌워서 `No QueryClient set` 으로 통째로 죽는다.
   */
  senderLabel: string;
  /** 발신자가 방장이면 이름 옆에 "Owner" 를 그린다. */
  senderIsOwner?: boolean;
  /** 롱프레스 → 공감/수정/삭제 메뉴. 다른 세 방과 같은 제스처다. */
  onLongPress: () => void;
  /** 동영상 · 파일 묶음에서 꾹 누른 줄의 메시지. */
  onLongPressMember?: (message: NormalGroupMessage) => void;
  /**
   * 받은 '비밀채팅 바로가기' 카드 탭 — 카드 발신자(봉투 senderId)와의 비밀 1:1 로.
   * 안 넘기면 `BubbleBody` 는 카드를 Pressable 없이 그리기만 한다 (1:1 과 같은 배선).
   */
  onOpenSecretShortcut: (payload: SecretShortcutCardPayload, cardSender: string | null) => void;
  /** 답장 인용을 누르면 원본으로(스레드가 스크롤 · 강조). */
  onPressQuote?: (messageId: string) => void;
  /** 도전장 카드의 [도전하기]. */
  onPlayGame?: (challenge: GameChallenge, challengerName: string) => void;
}

function SecretGroupBubble({
  pullable = false,
  onToggleReaction,
  saveRoomId,
  message,
  selfId,
  blockDownload,
  onRetry,
  onOpenMedia,
  albumMembers,
  onOpenAlbum,
  onRetryMessage,
  showAvatar,
  groupHead,
  groupTail,
  avatarUri,
  senderOnline,
  senderLabel,
  senderIsOwner = false,
  resolveName,
  unreadReaders,
  hideBody,
  onReveal,
  onHide,
  onLongPress,
  onLongPressMember,
  onOpenSecretShortcut,
  onPressQuote,
  onPlayGame,
}: SecretGroupBubbleProps) {
  const t = useT();
  // 내 말풍선 색 = 설정에서 고른 마스티콘 색(글자색도 그 배경에 맞춘다).
  const myColors = useMyBubbleColors();
  const mine = isMineNormal(message.senderId, selfId);
  const time = formatNormalMessageTime(message.timestamp);
  const canRetry = viewableAsFailed(message.status);
  const albumFailedIds = useMemo(
    () =>
      (albumMembers ?? [])
        .filter((member) => viewableAsFailed(member.status))
        .map((member) => member.messageId),
    [albumMembers],
  );
  const reactions = useReactionsFor(message.messageId);
  const replyBody = useMemo(
    () => resolveReplyBody(stripTtlBodyText(message.bodyText ?? '')),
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
    } catch {
      return null;
    }
  }, [message.bodyText, message.messageId]);

  // 미디어 sentinel 인데 해석에 실패하면 아래 `BubbleBody` 가 sentinel 원문(base64
  // 수천 자)을 그대로 찍는다 — 1:1 스레드와 같은 방어.
  const brokenMedia =
    media === null && message.bodyText !== null && isMediaBodyText(message.bodyText);

  // 사진·동영상만 시각 미리보기를 가진다(문서·음성은 이름 한 줄이 더 유용하다).
  const mediaVisual =
    media !== null &&
    (mediaFileKindOf(media.body.contentType) === MEDIA_FILE_KIND.image ||
      mediaFileKindOf(media.body.contentType) === MEDIA_FILE_KIND.video);

  // 큰 동영상은 본문이 media_ref 봉투(작은 JSON · 파일키 포함)다 — 파싱 못 하면
  // 사용자에게 날 JSON 이 그대로 보인다(파일키 base64 까지 화면에 노출). 잠긴
  // 메시지는 bodyText 가 null 이라 이 분기에 안 걸린다 (K_author 없으면 파일키도
  // 못 꺼낸다는 규율 그대로).
  const largeVideoRef = useMemo(
    () => (message.bodyText === null ? null : decodeMediaRefPayloadOrNull(message.bodyText)),
    [message.bodyText],
  );

  const openMediaHere = useCallback(() => {
    if (media === null) return;
    onOpenMedia({
      body: media.body,
      messageIdBytes: media.messageIdBytes,
      messageIdHex: message.messageId,
      senderId: message.senderId,
      ...(media.filename !== undefined && { filename: media.filename }),
    });
  }, [media, message.messageId, message.senderId, onOpenMedia]);

  // 잠긴 메시지 · K_author 회수(자석 뗌 · 방 나감 · 생존증명 만료) · row 는 DB 에
  // ciphertext 로 남아 있지만 복호 불가 · bodyText=null + `lockedByAuthorId` 세팅
  // (secret-group-message-db rowToMessage). 이 분기가 없으면 발신자 이름+시각만 있는
  // **빈 말풍선**이 그려져 잠금 상태가 사용자에게 전달되지 않는다 (1:1 과 같은 규율).
  const isLocked = message.lockedByAuthorId !== undefined;
  // 가려졌거나 잠기면 문어 줄이 말풍선 자리를 대신한다(`TapToReveal` · `VeilBlock`).
  const bareVeil = hideBody || isLocked;

  // 점프점프 발판 — 이 말풍선 상자(스코프 밖이면 undefined). 시각 · 이름 · 날짜 칩은 각
  // 컴포넌트가 스스로 단다 — 행을 감싼 `JumpPerchGroup` 으로 같은 메시지로 묶인다.
  const perchRef = useJumpPart('bubble', mine);
  // 끌어오기 — 이 말풍선이 막 붙은 새 메시지면 열이 화면 밖에서 미끄러져 들어온다.
  const pulling = useMessagePullClaim(pullable);
  const Column = pulling ? PullColumn : PlainColumn;

  // 이모티콘 — 상자 없이 그림만 선다(사진처럼). 잠긴 메시지(본문 없음) · 미디어 봉투는 보지 않는다.
  const stickerable =
    !isLocked &&
    media === null &&
    !brokenMedia &&
    largeVideoRef === null &&
    albumMembers === undefined;
  const sticker = stickerable ? parseStickerBody(replyBody.text) : null;
  // 게임 도전장 · 결과 — 이모티콘처럼 상자 없이 카드만 선다.
  const game = stickerable ? parseGameBody(replyBody.text) : null;

  // 키보드 이모지만 보낸 글 — 몇 개든 말풍선 없이 이모지만 선다(2026-11-09 · `emoji-only.ts`).
  // 답장 · 가림 · 이모티콘 · 게임 카드는 제외한다.
  const emojiText =
    stickerable &&
    sticker === null &&
    game === null &&
    replyBody.quote === null &&
    !bareVeil &&
    !isLocked
      ? emojiOnlyTextStyle(replyBody.text)
      : null;

  // 답장 말풍선은 목업 폭(78%)으로 고정 — `bubbleColumnWidthStyle` 주석 참고.
  const replyFixed = replyBody.quote !== null && !isLocked && !bareVeil;
  const { width: viewportWidth } = useWindowDimensions();
  // 시각은 묶음(같은 사람 · 같은 분)의 마지막 말풍선에만 — 카톡처럼(2026-10-23). 안읽음 인원과
  // 보내는 중 · 실패 상태는 말풍선마다 붙는다(`BubbleMetaColumn`).
  const metaTime = groupTail ? time : null;
  // 안읽은 인원 — 내 메시지든 남의 메시지든 표시 (2026-08-17). 일반 단톡방과 같은 규율
  // (`normal-group-thread-e2ee` 의 같은 자리 주석).
  const meta = (
    <BubbleMetaColumn time={metaTime} status={message.status} side={mine ? 'left' : 'right'}>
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
          // 이모티콘 · 게임 카드도 상자 없이 선다.
          (bareVeil || sticker !== null || game !== null || emojiText !== null) && BARE_VEIL_BUBBLE,
        ]}
      >
        {isLocked ? (
          // 잠긴 메시지 placeholder — 비밀 1:1 과 같은 모양이다: 자물쇠+글자가 아니라
          // '눌러서 보기' 와 **같은 모자이크**. 못 읽는 상태가 하나면 모양도 하나여야
          // 한다(1:1 쪽 주석에 근거). TapToReveal **밖**이다 — 가릴 내용이 없다.
          <VeilBlock mine={mine} testID={`secret-group-e2ee-locked-${message.messageId}`} />
        ) : (
          // 방 정책 '눌러서 보기' 는 **말풍선 내용 전체**를 감싼다. 예전엔 아래
          // `BubbleBody` 안에서만 걸려서, 정책을 켜도 사진·문서·대용량 동영상은
          // 그대로 보였다 — 옆 사람이 못 보게 켜 둔 사용자가 정작 사진을 노출당했다.
          <TapToReveal
            hidden={hideBody}
            onReveal={onReveal}
            onHide={onHide}
            cornerHide={largeVideoRef !== null || albumMembers !== undefined || media !== null}
            cornerInset={media !== null && !mediaVisual}
            onLongPressRevealed={onLongPress}
            mine={mine}
          >
            {replyBody.quote !== null ? (
              <ReplyQuoteBlock
                quote={replyBody.quote}
                mine={mine}
                {...(onPressQuote && { onPress: onPressQuote })}
                onLongPress={onLongPress}
                authorLabel={resolveName(replyBody.quote.senderId)}
              />
            ) : null}
            {albumMembers !== undefined ? (
              // 묶음이 먼저다 — 동영상 묶음의 대표 행이 큰 영상(`media_ref`)이어도 묶음으로 그린다.
              isSecretPhotoAlbum(albumMembers) ? (
                <SecretAlbumBubble
                  count={albumMembers.length}
                  mine={mine}
                  onOpen={() => onOpenAlbum?.(secretAlbumItems(albumMembers))}
                  onLongPress={onLongPress}
                  testID={`secret-group-album-open-${message.messageId}`}
                />
              ) : (
                // 동영상 · 파일 묶음(2026-11-07) — 한 말풍선 안에 이름 줄을 쌓고 줄마다 따로 연다.
                <SecretBundleBubble
                  members={albumMembers}
                  onOpenMedia={onOpenMedia}
                  {...(onLongPressMember && { onLongPressMember })}
                  textStyle={[
                    styles.body,
                    mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                  ]}
                  metaColor={mine ? myColors.body : redesignColors.onDarkMuted}
                  testID={`secret-group-bundle-${message.messageId}`}
                />
              )
            ) : largeVideoRef !== null ? (
              // ⚠️ `onLongPress` forward — 이 카드는 자체 Pressable 이라 제스처를 삼킨다.
              // 안 넘기면 대용량 동영상 메시지만 공감/삭제 메뉴를 못 연다 (1:1 과 동일).
              <LargeVideoBubble
                messageId={message.messageId}
                payload={largeVideoRef}
                mine={mine}
                onLongPress={onLongPress}
              />
            ) : media !== null ? (
              mediaVisual ? (
                // 사진·동영상은 **흐린 미리보기까지만** 그린다(previewOnly). 복호된 평문이
                // 목록에 그냥 깔려 있는 건 이 방의 전제와 어긋나므로 원본은 자동으로 받지
                // 않고, 탭하면 저장 승인 흐름이 붙은 모달 뷰어(`SecretMediaModal` ·
                // onPressOverride)로 간다 (비밀 1:1 과 동일 규율 · 2026-08-06 패리티).
                //
                // ⚠️ 진행률 링: previewOnly 라 이 말풍선은 다운로드를 **시작하지 않는다** —
                // 비밀방에서 받는 중 링이 보이는 자리는 전체화면 뷰어뿐이다(비밀 1:1 과
                // 동일 · 근거는 `media-progress-store` 의 mediaReceiveProgressKey 주석).
                //
                // ⚠️ `save` 는 **내가 보낸 미디어일 때만** 넘긴다. 남의 미디어는 상대
                // 승인(요청 신호 → 배너 30초 → 허용/거부)을 거쳐야 하므로 승인 없는
                // [저장] 버튼이 붙으면 안 된다. 자기 것은 1:1 도 승인 없이 바로 저장
                // 하므로(`SecretMediaModal` 의 `isMine` 분기) 그대로 열어 두고, 그때
                // 방 정책 '다운 금지' 가 함께 실린다.
                <NormalMediaMessageBubble
                  body={media.body}
                  messageId={media.messageIdBytes}
                  {...(media.filename !== undefined && { filename: media.filename })}
                  previewOnly
                  onPressOverride={openMediaHere}
                  onLongPress={onLongPress}
                />
              ) : (
                // 문서·음성은 `📄 계약서.hwp` 처럼 **파일명을 그대로** 보여 준다.
                <Pressable
                  onPress={openMediaHere}
                  onLongPress={onLongPress}
                  delayLongPress={280}
                  accessibilityRole="button"
                  accessibilityLabel={(() => {
                    const label = mediaBubbleLabel({
                      contentType: media.body.contentType,
                      filename: media.filename,
                    });
                    return t(`Open ${label}`, `${label} 열기`);
                  })()}
                  testID={`secret-group-e2ee-media-open-${message.messageId}`}
                >
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.body,
                      mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                      styles.mediaPlaceholder,
                    ]}
                  >
                    {mediaBubbleLabel({
                      contentType: media.body.contentType,
                      filename: media.filename,
                    })}
                  </Text>
                </Pressable>
              )
            ) : brokenMedia ? (
              <Text
                style={[
                  styles.body,
                  mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                ]}
              >
                {t('(Can’t display the attachment)', '(첨부를 표시할 수 없습니다)')}
              </Text>
            ) : game !== null ? (
              <GameCard
                game={game}
                mine={mine}
                senderName={mine ? translate('Me', '나') : resolveName(message.senderId)}
                {...(onPlayGame && { onPlay: onPlayGame })}
                onLongPress={onLongPress}
                testID={`secret-group-game-${message.messageId}`}
              />
            ) : sticker !== null ? (
              <StickerView
                sticker={sticker}
                senderId={message.senderId}
                onLongPress={onLongPress}
                testID={`secret-group-sticker-${message.messageId}`}
              />
            ) : (
              // hidden/onReveal 은 위 `TapToReveal` 이 가져갔다 — 여기서 또 걸면 이중으로
              // 가려져 탭을 두 번 해야 한다.
              // `onLongPress` — 카드(친구·연락처·바로가기)는 자체 Pressable 이라 제스처를
              // 삼킨다. forward 해야 카드 메시지도 공감/삭제 메뉴가 열린다 (1:1 과 동일).
              <BubbleBody
                text={replyBody.text}
                mine={mine}
                textStyle={[
                  styles.body,
                  mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                  emojiText,
                ]}
                onLongPress={onLongPress}
                onOpenSecretShortcut={(payload: SecretShortcutCardPayload) =>
                  onOpenSecretShortcut(payload, message.senderId)
                }
              />
            )}
          </TapToReveal>
        )}
        <View style={styles.metaRow}>
          {/* 묶음은 실패한 장이 하나라도 있으면 그 장들만 다시 보낸다. */}
          {(albumMembers !== undefined ? albumFailedIds.length > 0 : canRetry) ? (
            <Pressable
              onPress={
                albumMembers !== undefined
                  ? () => albumFailedIds.forEach((id) => onRetryMessage?.(id))
                  : onRetry
              }
              accessibilityRole="button"
              accessibilityLabel={t('Retry', '재시도')}
              testID={`secret-group-e2ee-retry-${message.messageId}`}
              style={styles.retryButton}
            >
              <Text style={styles.retryLabel}>{t('Retry', '재시도')}</Text>
            </Pressable>
          ) : null}
        </View>
      </Pressable>
    </Column>
  );

  // 반응 칩은 말풍선 **밖 아래** 별도 줄이다(2026-10-15 목업) — 행 안에 두면 시각 열이
  // 칩 바닥에 붙는다. 그래서 [말풍선 행, 반응 줄] 두 형제를 돌려준다.
  return (
    <>
      <View
        style={[
          styles.bubbleRow,
          mine ? styles.rowMine : styles.rowTheirs,
          groupHead ? styles.bubbleRowGroupHead : null,
        ]}
        testID={`secret-group-e2ee-bubble-${message.messageId}`}
      >
        {mine ? (
          <>
            {/* 목업: 내 말풍선의 시각은 말풍선 **왼쪽 바깥** 바닥에 선다(묶음 끝에만). */}
            {meta}
            {column}
          </>
        ) : (
          <>
            {/* 아바타 조회 키는 senderId(username) 그대로. `senderLabel` 은 사진이 없을 때
                이니셜을 만드는 표시용 이름으로만 쓰인다 — 두 값을 바꿔 넣으면 아바타가 안 뜬다. */}
            <ChatBubbleAvatar
              senderId={message.senderId}
              senderLabel={senderLabel}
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
                    label={senderLabel}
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
    </>
  );
}

function viewableAsFailed(status: string): boolean {
  return status === (NORMAL_MESSAGE_STATUS.failed as unknown as NormalMessageStatus);
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // 리디자인 토큰 — 헤더(chat-room-header)가 이미 리디자인됐는데 본문만 옛 색이면
  // 순검정 헤더 아래로 #111111 리스트가 이어지며 색 단(seam)이 진다. 나머지 스레드
  // 3종과 같은 토큰으로 맞춘다.
  container: { flex: 1, backgroundColor: redesignColors.background },
  // 대화가 하나도 없을 때만 — 빈 화면이 남은 높이를 다 먹고 그 안에서 가운데 선다.
  listContentEmpty: { flexGrow: 1 },
  // ⚠️ 좌우 여백은 **행**(`bubbleRow`)이 든다. 여기에 또 주면 20 + 12 = 32 가 되어
  // 목업(20)보다 말풍선이 안쪽으로 밀린다. 날짜 칩·빈 화면은 가운데 정렬이라
  // 좌우 여백이 필요 없다.
  listContent: { paddingVertical: 8 },
  // 검색이 가리키는 말풍선 — 배경만 옅게 깐다. 가려 둔 본문을 열지는 않는다.
  searchHit: { backgroundColor: 'rgba(216, 248, 89, 0.14)', borderRadius: 8 },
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
  bubbleMine: { backgroundColor: redesignColors.lime, borderTopRightRadius: BUBBLE_TAIL_RADIUS },
  bubbleTheirs: {
    backgroundColor: redesignColors.surface,
    borderTopLeftRadius: BUBBLE_TAIL_RADIUS,
  },
  // ⚠️ 글자색은 말풍선 배경에 따라 갈려야 한다. 상대 말풍선(surface)에서 검정 글자가
  // 안 보이던 사고가 있었으니 대비를 반드시 지킨다: 내 말풍선(라임)엔 어두운 글자,
  // 상대 말풍선엔 밝은 글자.
  body: { fontSize: BUBBLE_FONT_SIZE, lineHeight: BUBBLE_LINE_HEIGHT },
  bodyMine: { color: redesignColors.onLimeHeadline },
  bodyTheirs: { color: redesignColors.onDarkPrimary },
  mediaPlaceholder: { textDecorationLine: 'underline', fontWeight: '600' },
  // 진행률 카드는 내 말풍선(라임) 위에 그리도록 만들어진 컴포넌트라, 같은 톤의
  // 밝은 배경을 깔아 준다.
  progressBar: {
    marginHorizontal: 12,
    marginBottom: 6,
    borderRadius: 12,
    backgroundColor: redesignColors.lime,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: 6 },
  meta: { fontSize: 11 },
  metaMine: { color: redesignColors.onLimeBody },
  metaTheirs: { color: redesignColors.onDarkSecondary },
  retryButton: { paddingHorizontal: 6, paddingVertical: 2 },
  retryLabel: { color: '#B00020', fontSize: 11, fontWeight: '600' },
  // 시스템 알림 행 — 말풍선과 같은 목록의 한 줄. 가운데 정렬 · 알약 배경으로
  // 대화와 구분한다(strip 시절의 모양을 그대로 옮겼다).
  noticeRow: { paddingVertical: 6, alignItems: 'center' },
  noticeText: {
    color: dsColor.neutral.n400,
    fontSize: 12,
    backgroundColor: dsColor.neutral.n700,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  // 푸터 알약 안의 추가 버튼(멤버 초대) — 첨부/전송 아이콘 버튼과 같은 사각 히트영역.
  // 입력칸의 다른 아이콘 버튼과 같은 24×24(Figma 2537:15667) — 더 크면 바 높이가 44 를 넘는다.
  composerExtra: {
    width: COMPOSER_CONTROL_HEIGHT,
    height: COMPOSER_CONTROL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/**
 * 액션 메뉴 호스트 — 리액션 훅은 Hook 규율상 매 렌더 호출돼야 해서 별도 컴포넌트로
 * 격리한다 (다른 세 방과 같은 구조).
 *
 * 리액션 축은 **room** 이다 (그룹은 받을 사람이 여럿). 비밀 그룹은 K_author 재봉인
 * 으로 수정이 가능해 `canEdit` 을 넘긴다 — 일반 채팅 두 방과 갈리는 지점이다.
 * (2026-10-15 에 뺐다가 2026-10-18 에 되살렸다.)
 */
function SecretGroupActionMenuHost({
  target,
  conversationId,
  reactor,
  onClose,
  onEditSubmit,
  onDeleteSelf,
  onDeleteAll,
}: {
  target: NormalGroupMessage | null;
  conversationId: string;
  reactor: string;
  onClose: () => void;
  onEditSubmit: (msg: NormalGroupMessage, newBody: string) => void;
  onDeleteSelf: (msg: NormalGroupMessage) => void;
  onDeleteAll: (msg: NormalGroupMessage) => void;
}) {
  const messageId = target?.messageId ?? '';
  const reactions = useReactionsFor(messageId);
  const toggle = useToggleReaction({ conversationId, messageId, reactor, signalAxis: 'room' });
  const mine = target?.senderId.toLowerCase() === reactor.toLowerCase();
  // 수정 가능 = **본문이 사용자가 친 평문 그대로인 메시지만.** 편집창의 초기값이
  // `target.bodyText` 원문이라, 본문에 규약이 실린 종류(미디어 sentinel · media_ref 봉투 ·
  // 답장 · 카드)를 열면 날 것이 보이고, 저장하면 그 문자열이 그대로 재봉인돼 규약이
  // 깨진다. ⚠️ 삭제는 종류를 가리지 않으므로 이 판정은 '수정' 버튼 노출에만 쓴다.
  // 새 비밀 단톡(`sg_e_`)은 보낸 뒤 고칠 수 없다.
  const editable =
    target !== null &&
    !isEpochGroupId(conversationId) &&
    !isMediaBodyText(target.bodyText ?? '') &&
    decodeMediaRefPayloadOrNull(target.bodyText ?? '') === null &&
    !isReplyBodyText(target.bodyText ?? '') &&
    parseBubblePayload(target.bodyText ?? '').kind === 'plain';
  const myReaction = summarize(reactions, reactor).mine;

  return (
    <SignalMessageActionMenu
      key={messageId || 'none'}
      target={target}
      onClose={onClose}
      mine={mine}
      canEdit={editable}
      myReaction={myReaction}
      onPickReaction={(emoji: ReactionEmoji) => {
        void toggle(emoji);
      }}
      onEditSubmit={onEditSubmit}
      onDeleteSelf={onDeleteSelf}
      onDeleteAll={onDeleteAll}
      // 복사 — 말풍선에 보이는 글만(2026-11-09). 잠긴 글은 내용을 모르니 없다.
      copyText={(m) => (m.lockedByAuthorId !== undefined ? null : copyableTextOf(m.bodyText))}
      testIDPrefix="secret-group-msg-action"
    />
  );
}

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
