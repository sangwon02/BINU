/**
 * 메시지 롱프레스 액션 — **Signal 파이프라인 4개 방이 함께 쓰는 하나**.
 *
 * ## 왜 뽑아냈나
 *
 * 같은 메뉴가 비밀 1:1 과 일반 1:1 파일 안에 각각 인라인으로 있었고, 그룹 두
 * 방에는 아예 없었다. 그대로 두고 그룹에 넣으면 복사본이 넷이 된다. 오늘만 해도
 * "한 군데에만 있던 배선" 때문에 여러 번 새는 걸 봤으니(그룹 K_author 회수
 * fan-out · 서버 멤버 폴백) 여기서는 처음부터 하나로 둔다.
 *
 * 파일명이 `message-action-menu.tsx` 가 아닌 이유는 그 이름을 레거시 `ChatMessage`
 * 모델용 메뉴가 이미 쓰고 있어서다. 이쪽은 Signal 파이프라인의 `NormalMessage` 를
 * 다룬다 (비밀 방들도 같은 타입을 쓴다).
 *
 * ## 방마다 다른 것은 prop 으로만
 *
 *   - **리액션 축** — 1:1 은 peer 축, 그룹은 room 축. 호스트가 정해서 넘긴다.
 *
 * 나머지(공감 · 나에게만 삭제 · 모두에게 삭제 · 확인 단계)는 4방이 같다.
 *
 *   - **수정** — `canEdit` 이 없거나 false 면 버튼 자체가 안 그려진다.
 *     (2026-10-15 에 뺐다가 2026-10-18 사용자 지시로 되살렸다. 처음엔 비밀 채팅만 됐고,
 *     일반 채팅은 2026-10-30 부터 수정본 메시지로 된다 — `message-edit.ts`.)
 *
 * 부모가 `key={target.messageId}` 로 리마운트하므로 mode/draft 는 initializer 로
 * 매번 리셋된다.
 */

import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { useT } from '@/features/i18n/language-store';
import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsSheetButton } from '@/components/ds';
import { UiIcon } from '@/components/icons/ui-icons';
import { useSheetActionLaunch } from '@/components/use-sheet-action-launch';
import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { REACTION_GLYPH, REACTION_ORDER, reactionLabel, type ReactionEmoji } from '../reactions';
import { canCommitTextComposition, commitTextComposition } from '../text-composition';
import { useKeyboardLift } from '../use-composer-bottom-inset';
import { dsColor, dsSheet } from '@/theme/design-system';

type ActionMode = 'menu' | 'edit' | 'delete-self' | 'delete-all';

/**
 * 이 메뉴가 실제로 읽는 최소 형태.
 *
 * 1:1 은 `NormalMessage`, 그룹은 `NormalGroupMessage` 로 타입이 다르지만 메뉴가
 * 쓰는 필드는 셋뿐이다. 한쪽 타입으로 못 박고 캐스팅으로 우회하면 그룹 전용
 * 필드(groupId)가 사라진 채 콜백으로 넘어간다 — 제네릭으로 원본을 그대로 돌려준다.
 */
export interface ActionableMessage {
  messageId: string;
  senderId: string;
  bodyText: string | null;
}

export interface SignalMessageActionMenuProps<T extends ActionableMessage> {
  /** 롱프레스된 메시지. null 이면 Modal 자체를 안 그린다. */
  target: T | null;
  onClose: () => void;
  /** 자기 메시지 여부 — 수정/삭제 노출 결정. */
  mine: boolean;
  /**
   * 이 메시지를 수정할 수 있나. 미디어·카드처럼 글이 아닌 본문은 호출부가 false 로 내린다.
   * 일반 채팅도 2026-10-30 부터 넘긴다(`message-edit.ts` — 답장 봉투로 보내는 수정본).
   */
  canEdit?: boolean;
  /**
   * 수정 칸의 처음 글 — 안 넘기면 본문 그대로. 일반 채팅은 답장 본문에서 인용 봉투를 벗긴
   * 글만 넘긴다(`editableTextOf`) — 그대로 두면 칸에 sentinel 이 보인다.
   */
  editText?: (message: T) => string;
  /** 현재 내가 눌러 놓은 리액션 (하이라이트용). */
  myReaction: ReactionEmoji | null;
  onPickReaction: (emoji: ReactionEmoji) => void;
  /** `canEdit` 이 true 인 방만 넘기면 된다. */
  onEditSubmit?: (message: T, newBody: string) => void;
  onDeleteSelf: (message: T) => void;
  onDeleteAll: (message: T) => void;
  /**
   * '댓글' — 넘기면 버튼이 선다(2026-10-30 · 일반채팅만). **누르는 순간** 부르고 시트는 메뉴가 닫는다.
   * 댓글 화면(두 번째 Modal)은 부르는 쪽이 시트가 완전히 사라진 뒤에 연다 — {@link useLaunchAfterMenu}
   * 로 미루고 그 `onDismiss` 를 아래 `onDismiss` 로 넘긴다 (2026-10-31). 예전엔 시트가 내려가는
   * 애니메이션이 끝나자마자 열었는데, 그때 메뉴의 Modal 은 아직 해제 중이라 iOS 가 두 번째 Modal 을
   * 조용히 버릴 수 있었다(`useSheetActionLaunch` 주석).
   */
  onComment?: (message: T) => void;
  /**
   * '복사' 할 글 (2026-11-09) — 넘기고 글이 있으면 버튼이 선다. 사진 · 이모티콘 · 카드처럼 글이 아니면
   * null 을 돌려준다(`copyableTextOf`). 가려진 글(`veiled`)에는 서지 않는다.
   */
  copyText?: (message: T) => string | null;
  /** iOS 전용 — 메뉴 Modal 이 완전히 사라진 뒤(`BottomSheetModal.onDismiss`). */
  onDismiss?: () => void;
  /**
   * 공감 줄을 그릴지 (기본 true). 댓글 화면 안의 메뉴는 끈다 (2026-10-31) — 댓글에는 공감을 보여 줄
   * 자리가 없어, 눌러도 아무것도 안 보인다.
   */
  showReactions?: boolean;
  /**
   * 가려진 글(일반 채팅 모듈 보호로 잠김 · 깨진 봉투 · 2026-11-02) — 내용이 보이지 않으므로 '나에게서 삭제' 만
   * 보여 준다(공감 · 댓글 · 수정 · 모두에게서 삭제 없음). 남의 글이어도 이 기기에서만 지운다.
   */
  veiled?: boolean;
  /**
   * testID 접두 — 방마다 다르게 줘서 테스트가 어느 방의 메뉴인지 구분한다.
   * 예: `secret-msg-action` → `secret-msg-action-delete-self`.
   */
  testIDPrefix: string;
}

const NOOP = (): void => undefined;

/**
 * 메뉴에서 고른 동작이 **두 번째 Modal** 을 열 때(댓글 화면) — 메뉴 시트가 완전히 사라진 뒤에
 * 연다 (2026-10-31). 늘 마운트돼 있는 호스트(`NormalActionMenuHost` 등)에서 부른다 — 메뉴는 닫히면
 * 대상이 null 이 되어 언마운트되므로, 메뉴 안에서 미뤄 두면 언마운트와 함께 사라진다.
 *
 * iOS 는 메뉴 Modal 의 해제가 끝난 뒤(`onDismiss`)에, 그 신호가 안 오면 안전망 시간 뒤에 연다.
 * 안드로이드는 바로 연다(`useSheetActionLaunch`). 메뉴에는 `onComment={run}` ·
 * `onDismiss={onDismiss}` 로 넘긴다.
 */
export function useLaunchAfterMenu<T>(open: (message: T) => void): {
  run: (message: T) => void;
  onDismiss: () => void;
} {
  const { launch, onDismissed } = useSheetActionLaunch();
  // 미룬 동작이 나중에 돌 때도 최신 콜백을 부른다.
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  // 닫기는 메뉴가 이미 한다 — 여기서는 동작만 미룬다.
  const run = useCallback((message: T) => launch(NOOP, () => openRef.current(message)), [launch]);
  return { run, onDismiss: onDismissed };
}

export function SignalMessageActionMenu<T extends ActionableMessage>({
  target,
  onClose,
  mine,
  canEdit = false,
  editText,
  myReaction,
  onPickReaction,
  onEditSubmit,
  onDeleteSelf,
  onDeleteAll,
  onComment,
  copyText,
  onDismiss,
  showReactions = true,
  veiled = false,
  testIDPrefix,
}: SignalMessageActionMenuProps<T>) {
  // Modal 은 화면 트리 밖이라 안전영역이 안 닿는다 — 하단 패딩에 더해 쓴다.
  const insets = useSafeInsets();
  // 수정 칸이 자판에 가리지 않게 시트를 자판 위로 올린다. RN `Modal` 도 자판에 맞춰 줄지
  // 않는다(iOS 는 원래, 안드로이드는 edge-to-edge 라 모달 창의 adjustResize 가 먹지 않는다 —
  // `useKeyboardLift` 주석). 수정 칸(autoFocus)이 시트 아래쪽이라 자판에 통째로 덮였다.
  // 시트도 스레드처럼 화면 바닥까지 내려가 있어 같은 값(화면 바닥 → 자판 윗변)이 맞는다.
  const { keyboardLift } = useKeyboardLift();
  const t = useT();
  const [mode, setMode] = useState<ActionMode>('menu');
  const textOf = (message: T): string => editText?.(message) ?? message.bodyText ?? '';
  const [draft, setDraft] = useState(target === null ? '' : textOf(target));
  // 수정 칸의 **지금** 글 · iOS 조합 확정을 기다리는 중인지 (2026-10-31 · 아래 `submitEdit`).
  const draftRef = useRef(draft);
  const committingRef = useRef(false);

  if (target === null) return null;

  const originalBody = textOf(target);
  const copyable = copyText?.(target) ?? null;
  // 수정 버튼은 **콜백이 실제로 있을 때만** 그린다. canEdit 만 보고 그렸다가
  // 콜백이 없으면 눌러도 아무 일이 없는 죽은 버튼이 된다.
  const editVisible = mine && canEdit && onEditSubmit !== undefined;

  // 저장 — iOS 는 마지막 글자가 아직 조합 중이면 칸의 글(state)에 안 들어와 있다(천지인 "아야" →
  // "아ㅇ"). 입력창(`ComposerBar`)처럼 조합을 확정한 실제 글로 저장한다 (2026-10-31). 확정을 기다리는
  // 동안 다시 누른 것은 버린다.
  const submitEdit = (close: () => void) => {
    if (committingRef.current) return;
    const deliver = (text: string) => {
      const next = text.trim();
      if (next.length > 0 && next !== originalBody) onEditSubmit?.(target, next);
      close();
    };
    if (!canCommitTextComposition()) {
      deliver(draftRef.current);
      return;
    }
    committingRef.current = true;
    void commitTextComposition().then((committed) => {
      committingRef.current = false;
      deliver(committed ?? draftRef.current);
    });
  };

  // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임). 안의 버튼은 모두
  // `close`(내려간 뒤 onClose)로 닫는다.
  return (
    <BottomSheetModal
      onClose={onClose}
      backdropTestID={`${testIDPrefix}-backdrop`}
      testID={`${testIDPrefix}-modal`}
      {...(onDismiss !== undefined && { onDismiss })}
    >
      {({ close, pan }) => (
        <View
          testID={`${testIDPrefix}-sheet`}
          style={[
            menuStyles.card,
            {
              // 자판이 올라오면 하단 안전영역(홈 바)은 자판 뒤로 들어가므로 빼고 자판 높이만큼
              // 올린다. 마지막 Cancel 줄이 위아래 16 을 이미 가진다(Figma 2419:6975 버튼 칸).
              paddingBottom: keyboardLift > 0 ? keyboardLift : insets.bottom,
            },
          ]}
        >
          <GestureDetector gesture={pan}>
            <View style={menuStyles.handleArea} collapsable={false}>
              <View style={menuStyles.handle} />
            </View>
          </GestureDetector>
          {mode === 'menu' && veiled ? (
            <>
              <View style={menuStyles.actionGroup}>
                <SheetButton
                  label={t('Delete for me', '나에게서 삭제')}
                  testID={`${testIDPrefix}-delete-self`}
                  onPress={() => setMode('delete-self')}
                />
              </View>
              <CancelButton testID={`${testIDPrefix}-cancel`} onPress={() => close()} />
            </>
          ) : mode === 'menu' ? (
            <>
              {showReactions ? (
                <>
                  <Text style={menuStyles.sheetTitle}>Reactions</Text>
                  {/* 2026-09-29 목업: 5종 사각 타일. 같은 것을 다시 누르면 해제(`nextReaction`),
                      한 사람은 한 메시지에 하나만. 고르면 시트가 Cancel 과 같은 움직임으로
                      미끄러져 내려간다(2026-10-18 지시 — 예전엔 골라도 안 닫혀서 바깥을 한 번 더
                      눌러야 했다). 반응을 먼저 보내고 닫는다: 내려가는 동안 체크가 바뀌는 게 보이고,
                      닫힌 뒤엔 말풍선 아래 칩이 결과를 보여 준다. */}
                  <View style={menuStyles.reactionRow}>
                    {REACTION_ORDER.map((emoji) => (
                      <ReactionTile
                        key={emoji}
                        emoji={emoji}
                        active={myReaction === emoji}
                        testID={`${testIDPrefix}-react-${emoji}`}
                        onPress={() => {
                          onPickReaction(emoji);
                          close();
                        }}
                      />
                    ))}
                  </View>
                </>
              ) : null}
              {copyable !== null ? (
                <View style={menuStyles.actionGroup}>
                  <SheetButton
                    label={t('Copy', '복사')}
                    testID={`${testIDPrefix}-copy`}
                    onPress={() => {
                      void Clipboard.setStringAsync(copyable);
                      useToastStore
                        .getState()
                        .show(t('Copied.', '복사했어요.'), { variant: TOAST_VARIANT.success });
                      close();
                    }}
                  />
                </View>
              ) : null}
              {onComment ? (
                <View style={menuStyles.actionGroup}>
                  <SheetButton
                    label={t('Comment', '댓글')}
                    testID={`${testIDPrefix}-comment`}
                    // 닫기를 시작하고 바로 넘긴다 — 댓글 화면은 부르는 쪽이 메뉴 Modal 이 다
                    // 사라진 뒤에 연다(`useLaunchAfterMenu`).
                    onPress={() => {
                      close();
                      onComment(target);
                    }}
                  />
                </View>
              ) : null}
              {mine ? (
                <View style={menuStyles.actionGroup}>
                  {editVisible ? (
                    <SheetButton
                      label={t('Edit', '수정')}
                      testID={`${testIDPrefix}-edit`}
                      onPress={() => setMode('edit')}
                    />
                  ) : null}
                  <SheetButton
                    label={t('Delete for me', '나에게서 삭제')}
                    testID={`${testIDPrefix}-delete-self`}
                    onPress={() => setMode('delete-self')}
                  />
                  <SheetButton
                    label={t('Delete for everyone', '모두에게서 삭제')}
                    testID={`${testIDPrefix}-delete-all`}
                    destructive
                    onPress={() => setMode('delete-all')}
                  />
                </View>
              ) : null}
              <CancelButton testID={`${testIDPrefix}-cancel`} onPress={() => close()} />
            </>
          ) : null}

          {mode === 'edit' ? (
            <View>
              <Text style={menuStyles.sheetTitle}>Edit Message</Text>
              <TextInput
                style={menuStyles.input}
                value={draft}
                onChangeText={(text) => {
                  draftRef.current = text;
                  setDraft(text);
                }}
                multiline
                autoFocus
                placeholder={t('Message', '메시지')}
                placeholderTextColor={redesignColors.onDarkMuted}
                testID={`${testIDPrefix}-edit-input`}
              />
              <View style={menuStyles.actionGroup}>
                <SheetButton
                  label={t('Save', '저장')}
                  testID={`${testIDPrefix}-edit-save`}
                  disabled={draft.trim().length === 0 || draft.trim() === originalBody}
                  onPress={() => submitEdit(close)}
                />
              </View>
              <CancelButton onPress={() => close()} />
            </View>
          ) : null}

          {mode === 'delete-self' ? (
            <ConfirmPane
              title="Delete for me"
              body={t(
                'This message will be deleted only from your device. Others will still see it.',
                '이 기기에서만 메시지가 삭제돼요. 다른 사람에게는 그대로 보여요.',
              )}
              confirmTestID={`${testIDPrefix}-delete-self-confirm`}
              onCancel={() => close()}
              onConfirm={() => {
                onDeleteSelf(target);
                close();
              }}
            />
          ) : null}

          {mode === 'delete-all' ? (
            <ConfirmPane
              title="Delete for everyone"
              body={t(
                "This message will be deleted for everyone in this chat. This can't be undone.",
                '이 채팅의 모든 사람에게서 메시지가 삭제돼요. 되돌릴 수 없어요.',
              )}
              confirmTestID={`${testIDPrefix}-delete-all-confirm`}
              onCancel={() => close()}
              onConfirm={() => {
                onDeleteAll(target);
                close();
              }}
            />
          ) : null}
        </View>
      )}
    </BottomSheetModal>
  );
}

/** 목업의 이모지 타일 — 사각 면 + 고른 것은 오른쪽 아래 라임 체크 배지. */
function ReactionTile({
  emoji,
  active,
  testID,
  onPress,
}: {
  emoji: ReactionEmoji;
  active: boolean;
  testID: string;
  onPress: () => void;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={reactionLabel(emoji)}
      accessibilityState={{ selected: active }}
      testID={testID}
      style={menuStyles.reactionTile}
    >
      <Text style={menuStyles.reactionGlyph}>{REACTION_GLYPH[emoji]}</Text>
      {active ? (
        <View
          style={[menuStyles.reactionBadge, { backgroundColor: mc.background }]}
          testID={`${testID}-selected`}
        >
          <UiIcon name="check" size={11} color={mc.headline} strokeWidth={2.5} />
        </View>
      ) : null}
    </Pressable>
  );
}

function ConfirmPane({
  title,
  body,
  confirmTestID,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  confirmTestID: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return (
    <View>
      <Text style={menuStyles.sheetTitle}>{title}</Text>
      <Text style={menuStyles.body}>{body}</Text>
      <View style={menuStyles.actionGroup}>
        <SheetButton
          label={t('Delete', '삭제')}
          testID={confirmTestID}
          destructive
          onPress={onConfirm}
        />
      </View>
      <CancelButton onPress={onCancel} />
    </View>
  );
}

/** 목업의 가로 꽉 찬 버튼 — 채팅 설정 시트의 Leave Chat 과 같은 면(field) · 높이 49. */
function SheetButton({
  label,
  onPress,
  destructive,
  disabled,
  testID,
}: {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled === true }}
      style={[menuStyles.sheetButton, disabled === true && menuStyles.disabled]}
    >
      <Text style={[menuStyles.sheetButtonLabel, destructive === true && menuStyles.destructive]}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Figma `Bottom Sheet`(2419:6975) 의 버튼 칸 — 위아래 16 · Neutral 600 Cancel. 가로 20 은
 * 카드가 이미 가져서 `DsSheetFooter` 대신 버튼만 쓴다(홈 바 여백도 카드 쪽이 자판과 함께 계산).
 */
function CancelButton({ onPress, testID }: { onPress: () => void; testID?: string }) {
  const t = useT();
  return (
    <View style={menuStyles.cancelRow}>
      <DsSheetButton testID={testID} label={t('Cancel', '취소')} onPress={onPress} />
    </View>
  );
}

/** 목업의 빨강(Delete for everyone) — 채팅 설정 시트의 Leave Chat 과 같은 값. */
const DANGER = dsColor.accent.red.a500;

/**
 * 수정 칸은 입력창(`composer-bar` 의 `INPUT_MAX_HEIGHT`)과 같은 "최대 5줄"(한 줄 20 + 위아래
 * 안쪽 여백)까지만 늘고, 그 위로는 칸 **안에서** 스크롤한다.
 *
 * 시트가 자판 위로 올라온 뒤로는 칸 아래가 자판 높이만큼 차 있어서, 높이 제한 없이 긴 글을
 * 고치면 칸이 글만큼 길어져 시트가 화면 위로 넘쳤다 — 제목과 칸 윗부분(글 앞부분)이 화면 밖으로
 * 나가 볼 수도 고칠 수도 없었다.
 */
const EDIT_INPUT_LINE_HEIGHT = 20;
const EDIT_INPUT_MAX_LINES = 5;
const EDIT_INPUT_PADDING = 12;
const EDIT_INPUT_MAX_HEIGHT =
  EDIT_INPUT_LINE_HEIGHT * EDIT_INPUT_MAX_LINES + EDIT_INPUT_PADDING * 2;

/**
 * 2026-09-29 목업 실측(375pt 프레임). 시트 면 · 그랩바 · 제목(Michroma 20) · 버튼 면 ·
 * Cancel 회색은 채팅 설정 시트(`conversation-settings-sheet`)와 같은 값이다.
 */
const menuStyles = StyleSheet.create({
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975).
  card: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
    paddingHorizontal: 20,
  },
  // 그랩바를 감싸는 손가락 면적 — 바 자체(4pt)만으로는 잡기 어렵다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: {
    ...dsSheet.handle,
    alignSelf: 'center',
  },
  sheetTitle: {
    // 그랩바 손가락 면적(아래 8)을 뺀 값 — 그랩바 아래끝에서 제목까지는 예전과 같은 22.
    marginTop: 14,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  // 타일 다섯이 가로를 고르게 나눠 쓴다(목업: 양끝 정렬).
  reactionRow: {
    marginTop: 18,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  reactionTile: {
    width: 42,
    height: 42,
    borderRadius: 4,
    backgroundColor: redesignSurfaces.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reactionGlyph: { fontSize: 20 },
  reactionBadge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 14,
    height: 14,
    borderRadius: 2,
    backgroundColor: redesignColors.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionGroup: { marginTop: 24, gap: 10 },
  sheetButton: {
    height: 49,
    borderRadius: 4,
    backgroundColor: redesignSurfaces.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetButtonLabel: {
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  destructive: { color: DANGER },
  disabled: { opacity: 0.4 },
  cancelRow: { flexDirection: 'row', paddingVertical: 16 },
  body: {
    marginTop: 10,
    color: dsColor.neutral.n300,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.regular,
  },
  input: {
    marginTop: 16,
    minHeight: 80,
    maxHeight: EDIT_INPUT_MAX_HEIGHT,
    backgroundColor: redesignSurfaces.field,
    borderRadius: 4,
    padding: EDIT_INPUT_PADDING,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    lineHeight: EDIT_INPUT_LINE_HEIGHT,
    fontFamily: fontFamily.regular,
    textAlignVertical: 'top',
  },
});
