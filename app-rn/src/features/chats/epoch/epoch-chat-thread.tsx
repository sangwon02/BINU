import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ComposerBar } from '@/features/chats/components/composer-bar';
import { AttachSheet, type AttachOption } from '@/features/chats/components/attach-sheet';
import {
  BubbleMetaColumn,
  BubbleSenderName,
  ThreadDateDivider,
  ThreadEmptyState,
} from '@/features/chats/components/thread-chrome';
import { ChatRoomHeader } from '@/features/chats/components/chat-room-header';
import { ChatRoomSearchBar } from '@/features/chats/components/chat-room-search-bar';
import { ChatBubbleAvatar } from '@/features/chats/components/chat-bubble-avatar';
import { UnreadCountBadge } from '@/features/chats/components/unread-count-badge';
import { EdgeSwipeBack } from '@/features/chats/components/edge-swipe-back';
import { ActionSheet, type SheetAction } from '@/components/action-sheet';
import { LucideIcon } from '@/components/icons/lucide-icon';
import {
  BUBBLE_FONT_SIZE,
  BUBBLE_GAP,
  BUBBLE_GROUP_GAP,
  BUBBLE_LINE_HEIGHT,
  BUBBLE_MAX_WIDTH_RATIO,
  BUBBLE_PAD_X,
  BUBBLE_PAD_Y,
  BUBBLE_RADIUS,
  BUBBLE_TAIL_RADIUS,
  THREAD_PAD_X,
} from '@/features/chats/bubble-metrics';
import {
  formatNormalMessageTime,
  isBubbleGroupHead,
  isBubbleGroupTail,
  showsBubbleAvatar,
  type NormalMessage,
} from '@/features/chats/normal-chat-model';
import { dateDividerLabel, shouldShowDateDivider } from '@/features/chats/chat-date-separators';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useRoomSearch, useScrollToSearchHit } from '@/features/chats/use-room-search';
import { useReadReceipts } from '@/features/chats/use-read-receipts';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useDisplayName } from '@/features/friends/use-display-name';
import { useOnlineResolver } from '@/features/friends/use-online-resolver';
import {
  decodeMediaBodyText,
  encodeMediaBodyText,
  isMediaBodyText,
  mediaMessagePreview,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
import { useNormalMediaSend } from '@/features/chats/use-normal-media-send';
import type { MediaBody } from '@/crypto/normal/media';
import {
  pickNormalDocument,
  pickNormalImages,
  pickNormalVideo,
  readPickedImage,
  type PickedFile,
} from '@/features/media/normal-media-picker';
import { useSecretPeerConversationsStore } from '@/features/chats/secret-peer-conversations-store';
import { SecretMediaModal } from '@/features/module/option-b/components/secret-media-modal';
import { useScreenCaptureGuard } from '@/features/media/use-screen-capture-guard';
import { useAuthStore } from '@/store/auth-store';
import { fontFamily } from '@/theme';
import { redesignColors as colors } from '@/theme/redesign';

import { beginEpochMediaPicker, hasEpochMediaPicker } from './epoch-media-picker-lease';
import { useEpochConversation } from './use-epoch-conversation';
import { epochLatestReadTimestamp, epochThreadMessages } from './epoch-thread-model';

export interface EpochChatThreadProps {
  roomId: string;
  peerUserId: string;
}

/** Personal epoch thread. Passwords and drafts never enter a persistent store. */
export function EpochChatThread({ roomId, peerUserId }: EpochChatThreadProps) {
  const record = useSecretPeerConversationsStore((state) => state.records[roomId]);
  const hydrated = useSecretPeerConversationsStore((state) => state.hydrated);
  useEffect(() => {
    void useSecretPeerConversationsStore.getState().hydrate();
  }, []);
  // Stored peer binding wins over an arbitrary deep-link parameter.
  const peer = record?.peer ?? peerUserId;
  if (!hydrated) return <ActivityIndicator color={colors.lime} />;
  return <EpochThreadBody key={`${roomId}:${peer}`} roomId={roomId} peerUserId={peer} />;
}

function EpochThreadBody({ roomId, peerUserId }: EpochChatThreadProps) {
  const router = useRouter();
  const username = useAuthStore((state) => state.username);
  const chat = useEpochConversation(roomId, peerUserId);
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const resolveDisplayName = useDisplayName();
  const resolveAvatar = useAvatarResolver();
  const resolveOnline = useOnlineResolver();
  const roomTitle = resolveDisplayName(peerUserId) || '비밀 채팅';
  const myColors = useMyBubbleColors();
  const { keyboardLift, composerBottomInset } = useKeyboardLift();
  const [draft, setDraft] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<{
    id: string;
    senderId: string;
    body: MediaBody;
    filename?: string;
    messageId: Uint8Array;
  } | null>(null);
  useEffect(
    () => () => {
      selectedMedia?.body.mediaKey.fill(0);
    },
    [selectedMedia],
  );
  const { sendMedia, uploading, readLastError } = useNormalMediaSend([peerUserId], {
    kind: 'epoch',
    conversationId: roomId,
    authorId: username,
    isOpen: () => chat.phase === 'open',
  });
  const operation = useRef(false);
  const active = useRef(true);
  const lockRef = useRef(chat.lock);
  useEffect(() => {
    lockRef.current = chat.lock;
  }, [chat.lock]);
  const list = useRef<FlatList<NormalMessage>>(null);
  const open = chat.phase === 'open';
  const setup = chat.phase === 'setup';
  const busy = working || chat.busy || uploading;
  // Never retain decrypted search data after the runtime locks, even if a stale
  // snapshot still carries messages during the lifecycle transition.
  const displayData = useMemo(
    () => (open ? epochThreadMessages(chat.messages) : []),
    [open, chat.messages],
  );
  const search = useRoomSearch(displayData);
  const { closeSearch } = search;
  const { onScrollToIndexFailed } = useScrollToSearchHit(
    list,
    search.targetIndex,
    search.scrollNonce,
  );
  const canRead = open && focused && foreground;
  const unreadReadersFor = useReadReceipts({
    conversationId: roomId,
    currentUser: username,
    latestSeenTs: canRead ? epochLatestReadTimestamp(chat.messages, username) : 0,
    expectedReaders: 1,
    // Sending a reply does not prove that a withheld epoch message was revealed.
    peerMessages: NO_PEER_READ_INFERENCE,
    sendReadReceipts: canRead,
    signalAxis: 'peer',
    signalTargetId: peerUserId,
  });
  useScreenCaptureGuard('secret-epoch-chat');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) =>
      setForeground(state === 'active'),
    );
    return () => subscription.remove();
  }, []);

  useFocusEffect(
    useCallback(() => {
      active.current = true;
      return () => {
        active.current = false;
        setDraft('');
        setPassword('');
        setConfirmation('');
        setSelectedMedia(null);
        setSettingsOpen(false);
        // The OS file picker may temporarily blur the screen. The AppState
        // picker lease keeps the room for at most 30 seconds in that case.
        if (!hasEpochMediaPicker()) lockRef.current();
      };
    }, []),
  );

  useEffect(() => {
    if (open) return;
    // Clear sensitive draft state when the external room lifecycle locks.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft('');
    setSelectedMedia(null);
    closeSearch();
  }, [open, closeSearch]);

  const sendPickedFile = async (picked: PickedFile) => {
    if (!open || busy) throw new Error('비밀 채팅 잠금을 해제해 주세요.');
    const uploaded = await sendMedia(picked);
    if (uploaded === null) throw readLastError() ?? new Error('파일을 보내지 못했습니다.');
    const encoded = encodeMediaBodyText(uploaded.mediaBody, {
      ...(uploaded.fileName !== undefined && { filename: uploaded.fileName }),
    });
    try {
      // The MediaBody (including the random file key) is inside the Signal +
      // K_msg message. Reuse the upload's messageId for media AEAD binding.
      await chat.send(encoded, uploaded.messageId);
    } finally {
      uploaded.mediaBody.mediaKey.fill(0);
    }
  };
  const pickAndSend = (pick: () => Promise<PickedFile | null>) => {
    setAttachOpen(false);
    const releasePicker = beginEpochMediaPicker();
    void (async () => {
      try {
        const picked = await pick();
        if (picked !== null) await sendPickedFile(picked);
      } catch (error) {
        Alert.alert(
          '첨부 실패',
          error instanceof Error ? error.message : '파일을 보내지 못했습니다.',
        );
      } finally {
        releasePicker();
      }
    })();
  };
  const attachOptions: AttachOption[] = [
    {
      key: 'photo',
      icon: 'photoImage',
      label: 'Photos',
      onPress: () =>
        pickAndSend(async () => {
          const picked = await pickNormalImages(1);
          return picked === null ? null : readPickedImage(picked[0]!, true);
        }),
    },
    {
      key: 'video',
      icon: 'videoCamera',
      label: '동영상',
      onPress: () => pickAndSend(pickNormalVideo),
    },
    {
      key: 'document',
      icon: 'documentFiles',
      label: '파일',
      onPress: () => pickAndSend(() => pickNormalDocument(true)),
    },
  ];

  const run = async (action: () => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    setWorking(true);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      console.warn(
        '[epoch-chat] action failed',
        error instanceof Error ? error.message : 'epoch_operation_failed',
      );
      if (active.current)
        setActionError('처리하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.');
    } finally {
      operation.current = false;
      if (active.current) setWorking(false);
    }
  };

  const send = () => {
    if (!open || busy || draft.trim() === '') return;
    const submitted = draft;
    void run(async () => {
      await chat.send(submitted);
      if (active.current) setDraft((current) => (current === submitted ? '' : current));
    });
  };
  const submitPassword = () => {
    if (busy || password.length === 0) return;
    const submitted = password;
    const confirmed = confirmation;
    setPassword('');
    setConfirmation('');
    void run(() => (setup ? chat.setup(submitted, confirmed) : chat.unlock(submitted)));
  };
  const remove = () =>
    Alert.alert(
      '비밀방 삭제',
      '이 기기의 방 키와 채팅 기록을 삭제합니다. 삭제 후에는 되돌릴 수 없습니다.',
      [
        { text: '취소', style: 'cancel' },
        {
          text: '삭제',
          style: 'destructive',
          onPress: () =>
            void run(async () => {
              await chat.removeRoom();
              useReadReceiptStore.getState().clearRoom(roomId);
              if (active.current) router.back();
            }),
        },
      ],
    );

  const settingsActions: SheetAction[] = [
    ...(open
      ? [{ key: 'lock', label: '비밀채팅 잠금', icon: 'lock' as const, onPress: chat.lock }]
      : []),
    {
      key: 'delete',
      label: '이 기기에서 비밀방 삭제',
      icon: 'trash' as const,
      tone: 'destructive',
      disabled: busy,
      onPress: remove,
    },
  ];

  return (
    <EdgeSwipeBack
      onBack={() => router.back()}
      enabled={!settingsOpen && !attachOpen && selectedMedia === null}
    >
      <SafeAreaView style={styles.screen} edges={['top']} testID="epoch-chat-thread">
        <KeyboardAvoidingView
          style={[styles.screen, { paddingBottom: keyboardLift }]}
          behavior={undefined}
        >
          {open && search.open ? (
            <ChatRoomSearchBar
              query={search.query}
              onChangeQuery={search.setQuery}
              total={search.matches.length}
              cursor={search.cursor}
              onPrev={search.goPrev}
              onNext={search.goNext}
              onClose={search.closeSearch}
              testID="epoch-chat-search"
            />
          ) : (
            <ChatRoomHeader
              title={roomTitle}
              subtitle={
                open ? '비밀 대화 · 잠금 해제됨' : setup ? '비밀번호 설정' : '비밀채팅 잠금'
              }
              isSecretRoom
              roomId={roomId}
              onBack={() => router.back()}
              onOpenSearch={open ? search.openSearch : undefined}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
          {chat.error !== null || actionError !== null ? (
            <View style={styles.notice} accessibilityLiveRegion="polite">
              <Text style={styles.secondary}>
                {chat.error ? epochErrorMessage(chat.error) : actionError}
              </Text>
              <Action label="다시 시도" disabled={busy} onPress={() => void run(chat.retry)} />
            </View>
          ) : null}
          {open ? (
            <>
              {chat.messages.length > 0 &&
              chat.messages.some((message) => message.text === null) ? (
                <View style={styles.notice} accessibilityLiveRegion="polite">
                  {chat.loadingMessages ? <ActivityIndicator /> : null}
                  <Text style={styles.secondary}>
                    {chat.loadingMessages
                      ? '상대 메시지를 불러오는 중입니다.'
                      : '상대방이 비밀방에 연결되면 잠긴 메시지를 다시 불러옵니다.'}
                  </Text>
                </View>
              ) : null}
              <FlatList
                ref={list}
                data={displayData}
                inverted
                extraData={unreadReadersFor}
                keyExtractor={(item) => item.messageId}
                style={styles.screen}
                contentContainerStyle={styles.messages}
                keyboardShouldPersistTaps="handled"
                onScrollToIndexFailed={onScrollToIndexFailed}
                ListEmptyComponent={
                  chat.loadingMessages ? (
                    <View style={styles.notice} testID="epoch-chat-loading">
                      <ActivityIndicator />
                      <Text style={styles.secondary}>채팅 기록을 불러오는 중입니다.</Text>
                    </View>
                  ) : (
                    <ThreadEmptyState testID="epoch-chat-empty" />
                  )
                }
                renderItem={({ item, index }) => {
                  const previous = displayData[index + 1];
                  const mine = item.senderId === username;
                  const groupHead = isBubbleGroupHead(item, previous);
                  const groupTail = isBubbleGroupTail(item, displayData[index - 1]);
                  const showAvatar = showsBubbleAvatar(item, previous, username);
                  const locked = item.lockedByAuthorId !== undefined;
                  const unread = mine && item.status !== 'pending' ? unreadReadersFor(item) : 0;
                  const meta = (
                    <BubbleMetaColumn
                      time={groupTail ? formatNormalMessageTime(item.timestamp) : ''}
                      status={item.status === 'pending' ? '전송 대기' : 'sent'}
                      side={mine ? 'left' : 'right'}
                    >
                      <UnreadCountBadge count={unread} />
                    </BubbleMetaColumn>
                  );
                  return (
                    <View>
                      <View
                        style={[
                          styles.message,
                          mine && styles.mine,
                          groupHead && styles.groupHead,
                          search.highlightedId === item.messageId && styles.searchHit,
                        ]}
                        testID={`epoch-bubble-${item.messageId}`}
                      >
                        {!mine ? (
                          <ChatBubbleAvatar
                            senderId={item.senderId}
                            senderLabel={roomTitle}
                            avatarUri={resolveAvatar(item.senderId)}
                            online={resolveOnline(item.senderId)}
                            hidden={!showAvatar}
                          />
                        ) : null}
                        {mine && (groupTail || unread > 0 || item.status === 'pending')
                          ? meta
                          : null}
                        <View style={styles.bubbleColumn}>
                          {showAvatar ? <BubbleSenderName label={roomTitle} /> : null}
                          <View
                            style={[
                              styles.bubble,
                              mine
                                ? [styles.myBubble, { backgroundColor: myColors.background }]
                                : styles.theirBubble,
                            ]}
                          >
                            {!locked && isMediaBodyText(item.bodyText) ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="파일 열기"
                                onPress={() => {
                                  try {
                                    const messageId = messageIdHexToBytes(
                                      item.messageId.split(':').pop() ?? '',
                                    );
                                    if (messageId === null) throw new Error('메시지 ID 오류');
                                    const decoded = decodeMediaBodyText(item.bodyText);
                                    setSelectedMedia({
                                      id: item.messageId,
                                      senderId: item.senderId,
                                      body: decoded.body,
                                      messageId,
                                      ...(decoded.filename !== undefined && {
                                        filename: decoded.filename,
                                      }),
                                    });
                                  } catch {
                                    Alert.alert('파일 열기 실패', '파일 정보를 읽을 수 없습니다.');
                                  }
                                }}
                              >
                                <LucideIcon
                                  name="documentFiles"
                                  size={24}
                                  color={mine ? myColors.headline : colors.onDarkPrimary}
                                />
                                <Text style={[styles.body, mine && { color: myColors.headline }]}>
                                  {mediaMessagePreview(item.bodyText)}
                                </Text>
                                <Text style={[styles.fileHint, mine && { color: myColors.body }]}>
                                  파일 열기
                                </Text>
                              </Pressable>
                            ) : (
                              <Text style={[styles.body, mine && { color: myColors.headline }]}>
                                {locked
                                  ? '상대 모듈 연결과 열람 허용을 기다리는 중'
                                  : item.bodyText}
                              </Text>
                            )}
                          </View>
                        </View>
                        {!mine && groupTail ? meta : null}
                      </View>
                      {shouldShowDateDivider(item.timestamp, previous?.timestamp) ? (
                        <ThreadDateDivider label={dateDividerLabel(item.timestamp)} />
                      ) : null}
                    </View>
                  );
                }}
              />
              <ComposerBar
                value={draft}
                onChangeText={setDraft}
                onSend={send}
                sending={busy}
                onAttachPress={() => setAttachOpen(true)}
                attachBusy={uploading}
                testIDPrefix="epoch-chat"
                bottomInset={composerBottomInset}
              />
              {selectedMedia !== null &&
              chat.messages.some(
                (message) => message.id === selectedMedia.id && message.text !== null,
              ) ? (
                <SecretMediaModal
                  accessAllowed={open}
                  body={selectedMedia.body}
                  messageIdBytes={selectedMedia.messageId}
                  messageIdHex={selectedMedia.id.split(':').pop() ?? ''}
                  senderId={selectedMedia.senderId}
                  {...(selectedMedia.filename !== undefined && {
                    filename: selectedMedia.filename,
                  })}
                  conversationId={roomId}
                  selfId={username}
                  signalAxis="peer"
                  signalTargetId={peerUserId}
                  onClose={() => setSelectedMedia(null)}
                />
              ) : null}
              <AttachSheet
                visible={attachOpen}
                options={attachOptions}
                onClose={() => setAttachOpen(false)}
              />
            </>
          ) : (
            <View style={styles.gate}>
              {chat.phase === 'preparing' || busy ? (
                <ActivityIndicator color={colors.lime} />
              ) : null}
              <Text style={styles.title}>
                {setup
                  ? '이 방의 비밀번호 설정'
                  : chat.phase === 'preparing'
                    ? '비밀 채팅 준비 중…'
                    : '비밀 채팅 잠금'}
              </Text>
              {setup || chat.phase === 'locked' ? (
                <>
                  <Text style={styles.secondary}>
                    {setup
                      ? '내 메시지를 보호할 비밀번호입니다. 설정 후 변경할 수 없으며, 잊으면 복구할 수 없습니다.'
                      : '설정한 비밀번호로 이 방을 열어 주세요.'}
                  </Text>
                  <TextInput
                    accessibilityLabel="방 비밀번호"
                    placeholder="비밀번호"
                    placeholderTextColor={colors.onDarkPlaceholder}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoCorrect={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    editable={!busy}
                    style={styles.password}
                  />
                  {setup ? (
                    <TextInput
                      accessibilityLabel="방 비밀번호 확인"
                      placeholder="비밀번호 확인"
                      placeholderTextColor={colors.onDarkPlaceholder}
                      value={confirmation}
                      onChangeText={setConfirmation}
                      secureTextEntry
                      autoCorrect={false}
                      autoCapitalize="none"
                      autoComplete="off"
                      editable={!busy}
                      style={styles.password}
                    />
                  ) : null}
                  <Action
                    label={setup ? '설정하고 입장' : '잠금 해제'}
                    onPress={submitPassword}
                    disabled={busy || password.length === 0 || (setup && confirmation.length === 0)}
                  />
                </>
              ) : null}
            </View>
          )}
        </KeyboardAvoidingView>
        <ActionSheet
          visible={settingsOpen}
          title="비밀채팅 설정"
          subtitle="방을 잠그거나 이 기기의 비밀채팅 기록을 삭제할 수 있습니다."
          actions={settingsActions}
          testIDPrefix="epoch-chat-settings"
          closeLabel="채팅방 설정 닫기"
          onClose={() => setSettingsOpen(false)}
        />
      </SafeAreaView>
    </EdgeSwipeBack>
  );
}

function Action({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={styles.action}
    >
      <Text style={[styles.actionText, disabled && styles.disabled]}>{label}</Text>
    </Pressable>
  );
}

const NO_PEER_READ_INFERENCE: { senderId: string; timestamp: number }[] = [];

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  title: {
    flexShrink: 1,
    color: colors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.medium,
  },
  action: { padding: 12, minHeight: 44, justifyContent: 'center' },
  actionText: { color: colors.lime, fontFamily: fontFamily.medium },
  disabled: { opacity: 0.4 },
  notice: { paddingHorizontal: 20, paddingVertical: 8 },
  secondary: { color: colors.onDarkSecondary, fontSize: 14, lineHeight: 21 },
  gate: { flex: 1, justifyContent: 'center', padding: 24, gap: 18 },
  password: {
    color: colors.onDarkPrimary,
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: 12,
  },
  messages: { paddingVertical: 8, flexGrow: 1 },
  message: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    marginVertical: BUBBLE_GAP / 2,
    paddingHorizontal: THREAD_PAD_X,
  },
  mine: { justifyContent: 'flex-end' },
  groupHead: { marginTop: BUBBLE_GROUP_GAP - BUBBLE_GAP / 2 },
  searchHit: { backgroundColor: 'rgba(216, 248, 89, 0.14)', borderRadius: 12 },
  bubbleColumn: { flexShrink: 1, maxWidth: `${Math.round(BUBBLE_MAX_WIDTH_RATIO * 100)}%` },
  bubble: {
    paddingHorizontal: BUBBLE_PAD_X,
    paddingVertical: BUBBLE_PAD_Y,
    borderRadius: BUBBLE_RADIUS,
  },
  myBubble: { borderTopRightRadius: BUBBLE_TAIL_RADIUS },
  theirBubble: { backgroundColor: colors.surface, borderTopLeftRadius: BUBBLE_TAIL_RADIUS },
  body: {
    color: colors.onDarkPrimary,
    fontFamily: fontFamily.regular,
    fontSize: BUBBLE_FONT_SIZE,
    lineHeight: BUBBLE_LINE_HEIGHT,
  },
  fileHint: { color: colors.onDarkSecondary, fontSize: 11, marginTop: 4 },
});

function epochErrorMessage(error: string): string {
  if (error === 'epoch_room_password_check_failed') return '비밀번호가 맞지 않습니다.';
  if (error === 'epoch_room_password_confirmation')
    return '비밀번호와 확인 입력을 같게 입력해 주세요.';
  if (error === 'epoch_room_setup_incomplete')
    return '방 설정이 중단되었습니다. 이 방을 삭제한 뒤 새 방을 만들어 주세요.';
  if (error === 'epoch_room_deleted')
    return '삭제된 방입니다. 채팅 목록에서 새 비밀 대화를 시작해 주세요.';
  if (error === 'epoch_text_size') return '메시지가 비어 있거나 너무 깁니다. 내용을 줄여 주세요.';
  if (error.includes('identity_changed') || error.includes('identity_mismatch'))
    return '상대 기기의 신원이 달라 채팅을 열 수 없습니다.';
  if (error === 'epoch_peer_identity_missing')
    return '상대가 아직 비밀채팅을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  if (
    [
      'epoch_control_timeout',
      'epoch_control_handshake_timeout',
      'epoch_control_cleared',
      'epoch_control_send_failed',
      'epoch_control_remote_rejected',
      'epoch_response_timeout',
    ].includes(error)
  )
    return '상대방의 비밀방 연결을 기다리고 있습니다. 연결되면 자동으로 다시 불러옵니다.';
  return '연결 또는 상대방의 방 잠금 상태를 확인한 뒤 다시 시도해 주세요.';
}
