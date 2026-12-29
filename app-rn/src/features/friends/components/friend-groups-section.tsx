import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { FriendSummary } from '@/api/schemas/friends';
import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsType } from '@/theme/design-system';

import type { FriendGroupSection } from '../friend-groups-model';

import { FriendRow, GUTTER } from './friend-row';

/**
 * 친구 탭의 그룹 묶음 — 즐겨찾기 아래, 전체 목록 위. 그룹을 눌러 접고 펼친다. 접힌 상태는 저장하지 않는다.
 * 순서 · 이름은 `관리` 화면에서, 넣고 빼기는 그룹 줄의 연필이나 친구 프로필에서 한다.
 *
 * 그룹 줄은 설정 화면과 같은 카드다 — 글자만 있으면 친구 이름과 구분되지 않고 눌러지는 줄로 보이지 않는다.
 * 그룹이 없으면 무엇을 할 수 있는지 카드로 알려 주고, 빈 그룹은 친구를 넣는 곳을 알려 준다.
 */
export function FriendGroupsSection({
  sections,
  showPresence,
  onOpenFriend,
  onManage,
  onEditGroup,
  allCount,
}: {
  sections: readonly FriendGroupSection[];
  showPresence: (friend: FriendSummary) => boolean;
  onOpenFriend: (friendId: string) => void;
  onManage: () => void;
  /** 그룹 줄의 연필 — 그 그룹의 멤버를 넣고 빼는 화면으로 간다. */
  onEditGroup?: (groupId: string) => void;
  /** 아래 전체 목록의 사람 수 — 그룹이 있으면 제목을 달아 마지막 그룹 소속처럼 보이지 않게 한다. */
  allCount: number;
}) {
  const t = useT();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <View testID="friend-groups">
      <View style={styles.head}>
        <Text style={styles.label}>{t('Groups', '그룹')}</Text>
        {sections.length > 0 ? (
          <Pressable
            testID="friend-groups-manage"
            onPress={onManage}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text style={styles.manage}>{t('Manage', '관리')}</Text>
          </Pressable>
        ) : null}
      </View>
      {sections.length === 0 ? (
        <Pressable
          testID="friend-groups-manage"
          onPress={onManage}
          accessibilityRole="button"
          style={styles.intro}
        >
          <View style={styles.introIcon}>
            <UiIcon name="users" size={20} color={dsColor.primary.p300} />
          </View>
          <View style={styles.introText}>
            <Text style={styles.introTitle} numberOfLines={1}>
              {t('Create a group', '그룹 만들기')}
            </Text>
            <Text style={styles.introBody} numberOfLines={1}>
              {t('Sort friends into family, work and more', '가족, 회사처럼 친구를 묶어 보세요')}
            </Text>
          </View>
          <UiIcon name="plus" size={20} color={dsColor.primary.p300} />
        </Pressable>
      ) : null}
      {sections.map(({ group, friends }) => {
        const open = !collapsed.has(group.id);
        return (
          <View key={group.id} style={styles.section}>
            {/* 연필은 줄 버튼 **옆**에 겹쳐 둔다. 안에 넣으면 VoiceOver 가 줄 버튼 하나로 읽어 연필에 닿지 못한다. */}
            <View>
              <Pressable
                testID={`friend-group-${group.id}`}
                onPress={() => toggle(group.id)}
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                style={styles.group}
              >
                <UiIcon name="users" size={18} color={dsColor.neutral.n300} />
                <Text style={styles.name} numberOfLines={1}>
                  {group.name}
                </Text>
                <Text style={styles.count}>{friends.length}</Text>
                {onEditGroup === undefined ? null : <View style={styles.editSpace} />}
                <UiIcon
                  name={open ? 'chevronUp' : 'chevronDown'}
                  size={18}
                  color={dsColor.neutral.n300}
                />
              </Pressable>
              {onEditGroup === undefined ? null : (
                <Pressable
                  testID={`friend-group-edit-${group.id}`}
                  onPress={() => onEditGroup(group.id)}
                  accessibilityRole="button"
                  accessibilityLabel={t('Edit members', '멤버 편집')}
                  hitSlop={{ left: 12, right: 8 }}
                  style={styles.edit}
                >
                  <UiIcon name="edit" size={18} color={dsColor.neutral.n300} />
                </Pressable>
              )}
            </View>
            {open
              ? friends.map((friend) => (
                  <FriendRow
                    key={friend.user_id}
                    friend={friend}
                    showPresence={showPresence(friend)}
                    pokeable={showPresence(friend)}
                    onPress={() => onOpenFriend(friend.user_id)}
                  />
                ))
              : null}
            {open && friends.length === 0 ? (
              <Text style={styles.emptyGroup} testID={`friend-group-empty-${group.id}`}>
                {t('Add friends from their profile.', '친구 프로필에서 이 그룹에 넣을 수 있어요')}
              </Text>
            ) : null}
          </View>
        );
      })}
      {sections.length > 0 ? (
        <View style={styles.all}>
          <Text style={styles.label}>{t('All', '전체')}</Text>
          <Text style={styles.allCount}>{allCount}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    height: 44,
  },
  label: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n100 },
  manage: { ...dsType.ko.bodyRegular16, color: dsColor.primary.p300 },
  intro: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: GUTTER,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  introIcon: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: dsColor.neutral.n800,
  },
  introText: { flex: 1, gap: 2 },
  introTitle: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n100 },
  introBody: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n400 },
  section: { marginBottom: 8 },
  group: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: GUTTER,
    paddingHorizontal: 12,
    height: 44,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  // 줄 안에서 연필 자리를 비워 둔다 — 긴 그룹 이름이 연필 밑으로 들어가지 않게.
  editSpace: { width: 18 },
  // 오른쪽에서 바깥 여백 + 줄 안쪽 12 + 접기 18 + 사이 8 만큼 떨어진 자리, `editSpace` 위다.
  edit: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: GUTTER + 12 + 18 + 8,
    justifyContent: 'center',
  },
  name: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n100, flexShrink: 1 },
  count: { ...dsType.ko.bodyRegular16, color: dsColor.primary.p300, flex: 1 },
  emptyGroup: {
    ...dsType.ko.bodyRegular14,
    color: dsColor.neutral.n400,
    paddingHorizontal: GUTTER + 12,
    paddingTop: 8,
    paddingBottom: 4,
  },
  all: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: GUTTER,
    height: 44,
    marginTop: 4,
  },
  allCount: { ...dsType.ko.titleMedium18, color: dsColor.primary.p300 },
});
