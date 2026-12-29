/**
 * 방 안 검색 바 — 상단바 자리를 대신 차지한다.
 *
 * 헤더 아래에 한 줄을 더 얹지 않고 **갈아끼우는** 이유: 검색 중에는 방 제목·설정이
 * 할 일이 없고, 줄을 더하면 그만큼 대화가 밀려 올라가 방금 찾은 말풍선이 화면 밖으로
 * 나간다. 닫으면 원래 상단바가 그대로 돌아온다.
 *
 * 결과 이동은 `∧`(이전 · 더 오래된) `∨`(다음 · 더 최근) 이고 가운데에 `2/5` 를
 * 적는다. 개수만 있고 위치가 없으면 "몇 개 더 남았지" 를 알 수 없다.
 */

import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

export interface ChatRoomSearchBarProps {
  query: string;
  onChangeQuery: (next: string) => void;
  /** 전체 매치 수. */
  total: number;
  /** 0-based 커서. `total` 이 0 이면 무시된다. */
  cursor: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  /** 방마다 다르게 — 테스트가 어느 방의 검색인지 구분한다. */
  testID: string;
}

export function ChatRoomSearchBar({
  query,
  onChangeQuery,
  total,
  cursor,
  onPrev,
  onNext,
  onClose,
  testID,
}: ChatRoomSearchBarProps) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  const hasQuery = query.trim().length > 0;
  const empty = hasQuery && total === 0;

  return (
    <View style={styles.bar} testID={testID}>
      <Pressable
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t('Close search', '검색 닫기')}
        testID={`${testID}-close`}
        style={styles.button}
        hitSlop={8}
      >
        <UiIcon name="chevronLeft" size={24} color={mc.background} />
      </Pressable>

      <View style={styles.field}>
        <UiIcon name="search" size={16} color={redesignColors.onDarkSecondary} />
        <TextInput
          value={query}
          onChangeText={onChangeQuery}
          placeholder={t('Search this chat', '대화 내용 검색')}
          placeholderTextColor={redesignColors.onDarkPlaceholder}
          style={styles.input}
          autoFocus
          returnKeyType="search"
          // 검색은 대소문자를 안 가리므로 자동 대문자화가 오해만 만든다.
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={t('Search this chat', '대화 내용 검색')}
          testID={`${testID}-input`}
        />
        {hasQuery ? (
          <Text
            style={[styles.count, empty && styles.countEmpty]}
            testID={`${testID}-count`}
            // 스크린리더에 "2/5" 만 읽히면 무슨 수인지 알 수 없다.
            accessibilityLabel={
              empty
                ? t('No results', '결과 없음')
                : t(`${cursor + 1} of ${total}`, `${total}개 중 ${cursor + 1}번째`)
            }
          >
            {empty ? t('No results', '결과 없음') : `${cursor + 1}/${total}`}
          </Text>
        ) : null}
      </View>

      {/* 결과가 없으면 이동 버튼은 눌러도 할 일이 없다 — 비활성으로 그려서 "눌렀는데
        아무 일도 안 일어난다" 를 만들지 않는다. */}
      <Pressable
        onPress={onPrev}
        disabled={total === 0}
        accessibilityRole="button"
        accessibilityLabel={t('Previous result', '이전 결과')}
        accessibilityState={{ disabled: total === 0 }}
        testID={`${testID}-prev`}
        style={styles.navButton}
        hitSlop={6}
      >
        <UiIcon
          name="chevronUp"
          size={20}
          color={total === 0 ? dsColor.neutral.n500 : mc.background}
        />
      </Pressable>
      <Pressable
        onPress={onNext}
        disabled={total === 0}
        accessibilityRole="button"
        accessibilityLabel={t('Next result', '다음 결과')}
        accessibilityState={{ disabled: total === 0 }}
        testID={`${testID}-next`}
        style={styles.navButton}
        hitSlop={6}
      >
        <UiIcon
          name="chevronDown"
          size={20}
          color={total === 0 ? dsColor.neutral.n500 : mc.background}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // 원래 상단바(`ChatRoomHeader`)와 같은 높이·테두리 — 검색을 열고 닫을 때 화면이
  // 위아래로 튀지 않아야 한다.
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: redesignColors.divider,
    backgroundColor: redesignColors.background,
  },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  navButton: { width: 32, height: 44, alignItems: 'center', justifyContent: 'center' },
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    height: 36,
    borderRadius: 18,
    backgroundColor: dsColor.neutral.n600, // 디자인 시스템 input/search_bar
  },
  input: { flex: 1, color: redesignColors.onDarkPrimary, fontSize: 15, padding: 0 },
  count: { color: redesignColors.onDarkSecondary, fontSize: 12, fontWeight: '600' },
  countEmpty: { color: dsColor.neutral.n400 },
});
