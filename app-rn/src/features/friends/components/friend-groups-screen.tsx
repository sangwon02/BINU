import { router } from 'expo-router';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaInsetsContext, SafeAreaView } from 'react-native-safe-area-context';

import { UiIcon } from '@/components/icons/ui-icons';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { dsColor, dsType } from '@/theme/design-system';

import {
  FRIEND_GROUP_NAME_MAX,
  friendGroupSections,
  type FriendGroup,
} from '../friend-groups-model';
import { useFriendGroupsStore } from '../friend-groups-store';
import { useAddedPeople } from '../use-added-people';

const ROW_HEIGHT = 56;

/** 그룹 관리 — 만들기 · 이름 바꾸기 · 지우기 · 순서 바꾸기. 친구 넣고 빼기는 친구 프로필에서 한다. */
export function FriendGroupsScreen() {
  const t = useT();
  const groups = useFriendGroupsStore((s) => s.groups);
  const create = useFriendGroupsStore((s) => s.create);
  const rename = useFriendGroupsStore((s) => s.rename);
  const remove = useFriendGroupsStore((s) => s.remove);
  const move = useFriendGroupsStore((s) => s.move);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [nameTaken, setNameTaken] = useState(false);
  // 친구 탭과 같은 계산 — 끊은 친구는 그룹에 남아 있어도 세지 않는다.
  const { people } = useAddedPeople();
  const memberCounts = useMemo(
    () =>
      new Map(
        friendGroupSections(groups, people).map((section) => [
          section.group.id,
          section.friends.length,
        ]),
      ),
    [groups, people],
  );

  // 안드로이드는 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석) — 목록을 자판 위까지 줄이고
  // 이름을 고치는 줄이 보이게 올린다.
  const { keyboardLift } = useKeyboardLift();
  const insets = useContext(SafeAreaInsetsContext);
  const androidKeyboardSpace =
    Platform.OS === 'android' ? Math.max(0, keyboardLift - (insets?.bottom ?? 0)) : 0;
  const listRef = useRef<FlatList<FriendGroup>>(null);
  const editingIndex = editing === null ? -1 : groups.findIndex((g) => g.id === editing.id);
  useEffect(() => {
    if (androidKeyboardSpace === 0 || editingIndex < 0) return;
    listRef.current?.scrollToOffset({ offset: editingIndex * ROW_HEIGHT, animated: true });
  }, [androidKeyboardSpace, editingIndex]);

  const submitNew = () => {
    if (name.trim().length === 0) return;
    if (create(name)) setName('');
    else setNameTaken(true);
  };
  /** 고치던 이름을 저장한다. 같은 이름이 있으면 그 줄에 남아 안내하고 false 를 돌려준다. */
  const submitRename = () => {
    if (editing === null) return true;
    if (editing.name.trim().length === 0 || rename(editing.id, editing.name)) {
      setEditing(null);
      return true;
    }
    setNameTaken(true);
    return false;
  };
  const confirmRemove = (group: FriendGroup) =>
    Alert.alert(
      t('Delete this group?', '이 그룹을 지울까요?'),
      t(
        `"${group.name}" will be deleted. Your friends stay in your list.`,
        `'${group.name}' 그룹을 지워요. 친구는 목록에 그대로 남아요.`,
      ),
      [
        { text: t('Cancel', '취소'), style: 'cancel' },
        { text: t('Delete', '지우기'), style: 'destructive', onPress: () => remove(group.id) },
      ],
    );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="friend-groups-root">
      <KeyboardAvoidingView
        testID="friend-groups-body"
        style={[styles.body, androidKeyboardSpace > 0 && { paddingBottom: androidKeyboardSpace }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Text style={styles.title}>{'Friend\nGroups'}</Text>
        <View style={styles.field}>
          <TextInput
            testID="friend-groups-new"
            style={styles.input}
            value={name}
            onChangeText={(text) => {
              setName(text);
              setNameTaken(false);
            }}
            onSubmitEditing={submitNew}
            placeholder={t('New group name', '새 그룹 이름')}
            placeholderTextColor={dsColor.neutral.n400}
            maxLength={FRIEND_GROUP_NAME_MAX}
            returnKeyType="done"
            cursorColor={dsColor.accent.blue.a500}
            selectionColor={dsColor.accent.blue.a500}
          />
          <Pressable testID="friend-groups-add" onPress={submitNew} hitSlop={8}>
            <Text style={styles.add}>{t('Add', '추가')}</Text>
          </Pressable>
        </View>
        {nameTaken ? (
          <Text style={styles.error}>
            {t('That group already exists.', '같은 이름의 그룹이 있어요.')}
          </Text>
        ) : null}

        <FlatList
          ref={listRef}
          style={styles.body}
          data={groups}
          keyExtractor={(group) => group.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.empty} testID="friend-groups-empty">
              {t(
                'No groups yet. Make one, then add friends from their profile.',
                '아직 그룹이 없어요. 그룹을 만든 뒤 친구 프로필에서 넣어 주세요.',
              )}
            </Text>
          }
          renderItem={({ item, index }) => (
            <View style={styles.row} testID={`friend-groups-row-${index}`}>
              {editing?.id === item.id ? (
                <TextInput
                  testID="friend-groups-rename"
                  style={styles.rename}
                  value={editing.name}
                  onChangeText={(text) => {
                    setEditing({ id: item.id, name: text });
                    setNameTaken(false);
                  }}
                  onSubmitEditing={submitRename}
                  onBlur={submitRename}
                  autoFocus
                  maxLength={FRIEND_GROUP_NAME_MAX}
                  returnKeyType="done"
                />
              ) : (
                <Pressable
                  testID={`friend-groups-name-${index}`}
                  style={styles.nameArea}
                  onPress={() => {
                    // 고치던 줄을 먼저 저장한다 — 눌러도 입력칸의 blur 가 먼저 오지 않아 그냥 넘어가면 사라진다.
                    if (submitRename()) setEditing({ id: item.id, name: item.name });
                  }}
                  accessibilityRole="button"
                  accessibilityHint={t('Rename', '이름 바꾸기')}
                >
                  <Text style={styles.name} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.count}>{memberCounts.get(item.id) ?? 0}</Text>
                </Pressable>
              )}
              <OrderButton
                testID={`friend-groups-up-${index}`}
                icon="chevronUp"
                label={t('Move up', '위로')}
                disabled={index === 0}
                onPress={() => move(item.id, -1)}
              />
              <OrderButton
                testID={`friend-groups-down-${index}`}
                icon="chevronDown"
                label={t('Move down', '아래로')}
                disabled={index === groups.length - 1}
                onPress={() => move(item.id, 1)}
              />
              <OrderButton
                testID={`friend-groups-delete-${index}`}
                icon="trash"
                label={t('Delete', '지우기')}
                onPress={() => confirmRemove(item)}
              />
            </View>
          )}
        />

        <View style={styles.footer}>
          <Pressable
            testID="friend-groups-back"
            onPress={() => {
              if (submitRename()) router.back();
            }}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text style={styles.previous}>{t('Previous', '이전')}</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function OrderButton({
  icon,
  label,
  disabled = false,
  onPress,
  testID,
}: {
  icon: 'chevronUp' | 'chevronDown' | 'trash';
  label: string;
  disabled?: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={6}
      style={styles.order}
    >
      <UiIcon
        name={icon}
        size={20}
        color={disabled ? dsColor.neutral.n600 : dsColor.neutral.n300}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  body: { flex: 1 },
  title: {
    padding: 20,
    color: dsColor.primary.p300,
    fontSize: 44,
    lineHeight: 44 * 1.4,
    fontFamily: fontFamily.display,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: 20,
    marginVertical: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  input: {
    ...dsType.ko.titleMedium18,
    flex: 1,
    color: dsColor.neutral.n100,
    paddingVertical: 0,
  },
  add: { ...dsType.ko.bodyRegular16, color: dsColor.primary.p300 },
  error: {
    ...dsType.ko.bodyRegular14,
    color: dsColor.accent.red.a500,
    paddingHorizontal: 20,
    paddingBottom: 4,
  },
  empty: {
    ...dsType.ko.bodyRegular16,
    color: dsColor.neutral.n400,
    textAlign: 'center',
    paddingVertical: 40,
    paddingHorizontal: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 20,
    paddingRight: 12,
    minHeight: ROW_HEIGHT,
  },
  nameArea: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12 },
  name: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n100, flexShrink: 1 },
  count: { ...dsType.ko.bodyRegular16, color: dsColor.primary.p300 },
  rename: {
    ...dsType.ko.titleMedium18,
    flex: 1,
    color: dsColor.neutral.n100,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: dsColor.primary.p300,
  },
  order: { padding: 8 },
  footer: { paddingTop: 8, paddingBottom: 40, alignItems: 'center' },
  previous: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n300 },
});
