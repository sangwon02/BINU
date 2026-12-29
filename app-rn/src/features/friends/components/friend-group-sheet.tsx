import { useState } from 'react';
import { Dimensions, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { DsCheckbox, DsSheetButton, DsSheetFooter } from '@/components/ds';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useSafeInsets } from '@/theme/use-safe-insets';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsSheet, dsType } from '@/theme/design-system';

import { FRIEND_GROUP_NAME_MAX, memberKey } from '../friend-groups-model';
import { useFriendGroupsStore } from '../friend-groups-store';

/** 친구 프로필 — 이 친구를 어느 그룹에 둘지 고른다. 누르는 대로 저장된다. */
export function FriendGroupSheet({ username, onClose }: { username: string; onClose: () => void }) {
  const t = useT();
  const groups = useFriendGroupsStore((s) => s.groups);
  const setMember = useFriendGroupsStore((s) => s.setMember);
  const createGroup = useFriendGroupsStore((s) => s.create);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState(false);
  const key = memberKey(username);
  // 자판이 올라와도 시트가 뜨는 창은 줄지 않는다 — 아래 입력칸이 가리지 않게 직접 띄운다.
  const { keyboardLift } = useKeyboardLift();
  const { top: topInset } = useSafeInsets();
  // 자판 높이 여백도 시트 높이에 들어가므로 올라와 있는 동안은 제한을 푼다(`add-to-schedule-sheet` 와 같다).
  const wrapStyle =
    keyboardLift > 0 ? { maxHeight: Dimensions.get('screen').height - topInset } : styles.wrap;

  const submit = () => {
    if (name.trim().length === 0) return;
    if (!createGroup(name)) {
      setNameError(true);
      return;
    }
    const created = useFriendGroupsStore.getState().groups.at(-1);
    if (created !== undefined) setMember(created.id, username, true);
    setName('');
  };

  return (
    <BottomSheetModal onClose={onClose} sheetWrapStyle={wrapStyle}>
      {({ close, pan }) => (
        <View style={[styles.sheet, { paddingBottom: keyboardLift }]} testID="friend-group-sheet">
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <View style={styles.contents}>
            <Text style={styles.title}>{t('Groups', '그룹')}</Text>
            <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
              {groups.map((group) => {
                const on = group.members.includes(key);
                return (
                  <Pressable
                    key={group.id}
                    testID={`friend-group-pick-${group.id}`}
                    onPress={() => setMember(group.id, username, !on)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    style={styles.row}
                  >
                    <Text style={styles.name} numberOfLines={1}>
                      {group.name}
                    </Text>
                    <DsCheckbox
                      value={on}
                      onValueChange={(value) => setMember(group.id, username, value)}
                      scheme="dark"
                    />
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={styles.field}>
              <TextInput
                testID="friend-group-new"
                style={styles.input}
                value={name}
                onChangeText={(text) => {
                  setName(text);
                  setNameError(false);
                }}
                onSubmitEditing={submit}
                placeholder={t('New group name', '새 그룹 이름')}
                placeholderTextColor={dsColor.neutral.n400}
                maxLength={FRIEND_GROUP_NAME_MAX}
                returnKeyType="done"
              />
              <Pressable testID="friend-group-add" onPress={submit} hitSlop={8}>
                <Text style={styles.add}>{t('Add', '추가')}</Text>
              </Pressable>
            </View>
            {nameError ? (
              <Text style={styles.error}>
                {t('That group already exists.', '같은 이름의 그룹이 있어요.')}
              </Text>
            ) : null}
          </View>
          <DsSheetFooter>
            <DsSheetButton
              testID="friend-group-close"
              label={t('Done', '완료')}
              onPress={() => close()}
            />
          </DsSheetFooter>
        </View>
      )}
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  wrap: { maxHeight: '70%' },
  sheet: {
    flexShrink: 1,
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
  },
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  handle: dsSheet.handle,
  contents: { flexShrink: 1, paddingHorizontal: 20 },
  title: { ...dsType.ko.titleStrong18, color: dsColor.neutral.n100, paddingBottom: 8 },
  list: { flexShrink: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
  },
  name: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n100, flexShrink: 1 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    // 시트 면(n700)과 구분되게 한 단계 밝게.
    backgroundColor: dsColor.neutral.n600,
  },
  input: {
    ...dsType.ko.bodyRegular16,
    flex: 1,
    color: dsColor.neutral.n100,
    paddingVertical: 0,
  },
  add: { ...dsType.ko.bodyRegular16, color: dsColor.primary.p300 },
  error: { ...dsType.ko.bodyRegular14, color: dsColor.accent.red.a500, paddingTop: 6 },
});
