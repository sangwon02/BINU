import { useState } from 'react';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { palette } from '@/theme/colors';

import { messageMenuActions, type ChatMessage } from '../chat-room-model';
import type { ForwardTarget } from '../forward';
import { useKeyboardLift } from '../use-composer-bottom-inset';
import { dsColor, dsSheet } from '@/theme/design-system';

interface MessageActionMenuProps {
  /** The long-pressed message, or null when the menu is closed. */
  target: ChatMessage | null;
  isSecretRoom: boolean;
  onClose: () => void;
  onReply: (message: ChatMessage) => void;
  onEditSubmit: (message: ChatMessage, text: string) => void;
  onDeleteConfirm: (message: ChatMessage) => void;
  /** Forward (#17): candidate rooms + the send callback. Omitted → no 전달 action. */
  forwardTargets?: ForwardTarget[];
  onForward?: (message: ChatMessage, targetIds: string[]) => void;
}

type Mode = 'menu' | 'edit' | 'delete' | 'forward';

/**
 * Long-press action surface: a bottom sheet (답장 / 수정 / 삭제, gated by
 * {@link messageMenuActions}), an edit dialog, and a delete confirm. SECRET
 * rooms never expose 수정 (no ciphertext-edit path) — enforced by the gate, not
 * here. The thread owns the actual mutations; this is pure presentation.
 */
export function MessageActionMenu({
  target,
  isSecretRoom,
  onClose,
  onReply,
  onEditSubmit,
  onDeleteConfirm,
  forwardTargets,
  onForward,
}: MessageActionMenuProps) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  // Modal 은 화면 트리 밖이라 안전영역이 안 닿는다 — 하단 패딩에 더해 쓴다.
  const insets = useSafeInsets();
  // 수정 칸(autoFocus)이 자판에 덮이지 않게 시트를 자판 위로 올린다 — RN `Modal` 은 자판에
  // 맞춰 줄지 않는다(`SignalMessageActionMenu` · `useKeyboardLift` 주석과 같은 사정).
  const { keyboardLift } = useKeyboardLift();
  // The parent keys this component on the target id, so each new long-press
  // remounts it — these initializers reset mode/draft without a setState effect.
  const [mode, setMode] = useState<Mode>('menu');
  const [draft, setDraft] = useState(target?.body ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  if (!target) return null;
  const actions = messageMenuActions(target, isSecretRoom);
  const canForward = actions.canForward && !!onForward && (forwardTargets?.length ?? 0) > 0;
  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임).
    <BottomSheetModal onClose={onClose}>
      {({ close, pan }) => (
        <View
          testID="action-menu-sheet"
          style={[
            styles.card,
            // 자판이 올라오면 하단 안전영역은 자판 뒤라 자판 높이로 바꿔 얹는다. 닫혀 있으면 예전 그대로.
            { paddingBottom: 28 + (keyboardLift > 0 ? keyboardLift : insets.bottom) },
          ]}
        >
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          {mode === 'menu' ? (
            <>
              {actions.canReply ? (
                <Action
                  label="답장"
                  testID="action-reply"
                  onPress={() => {
                    onReply(target);
                    close();
                  }}
                />
              ) : null}
              {actions.canEdit ? (
                <Action label="수정" testID="action-edit" onPress={() => setMode('edit')} />
              ) : null}
              {canForward ? (
                <Action label="전달" testID="action-forward" onPress={() => setMode('forward')} />
              ) : null}
              {actions.canDelete ? (
                <Action
                  label="삭제"
                  testID="action-delete"
                  destructive
                  onPress={() => setMode('delete')}
                />
              ) : null}
              <Action label="취소" onPress={() => close()} muted />
            </>
          ) : null}

          {mode === 'forward' ? (
            <View>
              <Text style={styles.title}>전달할 대화 선택</Text>
              <ScrollView style={styles.forwardList}>
                {(forwardTargets ?? []).map((t) => {
                  const on = picked.has(t.id);
                  return (
                    <Pressable
                      key={t.id}
                      testID={`forward-${t.id}`}
                      onPress={() => togglePick(t.id)}
                      style={styles.forwardRow}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                    >
                      <View
                        style={[
                          styles.checkbox,
                          on && [
                            styles.checkboxOn,
                            { backgroundColor: mc.background, borderColor: mc.background },
                          ],
                        ]}
                      >
                        {on ? <Text style={styles.checkmark}>✓</Text> : null}
                      </View>
                      <Text style={styles.forwardTitle} numberOfLines={1}>
                        {t.title}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <View style={styles.dialogRow}>
                <Action label="취소" onPress={() => close()} muted />
                <Action
                  label="전달"
                  testID="forward-confirm"
                  disabled={picked.size === 0}
                  onPress={() => {
                    onForward?.(target, [...picked]);
                    close();
                  }}
                />
              </View>
            </View>
          ) : null}

          {mode === 'edit' ? (
            <View>
              <Text style={styles.title}>메시지 수정</Text>
              <TextInput
                style={styles.input}
                value={draft}
                onChangeText={setDraft}
                multiline
                autoFocus
                placeholder="내용"
                placeholderTextColor="#7A7A7A"
                testID="edit-input"
              />
              <View style={styles.dialogRow}>
                <Action label="취소" onPress={() => close()} muted />
                <Action
                  label="저장"
                  testID="edit-save"
                  disabled={draft.trim().length === 0 || draft.trim() === target.body}
                  onPress={() => {
                    onEditSubmit(target, draft.trim());
                    close();
                  }}
                />
              </View>
            </View>
          ) : null}

          {mode === 'delete' ? (
            <View>
              <Text style={styles.title}>메시지 삭제</Text>
              <Text style={styles.body}>이 메시지를 삭제합니다. 되돌릴 수 없습니다.</Text>
              <View style={styles.dialogRow}>
                <Action label="취소" onPress={() => close()} muted />
                <Action
                  label="삭제"
                  testID="delete-confirm"
                  destructive
                  onPress={() => {
                    onDeleteConfirm(target);
                    close();
                  }}
                />
              </View>
            </View>
          ) : null}
        </View>
      )}
    </BottomSheetModal>
  );
}

function Action({
  label,
  onPress,
  destructive,
  muted,
  disabled,
  testID,
}: {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  muted?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={styles.action}
    >
      <Text
        style={[
          styles.actionLabel,
          destructive ? styles.destructive : null,
          muted ? styles.muted : null,
          disabled ? styles.disabled : null,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * 수정 칸은 입력창(`composer-bar` 의 `INPUT_MAX_HEIGHT`)과 같은 "최대 5줄"(한 줄 20 + 위아래
 * 안쪽 여백)까지만 늘고, 그 위로는 칸 **안에서** 스크롤한다 — 시트가 자판 위로 올라온 뒤로는
 * 긴 글을 고치면 칸이 끝없이 길어져 시트가 화면 위로 넘쳤다(`SignalMessageActionMenu` 와 같은 사정).
 */
const EDIT_INPUT_LINE_HEIGHT = 20;
const EDIT_INPUT_MAX_LINES = 5;
const EDIT_INPUT_PADDING = 12;
const EDIT_INPUT_MAX_HEIGHT =
  EDIT_INPUT_LINE_HEIGHT * EDIT_INPUT_MAX_LINES + EDIT_INPUT_PADDING * 2;

const styles = StyleSheet.create({
  // 다른 시트와 같은 그랩바 — 아래로 끌면 닫힌다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 6 },
  handle: dsSheet.handle,
  card: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingHorizontal: 16,
    paddingVertical: 12,
    paddingBottom: 28,
    gap: 4,
  },
  action: { paddingVertical: 14, alignItems: 'center' },
  actionLabel: { color: palette.binuChatDarkText, fontSize: 16, fontWeight: '600' },
  destructive: { color: dsColor.accent.red.a500 },
  muted: { color: dsColor.neutral.n400 },
  disabled: { opacity: 0.4 },
  title: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 10,
    textAlign: 'center',
  },
  body: { color: '#C7C7CC', fontSize: 14, textAlign: 'center', marginBottom: 12 },
  input: {
    minHeight: 80,
    maxHeight: EDIT_INPUT_MAX_HEIGHT,
    backgroundColor: dsColor.neutral.n600,
    borderRadius: 8,
    padding: EDIT_INPUT_PADDING,
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: EDIT_INPUT_LINE_HEIGHT,
    textAlignVertical: 'top',
  },
  dialogRow: { flexDirection: 'row', justifyContent: 'space-around', marginTop: 12 },
  forwardList: { maxHeight: 260 },
  forwardRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: '#5A5A5E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: palette.binuLime, borderColor: palette.binuLime },
  checkmark: { color: '#000000', fontSize: 14, fontWeight: '700' },
  forwardTitle: { flex: 1, color: palette.binuChatDarkText, fontSize: 15, fontWeight: '600' },
});
