import { useEffect, useRef, useState } from 'react';
import { copyableTextOf } from '@/features/chats/message-edit';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT } from '@/features/i18n/language-store';

import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { listPreviewText } from '../list-preview-text';
import { decodeCommentBodyText } from '../message-comment';
import { formatNormalMessageTime } from '../normal-chat-model';
import { playSendSound } from '../send-sound';
import { canCommitTextComposition, commitTextComposition } from '../text-composition';
import { useKeyboardLift } from '../use-composer-bottom-inset';
import { LinkedText } from './bubble-body';
import { ScreenLockCover } from './screen-lock-cover';
import { SignalMessageActionMenu } from './signal-message-action-menu';
import { TapToReveal, VeilBlock } from './tap-to-reveal';
import { dsColor } from '@/theme/design-system';

/** 댓글 화면이 다루는 메시지 — 일반 1:1 · 그룹 메시지 둘 다 이 모양이다. */
export interface CommentSheetMessage {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  timestamp: number;
  status: string;
  /** 일반 1:1 모듈 보호 — 보낸 사람 모듈이 떨어져 있어 가린 글. */
  lockedByAuthorId?: string;
  /** 일반 1:1 모듈 보호 — 깨진 보호 표시 봉투. */
  sealedBroken?: true;
}

/** 맨 아래로 본다 — 목록 끝에서 이만큼 안이면 새 댓글이 올 때 따라 내려간다. */
const NEAR_BOTTOM_PX = 48;

const NOOP = (): void => undefined;

/**
 * 메시지 댓글 화면 (2026-10-30) — 꾹 눌러 '댓글' 또는 말풍선 아래 '댓글 N' 을 누르면 열린다.
 * 위에 원래 메시지, 아래로 댓글들(오래된순), 맨 아래 입력창. 댓글은 대화 흐름에 안 보이고 여기서만
 * 모아 본다(`message-comment.ts`). 보내기는 부르는 쪽(스레드)이 보통 메시지처럼 보낸다 — 이 화면은
 * 글만 넘긴다.
 *
 * 앱 창은 자판에 맞춰 줄지 않는다 — 입력창은 자판 높이만큼 직접 올린다(`useKeyboardLift`).
 *
 * 2026-10-31 보강:
 *   - 못 보낸 댓글은 눌러서 다시 보낸다(`onRetry`). 내 댓글은 꾹 눌러 지운다 — 대화 흐름의 말풍선과
 *     같은 메뉴(나에게서 · 모두에게서 삭제)다. 댓글은 흐름에 없어 다른 데서는 지울 수 없었다.
 *   - 방의 '눌러서 보기' 가 켜져 있으면 원래 메시지 · 댓글도 가린다(`masked`).
 *   - iOS 조합 중인 한글을 확정한 글로 보낸다(입력창 `ComposerBar` 와 같다).
 *   - 새 댓글이 오면(내가 보냈거나 맨 아래를 보고 있으면) 맨 아래로 따라간다.
 *   - 부르는 쪽이 원래 메시지마다 `key` 를 바꿔 다시 그린다 — 쓰던 글이 다른 메시지로 넘어가지 않게.
 *   - 상대에게 보낼 수 없는 방(일반 1:1 의 차단 · 승인 대기 · 친구 아닌 비공개 계정)이면 입력창 대신
 *     이유 한 줄을 보이고 못 보낸 댓글도 다시 보내지 않는다(`disabledLabel`). 예전엔 스레드 입력창만
 *     잠기고 여기는 열려 있어, 차단한 사람에게 단 댓글은 서버가 버리는데도 보낸 것처럼 보였고 승인 전
 *     댓글은 늘 실패했다.
 *   - 방의 화면 잠금(비밀번호를 건 방)이면 이 화면도 가린다(`screenLocked`).
 */
export function CommentThreadSheet<T extends CommentSheetMessage>({
  parent,
  comments,
  nameOf,
  selfId,
  onSend,
  onClose,
  onRetry,
  onDeleteSelf,
  onDeleteAll,
  masked = false,
  parentRevealed = false,
  disabledLabel,
  screenLocked = false,
}: {
  /** 댓글을 보는 메시지 — null 이면 닫혀 있다. */
  parent: T | null;
  comments: readonly T[];
  /** 보낸 사람 표시 이름. */
  nameOf: (senderId: string) => string;
  selfId: string;
  onSend: (parent: T, text: string) => void;
  onClose: () => void;
  /** 못 보낸 내 댓글을 다시 보낸다(스레드의 `retryMessage`). */
  onRetry?: (messageId: string) => void;
  /** 내 댓글 지우기 — 스레드의 말풍선 삭제와 같은 동작이다. */
  onDeleteSelf?: (message: T) => void;
  onDeleteAll?: (message: T) => void;
  /** 방 정책 '눌러서 보기' — 켜져 있으면 원래 메시지 · 댓글을 가리고 눌러야 보인다. */
  masked?: boolean;
  /** 스레드에서 원래 메시지를 이미 열어 봤으면 여기서도 열린 채로 시작한다. */
  parentRevealed?: boolean;
  /**
   * 입력창을 잠그는 이유 한 줄 (2026-10-31) — 넘기면 입력창 · 보내기 대신 이 글을 보이고 못 보낸 댓글도
   * 다시 보내지 않는다(보내 봐야 서버가 버리거나 거절한다). 원래 메시지 · 댓글 · 눌러서 보기 · 내 댓글
   * 지우기는 그대로다. 일반 1:1 이 스레드 입력창과 같은 글(`peerChatGate`)을 넘긴다.
   */
  disabledLabel?: string;
  /**
   * 방의 화면 잠금(비밀번호를 건 방 · `useRoomPolicy`) (2026-10-31) — 앱을 벗어났다 돌아오면 이 화면도
   * 가린다. 이 화면은 스레드와 다른 창(Modal)이라 스레드의 가림막이 닿지 않아, 앱 전환기와 돌아온
   * 화면에 원래 메시지 · 댓글이 그대로 보였다.
   */
  screenLocked?: boolean;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  const insets = useSafeInsets();
  const { keyboardLift } = useKeyboardLift();
  const [draft, setDraft] = useState('');
  // 이 화면에서 열어 본 것 — 화면을 닫으면 다시 가려진다(스레드의 '눌러서 보기' 와 같다).
  const [revealed, setRevealed] = useState<Record<string, true>>(() =>
    parent !== null && parentRevealed ? { [parent.messageId]: true } : {},
  );
  // 꾹 누른 내 댓글 — 지우기 메뉴의 대상.
  const [actionTarget, setActionTarget] = useState<T | null>(null);

  // 입력창의 **지금** 글 · 보낸 글 · iOS 조합 확정 대기 (`ComposerBar` 와 같은 규칙).
  const draftRef = useRef(draft);
  const sentValueRef = useRef<string | null>(null);
  const committingRef = useRef(false);
  useEffect(() => {
    if (sentValueRef.current !== null && sentValueRef.current !== draft) {
      sentValueRef.current = null;
    }
  }, [draft]);

  // 맨 아래 따라가기 — 처음 열 때 · 내가 보냈을 때 · 맨 아래를 보고 있을 때.
  const listRef = useRef<FlatList<T>>(null);
  const justSentRef = useRef(false);
  const nearBottomRef = useRef(true);
  const firstLayoutRef = useRef(true);

  if (parent === null) return null;
  const mine = (senderId: string) => senderId.toLowerCase() === selfId.toLowerCase();
  const isHidden = (messageId: string) => masked && revealed[messageId] !== true;
  const reveal = (messageId: string) => setRevealed((prev) => ({ ...prev, [messageId]: true }));

  const changeDraft = (text: string) => {
    draftRef.current = text;
    if (sentValueRef.current !== null && sentValueRef.current !== text) {
      sentValueRef.current = null;
    }
    setDraft(text);
  };

  const send = () => {
    if (committingRef.current) return;
    const current = draftRef.current;
    // 같은 글 두 번 막기 — 바쁜 화면에서 첫 누름의 결과(칸 비우기)가 그려지기 전에 또 누른 것.
    if (current.trim().length > 0 && sentValueRef.current === current) return;
    sentValueRef.current = current;
    const deliver = (text: string) => {
      const trimmed = text.trim();
      if (trimmed.length === 0) return;
      draftRef.current = '';
      setDraft('');
      justSentRef.current = true;
      onSend(parent, trimmed);
      playSendSound();
    };
    if (!canCommitTextComposition()) {
      deliver(current);
      return;
    }
    // iOS — 마지막 글자가 아직 조합 중이면 칸의 글(state)에 안 들어와 있다(천지인 "아야" → "아ㅇ").
    committingRef.current = true;
    void commitTextComposition().then((committed) => {
      committingRef.current = false;
      const text = committed ?? current;
      sentValueRef.current = text;
      deliver(text);
    });
  };

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    nearBottomRef.current =
      contentOffset.y + layoutMeasurement.height >= contentSize.height - NEAR_BOTTOM_PX;
  };
  const onContentSizeChange = () => {
    const first = firstLayoutRef.current;
    if (!first && !justSentRef.current && !nearBottomRef.current) return;
    firstLayoutRef.current = false;
    justSentRef.current = false;
    listRef.current?.scrollToEnd({ animated: !first });
  };

  const canDelete = onDeleteSelf !== undefined && onDeleteAll !== undefined;
  // 잠긴 입력창이면 못 보낸 댓글도 다시 보내지 않는다 — 누를 수 없고 '눌러서 다시 보내기' 도 안 붙는다.
  const retry = disabledLabel === undefined ? onRetry : undefined;

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={onClose}
      transparent={false}
      testID="comment-sheet"
    >
      {/* 스레드와 같은 가림막을 이 창 안에도 씌운다 — 스레드의 가림막은 스레드 창에만 그려진다. */}
      <ScreenLockCover enabled={screenLocked}>
        <View style={[styles.root, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <Text style={styles.title}>{t('Comments', '댓글')}</Text>
            <Pressable
              testID="comment-sheet-close"
              onPress={onClose}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={t('Close', '닫기')}
            >
              <LucideIcon name="closeX" size={22} color={redesignColors.onDarkSecondary} />
            </Pressable>
          </View>
          <FlatList
            ref={listRef}
            testID="comment-sheet-list"
            style={styles.list}
            data={comments as T[]}
            keyExtractor={(m) => m.messageId}
            keyboardShouldPersistTaps="handled"
            onScroll={onScroll}
            scrollEventThrottle={100}
            onContentSizeChange={onContentSizeChange}
            ListHeaderComponent={
              <View style={styles.parent} testID="comment-sheet-parent">
                <Text style={styles.parentName}>
                  {mine(parent.senderId) ? t('Me', '나') : nameOf(parent.senderId)}
                </Text>
                {parent.lockedByAuthorId !== undefined ? (
                  // 원래 글이 잠겼다(작성자 모듈이 떨어짐) — 흐름의 잠긴 말풍선과 같은 모자이크.
                  <VeilBlock mine={mine(parent.senderId)} testID="comment-parent-locked" />
                ) : parent.sealedBroken === true ? (
                  <Text style={styles.parentText}>
                    {t("This message can't be opened.", '열 수 없는 메시지예요')}
                  </Text>
                ) : (
                  <TapToReveal
                    hidden={isHidden(parent.messageId)}
                    onReveal={() => reveal(parent.messageId)}
                    mine={mine(parent.senderId)}
                  >
                    <Text style={styles.parentText}>{listPreviewText(parent.bodyText)}</Text>
                  </TapToReveal>
                )}
                <Text style={styles.time}>{formatNormalMessageTime(parent.timestamp)}</Text>
              </View>
            }
            ListEmptyComponent={
              <Text style={styles.empty}>
                {t('No comments yet. Be the first!', '아직 댓글이 없어요. 첫 댓글을 남겨 보세요')}
              </Text>
            }
            renderItem={({ item }) => {
              const own = mine(item.senderId);
              const failed = item.status === 'failed';
              return (
                <Pressable
                  style={styles.comment}
                  testID={`comment-${item.messageId}`}
                  // 못 보낸 내 댓글은 눌러서 다시 보낸다 — 흐름의 말풍선과 같은 동작.
                  onPress={failed && retry ? () => retry(item.messageId) : undefined}
                  // 내 댓글만 지울 수 있다(흐름의 말풍선과 같은 규칙).
                  onLongPress={own && canDelete ? () => setActionTarget(item) : undefined}
                  accessibilityRole={failed && retry ? 'button' : undefined}
                >
                  <Text
                    style={[
                      styles.commentName,
                      own ? [styles.commentNameMine, { color: mc.background }] : null,
                    ]}
                  >
                    {own ? t('Me', '나') : nameOf(item.senderId)}
                  </Text>
                  {item.lockedByAuthorId !== undefined ? (
                    <VeilBlock mine={own} testID={`comment-${item.messageId}-locked`} />
                  ) : item.sealedBroken === true ? (
                    <Text style={styles.commentText}>
                      {t("This message can't be opened.", '열 수 없는 메시지예요')}
                    </Text>
                  ) : (
                    <TapToReveal
                      hidden={isHidden(item.messageId)}
                      onReveal={() => reveal(item.messageId)}
                      mine={own}
                    >
                      <LinkedText
                        style={styles.commentText}
                        text={decodeCommentBodyText(item.bodyText)?.text ?? ''}
                      />
                    </TapToReveal>
                  )}
                  {failed ? (
                    <Text
                      style={[styles.time, styles.failed]}
                      testID={`comment-${item.messageId}-failed`}
                    >
                      {retry
                        ? t('Failed to send · Tap to retry', '보내지 못했어요 · 눌러서 다시 보내기')
                        : t('Failed to send', '보내지 못했어요')}
                    </Text>
                  ) : (
                    <Text style={styles.time}>{formatNormalMessageTime(item.timestamp)}</Text>
                  )}
                </Pressable>
              );
            }}
          />
          <View
            style={[
              styles.composer,
              { paddingBottom: keyboardLift > 0 ? keyboardLift + 8 : Math.max(insets.bottom, 8) },
            ]}
          >
            {disabledLabel !== undefined ? (
              // 스레드 입력창(`ComposerBar`)의 잠긴 모양과 같은 생각 — 입력칸 자리에 이유 한 줄.
              <View style={styles.disabledBar}>
                <Text testID="comment-sheet-disabled" style={styles.disabledText}>
                  {disabledLabel}
                </Text>
              </View>
            ) : (
              <>
                <TextInput
                  testID="comment-sheet-input"
                  style={styles.input}
                  value={draft}
                  onChangeText={changeDraft}
                  placeholder={t('Add a comment', '댓글 달기')}
                  placeholderTextColor={redesignColors.onDarkMuted}
                  multiline
                />
                <Pressable
                  testID="comment-sheet-send"
                  onPress={send}
                  disabled={draft.trim().length === 0}
                  style={[
                    styles.send,
                    { backgroundColor: mc.background },
                    draft.trim().length === 0 ? styles.sendDisabled : null,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={t('Send comment', '댓글 보내기')}
                >
                  <Text style={[styles.sendText, { color: mc.headline }]}>
                    {t('Send', '보내기')}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
          {/* 지우기 메뉴는 이 Modal **안에** 둔다 — 밖(스레드)에 두면 iOS 가 이미 이 화면을 띄운
              컨트롤러에서 또 띄우려다 조용히 버린다. 댓글에는 공감 · 수정 · 댓글이 없다. */}
          {onDeleteSelf !== undefined && onDeleteAll !== undefined ? (
            <SignalMessageActionMenu
              key={actionTarget?.messageId ?? 'none'}
              target={actionTarget}
              onClose={() => setActionTarget(null)}
              mine
              showReactions={false}
              myReaction={null}
              onPickReaction={NOOP}
              onDeleteSelf={onDeleteSelf}
              onDeleteAll={onDeleteAll}
              // 복사 — 말풍선에 보이는 글만(2026-11-09 · `copyableTextOf`).
              copyText={(m) => copyableTextOf(m.bodyText)}
              testIDPrefix="comment-action"
            />
          ) : null}
        </View>
      </ScreenLockCover>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  title: { color: redesignColors.onDarkPrimary, fontSize: 17, fontFamily: fontFamily.semibold },
  list: { flex: 1 },
  parent: {
    marginHorizontal: 20,
    marginBottom: 12,
    padding: 14,
    borderRadius: 8,
    backgroundColor: redesignColors.surface,
  },
  parentName: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  parentText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
    marginTop: 4,
  },
  empty: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
    marginTop: 24,
  },
  comment: { paddingHorizontal: 20, paddingVertical: 10 },
  commentName: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  commentNameMine: { color: redesignColors.lime },
  commentText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
    marginTop: 2,
  },
  time: {
    color: redesignColors.onDarkMuted,
    fontSize: 11,
    fontFamily: fontFamily.regular,
    marginTop: 4,
  },
  // 못 보낸 댓글 — 메뉴의 '모두에게서 삭제' 와 같은 빨강.
  failed: { color: dsColor.accent.red.a500 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: redesignColors.surface,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  send: {
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.lime,
  },
  sendDisabled: { opacity: 0.4 },
  sendText: { color: redesignColors.onLimeBody, fontSize: 15, fontFamily: fontFamily.semibold },
  // 잠긴 입력창 — 입력칸과 같은 자리 · 같은 면에, 글은 스레드 입력창의 잠긴 글과 같은 크기 · 굵기.
  disabledBar: {
    flex: 1,
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: redesignColors.surface,
  },
  disabledText: {
    color: redesignColors.onDarkMuted,
    fontSize: 13,
    fontFamily: fontFamily.medium,
    textAlign: 'center',
  },
});
