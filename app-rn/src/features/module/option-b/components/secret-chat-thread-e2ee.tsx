import { useRouter } from 'expo-router';
import { copyableTextOf } from '@/features/chats/message-edit';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { usePostSignal } from '@/api/hooks/useMessages';
import type { MediaBody } from '@/crypto/normal/media';
import { INLINE_MEDIA_MAX_BYTES, MEDIA_MAX_SIZE } from '@/crypto/normal/media/media';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { describeMediaSendFailure } from '@/features/media/media-failure-message';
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
import { SECRET_CHAT_CAPTURE_TAG } from '@/features/media/screen-capture-guard';
import { useScreenCaptureGuard } from '@/features/media/use-screen-capture-guard';
import { queryClient } from '@/lib/query-client';
import { scheduleTtlDelete, startTtlForRead } from '@/features/chats/ttl-schedule';
import { useAuthStore } from '@/store/auth-store';
import { UiIcon } from '@/components/icons/ui-icons';
import { useMasticonColor, useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { redesignColors, redesignRadius } from '@/theme/redesign';

import { AttachSheet } from '@/features/chats/components/attach-sheet';
import { BubbleBody } from '@/features/chats/components/bubble-body';
import { ChatBubbleAvatar } from '@/features/chats/components/chat-bubble-avatar';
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
import { useRoomSearch, useScrollToSearchHit } from '@/features/chats/use-room-search';
import { notifyQuoteMissing, useMessageJump } from '@/features/chats/use-message-jump';
import { useNewMessageNotice } from '@/features/chats/use-new-message-notice';
import { useScrollToLatestOnOwnSend } from '@/features/chats/use-scroll-to-latest-on-own-send';
import { NewMessageNotice } from '@/features/chats/components/new-message-notice';
import { useTapToReveal } from '@/features/chats/use-tap-to-reveal';
import { translate, useT } from '@/features/i18n/language-store';
import { UnreadCountBadge } from '@/features/chats/components/unread-count-badge';
import { EdgeSwipeBack } from '@/features/chats/components/edge-swipe-back';
import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';
import { DisappearTimerButton } from '@/features/chats/components/disappear-timer-button';
import { ComposerBar } from '@/features/chats/components/composer-bar';
import {
  HEADER_CHROME,
  ModuleShieldFlag,
  TranslateHeaderButton,
} from '@/features/chats/components/chat-room-header';
import { TRANSLATE_ROOM_KIND, translateRoomKey } from '@/features/translate/translate-store';
import { TranslateMenu } from '@/features/translate/translate-menu';
import { useRoomTranslate } from '@/features/translate/use-room-translate';
import { TranslateRoomContext } from '@/features/translate/use-translated-text';
import { fontFamily } from '@/theme';
import {
  BubbleMetaColumn,
  BubbleSenderName,
  TheirBubbleStack,
  ThreadDateDivider,
  ThreadEmptyState,
} from '@/features/chats/components/thread-chrome';
import { TypingIndicator } from '@/features/chats/components/typing-indicator';
import {
  secretDirectTypingConversationId,
  typingKey,
  useTypingSender,
} from '@/features/chats/typing';
import { dateDividerLabel, shouldShowDateDivider } from '@/features/chats/chat-date-separators';
import { mediaSendScope, useMediaProgress } from '@/features/media/media-progress-store';
import {
  LargeVideoBubble,
  SendingVideoBubble,
} from '@/features/chats/components/large-video-bubble';
import { MediaSendProgressCard } from '@/features/chats/components/media-send-progress';
import { NormalMediaMessageBubble } from '@/features/chats/components/normal-media-message-bubble';
import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdBytesToHex,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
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
  messageOptions,
  NORMAL_MESSAGE_STATUS,
  isBubbleGroupHead,
  isBubbleGroupTail,
  isMineNormal,
  showsBubbleAvatar,
  sortNormalMessages,
  type NormalMessage,
} from '@/features/chats/normal-chat-model';
import {
  mergePeerActivity,
  PEER_ACTIVITY,
  peerActivityDotColor,
} from '@/features/chats/peer-presence';
import { useConversationList } from '@/api/hooks/useConversations';
import { toConversationRow } from '@/features/chats/chats-model';
import { chatDraftKey, useChatDraft } from '@/features/chats/chat-draft-store';
import { useDraftHandoff } from '@/features/policy/send/use-draft-handoff';
import { sendFailureDisplayText } from '@/features/chats/in-flight-sends';
import {
  isSecretRoomDeleted,
  useSecretPeerConversationsStore,
} from '@/features/chats/secret-peer-conversations-store';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import { ThreadOlderSkeleton } from '@/features/chats/components/thread-older-skeleton';
import { sameThreadRowProps } from '@/features/chats/thread-row-memo';
import { ReactionRow } from '@/features/chats/components/reaction-row';
import {
  useReactionToggler,
  useReactionsFor,
  useToggleReaction,
} from '@/features/chats/use-message-reactions';
import { summarize, type ReactionEmoji } from '@/features/chats/reactions';
import { SignalMessageActionMenu } from '@/features/chats/components/signal-message-action-menu';
import { useCopresenceSetting } from '@/features/chats/use-copresence-setting';
// P2-CD Step 1 이후 · 서버 방 개념 폐기 · secret-key-meta endpoint 410 Gone.
// 비밀 1:1 은 · peer 축 K_author 만 존재 · "방장" 개념 자체가 사라졌다 (같은 상대와
// 방이 여러 개 생기는 옛 UX 도 폐기). 배지 없이 헤더만 렌더.
import { MEDIA_ALBUM_KIND, MEDIA_ALBUM_MAX, newMediaAlbumId } from '@/features/chats/media-album';
import { useAttachActions } from '@/features/chats/use-attach-actions';
import { playSendSound } from '@/features/chats/send-sound';
import {
  buildFriendCardBodyFromSummary,
  parseBubblePayload,
  type SecretShortcutCardPayload,
} from '@/features/chats/chat-card';
import { useSecretShortcut } from '@/features/chats/use-secret-shortcut';
import { FriendSharePicker } from '@/features/chats/components/friend-share-picker';
import { useRoomPolicy } from '@/features/chats/use-room-policy';
import { toDisappearPreset, type DisappearPreset } from '@/features/chats/disappear-presets';
import {
  latestTimestamp,
  peerMessagesOf,
  useReadReceipts,
} from '@/features/chats/use-read-receipts';
import { secretDirectRoomScope } from '@/features/chats/signal-axis';
import { useNormalLargeVideoSend } from '@/features/chats/use-normal-large-video-send';
import { useNormalMediaSend } from '@/features/chats/use-normal-media-send';
import { usePeerPresence } from '@/features/chats/use-peer-presence';
import { useRoomPresence } from '@/features/chats/use-room-presence';
import { useSecretDirectPresence } from '@/features/chats/use-secret-direct-presence';
import { useRoomKAuthorPresence } from '../use-room-presence';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useOnlineResolver } from '@/features/friends/use-online-resolver';
import { senderDisplayLabel } from '@/features/chats/chat-room-model';
import { useDisplayName } from '@/features/friends/use-display-name';

import { encodeReplyBodyText, isReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { toBase64 } from '@/crypto/encoding';
import { aeadEncrypt } from '@/crypto/normal/primitives/aead';
import { randomBytes } from '@/crypto/normal/primitives/random';
import { useKAuthorSessionStore } from '../k-author-session-store';
import type { ReplyQuoteWire } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText, stripTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { quoteFromMessage, resolveReplyBody } from '@/features/chats/reply-view-model';
import { ReplyComposerBar, ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { SwipeToReply } from '@/features/chats/components/swipe-to-reply';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { COMPOSER_CONTROL_HEIGHT } from '@/features/chats/composer-metrics';

import { usePeerModuleState } from '../peer-module-presence';
import { useSecretConversation } from '../use-secret-conversation';
import { secretSendFailureMessage } from '../secret-send-failure-message';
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
import { collapseMediaAlbums, type MediaAlbumTag } from '@/features/chats/media-album';
import { useRoomPhotoViewer } from '@/features/chats/use-room-photo-viewer';
import { SystemNoticeStrip } from '@/features/chats/components/system-notice-strip';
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

/**
 * SecretE2eeChatThread · Option B · 비밀 채팅 1:1 UI.
 *
 * `NormalE2eeChatThread` 와 · 동일 UX · Signal 파이프라인 재사용. 유일한 차이 ·
 * useSecretConversation (K_seal 파생 vault sessionStore + prekeyStore) 소비.
 *
 * `SecretModuleGate` 하위에서만 · 렌더되므로 · 이 컴포넌트는 · vault 준비 완료
 * 를 · 가정 · 로컬 게이팅 · 안 함.
 *
 * ## 두 축을 받는다 — 방(roomId) 과 상대(peerUserId) · 방장별 방 분리 (6단계)
 *
 * 비밀 1:1 은 이제 **방장별로 방이 갈린다** (`sd_` + sha256(방장|상대)). 같은 상대와
 * 방이 둘 있을 수 있으므로 상대 이름만으로는 어느 방인지 정해지지 않는다.
 *
 *   - `roomId`     · 저장 · K_author · 읽음 커서 · 정책/잠금 · 재실 신호(`room_active`)
 *   - `peerUserId` · Signal 세션 · **서버 신호 라우팅**(peer 축 · `POST /signals`)
 *
 * ⚠️ 서버는 `sd_` 방을 모른다 (비밀 1:1 은 서버 리소스가 없다). 그래서 peer 축 신호의
 * `peer_user_id` 슬롯에는 **반드시 상대 username** 이 들어가야 한다 — 방 id 를 넣으면
 * 없는 사용자로 라우팅돼 삭제·수정·저장 승인·읽음 커서가 통째로 죽는다.
 *
 * ## 메시지 액션 (수정 · 삭제)
 *
 * 자기 메시지 · 롱프레스 · → · Modal · 3 선택:
 *   - 수정 · K_author 로 · 재봉인 · 로컬 UPDATE + `edit` 시그널 · 서버 브로드캐스트
 *     · peer 는 · 새 ciphertext · 로 · 로컬 · 재-decrypt (app-message-action-handler).
 *   - 나에게만 삭제 · 로컬 DB DELETE 만 · UI · 즉시 · 반영.
 *   - 모두에게 삭제 · `delete` 시그널 · 서버 브로드캐스트 · peer · 로컬 DELETE ·
 *     자기 · 로컬 DB · 도 · DELETE.
 * K_author 부재 · lockedByAuthorId · 세팅된 메시지는 · 롱프레스 · 무시 (봉인
 * 재-봉인 불가).
 */

/**
 * 전송 실패 문구 — 텍스트·카드·대용량 동영상이 **같은 말**을 하도록 한 군데 모은다.
 *
 * 예전엔 이 세 경로가 제각각이었고 그나마도 대부분 `console.warn` 뿐이라, 사용자에게는
 * "글이 그냥 사라진다" 로만 보였다. 사유별로 다음 행동이 다르기 때문에(모듈을 붙여라 /
 * 잠시 후 다시 / 방을 다시 열어라) 뭉뚱그린 한 문장으로 합치지 않는다.
 *
 * 봉인 실패처럼 **예외로 올라오는** 경우(`kauthor_missing_self` = 모듈 미부착 등)는
 * 그룹 스레드와 공용인 `secretSendFailureMessage` 가 사유별 문구를 만든다 — 여기
 * 상수는 예외 없이 조용히 noop 되는 두 경우(파이프라인 미준비 · peer 미해결)만 담당.
 */
// 문구는 알림을 띄우는 순간의 언어로 고른다(모듈 로드 시점에 고정하지 않는다).
const sendFailTitle = () => translate('Send Failed', '전송 실패');
/** 파이프라인 미준비(noop fallback) — 빈 messageId 로만 드러난다. */
const sendFailNotReady = () =>
  translate(
    'The secure channel isn’t ready yet. Please try sending again in a moment.',
    '보안 채널이 아직 준비되지 않았습니다. 잠시 후 다시 보내 주세요.',
  );
/** 상대 미해결. 1:1 이라 peer 가 없으면 파이프라인 전체가 noop 이다. */
const sendFailNoPeer = () =>
  translate(
    'Couldn’t identify the other person. Leave the chat and come back in.',
    '상대를 확인하지 못했어요. 방을 나갔다 다시 들어와 주세요.',
  );
/** 이전 첨부가 아직 올라가는 중. */
const attachBusyMessage = () =>
  translate(
    'The previous file is still being sent. Please try again in a moment.',
    '이전 파일을 아직 보내는 중입니다. 잠시 후 다시 시도해 주세요.',
  );

export function SecretE2eeChatThread({
  roomId,
  peerUserId: peerFromRoute,
}: {
  roomId: string;
  /**
   * 라우트가 아는 상대. 알림·검색·인앱 배너처럼 `peer` 를 안 싣는 진입 경로에서는
   * 빈 문자열로 온다 — 그때는 아래에서 방 기록으로 복원한다.
   */
  peerUserId: string;
}) {
  const t = useT();
  const myColors = useMyBubbleColors();
  // 대화 축 = **방 id** (6단계). 저장 · 정책 · 잠금 · 읽음 커서 · 재실 신호가 이 값을 쓴다.
  // 서버로 나가는 peer 축 신호에는 `peerUserId` 를 쓴다 (파일 상단 ⚠️ 참조).
  const conversationId = roomId;
  // 상대 복원 — 방 id 는 sha256 이라 **거기서 상대를 되꺼낼 수 없다.** 방 기록
  // 스토어가 유일한 로컬 소스다 (`noteStarted` 가 `peer` 를 함께 남기는 이유).
  //
  // 라우트가 아니라 여기서 하는 이유: 라우트는 훅을 하나도 안 쓰는 순수 dispatch 로
  // 둬야 한다 (분기 스위트가 모듈을 다시 읽어 들여 React 인스턴스가 갈린다).
  //
  // 지운 방 표식에서는 복원하지 않는다 (2026-10-20) — 예전엔 지우면 기록이 없어 여기서
  // 빈 값이었다. 표식으로 남긴 뒤에도 옛 알림 같은 묵은 경로로 지운 방에 들어오면 같아야 한다.
  const peerFromRoom = useSecretPeerConversationsStore((s) => {
    const record = s.records[roomId];
    return record === undefined || isSecretRoomDeleted(record) ? '' : record.peer;
  });
  useEffect(() => {
    // 재시작 직후에는 메모리가 비어 있다 — SecureStore 에서 한 번 올린다 (멱등).
    void useSecretPeerConversationsStore.getState().hydrate();
  }, []);
  const peerUserId = peerFromRoute !== '' ? peerFromRoute : peerFromRoom;
  // FLAG_SECURE parity: block screenshots/recording while the secret E2EE
  // thread is focused. Android fully prevents capture; iOS can only DETECT a
  // screenshot after the fact (expo-screen-capture limitation) — we do not add
  // the iOS listener here, matching legacy behavior. Wrapped in the shared
  // useScreenCaptureGuard hook, which fires prevent on focus, allow on blur,
  // and silently swallows rejections (emulators without the native module).
  useScreenCaptureGuard(SECRET_CHAT_CAPTURE_TAG);

  const router = useRouter();
  // 방장이 이 방을 폭파하면 스스로 나간다 — 전역 핸들러는 어느 방이 열려 있는지
  // 모르므로 표식만 남기고, 자기 id 를 아는 이 화면이 퇴장을 담당한다.
  useExitOnBlast(roomId);
  const { composerBottomInset, keyboardLift } = useKeyboardLift();
  const username = useAuthStore((s) => s.username);
  // Step 5 (2026-08-03) · props · 로 · peerUserId · 를 · 직접 · 받음 (원 · route peer param
  // fallback · 로직 · 은 · chat/[conversationId].tsx · 라우팅 · 층에서 · 처리).
  //
  // 헤더 제목 — 예전엔 `peerUserId` 를 그대로 찍어 **상대 아이디**가 보였다. 서버 요약이
  // 있으면 목록과 같은 순수 함수(`toConversationRow`)로 제목을 뽑아 목록·헤더가 어긋나지
  // 않게 한다. P2-CD 이후 비밀 1:1 은 서버 방이 없어 요약 키도 peer 축이다
  // (conversation_id ≡ peerUserId) — 요약이 아직 없으면 기존처럼 아이디로 떨어진다.
  //
  // ⚠️ 요약만으로는 부족하다 — 이력이 0 인 방은 요약 행 자체가 안 만들어져서
  // (`use-local-normal-conversations.ts` 의 `!hasHistory && !includeEmpty → continue`)
  // 막 만든 방의 제목이 raw 계정 아이디로 떨어진다. 친구 캐시 폴백을 하나 더 둔다.
  // 이 컴포넌트는 이미 `useAvatarResolver`(= useFriends)를 타므로 React Query 의존이
  // 새로 생기지는 않는다 — 다만 이 스레드를 렌더하는 테스트는 `use-display-name` 도
  // 함께 jest.mock 해야 한다.
  const resolveDisplayName = useDisplayName();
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
    // 종류까지 봐야 한다 — 비밀 1:1 요약은 방 축(`sd_`) 키인데, 같은 id 로 만들어진
    // **정상 파생 행**이 목록에 섞이면 종류 없는 find 가 그걸 집는다. 그 행의 제목은
    // 상대 이름이 아니라 방 id 다(파생 경로가 peerUserId 를 방 id 로 채우고,
    // `toConversationRow` 의 마지막 폴백이 `conversation_id`). 정상 1:1 스레드도
    // 같은 이유로 `type === 'normal'` 을 건다.
    const summary = conversations.list.find(
      (c) => c.conversation_id === conversationId && c.type.toLowerCase() === 'secret',
    );
    const fromSummary = summary === undefined ? '' : toConversationRow(summary, username).title;
    // 제목이 peerUserId 거나 **방 id** 면 어느 쪽도 이름을 못 채운 것이라 폴백으로 넘긴다.
    // 정상 1:1 은 id ≡ peer 라 peerUserId 비교 하나로 걸렸지만, 비밀 1:1 은 방장별 방
    // (`sd_`) 이후 id ≠ peer 가 되어 방 id 가 이 가드를 그냥 통과했다 — 헤더와 말풍선
    // 라벨(`peerLabel`)이 한 값이라 아바타 이니셜까지 `SD` 로 떨어졌다
    // (2026-08-25 에뮬 `sd_7a9e765a…` 실측).
    if (fromSummary.length > 0 && fromSummary !== peerUserId && fromSummary !== conversationId) {
      return fromSummary;
    }
    return resolveDisplayName(peerUserId) || peerUserId || t('Secret Chat', '비밀 채팅');
  }, [conversations.list, conversationId, username, peerUserId, resolveDisplayName, t]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 파일 모아보기 — 설정 시트의 줄에서 연다. 스레드 안 모달이라 비밀방 관문 안에 남는다.
  const [filesOpen, setFilesOpen] = useState(false);
  // 방 정책 — 설정 시트에서 저장하던 값들을 실제로 소비한다.
  const policy = useRoomPolicy(conversationId);
  // 눌러서 보기: 공개된 메시지 id 집합. 방을 나가면 사라진다(다시 들어오면 다시 가려짐).
  const {
    revealedIds,
    reveal,
    hide: hideRevealed,
    clearAll: clearReveal,
    backgroundClearActive,
  } = useTapToReveal(policy.tapToRevealEnabled);
  const [actionTarget, setActionTarget] = useState<NormalMessage | null>(null);
  // 말풍선 아래 반응 칩을 누르면 그 이모지로 내 반응을 추가/해제한다(2026-09-29 목업).
  // 롱프레스 시트와 같은 판정 · 같은 신호 축이다.
  const toggleReaction = useReactionToggler({
    conversationId,
    reactor: username,
    signalAxis: 'peer',
    signalTargetId: peerUserId,
  });
  const { messages, sendMessage, sendMediaMessage, retryMessage, markRead } = useSecretConversation(
    roomId,
    peerUserId,
  );
  const uploadScope = mediaSendScope(username, conversationId, true);
  const {
    uploading,
    sendMedia,
    readLastError,
    beginPreflight,
    cancelPreflight,
    progressKey: inlineSendKey,
  } = useNormalMediaSend(
    [peerUserId],
    { kind: 'direct', conversationId, authorId: username },
    uploadScope,
  );
  // 큰 동영상 — 암호화 %/업로드 % 를 여기서 받아 입력창 위에 띄운다 (정상 1:1 과 동일).
  const largeVideoSend = useNormalLargeVideoSend(uploadScope);
  // 인라인·대용량 둘 중 살아 있는 전송의 진행률 키 (다른 스레드와 동일 규율).
  const sendProgressKey = inlineSendKey ?? largeVideoSend.progressKey ?? null;
  // 첨부 잠금은 **두 경로를 다** 봐야 한다. `uploading` 은 인라인 업로드 훅의 state 라
  // 청크 경로(`useNormalLargeVideoSend`)를 모른다 — 나머지 세 스레드는 이미 이렇게
  // 잠그는데 비밀 1:1 만 빠져 있어서, 2GB 대용량이 올라가는 몇 분 동안 `+` 가 열려
  // 있었고 그 사이 하나 더 고르면 같은 방에 전송이 겹쳐 돌았다.
  const attachBusy = uploading || largeVideoSend.progress !== null;
  // `readFailureReason` 은 ref 기반이라 await 직후에 읽어도 최신값이다(state 였다면
  // 아직 갱신 전 null 이 잡혀 사유를 못 보여 준다).
  const { prepareLargeVideo, readFailureReason: readLargeVideoFailure } = largeVideoSend;
  const postSignal = usePostSignal();

  // ── 동시 접속(co-presence) ────────────────────────────────────────────────
  // "내 메시지 잠금" 이 켜져 있으면 내가 이 방을 보고 있을 때만 상대가 내 메시지를
  // 읽을 수 있다. 모듈을 붙이는 순간 그 사람과의 방이 전부 열리는 폭을 방 단위로
  // 좁히는 설정이다. 스위치는 채팅 설정 시트에 있고(2026-11-05), 상단바 설명줄이 지금
  // 상태를 늘 보여 준다. 값과 토글은 재실 로직과 짝이라 이 화면이 그대로 쥔다.
  //
  // 네 조각이 짝이다:
  //   1. useRoomPresence  · 내가 방에 있다/없다를 서버에 알린다(강제의 근거).
  //   2. useCopresenceSetting · 설정 자체(정본은 서버).
  //   3. usePeerPresence  · 상대가 어디 있는지(헤더 점). 상대 메시지가 잠겼을 때
  //      "저쪽이 방에 없어서" 임을 사용자가 알 수 있는 유일한 단서.
  //   4. usePeerModuleState · 상대 **모듈이 붙어 있는지**. (3) 이 읽는
  //      `module_heartbeat`/`module_off` 는 Option B 이관 후 아무도 안 보내서, 헤더는
  //      상대가 자석을 뗐다 붙여도 영영 안 바뀌었다. 같은 사실이 `/kauthor/relay` 의
  //      `revoke_kauthor`/`restore_kauthor` 로 이미 도착하고 있어 그걸 겹친다 —
  //      프레임 도착 즉시(릴레이 재획득 왕복을 기다리지 않고) 점이 바뀐다.
  useRoomPresence(conversationId);
  // 위 신호는 서버가 방 멤버에게 돌리는데 비밀 1:1 은 서버에 방이 없다 — 헤더 점이 늘 회색이었다.
  // 상대에게는 peer 축으로 같은 신호를 보낸다(`use-secret-direct-presence`).
  useSecretDirectPresence({ roomId: conversationId, peerUserId, currentUser: username });
  // "내 메시지 잠금" 을 켠 방이면, 이 화면을 벗어나는 순간 상대 화면에서 내 메시지가
  // 잠긴다 (자석을 뗀 것과 같은 상태). 위 useRoomPresence 는 서버에 재실을 알려 새
  // 요청을 막게 하고, 이건 상대가 **이미 받아 들고 있는** 사본을 버리게 한다.
  useRoomKAuthorPresence({
    roomId: conversationId,
    selfId: username,
    peers: [peerUserId],
    enabled: true,
  });
  const { required: copresenceRequired, toggle: toggleCopresence } =
    // 로컬 축은 방 id(회수 신호·폭파가 방 단위) · 서버 축은 peer (잠금 판정이
    // peer_kauthor_meta 를 읽는다). 두 축을 섞으면 잠금이 조용히 무력화된다.
    useCopresenceSetting(conversationId, peerUserId);
  const roomActivity = usePeerPresence(conversationId, username);
  // ⚠️ 2번째 인자는 **나(수신자)의 id** 다. copresence 범위 revoke/restore 프레임의
  // `peer_ids` 에는 받는 쪽 자신이 들어 있어서(kauthor-relay-dispatcher 의 축 규율 —
  // K_author 저장 키의 peer 자리에는 자기 이름), store 의 peer 축 키도 나다.
  // conversationId(≡peerUserId) 를 넘기면 entry[상대].peers[상대] 를 읽게 되어
  // reason='copresence' 이벤트가 점에 영영 반영되지 않았다 — 자석 뗌(device 축)만
  // 동작하던 원인.
  const peerModuleState = usePeerModuleState(peerUserId, username);
  const peerActivity = mergePeerActivity(roomActivity, peerModuleState);
  // 상대 온라인(방에 있음) 점 = 설정에서 고른 마스티콘 색.
  const masticonColor = useMasticonColor();
  const presenceDotColor = peerActivityDotColor(peerActivity, masticonColor);
  // 상대 프로필 사진 — 친구 목록 캐시에서 푼다(친구가 아니면 이니셜 폴백).
  const resolveAvatarUri = useAvatarResolver();
  // 아바타 모서리 배지 — 접속 중이면 라임. 사진과 **같은 축**(친구 캐시)을 본다.
  const resolveOnline = useOnlineResolver();
  // 카카오식 안읽은 인원 수 — 읽음 커서를 주고받아 메시지별로 남은 인원을 센다.
  // 라이브 스택은 서버 무저장 relay 라 서버 영수증이 없어서, 커서 시그널이 유일한 출처다.
  const unreadReadersFor = useReadReceipts({
    conversationId,
    currentUser: username,
    latestSeenTs: latestTimestamp(messages),
    peerMessages: peerMessagesOf(messages, username),
    sendReadReceipts: policy.readReceiptEnabled,
    expectedReaders: 1,
    // 비밀 1:1 · 서버 방 없음 · signal 라우팅은 peer 축 (상대 username).
    // 저장/표시 축(conversationId)은 방 id 라 두 값이 갈린다.
    signalAxis: 'peer',
    signalTargetId: peerUserId,
  });

  // 방을 나가면 이 방 미디어 평문(RAM)도 함께 폐기한다. 캐시의 수명이 곧 "방에
  // 머무는 동안" 이라는 약속이 여기서 지켜진다 — 이 줄이 없으면 방을 나가도
  // 평문이 RAM 에 남아 K_author 회수가 무의미해진다.
  useEffect(
    () => () => useSecretPlaintextCache.getState().clearConversation(conversationId),
    [conversationId],
  );

  const sorted = useMemo(() => sortNormalMessages(messages), [messages]);
  const displayAll = useMemo(() => [...sorted].reverse(), [sorted]);
  // 여러 장 사진 묶음은 대표 행(가장 최신 장) 하나로 접는다 — 비밀방은 잠기지 않은 DRM
  // 사진만. 목록 · 검색 · 아바타/시각 묶음 판정 · 날짜 구분이 전부 이 접힌 축을 쓴다.
  // 아직 안 읽은 옛 쪽이 남았는지 — 묶음 접기(쪽 경계에 걸린 묶음은 다음 쪽까지 미룬다)와
  // 위로 더 읽기가 같이 쓴다.
  const hasOlder = useSecretSignalMessageStore((s) => s.olderByConversation.get(roomId) === true);
  const albums = useMemo(
    () => collapseMediaAlbums(displayAll, canGroupSecretBundle, { olderNotLoaded: hasOlder }),
    [displayAll, hasOlder],
  );
  const displayData = albums.rows;
  // 맨 아래 자리가 **미아 알림**(앵커 메시지가 목록에 없는 것)을 맡기 위한 집합.
  // 아무도 안 맡으면 나갔다는 줄이 조용히 사라진다.

  // 방 안 검색. 잠긴 행(K_author 부재)은 `chat-room-search-model` 이 알아서 제외한다
  // — 있는 척하면 "검색은 되는데 열면 자물쇠" 가 된다.
  // ⚠️ 검색은 '눌러서 보기' 로 가려 둔 말풍선을 **열지 않는다** — 위치만 알려 준다.
  //    열어 버리면 검색창이 가림을 우회하는 통로가 된다.
  const search = useRoomSearch(displayData);
  // 답장 인용을 누르면 원본으로 — 검색과 같은 스크롤 장치를 쓴다.
  const jump = useMessageJump(displayData);
  const listRef = useRef<FlatList<NormalMessage>>(null);
  // 대화 번역 — 기기 안에서만 옮기고, 번역문은 이 방 칸에만 메모리로 둔다(방을 나가면 버린다:
  // `clearRoomTranslations`). 가려진 말풍선은 본문을 그리지 않아 옮기지도 않는다.
  const translateKey = translateRoomKey(TRANSLATE_ROOM_KIND.secret, conversationId);
  const roomTranslate = useRoomTranslate(translateKey);
  useScrollToLatestOnOwnSend(listRef, displayData[0], username);
  const newMessage = useNewMessageNotice(listRef, displayData[0], username);

  // 쪽 단위 읽기 (`message-page`) — 최근 쪽만 풀어 두고, 위로 올리면(inverted 라 목록 끝) 한 쪽씩
  // 더 푼다. 겹쳐 부르지 않게 한 번에 하나만.
  const loadingOlderRef = useRef(false);
  const loadOlder = useCallback(() => {
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    void useSecretSignalMessageStore
      .getState()
      .loadOlderConversation(roomId)
      .catch(() => 0)
      .finally(() => {
        loadingOlderRef.current = false;
      });
  }, [roomId]);
  // 방 안 검색은 예전처럼 방 전체에서 찾는다 — 검색을 여는 순간 남은 쪽까지 다 읽는다.
  useEffect(() => {
    if (!search.open || !hasOlder) return;
    void useSecretSignalMessageStore
      .getState()
      .loadEntireConversation(roomId)
      .catch(() => undefined);
  }, [search.open, hasOlder, roomId]);
  // 파일 모아보기도 방 전체에서 모은다 — 여는 순간 남은 쪽까지 다 읽는다(검색과 같은 규율).
  // 잠긴 행(K_author 부재)은 `collectChatFiles` 가 뺀다.
  // 실패하면 모아보기가 안내와 [다시 시도] 를 그린다 — 그래서 여기서 오류를 삼키지 않는다.
  const loadAllFiles = useCallback(
    () => useSecretSignalMessageStore.getState().loadEntireConversation(roomId),
    [roomId],
  );
  const chatFiles = useMemo<ChatFileItem[]>(
    () => (filesOpen ? collectChatFiles(messages, username) : []),
    [filesOpen, messages, username],
  );
  // 방을 나가면 최근 쪽만 남기고 푼 평문을 메모리에서 내린다 — 다음에 열 때도 한 쪽부터.
  useEffect(
    () => () => useSecretSignalMessageStore.getState().releaseOlderConversation(roomId),
    [roomId],
  );
  const { onScrollToIndexFailed } = useScrollToSearchHit(
    listRef,
    jump.targetIndex ?? search.targetIndex,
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
  const [inputText, setInputText] = useChatDraft(chatDraftKey('secret', conversationId));
  // 일반방 보안 카드에서 [비밀방으로] 넘긴 초안 — 채우기만 하고 보내지 않는다(받은 뒤 원래 방 초안을 지운다).
  useDraftHandoff(peerUserId, inputText, setInputText);
  // '작성 중' 표시(2026-10-30) — 비밀 1:1 은 방 id(`sd_…`)를 실어 보낸다 — 같은 상대와 방이 둘일 수
  // 있다(방장별 방 분리). 글자는 싣지 않는다(`typing.ts`). 옛 비밀 1:1(`sd_` 형식이 아닌 방 id)은
  // 싣지 않는다 — 양쪽 방 id 가 서로 달라 어느 쪽에도 안 보였다 (2026-10-31 ·
  // `secretDirectTypingConversationId`).
  useTypingSender(
    peerUserId !== ''
      ? {
          peers: [peerUserId],
          conversationId: secretDirectTypingConversationId(conversationId),
          secret: true,
        }
      : null,
    inputText,
  );
  // 3초펑 · 자동 삭제 · 타이머 상태. 0 = off · 3/5/10/30/60 초 · cycle. 다른 3방과 같은
  // 영속 경로(ttl-schedule.ts)다: 발신측은 보낸 순간부터 scheduleTtlDelete(앱 재시작
  // 생존), 수신측은 본문 가장 바깥의 TTL 껍질을 구독 층이 벗겨 rememberTtl 로 기억했다가
  // 방을 열어 읽는 순간 startTtlForRead 로 센다. (옛 companion 'disappear' 시그널 +
  // raw setTimeout 쌍은 앱 재시작에 예약이 소실돼 폐기 — 로드맵 "재시작 후에도 유지" 위반.)
  // 3초펑 타이머 — **방 설정의 기본 시간에서 파생**하고, 사용자가 ⏱ 로 고른 값이 있으면
  // 그게 이긴다(지금 이 대화에서 고른 값이 방 기본값보다 우선).
  //
  // 정책은 GET 이라 늦게 도착한다. 예전엔 effect 로 "도착하면 setState" 했는데, 그건
  // 렌더를 한 번 더 돌리고(cascading render) 그 프레임 동안 타이머가 0 으로 보인다.
  // 파생으로 두면 정책이 도착한 렌더에서 바로 맞는 값이 나온다.
  const [pickedTimer, setPickedTimer] = useState<DisappearPreset | null>(null);
  const disappearSec: DisappearPreset = pickedTimer ?? toDisappearPreset(policy.disappearAfterSec);

  // 스와이프로 잡은 답장 대상. null 이면 일반 전송.
  const [replyTarget, setReplyTarget] = useState<ReplyQuoteWire | null>(null);

  // 입력창이 넘겨 준 글(`sendText`)을 보낸다 — iOS 는 조합 중인 한글을 확정한 실제 글이라
  // state(`inputText`)보다 정확하다(`ComposerBar` · `text-composition`).
  const handleSend = useCallback(
    async (sendText?: string) => {
      const text = (sendText ?? inputText).trim();
      if (!text) return;
      if (peerUserId === '') {
        // ⚠️ release 에서도 남긴다. 이 return 은 "전송도 안 되고 화면에도 아무것도
        // 안 뜨는" 상태를 만드는데 __DEV__ 로 막아두면 사용자는 메시지가 사라지는
        // 것만 겪고 로그엔 흔적이 없다 — 실제로 이 침묵이 원인 추적을 막았다.

        console.warn('[secret-e2ee] peer not resolved · 전송 불가 · roomId:', conversationId);
        // 로그만으로는 부족했다. 보내기 버튼이 그냥 **무반응**이라 사용자는 앱이 멈춘
        // 줄 알았다. 입력 텍스트는 그대로 둔다 — 아직 지우지 않은 지점이라 사용자가
        // 방을 다시 연 뒤 그대로 다시 누르면 된다.
        Alert.alert(sendFailTitle(), sendFailNoPeer());
        return;
      }
      setInputText('');
      // 답장이면 인용을 평문 안에 sentinel 로 실어 보낸다 — 파이프라인이 그대로
      // 암호화하므로 "누가 누구 말에 답했는지" 가 서버에 남지 않는다.
      const replied = replyTarget === null ? text : encodeReplyBodyText(replyTarget, text);
      // 타이머는 **가장 바깥**이다 — 답장 봉투를 감싸므로 받는 쪽이 껍질을 벗기면
      // 기존 코덱이 아는 그대로가 남는다 (다른 3방과 같은 규율 · 0 이면 안 감싼다).
      const timer = disappearSec;
      const wire = encodeTtlBodyText(timer, replied);
      setReplyTarget(null);
      // ⏱ 로 고른 값은 **다음 한 통에만** 붙는다 — 보내고 나면 방 기본값 파생으로
      // 복귀한다 (disappear-timer-button 의 공용 규율 · 다른 3방과 동일한 one-shot).
      setPickedTimer(null);
      // 낙관적 버블조차 안 남는 실패(파이프라인 미준비 · DAO 봉인 실패)에서 쓰는 복구.
      // 입력창을 이미 비운 뒤라 이걸 안 하면 사용자가 친 글이 통째로 증발한다.
      const restoreComposer = () => {
        setInputText(text);
        if (replyTarget !== null) setReplyTarget(replyTarget);
      };
      try {
        const messageId = await sendMessage(wire);
        // 빈 id = 파이프라인 미준비 fallback(`noopSendMessage`). throw 가 아니라서
        // 여기까지 성공처럼 흘러오는데, 실제로는 아무것도 안 나갔고 낙관적 버블도
        // 없다 — 사용자에겐 "보냈는데 양쪽 다 안 뜬다" 로만 보인다. 사용자가 친
        // 글을 되돌려 주고(입력창은 이미 비운 뒤다) 실패를 분명히 알린다.
        if (messageId.length === 0) {
          restoreComposer();
          Alert.alert(sendFailTitle(), sendFailNotReady());
          return;
        }
        // 보낸 쪽은 **보낸 순간부터** 센다 (받는 쪽은 자기가 읽은 순간부터). raw
        // setTimeout 이 아니라 영속 예약이라 앱을 껐다 켜도 만료가 지켜진다. 옛
        // 'disappear' 시그널+setTimeout 쌍은 재시작에 양쪽 예약이 소실됐고, 수신자가
        // 시그널 시점에 오프라인이면 아예 사라지지 않았다. 수신측 예약은 위 TTL 껍질
        // → 구독 층 rememberTtl → 이 파일 startTtlForRead 가 받친다 (0 이면 no-op).
        scheduleTtlDelete(conversationId, messageId, timer);
      } catch (error) {
        // 전송 실패는 release 에서도 반드시 보여야 한다. fail-closed 자체는 옳다 —
        // 모듈 없이 봉인이 나가면 그게 사고다. 다만 **왜** 막혔는지는 말해 줘야 한다.
        console.warn('[secret-e2ee] sendMessage failed', error);
        // ⚠️ 여기로 오면 **화면에 아무 흔적도 없다.** 옛 주석은 "낙관적 append 가 이미
        // 화면에 남아 있다" 고 적어 뒀지만 사실이 아니다: `sendMessage` 는 낙관적
        // append(=DAO insert) 를 가장 먼저 하고, 그 뒤 파이프라인 단계는 자기 실패를
        // 삼켜 status=failed 로 바꾸고 정상 반환한다. 즉 여기까지 예외가 올라온 건
        // insert 자체가 실패했다는 뜻이라 실패 버블도 재시도 버튼도 없다 —
        // `kauthor_missing_self`(모듈 미부착)가 대표 사례고, 입력창은 이미 비워진 뒤라
        // 사용자에겐 글이 그냥 사라진 것으로 보였다. 그래서 입력을 되돌리고 알린다.
        restoreComposer();
        Alert.alert(sendFailTitle(), secretSendFailureMessage(error));
      }
    },
    [inputText, setInputText, sendMessage, conversationId, peerUserId, replyTarget, disappearSec],
  );

  // 첨부 — 봉인/업로드/전송 + 3초펑. 첨부 메뉴의 사진 · 동영상 · 문서가 이 경로를 탄다.
  //
  // ⚠️ 반드시 `uploaded.messageId` 를 그대로 쓴다. sendMedia 가 mediaSeal AD 에 이미
  // 그 값을 심었으므로, 새 id 를 만들면 봉투와 AD 가 어긋나 아무도 못 연다.
  const sendPickedFile = useCallback(
    async (picked: PickedFile, album?: MediaAlbumTag, say: AttachAlert = Alert.alert) => {
      // ⚠️ 두 가드 모두 예전엔 조용한 return 이었다. 사용자는 문서를 고른 뒤 아무
      // 일도 안 일어나는 것만 겪고("문서 보내기가 안 된다") 로그에도 흔적이 없었다.
      // 여러 장이면 알림 대신 throw — 묶음 전송이 모아서 한 번만 알린다(`runAttachImages`).
      if (peerUserId === '') {
        const reason = translate(
          'Couldn’t identify the other person. Please reopen the chat.',
          '상대를 확인하지 못했습니다. 방을 다시 열어 주세요.',
        );
        if (album) throw new Error(reason);
        say(translate('Attachment Failed', '첨부 실패'), reason);
        return;
      }
      if (attachBusy) {
        if (album) throw new Error(attachBusyMessage());
        say(translate('Attaching', '첨부 중'), attachBusyMessage());
        return;
      }
      const timer = disappearSec;
      // ⏱ one-shot 규율은 첨부도 텍스트와 같다 — 고른 값은 이 한 건에만 붙고
      // 바로 방 기본값 파생으로 복귀한다.
      setPickedTimer(null);
      const uploaded = await sendMedia(picked);
      if (uploaded === null) {
        // 원인을 동기적으로 읽는다 — 100MB 초과인지 네트워크인지 알려야 다음 행동이 정해진다.
        const reason = describeMediaSendFailure(readLastError());
        if (album) throw new Error(reason);
        say(translate('Attachment Failed', '첨부 실패'), reason);
        return;
      }
      // 원본 파일명을 봉투(E2E plaintext) 에 같이 실어야 받는 쪽이 `📄 계약서.hwp`
      // 로 그리고, 저장할 때 확장자까지 맞출 수 있다. 서버는 봉투 안을 못 본다.
      await sendMediaMessage({
        mediaBody: uploaded.mediaBody,
        messageId: uploaded.messageId,
        ...(uploaded.fileName !== undefined && { filename: uploaded.fileName }),
        ...(album !== undefined && { album }),
        // 3초펑 — 타이머 껍질은 wire 본문 **가장 바깥**에 실린다(텍스트와 동일 규율).
        // 수신측은 구독 층이 벗겨 rememberTtl → 방을 열어 읽는 순간 startTtlForRead.
        ...(timer > 0 && { ttlSec: timer }),
      });
      // 미디어 · 3초펑 · 텍스트와 동일 규율 — 발신측은 보낸 순간부터 영속 예약
      // (row id = outer messageId 의 hex · 0 이면 no-op). 옛 'disappear' 시그널 +
      // raw setTimeout 쌍은 텍스트 경로와 같은 이유로 폐기.
      scheduleTtlDelete(conversationId, messageIdBytesToHex(uploaded.messageId), timer);
    },
    [
      peerUserId,
      attachBusy,
      sendMedia,
      readLastError,
      sendMediaMessage,
      disappearSec,
      conversationId,
    ],
  );

  // 카드(연락처 등)는 본문 sentinel 이라 텍스트 경로 그대로.
  //
  // ⚠️ 실패를 반드시 알린다. 예전엔 peer 미해결이면 조용히 return 했고, 미준비 fallback
  // 이 돌려주는 **빈 messageId 를 아예 검사하지 않았다.** 이 경로를 타는 것이 연락처 ·
  // 친구 공유 · 비밀채팅 바로가기 · **대용량 동영상** 넷이라, 사용자는 2GB 짜리 영상을
  // 암호화·업로드까지 다 끝내고도 아무 일 없이 화면이 돌아오는 것만 겪었다.
  // `handleSend` 와 같은 문구·같은 규율을 쓴다(입력창이 없는 경로라 복원할 것은 없다).
  const sendCardBody = useCallback(
    async (body: string) => {
      if (peerUserId === '') {
        Alert.alert(sendFailTitle(), sendFailNoPeer());
        return;
      }
      try {
        const messageId = await sendMessage(body);
        if (messageId.length === 0) {
          Alert.alert(sendFailTitle(), sendFailNotReady());
        }
      } catch (error) {
        console.warn('[secret-e2ee] sendCardBody failed', error);
        Alert.alert(sendFailTitle(), secretSendFailureMessage(error));
      }
    },
    [peerUserId, sendMessage],
  );

  // 이모티콘 · 게임 도전장 — 본문(태그 + 이름표)을 글 메시지와 같은 길로 보낸다(Signal +
  // K_author 봉인 · 3초펑 타이머). 답장 인용은 싣지 않는다 — 고른 답장 대상과 쓰던 글은 다음
  // 글에 그대로 남으므로 실패해도 입력창을 되돌릴 것이 없다(`handleSend` 의 restoreComposer 없음).
  const sendStickerBody = useCallback(
    async (body: string) => {
      if (peerUserId === '') {
        console.warn(
          '[secret-e2ee] peer not resolved · 이모티콘 전송 불가 · roomId:',
          conversationId,
        );
        Alert.alert(sendFailTitle(), sendFailNoPeer());
        return;
      }
      // 타이머는 글과 같이 **가장 바깥**이고, 고른 값은 이 한 통에만 붙는다(one-shot).
      const timer = disappearSec;
      const wire = encodeTtlBodyText(timer, body);
      setPickedTimer(null);
      try {
        const messageId = await sendMessage(wire);
        // 빈 id = 파이프라인 미준비 fallback — 아무것도 안 나갔다(`handleSend` 와 같은 규율).
        if (messageId.length === 0) {
          Alert.alert(sendFailTitle(), sendFailNotReady());
          return;
        }
        scheduleTtlDelete(conversationId, messageId, timer);
      } catch (error) {
        // insert 자체가 실패했다 — 화면에 흔적이 없으니 반드시 알린다(모듈 미부착 등).
        console.warn('[secret-e2ee] sticker send failed', error);
        Alert.alert(sendFailTitle(), secretSendFailureMessage(error));
      }
    },
    [peerUserId, conversationId, disappearSec, sendMessage],
  );
  const sticker = useStickerComposer(sendStickerBody);

  // 동영상 — 작은 건 기존 인라인 경로 그대로, 큰 건 청크 암호화·업로드 경로
  // (2026-08-06 · 1:1 정상에만 있던 갈림길을 비밀에도 배선 · 4 방 유형 패리티).
  //
  // 갈림길을 여기 두는 이유: 인라인 경로는 파일을 통째로 메모리에 올리므로 100MB 상한에
  // 걸리고 큰 동영상에서는 읽는 순간 앱이 죽는다. 예전엔 이 파일이 `sendVideo` 를 안
  // 넘겨서 첨부 메뉴의 '동영상' 이 무조건 인라인 픽커로 떨어졌고, 조금만 긴 영상도
  // "첨부 실패" 로만 끝났다.
  //
  // ⚠️ 보안: 대용량 경로도 비밀방의 전제를 깨지 않는다. 파일 바이트는 청크 AES-GCM 으로
  // 암호화해서 블롭 스토리지에 올라가고, 그 파일키는 **E2E 본문(media_ref 봉투) 안에만**
  // 실려 나간다 — 텍스트 경로로 나가므로 Signal + K_author 봉인을 자동으로 받는다.
  // 서버가 보는 것은 블롭 암호문과 본문 암호문뿐이라 어느 쪽으로도 평문에 닿지 못한다.
  // 서버 인가는 peer 축 (conversation_id = 상대 username · 친구 검증).
  //
  // ⚠️ 3초펑 타이머는 **일부러 붙이지 않는다.** 이 경로는 media_ref 본문을
  // `sendCardBody` 로 보내는 카드 경로고, 같은 경로를 쓰는 연락처·친구 공유 카드도 지금
  // 타이머를 안 건다. 여기에만 타이머를 새로 얹으면 같은 sendCardBody 를 타는 카드 3종의
  // 동작이 서로 갈려서, "어떤 카드는 사라지고 어떤 카드는 남는다" 를 설명할 수 없게 된다.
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
        // 포스터를 같이 실어야 받는 쪽 말풍선이 재생 카드(포스터 + ▶ + 0:14)를 그린다.
        //
        // ⚠️ 파일명도 같이 싣는다. 이 분기만 `fileName` 을 빼먹어서 받는 쪽은 이름을
        // MIME 으로 지어냈다 — 저장하면 원본이 `clip_2026.mp4` 인데 `video.mp4` 로
        // 떨어지고, 기기가 컨테이너를 octet-stream 으로 보고하면 확장자까지 잃었다.
        // 대용량 경로(`media_ref`)는 `picked.name` 을 원래부터 싣는다 (일반 1:1·그룹
        // 스레드에서 이미 고친 것과 같은 수리).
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
      // ⚠️ 서버 인가 축은 **peer** 다 — 방 id 가 아니다.
      //
      // 대용량 업로드 인가(`services/media_uploads.py`)는 두 축만 본다:
      //   1. `RoomMember(room_id=conversation_id, username=나)` — 서버 방이 있는 경우
      //   2. `User(username=conversation_id)` — 1:1 peer 축
      //
      // 비밀 1:1 은 P2-CD 이후 **서버 방이 없고**, 방 id 는 `sd_` + 해시라 username 도
      // 아니다. 그래서 방 id 를 넘기면 둘 다 빗나가 `403 Room access denied` 가 난다
      // (2026-09-02 노트8 실측 — 798MB 동영상이 암호화까지 끝난 뒤 여기서 거부됐다).
      // 정상 1:1 은 id ≡ peer 라 그대로여도 맞고, 그룹은 서버 방이 있어 1번으로 통과한다.
      // 대용량 보내기(암호화 · 업로드)를 먼저 시작하고 효과음은 그 뒤에.
      const bodyTask = prepareLargeVideo(
        peerUserId,
        picked,
        album === undefined ? undefined : { album },
      );
      if (sound) playSendSound();
      const body = await bodyTask;
      if (body === null) {
        // 사유가 있으면 그대로 보여 준다 — "저장공간이 부족해요…" · "최대 2GB…" 처럼
        // 사용자가 **할 수 있는 게 있는** 안내가, 뭉뚱그린 '보내지 못했어요' 보다 낫다.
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
          'Couldn’t identify the other person. Please try again in a moment.',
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

  // 받은 카드 탭 — 친구 공유 카드는 프로필로, 비밀채팅 바로가기 카드는 그 방으로.
  //
  // 예전엔 카드가 **그려지기만 하고 눌러도 아무 일도 없었다**: `BubbleBody` 는 이 두
  // 콜백을 받을 때만 카드를 Pressable 로 감싸는데 이 스레드가 안 넘겼다. 일반 1:1
  // (`normal-chat-thread-e2ee.tsx`)과 같은 모양으로 배선한다.
  //
  // `open` 만 쓰고 `buildCardBody` 는 첨부 메뉴에 안 넘긴다 — 비밀방 안에서 '비밀채팅
  // 바로가기' 를 **보내는** 것은 의미가 없어 항목 자체를 띄우지 않는다(기존 규율 유지).
  // 반대로 받는 쪽은 다르다: 일반방에서 온 카드가 전달돼 올 수 있으므로 탭은 살린다.
  const { open: openSecretShortcut } = useSecretShortcut(peerUserId === '' ? null : peerUserId);

  const [friendCardOpen, setFriendCardOpen] = useState(false);
  // 채팅 게임 — 새 도전(고르기 → 하기 → 도전장) · 받은 도전장에 도전. 도전장은 이모티콘과
  // 같은 길(`sendStickerBody`)로 나가므로 비밀방 봉인을 그대로 받는다.
  const [gameLaunch, setGameLaunch] = useState<GameLaunch | null>(null);
  // 고정된 함수 — 게임 화면(memo)이 대화방이 다시 그려질 때 함께 다시 그려지지 않게.
  const closeGame = useCallback(() => setGameLaunch(null), [setGameLaunch]);
  const { attachOpen, openAttach, closeAttach, attachOptions } = useAttachActions({
    protectWithDrm: true,
    sendPickedFile,
    sendBody: sendCardBody,
    sendVideo,
    onOpenFriendCard: () => setFriendCardOpen(true),
    onOpenGame: () => setGameLaunch({ mode: 'new' }),
  });

  const handleLongPress = useCallback((msg: NormalMessage) => {
    // 잠긴 (K_author 부재) 메시지 · 만 · skip. 자기/상대 · 텍스트/미디어/카드
    // 모두 열림 · SecretMessageActionMenu 가 · mine 기반으로 · 수정/삭제 vs
    // 공감만 표시 분기.
    if (msg.lockedByAuthorId !== undefined) return;
    setActionTarget(msg);
  }, []);

  const handleDeleteSelf = useCallback(
    async (msg: NormalMessage) => {
      try {
        await useSecretSignalMessageStore.getState().deleteMessage(conversationId, msg.messageId);
      } catch (err) {
        if (__DEV__) {
          console.warn('[secret-e2ee] delete-self failed', err);
        }
        Alert.alert(
          translate('Delete Failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 · 다시 · 시도해 주세요.'),
        );
      }
    },
    [conversationId],
  );

  const handleDeleteAll = useCallback(
    async (msg: NormalMessage) => {
      if (__DEV__) {
        console.warn(
          `[secret-e2ee] delete-all · start · msgId=${msg.messageId} room=${conversationId}`,
        );
      }
      try {
        await new Promise<unknown>((resolve, reject) => {
          // 비밀 1:1 · signal · peer 축 (상대 username · 방 id 아님).
          // 방 id 는 payload 로 싣는다 (2026-10-20) — 없으면 받는 쪽이 상대 username 축
          // 에서 작성자를 찾다 못 찾아 삭제를 조용히 버렸다 (`secretDirectRoomScope`).
          postSignal.mutate(
            {
              type: 'delete',
              localMessageId: msg.messageId,
              peerUserId,
              payload: secretDirectRoomScope(conversationId),
            },
            {
              onSuccess: (result) => {
                if (__DEV__) console.warn('[secret-e2ee] delete-all · postSignal ok', result);
                resolve(result);
              },
              onError: (error) => {
                if (__DEV__) console.warn('[secret-e2ee] delete-all · postSignal ERROR', error);
                reject(error);
              },
            },
          );
        });
        await useSecretSignalMessageStore.getState().deleteMessage(conversationId, msg.messageId);
        if (__DEV__) console.warn('[secret-e2ee] delete-all · local delete done');
      } catch (err) {
        if (__DEV__) {
          console.warn('[secret-e2ee] delete-all failed', err);
        }
        Alert.alert(
          translate('Delete Failed', '삭제 실패'),
          translate('Please try again in a moment.', '잠시 후 · 다시 · 시도해 주세요.'),
        );
      }
    },
    [conversationId, peerUserId, postSignal],
  );

  /**
   * 내 메시지 수정 (2026-10-18 되살림). 새 본문을 K_author 로 다시 봉인해 로컬 DB 를
   * 고치고, 같은 암호문 · nonce 를 peer 축 `edit` 신호로 보낸다 — 받는 쪽
   * `app-message-action-handler` 가 그대로 `updateMessageBody` 로 반영한다.
   * AAD 는 `roomId|authorId|messageId` 로 secret-signal-message-db 의 buildAad 와
   * 바이트가 같아야 한다. nonce 는 수정할 때마다 새로.
   */
  const handleEdit = useCallback(
    async (msg: NormalMessage, newBody: string) => {
      try {
        const kAuthor = useKAuthorSessionStore.getState().peek(username, conversationId);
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
        await useSecretSignalMessageStore
          .getState()
          .updateMessageBody(conversationId, msg.messageId, ciphertext, nonce);
        // 비밀 1:1 · signal · peer 축 (상대 username · 방 id 아님).
        // 방 id 는 삭제와 같은 이유로 payload 에 싣는다 (2026-10-20).
        postSignal.mutate({
          type: 'edit',
          localMessageId: msg.messageId,
          peerUserId,
          payload: {
            ciphertext_kauthor_b64: toBase64(ciphertext),
            nonce_kauthor_b64: toBase64(nonce),
            ...secretDirectRoomScope(conversationId),
          },
        });
      } catch (err) {
        if (__DEV__) console.warn('[secret-e2ee] edit failed', err);
        Alert.alert(
          translate('Edit Failed', '수정 실패'),
          err instanceof Error
            ? err.message
            : translate('Unknown error.', '알 수 없는 오류입니다.'),
        );
      }
    },
    [conversationId, peerUserId, username, postSignal],
  );

  // 인라인 · 미디어 · Modal · 뷰어. `NormalMediaMessageBubble` · 재사용 · Option B ·
  // K_author · 파이프라인 · 그대로 · 복호 · 렌더. 레거시 · secure-media-viewer-screen ·
  // 는 · K_A/K_B 기반 · Option B 와 · 호환 안 됨 · "보호 미디어 표시" · 뜬 채 · 이미지 ·
  // 안 나오는 문제 · 회피.
  const [openMedia, setOpenMedia] = useState<{
    body: MediaBody;
    messageIdBytes: Uint8Array;
    messageIdHex: string;
    senderId: string;
    /** 봉투에 실려 온 원본 파일명(문서 카드 제목 · 저장 파일명 · 배너 문구에 쓴다). */
    filename?: string;
  } | null>(null);
  // 사진 묶음 뷰어 — 열 장 목록(고른 순서).
  const [openAlbum, setOpenAlbum] = useState<SecretOpenMedia[] | null>(null);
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

  // 메시지 끌어오기 — 새 메시지가 하나 붙으면 마스티콘이 화면 밖에서 끌고 들어온다(일반 1:1 과
  // 같은 연출). 잠긴 행도 id 는 있으므로 그대로 센다 — 끄는 것은 말풍선 상자뿐, 본문은 안 본다.
  const messageIds = useMemo(() => displayData.map((m) => m.messageId), [displayData]);
  const pull = useMessagePullDirector({ enabled: !search.open, ids: messageIds });
  const pullCandidate = pull.director.candidate(messageIds);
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
  // 점프점프 — 화면을 4초 안 만지면 마스티콘이 말풍선 위를 깡충깡충. signature 가 바뀌면(목록 ·
  // 입력 · 키보드 · 답장 대상) 화면이 움직인 것으로 본다.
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
  const rowActionsRef = useRef<SecretChatRowActions | null>(null);
  useEffect(() => {
    rowActionsRef.current = {
      playGame: (challenge, challengerName) =>
        setGameLaunch({ mode: 'answer', challenge, challengerName }),
      jumpToQuote: (messageId) => {
        if (!jump.jumpTo(messageId)) notifyQuoteMissing();
      },
      reply: (m) => setReplyTarget(quoteFromMessage(m)),
      toggleReaction: (messageId, emoji) => void toggleReaction(messageId, emoji),
      retry: (messageId) => void retryMessage(messageId),
      reveal,
      hide: hideRevealed,
      longPress: handleLongPress,
      openSecretShortcut,
      openFriendProfile: (friendId) =>
        router.push({ pathname: '/friend/[friendId]', params: { friendId } }),
    };
  });
  const rowActions = useMemo<SecretChatRowActions>(
    () => ({
      playGame: (challenge, name) => rowActionsRef.current?.playGame(challenge, name),
      jumpToQuote: (messageId) => rowActionsRef.current?.jumpToQuote(messageId),
      reply: (m) => rowActionsRef.current?.reply(m),
      toggleReaction: (messageId, emoji) => rowActionsRef.current?.toggleReaction(messageId, emoji),
      retry: (messageId) => rowActionsRef.current?.retry(messageId),
      reveal: (messageId) => rowActionsRef.current?.reveal(messageId),
      hide: (messageId) => rowActionsRef.current?.hide(messageId),
      longPress: (m) => rowActionsRef.current?.longPress(m),
      openSecretShortcut: (payload, senderId) =>
        rowActionsRef.current?.openSecretShortcut(payload, senderId),
      openFriendProfile: (friendId) => rowActionsRef.current?.openFriendProfile(friendId),
    }),
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<NormalMessage>) => (
      <SecretChatRow
        item={item}
        // 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보.
        pullable={index === 0 && item.messageId === pullCandidate}
        actions={rowActions}
        selfId={username}
        roomId={roomId}
        peerUserId={peerUserId}
        noticeToTs={index > 0 ? displayData[index - 1]?.timestamp : undefined}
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
        peerLabel={roomTitle}
        // 아바타 조회 키는 **username** 이다 — 표시명을 넘기면 안 된다.
        avatarUri={resolveAvatarUri(item.senderId)}
        senderOnline={resolveOnline(item.senderId)}
      />
    ),
    // ⚠️ `unreadReadersFor` 누락 = 읽음 표시가 화면에 안 나타난다(PureComponent 셀).
    // 자세한 이유는 normal-chat-thread-e2ee.tsx 의 같은 자리 주석 참조. 이 함수가 새로
    // 만들어져도 줄은 보이는 값이 바뀐 것만 다시 그린다(`SecretChatRow`).
    [
      pullCandidate,
      username,
      rowActions,
      displayData,
      hasOlder,
      albums,
      resolveAvatarUri,
      resolveOnline,
      policy.tapToRevealEnabled,
      openMediaInRoom,
      openAlbumInRoom,
      revealedIds,
      unreadReadersFor,
      search.highlightedId,
      jump.flashId,
      roomId,
      peerUserId,
      // 상대 표시명 — 대화 요약이 늦게 도착해 제목이 아이디 → 닉네임으로 바뀌는
      // 순간이 있다. 빠뜨리면 셀이 PureComponent 라 옛 라벨이 화면에 그대로 남는다.
      roomTitle,
    ],
  );

  return (
    // edges={['top']} · 상단바가 상태바 밑으로 파고들던 문제. 레거시 스레드
    // (chat-thread-view) · chats-home-view 와 같은 규율.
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
          <SafeAreaView style={styles.container} edges={['top']} testID="secret-e2ee-thread">
            {/* 점프점프 · 말풍선 배달부 — 일반 1:1 과 같은 연출. 마스티콘은 말풍선 상자의 자리만
              재고 본문은 보지 않는다(잠긴 행은 모자이크 상자 위를 뛴다). */}
            <JumpJumpScope controller={jumpJump}>
              <GameBoardProvider messages={messages} nameOf={gameNameOf}>
                <MessagePullScope director={pull.director}>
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
                          testID="secret-1to1-search"
                        />
                      ) : (
                        <View style={styles.headerBar}>
                          <Pressable
                            onPress={() => router.back()}
                            accessibilityRole="button"
                            accessibilityLabel={t('Back', '뒤로')}
                            testID="secret-e2ee-back"
                            style={styles.headerButton}
                            hitSlop={8}
                          >
                            {/* `‹` 글리프는 폰트마다 중심이 달라 44×44 히트영역 안에서 위로
                    떠 보였다. 공용 헤더(chat-room-header)와 같은 아이콘으로 맞춘다. */}
                            <UiIcon name="chevronLeft" size={24} color={HEADER_CHROME} />
                          </Pressable>
                          {presenceDotColor ? (
                            <View
                              testID="peer-presence-dot"
                              accessibilityLabel={
                                peerActivity === PEER_ACTIVITY.activeHere
                                  ? t('The other person is in this chat', '상대가 이 방에 있음')
                                  : t('The other person is elsewhere', '상대가 다른 곳에 있음')
                              }
                              style={[styles.presenceDot, { backgroundColor: presenceDotColor }]}
                            />
                          ) : null}
                          <View style={styles.headerCenter}>
                            <View style={styles.headerTitleRow}>
                              {/* 제목 앞 🔒 는 이모지였다 — OS 마다 색(노랑/회색)과 크기가 달라
                      검정+라임 화면에서 혼자 튀었다. 같은 24 그리드 아이콘으로 바꾸고
                      크기를 제목 글자에 맞춘다. 장식이라 라벨은 달지 않는다(제목이
                      이미 방 이름을 읽어 준다). */}
                              <UiIcon name="lock" size={16} color={HEADER_CHROME} />
                              <Text style={styles.headerTitle} numberOfLines={1}>
                                {roomTitle}
                              </Text>
                            </View>
                            {/* 스위치는 채팅 설정 시트로 옮겼지만(2026-11-05) 이 줄은 방 안에 남긴다 —
              켠 줄 알았는데 꺼져 있는 것이 이 기능의 최악의 상태라 지금 상태가 늘 보여야
              한다. 문구는 '내 메시지가 상대에게 어떻게 보이는가' 관점으로 쓴다 — 이건 내
              메시지에 대한 내 통제권이지 상대 메시지를 가리는 기능이 아니다. */}
                            <Text
                              testID="copresence-state"
                              numberOfLines={1}
                              style={[
                                styles.headerSubtitle,
                                copresenceRequired
                                  ? [styles.headerSubtitleOn, { color: myColors.background }]
                                  : styles.headerSubtitleOff,
                              ]}
                            >
                              {copresenceRequired
                                ? t(
                                    'Readable only while I’m here',
                                    '내가 이 방에 있을 때만 상대가 읽을 수 있음',
                                  )
                                : t('Readable anytime', '상대가 언제든 읽을 수 있음')}
                            </Text>
                          </View>
                          {/* 목업의 헤더 방패 — 공용 헤더와 **같은 컴포넌트**다. */}
                          {roomTranslate.supported ? (
                            <TranslateHeaderButton
                              target={roomTranslate.target}
                              preparing={roomTranslate.preparing}
                              onPress={roomTranslate.openMenu}
                            />
                          ) : null}
                          <ModuleShieldFlag />
                          <Pressable
                            onPress={search.openSearch}
                            accessibilityRole="button"
                            accessibilityLabel={t('Search messages', '대화 내용 검색')}
                            testID="secret-e2ee-open-search"
                            style={styles.headerButton}
                            hitSlop={8}
                          >
                            <UiIcon name="search" size={22} color={HEADER_CHROME} />
                          </Pressable>
                          <Pressable
                            onPress={() => setSettingsOpen(true)}
                            accessibilityRole="button"
                            accessibilityLabel={t('Chat settings', '채팅방 설정')}
                            testID="secret-e2ee-open-settings"
                            style={styles.headerButton}
                            hitSlop={8}
                          >
                            <UiIcon name="moreHorizontal" size={24} color={HEADER_CHROME} />
                          </Pressable>
                        </View>
                      )}
                      {/* 빈 곳을 탭하면 공개된 것들을 전부 다시 가린다. 공개된 게 하나라도 있을
                때만 활성이라(`disabled`) 평소의 스크롤과 버블 탭에는 간섭하지 않는다.
                버블 자체의 Pressable 이 탭을 소비하므로 여기로는 빈 곳 탭만 내려온다.
                (일반 스레드 두 곳에는 있는데 비밀 스레드 두 곳에만 빠져 있어서, 일반방에서
                이 제스처를 배운 사용자가 비밀방에서는 "가리기만 되고 다시 못 숨기는"
                상태였다 — 2026-08-19.) */}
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
                          ]}
                          ListEmptyComponent={<ThreadEmptyState testID="secret-e2ee-empty" />}
                          onScrollToIndexFailed={onScrollToIndexFailed}
                          // 쪽 단위 읽기 — 맨 위(inverted 라 목록 끝)에 닿기 한참 전에 다음 쪽을 푼다. 그래도
                          // 빠르게 올려 닿으면 그 자리를 말풍선 모양 틀이 메운다(`ThreadOlderSkeleton`).
                          onEndReached={hasOlder ? loadOlder : undefined}
                          onEndReachedThreshold={1.5}
                          ListFooterComponent={
                            hasOlder ? <ThreadOlderSkeleton testID="secret-older-skeleton" /> : null
                          }
                          // 화면 근처만 올려 둔다 — 기본(위아래 10화면)은 쌓인 방에서 셀 수백 개가 떠 있었다.
                          initialNumToRender={15}
                          maxToRenderPerBatch={10}
                          windowSize={9}
                          // inverted 라 header 가 화면 **맨 아래**다 — '방금 나갔습니다' 가 놓일 자리.
                          // 축은 **방 id(roomId)** 다. 상대(peerUserId)로 잡으면 같은 상대의 방이
                          // 둘일 때(방장별 방 분리) 다른 방의 알림이 섞인다.
                          // inverted 라 header 가 화면 **맨 아래**다 — 가장 최신 메시지보다 뒤에 생긴
                          // 알림만 여기서 그린다. 그보다 앞선 알림은 아래 ItemSeparatorComponent 가
                          // 해당 말풍선 **사이**에 놓는다(나간 뒤 온 메시지가 알림 아래로 쌓이도록).
                          ListHeaderComponent={
                            <>
                              {/* 보내는 중 동영상 — 전송 즉시 방 맨 아래에 뜬다. */}
                              <SendingVideoTile progressKey={sendProgressKey} />
                              <SystemNoticeStrip
                                roomId={roomId}
                                isBottom
                                newestTs={displayData[0]?.timestamp}
                              />
                              {/* 상대가 쓰는 중 — 맨 아래(header 의 끝)에 마스티콘 + 점 세 개. 상대 말고는
                        그리지 않는다(방 id 는 보낸 사람이 정한다 · 2026-10-31). */}
                              <TypingIndicator
                                typingKey={typingKey(true, conversationId)}
                                selfId={username}
                                allow={[peerUserId]}
                                onShowingChange={jumpJump.peerActivity}
                              />
                            </>
                          }
                        />
                        {/* 비밀방은 내용도 보낸 사람도 알리지 않는다. */}
                        {newMessage.message !== null ? (
                          <NewMessageNotice
                            preview=""
                            onPress={newMessage.goToLatest}
                            testID="secret-e2ee-new-message"
                          />
                        ) : null}
                        <JumpJumpStage />
                      </Pressable>
                      {replyTarget !== null ? (
                        <ReplyComposerBar
                          quote={replyTarget}
                          onCancel={() => setReplyTarget(null)}
                          authorLabel={replyTarget.senderId === username ? undefined : roomTitle}
                        />
                      ) : null}
                      {/* 전송 진행률 링 — 입력창 위(정상 1:1 과 같은 자리 · 같은 이유):
                옵티미스틱 row 가 업로드가 끝난 뒤에야 삽입돼서, 봉인·업로드 중에는
                그릴 말풍선이 아직 없다. (받는 쪽 링은 말풍선 안에 있다.) */}
                      {sendProgressKey !== null || largeVideoSend.progress !== null ? (
                        <View
                          testID="secret-large-video-progress"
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
                        testIDPrefix="secret-e2ee"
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
                        timer={
                          <DisappearTimerButton
                            value={disappearSec}
                            onChange={setPickedTimer}
                            testID="secret-e2ee-timer"
                          />
                        }
                        timerActive={disappearSec > 0}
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
                      isSecretRoom
                      // 비밀 1:1 은 P2-CD 에서 서버 방 개념 자체가 폐기됐다 —
                      // `/secret-key-meta` 는 410 Gone 이라 방장 배지·폭파 라인을 그리지 않는다.
                      hasSecretKeyMeta={false}
                      // 방 id 는 해시라 상대를 되꺼낼 수 없다 — 폭파 권한 도출(방장 판정)과
                      // peer 축 신호 라우팅이 둘 다 이 값을 요구한다.
                      peerUserId={peerUserId}
                      myMessageLock={{ on: copresenceRequired, onToggle: toggleCopresence }}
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
                      secret={{ conversationId, axis: 'peer' }}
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
                          signalAxis="peer"
                          signalTargetId={peerUserId}
                          onClose={close}
                        />
                      )}
                      screenLocked={policy.screenLockRequired}
                      onClose={() => setFilesOpen(false)}
                    />
                  ) : null}
                  <SecretActionMenuHost
                    target={actionTarget}
                    conversationId={conversationId}
                    peerUserId={peerUserId}
                    reactor={username}
                    onClose={() => setActionTarget(null)}
                    onEditSubmit={handleEdit}
                    onDeleteSelf={handleDeleteSelf}
                    onDeleteAll={handleDeleteAll}
                  />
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
                  {/*
        전체 화면 · 미디어 뷰어 · Option B · K_author · 파이프라인 · 재사용.
        레거시 · secure-media-viewer-screen · 은 · K_A/K_B · 기반 · 호환 안 됨.
        Modal 은 뷰어 쪽(`MediaPreviewOverlay`) 이 소유한다 — 여기서 한 겹 더 씌우면
        모달 안 모달이 되어 Android 뒤로가기가 바깥 것부터 닫는다.
        저장 버튼 · 자기 것 · 직접 저장 · 상대 것 · 요청 → 승인 → 저장.
      */}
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
                      signalAxis="peer"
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
                      signalAxis="peer"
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
                      signalAxis="peer"
                      signalTargetId={peerUserId}
                      onClose={() => setOpenMedia(null)}
                    />
                  ) : null}
                  <AttachSheet visible={attachOpen} options={attachOptions} onClose={closeAttach} />
                  {gameLaunch ? (
                    <GameScreen launch={gameLaunch} onSend={sendStickerBody} onClose={closeGame} />
                  ) : null}
                </MessagePullScope>
              </GameBoardProvider>
            </JumpJumpScope>
          </SafeAreaView>
        </LargeVideoViewerHost>
      </ScreenLockCover>
    </EdgeSwipeBack>
  );
}

function keyOf(message: NormalMessage): string {
  return message.messageId;
}

/** 말풍선 줄의 동작 한 벌 — 화면이 한 번 만들어 모든 줄에 같은 것을 넘긴다. */
interface SecretChatRowActions {
  reply: (message: NormalMessage) => void;
  toggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
  retry: (messageId: string) => void;
  reveal: (messageId: string) => void;
  hide: (messageId: string) => void;
  longPress: (message: NormalMessage) => void;
  openSecretShortcut: NonNullable<SecretMessageBubbleProps['onOpenSecretShortcut']>;
  /** 답장 인용을 누르면 원본 메시지로 올라간다. */
  jumpToQuote: (messageId: string) => void;
  /** 받은 도전장에 도전 — 같은 판으로 한 번. */
  playGame: (challenge: GameChallenge, challengerName: string) => void;
  openFriendProfile: (username: string) => void;
}

interface SecretChatRowProps {
  item: NormalMessage;
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보. */
  pullable: boolean;
  actions: SecretChatRowActions;
  selfId: string;
  roomId: string;
  peerUserId: string;
  /** 이 말풍선 바로 아래(더 최신) 말풍선의 시각 — 그 사이 알림 줄의 구간 끝. */
  noticeToTs: number | undefined;
  onOpenMedia: SecretMessageBubbleProps['onOpenMedia'];
  onOpenAlbum: (items: SecretOpenMedia[]) => void;
  albumMembers: NormalMessage[] | undefined;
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
  avatarUri: string | null;
  senderOnline: boolean;
}

/**
 * 말풍선 한 줄. 보이는 값이 같으면 다시 그리지 않는다(`sameThreadRowProps`) — 메시지 한 통이
 * 오거나 읽음 커서가 움직여도 그 줄만 다시 그린다.
 */
const SecretChatRow = memo(function SecretChatRow({
  item,
  pullable,
  actions,
  selfId,
  roomId,
  peerUserId,
  noticeToTs,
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
  peerLabel,
  avatarUri,
  senderOnline,
}: SecretChatRowProps) {
  // 저장 승인 신호는 peer 축으로 나간다 — 방 id(sd_…)는 서버가 모른다.
  const saveAxis = useMemo(
    () => ({ conversationId: roomId, signalTargetId: peerUserId }),
    [roomId, peerUserId],
  );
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
        즉 이 말풍선 **위**에 그려졌다(2026-10-21 · 단톡과 같은 수정).
        ⚠️ ItemSeparatorComponent 로 하면 안 된다: RN 은 separator 에
        `{highlighted, leadingItem}` 만 넘기고 **trailingItem 은 안 준다** —
        그걸 모르고 쓰면 구간이 (-∞, +∞] 가 되어 **모든 말풍선마다** 같은
        알림이 반복해 떴다(2026-08-16 실제 발생). */}
      <SystemNoticeStrip roomId={roomId} fromTs={item.timestamp} toTs={noticeToTs} />
      <View style={highlighted ? styles.searchHit : undefined}>
        <SwipeToReply
          onReply={() => actions.reply(item)}
          // 잠긴 메시지(K_author 부재)는 답장을 잡을 수 없다. 롱프레스는 이미
          // `handleLongPress` 가 막고 있었는데 스와이프만 열려 있어 정책이 갈렸다.
          // 게다가 잠긴 row 는 뷰에서 bodyText 가 '' 라 인용 스니펫이 비고, 그러면
          // 인용 블록이 텍스트 메시지를 **'미디어'** 라고 잘못 안내한다.
          enabled={item.lockedByAuthorId === undefined}
        >
          <SecretMessageBubble
            pullable={pullable}
            onToggleReaction={(emoji: ReactionEmoji) =>
              actions.toggleReaction(item.messageId, emoji)
            }
            message={item}
            selfId={selfId}
            saveAxis={saveAxis}
            onRetry={() => actions.retry(item.messageId)}
            onLongPress={() => actions.longPress(item)}
            onLongPressMember={actions.longPress}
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
            peerLabel={peerLabel}
            avatarUri={avatarUri}
            senderOnline={senderOnline}
            onOpenSecretShortcut={actions.openSecretShortcut}
            onPressQuote={actions.jumpToQuote}
            onPlayGame={actions.playGame}
            onOpenFriendProfile={actions.openFriendProfile}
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

interface SecretMessageBubbleProps {
  /** 맨 아래에 막 하나 붙은 메시지 — 마스티콘이 끌고 들어올 후보. */
  pullable?: boolean;
  /** 말풍선 아래 반응 칩을 눌렀을 때 — 그 이모지로 내 반응 추가/해제. */
  onToggleReaction?: (emoji: ReactionEmoji) => void;
  /**
   * 대용량 동영상 저장에 필요한 축 정보.
   *
   * 이 방은 `conversationId` 가 `sd_…`(서버가 모르는 방장별 방 id)이고 신호는
   * `peerUserId` 로 라우팅된다 — 두 값을 합치면 저장 승인 요청이 상대에게 가지 않는다
   * (`SecretMediaModal` 과 같은 계약).
   */
  saveAxis: { conversationId: string; signalTargetId: string };
  /**
   * 1:1 상대의 표시명. 이 스레드는 `use-normal-conversation` 엔진에 위임하는데 그
   * `rowToView` 가 `senderLabel` 을 한 번도 안 채우기 때문에 스레드가 대신 내려 준다.
   */
  peerLabel: string;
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
  /** 롱프레스 · 자기 메시지 만 · 반응 · 부모가 · mine 여부 · 잠금 · 이미 gate. */
  onLongPress: () => void;
  /** 동영상 · 파일 묶음에서 꾹 누른 줄의 메시지. */
  onLongPressMember?: (message: NormalMessage) => void;
  /** 미디어 · 탭 · 인라인 · Modal 뷰어 열기. */
  onOpenMedia: (media: {
    body: MediaBody;
    messageIdBytes: Uint8Array;
    messageIdHex: string;
    senderId: string;
    filename?: string;
  }) => void;
  /** 여러 장 사진 묶음의 대표 행이면 묶음 전체(고른 순서). "사진 N장" 으로 그린다. */
  albumMembers?: NormalMessage[] | undefined;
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
   * 비밀채팅 바로가기 카드 탭. 발신자를 함께 넘긴다 — 방을 안 싣던 구버전 카드는
   * "보낸 사람이 방장" 이라는 규칙으로만 갈 방을 되찾을 수 있고, 그 발신자는 본문이
   * 아니라 봉투가 인증한 값이어야 위조가 안 된다.
   */
  onOpenSecretShortcut?: (payload: SecretShortcutCardPayload, senderId: string) => void;
  /** 답장 인용을 누르면 원본으로(스레드가 스크롤 · 강조). */
  onPressQuote?: (messageId: string) => void;
  /** 도전장 카드의 [도전하기]. */
  onPlayGame?: (challenge: GameChallenge, challengerName: string) => void;
  /** 친구 카드 탭 → 상대 프로필 열기. */
  onOpenFriendProfile?: (username: string) => void;
}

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
      inlineMaxBytes={INLINE_MEDIA_MAX_BYTES}
    />
  );
}

function SecretMessageBubble({
  pullable = false,
  onToggleReaction,
  message,
  peerLabel,
  selfId,
  onRetry,
  onLongPress,
  onLongPressMember,
  onOpenMedia,
  albumMembers,
  onOpenAlbum,
  onRetryMessage,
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
  saveAxis,
}: SecretMessageBubbleProps) {
  const t = useT();
  // 내 말풍선 색 = 설정에서 고른 마스티콘 색(글자색도 그 배경에 맞춘다).
  const myColors = useMyBubbleColors();
  const options = messageOptions(message, selfId);
  const mine = !options.showSenderName;
  const time = formatNormalMessageTime(message.timestamp);
  // 답장이면 sentinel 을 벗겨 본문/인용으로 나눈다.
  const replyBody = useMemo(
    () => resolveReplyBody(stripTtlBodyText(message.bodyText)),
    [message.bodyText],
  );

  // 큰 동영상은 본문이 media_ref 봉투(작은 JSON)다 — 파싱해서 걸러내지 않으면 사용자
  // 말풍선에 `{"kind":"media_ref",...}` 가 날 JSON 그대로 찍힌다(파일키 base64 까지).
  // 잠긴 메시지는 bodyText 가 null 이라 이 분기에 안 걸리고 🔒 placeholder 로 간다
  // (K_author 없으면 파일키도 못 꺼낸다는 규율 그대로).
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
    } catch {
      return null;
    }
  }, [message.bodyText, message.messageId]);

  // 미디어 sentinel 인데 해석에 실패한 경우(손상된 봉투 · 예상 밖 messageId 형식).
  // 이 분기를 두지 않으면 아래 `BubbleBody` 가 sentinel 원문 — base64 수천 자 — 을
  // 그대로 말풍선에 찍는다. 문서처럼 큰 첨부에서 특히 눈에 띈다.
  const brokenMedia = media === null && isMediaBodyText(message.bodyText);

  // 사진·동영상만 시각 미리보기를 가진다(문서·음성은 이름 한 줄이 더 유용하다).
  const mediaVisual =
    media !== null &&
    (mediaFileKindOf(media.body.contentType) === MEDIA_FILE_KIND.image ||
      mediaFileKindOf(media.body.contentType) === MEDIA_FILE_KIND.video);

  const albumFailedIds = useMemo(
    () =>
      (albumMembers ?? [])
        .filter((member) => member.status === 'failed')
        .map((member) => member.messageId),
    [albumMembers],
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

  // 잠긴 메시지 · K_author · 부재 · (작성자 · 방 · 나감 · 또는 · 자석 · 뗌) · row · DB · 는
  // · ciphertext · 있음 · 복호 불가 · UI · 🔒 placeholder · 표시. `lockedByAuthorId` · DAO ·
  // rowToMessage · 에서 · K_author lookup · null · 이면 · 세팅.
  const isLocked = message.lockedByAuthorId !== undefined;
  // 가려졌거나 잠기면 문어 줄이 말풍선 자리를 대신한다(`TapToReveal` · `VeilBlock`).
  const bareVeil = hideBody || isLocked;

  // 서버 라벨이 계정 아이디로 떨어진 행은 버리고 상대 표시명을 쓴다.
  const shownSenderLabel = senderDisplayLabel(message.senderLabel, message.senderId, peerLabel);

  // 점프점프 발판 — 이 말풍선 상자(스코프 밖이면 undefined). 시각 · 이름 · 날짜 칩은 각
  // 컴포넌트가 스스로 단다 — 행을 감싼 `JumpPerchGroup` 으로 같은 메시지로 묶인다.
  const perchRef = useJumpPart('bubble', mine);
  // 끌어오기 — 이 말풍선이 막 붙은 새 메시지면 열이 화면 밖에서 미끄러져 들어온다.
  const pulling = useMessagePullClaim(pullable);
  const Column = pulling ? PullColumn : PlainColumn;

  // 이모티콘 · 게임 카드 — 상자 없이 그림/카드만 선다(사진처럼). 미디어 봉투는 아니다.
  // ⚠️ 잠긴 행(K_author 부재)은 본문을 아예 보지 않는다 — 열 수 없는 글에서 무엇을 보냈는지
  // (이모티콘인지 · 어떤 게임인지)가 드러나면 안 된다. 아래 렌더도 `isLocked` 가 먼저다.
  const plainBody =
    !isLocked && media === null && largeVideo === null && albumMembers === undefined;
  const sticker = plainBody ? parseStickerBody(replyBody.text) : null;
  const game = plainBody ? parseGameBody(replyBody.text) : null;

  // 키보드 이모지만 보낸 글 — 몇 개든 말풍선 없이 이모지만 선다(2026-11-09 · `emoji-only.ts`).
  // 답장 · 가림 · 이모티콘 · 게임 카드는 제외한다.
  const emojiText =
    plainBody &&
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
        onPress={Keyboard.dismiss}
        onLongPress={onLongPress}
        // 자기 메시지 만 · 반응 · 상대 메시지 롱프레스 · 무시 (부모 handler 가 · gate).
        style={[
          styles.bubble,
          mine
            ? [styles.bubbleMine, { backgroundColor: myColors.background }]
            : styles.bubbleTheirs,
          // 가려지면 문어 줄이 말풍선을 대신한다(배경·여백 없음 · 세로 40 고정).
          (bareVeil || sticker !== null || game !== null || emojiText !== null) && BARE_VEIL_BUBBLE,
        ]}
        testID={`secret-e2ee-bubble-press-${message.messageId}`}
      >
        {/* 인용 원작자는 나 아니면 상대 둘뿐이다. 내 것이면 안 넘겨서 예전처럼
            senderId 로 두고(내 이름을 새로 조회하지 않는다), 상대 것일 때만 표시명을 준다. */}
        {replyBody.quote !== null && !bareVeil ? (
          <ReplyQuoteBlock
            quote={replyBody.quote}
            mine={mine}
            {...(onPressQuote && { onPress: onPressQuote })}
            onLongPress={onLongPress}
            authorLabel={replyBody.quote.senderId === selfId ? undefined : peerLabel}
          />
        ) : null}
        {isLocked ? (
          // 자물쇠 아이콘 + `잠긴 메시지` 글자였다. 그러면 같은 방에서 **가려진 말풍선이
          // 두 모양**이 된다 — 대화 중 '눌러서 보기' 는 모자이크인데, 상대가 기기를 끄면
          // (K_author 회수) 갑자기 글자로 바뀐다. 사용자에겐 둘 다 "지금은 못 읽는다" 는
          // 같은 상태이므로 모양도 `TapToReveal` 과 같은 모자이크 하나로 묶는다.
          //
          // `TapToReveal` 로 감싸지 않는다 — 복호할 K_author 가 없어 **가릴 내용 자체가
          // 없고**, 감싸면 눌렀을 때 열리는 척하는 탭 레이어만 생긴다.
          <VeilBlock mine={mine} testID={`secret-e2ee-locked-${message.messageId}`} />
        ) : (
          // 방 정책 '눌러서 보기' 는 **말풍선 내용 전체**를 감싼다. 예전엔 아래
          // `BubbleBody` 안에서만 걸려서, 정책을 켜도 사진·문서·대용량 동영상과
          // 카드(연락처·친구 공유)는 그대로 보였다 — 옆 사람이 못 보게 켜 둔 사용자가
          // 정작 사진을 노출당했다. 잠긴 메시지는 이미 못 읽으므로 위 분기로 빠져
          // 여기 들어오지 않는다(가릴 것이 없다).
          <TapToReveal
            hidden={hideBody}
            onReveal={onReveal}
            onHide={onHide}
            cornerHide={largeVideo !== null || albumMembers !== undefined || media !== null}
            cornerInset={media !== null && !mediaVisual}
            onLongPressRevealed={onLongPress}
            mine={mine}
          >
            {albumMembers !== undefined ? (
              // 묶음이 먼저다 — 동영상 묶음의 대표 행이 큰 영상(`media_ref`)이어도 묶음으로 그린다.
              isSecretPhotoAlbum(albumMembers) ? (
                <SecretAlbumBubble
                  count={albumMembers.length}
                  mine={mine}
                  onOpen={() => onOpenAlbum?.(secretAlbumItems(albumMembers))}
                  onLongPress={onLongPress}
                  testID={`secret-e2ee-album-open-${message.messageId}`}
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
                  testID={`secret-e2ee-bundle-${message.messageId}`}
                />
              )
            ) : largeVideo !== null ? (
              // ⚠️ 이 분기는 반드시 `isLocked` **뒤** 다. K_author 가 없으면 본문을 아예 못
              // 여는 게 이 방의 규칙인데, 봉투 해석을 먼저 하면 잠긴 메시지에서도 파일명·크기가
              // 카드로 드러나고 탭하면 받기까지 시작된다.
              <LargeVideoBubble
                messageId={message.messageId}
                payload={largeVideo}
                mine={mine}
                onLongPress={onLongPress}
              />
            ) : media !== null ? (
              mediaVisual ? (
                // 사진·동영상은 **흐린 미리보기까지만** 그린다(previewOnly). 복호된 평문이
                // 목록에 그냥 깔려 있는 건 이 방의 전제와 어긋나므로 원본은 자동으로 받지
                // 않고, 탭하면 저장 승인 흐름이 붙은 모달 뷰어로 간다(onPressOverride).
                // 예전엔 `(사진)` 한 줄이라 무엇이 왔는지 열기 전엔 전혀 알 수 없었다.
                //
                // ⚠️ 진행률 링: previewOnly 라 이 말풍선은 다운로드를 **시작하지 않는다** —
                // 즉 비밀방에서 받는 중 링이 보이는 자리는 전체화면 뷰어(`SecretMediaModal`)
                // 뿐이다. 일반 1:1·그룹처럼 '말풍선 안 링' 이 뜨는 방이 아니다
                // (근거·규약은 `media-progress-store` 의 mediaReceiveProgressKey 주석).
                //
                // ⚠️ `conversationId` 는 **일부러 안 넘긴다.** 그 prop 이 있으면 이 말풍선의
                // 뷰어에 승인 없이 바로 저장되는 [저장] 버튼이 붙는데, 비밀 1:1 의 저장은
                // 상대 승인을 거쳐야 한다(SecretMediaModal). 여기선 previewOnly +
                // onPressOverride 로 자체 뷰어를 아예 안 열게 해 둔 것이라, 넘기는 순간
                // 승인 흐름을 통째로 우회하는 구멍이 된다.
                <NormalMediaMessageBubble
                  body={media.body}
                  messageId={media.messageIdBytes}
                  {...(media.filename !== undefined && { filename: media.filename })}
                  previewOnly
                  onPressOverride={openMediaHere}
                  onLongPress={onLongPress}
                />
              ) : (
                // 문서·음성은 `📄 계약서.hwp` 처럼 **파일명을 그대로** 보여 준다 — 예전엔
                // 종류만 `(파일)` 이라 무슨 파일이 왔는지 열기 전엔 알 수 없었다.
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
                  testID={`secret-e2ee-media-open-${message.messageId}`}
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
            ) : game !== null ? (
              <GameCard
                game={game}
                mine={mine}
                senderName={mine ? translate('Me', '나') : peerLabel}
                {...(onPlayGame && { onPlay: onPlayGame })}
                onLongPress={onLongPress}
                testID={`secret-e2ee-game-${message.messageId}`}
              />
            ) : sticker !== null ? (
              <StickerView
                sticker={sticker}
                senderId={message.senderId}
                onLongPress={onLongPress}
                testID={`secret-e2ee-sticker-${message.messageId}`}
              />
            ) : brokenMedia ? (
              <Text
                style={[
                  styles.body,
                  mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                ]}
              >
                {t('(Can’t display the attachment)', '(첨부를 표시할 수 없습니다)')}
              </Text>
            ) : (
              // hidden/onReveal 은 위 `TapToReveal` 이 가져갔다(이중으로 걸면 두 번 탭해야 한다).
              <BubbleBody
                text={replyBody.text}
                mine={mine}
                textStyle={[
                  styles.body,
                  mine ? [styles.bodyMine, { color: myColors.headline }] : styles.bodyTheirs,
                  emojiText,
                ]}
                onLongPress={onLongPress}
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
          {/* 묶음은 실패한 장이 하나라도 있으면 그 장들만 다시 보낸다. */}
          {(albumMembers !== undefined ? albumFailedIds.length > 0 : options.canRetry) ? (
            <Pressable
              onPress={
                albumMembers !== undefined
                  ? () => albumFailedIds.forEach((id) => onRetryMessage?.(id))
                  : onRetry
              }
              accessibilityRole="button"
              accessibilityLabel={t('Retry', '재시도')}
              testID={`secret-e2ee-retry-${message.messageId}`}
              style={styles.retryButton}
            >
              <Text style={styles.retryLabel}>{t('Retry', '재시도')}</Text>
            </Pressable>
          ) : null}
        </View>
        {/* 실패 사유. metaRow 안에 이어 붙이지 않는다 — 우측 정렬 작은 글자라 한국어
            문장이 줄바꿈되면 무너진다. 이 스레드는 `use-normal-conversation` 엔진을
            공유하므로 사유 문자열도 정상 1:1 과 같은 곳에서 온다. */}
        {options.canRetry && message.errorMessage !== undefined ? (
          <Text
            style={[
              styles.failReason,
              mine ? [styles.metaMine, { color: myColors.body }] : styles.metaTheirs,
            ]}
            testID={`secret-e2ee-fail-reason-${message.messageId}`}
          >
            {sendFailureDisplayText(message.errorMessage, t)}
          </Text>
        ) : null}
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
        testID={`secret-e2ee-bubble-${message.messageId}`}
      >
        {mine ? (
          <>
            {/* 목업: 내 말풍선의 시각은 말풍선 **왼쪽 바깥** 바닥에 선다(묶음 끝에만). */}
            <BubbleMetaColumn time={metaTime} status={message.status}>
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
              meta={<BubbleMetaColumn time={metaTime} status={message.status} side="right" />}
            >
              {column}
            </TheirBubbleStack>
          </>
        )}
      </View>
      <SecretReactionRow
        hidden={hideBody}
        messageId={message.messageId}
        selfId={selfId}
        mine={mine}
        onToggle={onToggleReaction}
      />
    </>
  );
}

function SecretReactionRow({
  messageId,
  selfId,
  mine,
  onToggle,
  hidden,
}: {
  messageId: string;
  selfId: string;
  mine: boolean;
  onToggle?: (emoji: ReactionEmoji) => void;
  hidden: boolean;
}) {
  const reactions = useReactionsFor(messageId);
  return (
    <ReactionRow
      reactions={reactions}
      selfId={selfId}
      mine={mine}
      onToggle={onToggle}
      hidden={hidden}
    />
  );
}

// (viewableAsFailed 은 · messageOptions.canRetry 안에 · 이미 반영)
void NORMAL_MESSAGE_STATUS;

// ─── 메시지 액션 Modal ────────────────────────────────────────────────

/**
 * 리액션/삭제/수정 · 통합 액션 메뉴 호스트. Hook 규율 상 · useReactionsFor/useToggle
 * 은 매 렌더 호출돼야 하므로 · target 이 · null 이든 아니든 · 별도 서브컴포넌트로
 * 격리해서 · 매번 호출. mine/editable 을 · 여기서 계산. (수정은 2026-10-15 에 뺐다가
 * 2026-10-18 에 되살렸다.)
 */
function SecretActionMenuHost({
  target,
  conversationId,
  peerUserId,
  reactor,
  onClose,
  onEditSubmit,
  onDeleteSelf,
  onDeleteAll,
}: {
  target: NormalMessage | null;
  /** 저장 축 = 방 id. */
  conversationId: string;
  /** 서버 신호 라우팅 축 = 상대 username. */
  peerUserId: string;
  reactor: string;
  onClose: () => void;
  onEditSubmit: (message: NormalMessage, newBody: string) => void;
  onDeleteSelf: (message: NormalMessage) => void;
  onDeleteAll: (message: NormalMessage) => void;
}) {
  const messageId = target?.messageId ?? '';
  const reactions = useReactionsFor(messageId);
  // 비밀 1:1 · signal · peer 축 (라우팅은 상대 username · 저장은 방 id).
  const toggle = useToggleReaction({
    conversationId,
    messageId,
    reactor,
    signalAxis: 'peer',
    signalTargetId: peerUserId,
  });
  const mine = target?.senderId.toLowerCase() === reactor.toLowerCase();
  // 수정 가능 = **본문이 사용자가 친 평문 그대로인 메시지만.** 편집창의 초기값이
  // `target.bodyText` 원문이라, 본문에 규약이 실린 종류(미디어 sentinel · media_ref 봉투 ·
  // 답장 · 카드)를 열면 날 것이 보이고, 저장하면 그 문자열이 그대로 재봉인돼 규약이
  // 깨진다. ⚠️ 삭제는 종류를 가리지 않으므로 이 판정은 '수정' 버튼 노출에만 쓴다.
  const editable =
    target !== null &&
    !isMediaBodyText(target.bodyText) &&
    decodeMediaRefPayloadOrNull(target.bodyText) === null &&
    !isReplyBodyText(target.bodyText) &&
    parseBubblePayload(target.bodyText).kind === 'plain';
  const myReaction = summarize(reactions, reactor).mine;
  return (
    // 공용 메뉴로 합쳤다(2026-09-29) — 여기만 복사본을 들고 있어서 반응 시트 리디자인이
    // 이 방에만 안 닿을 참이었다. testID 접두(`secret-msg-action-*`)는 그대로다.
    <SignalMessageActionMenu
      key={target?.messageId ?? 'none'}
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
      testIDPrefix="secret-msg-action"
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: redesignColors.background },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    // 제목 + 상태줄 두 줄이라 고정 높이 52 로는 눌린다. 최소 높이만 두고 늘어나게 둔다.
    minHeight: 56,
    paddingVertical: 6,
    paddingHorizontal: 8,
    // 2026-08 목업의 상단바에는 아래 구분선이 없다 — 검정 위 검정에서 선 하나가
    // 유일하게 눈에 걸린다(공용 헤더도 같이 뺐다).
    backgroundColor: redesignColors.background,
  },
  headerButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCenter: { flex: 1, justifyContent: 'center' },
  // gap 8 은 배지·토글 사이 간격이었다. 자물쇠 아이콘은 제목에 붙어야 한 덩어리로
  // 읽히므로 6 으로 줄인다.
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // 제목 크기·굵기가 리디자인 `label`(Pretendard SemiBold 16) 과 같아 토큰을 쓴다.
  // fontWeight 를 겹쳐 주지 않는 이유: Pretendard 는 굵기별 파일이 따로라 안드로이드
  // 에서 합성 볼드가 한 번 더 얹힌다.
  // 목업 실측 20/Bold — 공용 헤더(`chat-room-header`)의 제목과 같은 값이다.
  headerTitle: {
    flexShrink: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 20,
    fontFamily: fontFamily.bold,
  },
  headerSubtitle: { fontSize: 11, marginTop: 2 },
  headerSubtitleOn: { color: redesignColors.onDarkAccent },
  headerSubtitleOff: { color: redesignColors.onDarkSecondary },
  presenceDot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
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
  // 리디자인 라임(#D8F859)이다. 레거시 `palette.binuLime`(#D6FE51) 과 다른 색이니
  // 섞지 마라 — 그쪽은 안드로이드 Color.kt 1:1 이식표다.
  bubbleMine: { backgroundColor: redesignColors.lime, borderTopRightRadius: BUBBLE_TAIL_RADIUS },
  bubbleTheirs: {
    backgroundColor: redesignColors.surface,
    borderTopLeftRadius: BUBBLE_TAIL_RADIUS,
  },
  // ⚠️ 글자색은 말풍선 배경에 따라 갈려야 한다. 예전엔 body 가 항상 '#111111'
  // (검정) 이라, 라임인 내 말풍선에서만 읽히고 **어두운 상대 말풍선에서는 검정 위
  // 검정이라 완전히 안 보였다** — 화면 전체가 비어 보이는 원인이었다. 리디자인
  // 색으로 옮기면서 그 축을 그대로 지킨다: 라임 위 onLimeHeadline(#111111),
  // 어두운 서피스(#232321) 위 onDarkPrimary(#FFFFFF) — 둘 다 대비 12:1 이상.
  body: { fontSize: BUBBLE_FONT_SIZE, lineHeight: BUBBLE_LINE_HEIGHT },
  bodyMine: { color: redesignColors.onLimeHeadline },
  bodyTheirs: { color: redesignColors.onDarkPrimary },
  mediaPlaceholder: { textDecorationLine: 'underline', fontWeight: '600' },
  // locked 도 같은 이유로 배경별 분기 — 어두운 상대 말풍선 위 '#4A4A4A' 는 거의 안 보인다.
  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: 6 },
  meta: { fontSize: 11 },
  // 실패 사유 한 줄. meta 와 같은 크기지만 줄을 따로 써서 길어져도 안 깨진다.
  failReason: { fontSize: 11, marginTop: 2 },
  metaMine: { color: redesignColors.onLimeBody },
  metaTheirs: { color: redesignColors.onDarkSecondary },
  retryButton: { paddingHorizontal: 6, paddingVertical: 2 },
  // 재시도는 실패한 **내** 말풍선(라임)에만 붙는다 — 밝은 라임 위라 어두운 적색이
  // 가장 잘 읽혀서 리디자인 팔레트로 옮기지 않았다(리디자인에는 에러색이 없다).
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
  // 아이콘 + 초 수가 가로로 붙으므로 row 로 둔다(꺼짐일 때는 아이콘만이라 minWidth
  // 로 폭이 안 흔들리게 잡아 뒀다 — 켜고 끌 때 입력창 폭이 출렁이면 눈에 거슬린다).
  timerButton: {
    flexDirection: 'row',
    minWidth: 44,
    height: COMPOSER_CONTROL_HEIGHT,
    paddingHorizontal: 8,
    gap: 3,
    borderRadius: 8,
    backgroundColor: redesignColors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timerButtonActive: { backgroundColor: '#3A2E15' },
  timerCount: { color: redesignColors.onDarkAccent, fontSize: 12, fontWeight: '700' },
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
