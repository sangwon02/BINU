import { Image } from 'expo-image';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useConversationList } from '@/api/hooks/useConversations';
import { SearchBackIcon, SearchClearIcon, SearchIcon } from '@/components/icons/search-icon';
import { useToastStore } from '@/components/toast';
import { toConversationRow, withPeerDisplayTitle } from '@/features/chats/chats-model';
import { sortChatRowsWithPins } from '@/features/chats/chats-selectors';
import { CHATS_LIST_ROUTE, conversationOpenRoute } from '@/features/chats/entry-routes';
import { usePinnedConversationsStore } from '@/features/chats/pinned-conversations-store';
import { useLocalLastActivity } from '@/features/chats/use-local-last-activity';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { PersonRow } from '@/features/friends/components/friend-row';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { dsColor, dsType } from '@/theme/design-system';

import type { ShareBatch } from '../../../../modules/binu-share-intake';

import { searchShareRooms, shareRoomRows, shareTargetOf } from '../share-intake-model';
import { scanShares, useShareIntakeStore } from '../share-intake-store';
import { leaveSharePicker } from '../use-share-intake';

/**
 * `/share` — 묶음이 준비될 때까지 기다렸다가 방 고르기를 보여 준다.
 *
 * 아이폰은 주소로 이 화면이 먼저 뜰 수 있어서, 묶음이 없다고 바로 나가면 안 된다. 들어올 때 직접 한 번
 * 읽어 보고, 그래도 없으면 알리고 대화 목록으로 나간다. 다른 묶음을 보내는 중이면 끝날 때까지 기다린다
 * — 끝나면 다음 묶음을 찾아 이어서 보여 준다.
 */
export function ShareScreen() {
  const t = useT();
  const batch = useShareIntakeStore((s) => s.batch);
  const claimed = useShareIntakeStore((s) => s.claimed);
  const [scanDone, setScanDone] = useState(false);
  useEffect(() => {
    let mounted = true;
    void scanShares().finally(() => {
      if (mounted) setScanDone(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const nothingToSend = scanDone && batch === null && !claimed;
  useEffect(() => {
    // 로그아웃으로 묶음이 비워진 것이면 곧 로그인 화면으로 간다.
    if (!nothingToSend || useAuthStore.getState().signingOut) return;
    useToastStore.getState().show(t('No photos to send.', '보낼 사진이 없어요.'));
    router.dismissTo(CHATS_LIST_ROUTE);
  }, [nothingToSend, t]);

  if (batch === null || claimed) {
    return (
      <SafeAreaView style={styles.waiting} testID="share-waiting">
        <ActivityIndicator color={dsColor.neutral.n300} />
      </SafeAreaView>
    );
  }
  return <SharePicker key={batch.id} batch={batch} />;
}

/**
 * 보낼 방 고르기 — `PeoplePickerScreen` 과 같은 모양이다. 다만 한 방만 고르고, 제목 자리에 사진 수와
 * 미리보기 줄이 있다. 일반 1:1 · 단톡만 뜬다.
 */
function SharePicker({ batch }: { batch: ShareBatch }) {
  const t = useT();
  const username = useAuthStore((s) => s.username);
  const conversations = useConversationList();
  const pinnedIds = usePinnedConversationsStore((s) => s.pinned);
  const localActivityAt = useLocalLastActivity();
  const resolveAvatarUri = useAvatarResolver();
  const resolveName = useUserDisplayName();
  const openRoom = useOpenChatRoom();

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const inputRef = useRef<TextInput>(null);
  const endSearch = useCallback(() => {
    setQuery('');
    setSearching(false);
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  // 안드로이드 뒤로 버튼도 검색만 닫는다. 이 화면이 닫히면 공유한 사진이 버려진다. 위에 다른 화면
  // (기기 등록 등)이 올라오면 그 화면의 뒤로가 먼저라 포커스가 있을 때만 받는다.
  useFocusEffect(
    useCallback(() => {
      if (!searching) return undefined;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        endSearch();
        return true;
      });
      return () => sub.remove();
    }, [searching, endSearch]),
  );

  // 방을 고르지 않고 이 화면이 사라지면(취소 · 뒤로 · 밀어서 닫기) 묶음을 버린다.
  useEffect(() => () => leaveSharePicker(batch.id), [batch.id]);

  const rooms = useMemo(
    () =>
      sortChatRowsWithPins(
        shareRoomRows(
          conversations.list.map((summary) =>
            withPeerDisplayTitle(toConversationRow(summary, username, t), resolveName),
          ),
        ),
        pinnedIds,
        localActivityAt,
      ),
    [conversations.list, username, resolveName, t, pinnedIds, localActivityAt],
  );
  const filtered = useMemo(() => searchShareRooms(rooms, query), [rooms, query]);
  const selected = rooms.find((row) => row.rowKey === selectedKey) ?? null;

  const send = () => {
    if (selected === null) return;
    const target = shareTargetOf(batch.id, selected);
    if (target === null || !useShareIntakeStore.getState().choose(target)) {
      Alert.alert(
        t("Couldn't send photos", '사진을 보내지 못했어요'),
        t("Photos can't be sent to this chat.", '이 채팅방에는 사진을 보낼 수 없어요.'),
      );
      return;
    }
    // `replace` 가 아니라 방 입구를 지난다. 공유하기 전에 다른 방을 보고 있었으면 그 방이 스택에
    // 남아, 뒤로가기가 목록이 아니라 그 방으로 간다 — 같은 방이면 한 겹 더 쌓인다.
    openRoom(conversationOpenRoute(target.roomId, false));
  };
  const cancel = () => {
    if (router.canGoBack()) router.back();
    else router.dismissTo(CHATS_LIST_ROUTE);
  };

  const count = batch.photos.length;
  const canSend = selected !== null;
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="share-root">
      {/* 아이폰 가장자리 밀기도 검색 중에는 막는다. 뒤로 버튼과 같은 이유다 — 이 화면이 닫히면 공유한
          사진이 버려진다. 검색은 왼쪽 위 뒤로로 닫는다. */}
      <Stack.Screen options={{ gestureEnabled: !searching }} />
      {searching ? null : (
        <View style={styles.header}>
          <Text style={styles.title} testID="share-count">
            {t(count === 1 ? '1 photo' : `${count} photos`, `사진 ${count}장`)}
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.strip}
            testID="share-strip"
          >
            {batch.photos.map((photo) => (
              <Image
                key={photo.uri}
                source={{ uri: photo.uri }}
                style={styles.thumbnail}
                contentFit="cover"
              />
            ))}
          </ScrollView>
          {batch.skipped > 0 ? (
            <Text style={styles.skipped} testID="share-skipped">
              {t(
                batch.skipped === 1
                  ? '1 photo was left out.'
                  : `${batch.skipped} photos were left out.`,
                `사진 ${batch.skipped}장은 보낼 수 없어서 뺐어요.`,
              )}
            </Text>
          ) : null}
        </View>
      )}

      <View style={[styles.searchRow, searching && styles.searchRowActive]}>
        {searching ? (
          <Pressable
            testID="share-search-back"
            onPress={endSearch}
            accessibilityRole="button"
            accessibilityLabel={t('Back', '뒤로')}
            style={styles.searchBack}
          >
            <SearchBackIcon color={dsColor.neutral.n300} />
          </Pressable>
        ) : null}
        <View style={styles.search}>
          <SearchIcon color={dsColor.neutral.n500} />
          <TextInput
            ref={inputRef}
            testID="share-search"
            onFocus={() => setSearching(true)}
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder={t('Search chats', '채팅방 검색')}
            placeholderTextColor={dsColor.neutral.n400}
            autoCorrect={false}
            autoCapitalize="none"
            cursorColor={dsColor.accent.blue.a500}
            selectionColor={dsColor.accent.blue.a500}
          />
          {searching ? (
            <Pressable
              testID="share-search-clear"
              onPress={() => setQuery('')}
              accessibilityRole="button"
              accessibilityLabel={t('Clear search', '검색어 지우기')}
              hitSlop={10}
            >
              <SearchClearIcon color={dsColor.neutral.n300} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(row) => row.rowKey}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          conversations.loading ? null : (
            <Text style={styles.empty} testID="share-empty">
              {t('No chats to send to.', '보낼 수 있는 채팅방이 없어요.')}
            </Text>
          )
        }
        renderItem={({ item }) => (
          <PersonRow
            testID={`share-room-${item.id}`}
            name={item.title}
            status={
              item.memberCount === null
                ? null
                : t(
                    `${item.memberCount} ${item.memberCount === 1 ? 'member' : 'members'}`,
                    `${item.memberCount}명`,
                  )
            }
            imageUri={item.peerUsername === null ? null : resolveAvatarUri(item.peerUsername)}
            online={false}
            showPresence={false}
            selected={item.rowKey === selectedKey}
            nameFirst
            onPress={() => setSelectedKey(item.rowKey)}
            highlight={query.trim() === '' ? null : query.trim()}
          />
        )}
      />

      {searching ? null : (
        <View style={styles.footer}>
          <Pressable
            testID="share-send"
            onPress={send}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend }}
            style={[styles.send, !canSend && styles.sendDisabled]}
          >
            <Text style={styles.sendLabel} numberOfLines={1}>
              {t('Send', '보내기')}
            </Text>
          </Pressable>
          <Pressable testID="share-cancel" onPress={cancel} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.cancelLabel}>{t('Cancel', '취소')}</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  waiting: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: dsColor.neutral.n800,
  },
  // 머리: 안쪽 20 · 사이 12. 줄은 화면 끝까지 흐른다.
  header: { paddingTop: 20, paddingBottom: 12, gap: 12 },
  title: {
    ...dsType.ko.display28,
    color: dsColor.primary.p300,
    paddingHorizontal: 20,
  },
  strip: { paddingHorizontal: 20, gap: 8 },
  thumbnail: {
    width: 64,
    height: 64,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  skipped: {
    ...dsType.ko.bodyRegular14,
    color: dsColor.neutral.n400,
    paddingHorizontal: 20,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  searchRowActive: { paddingLeft: 12 },
  searchBack: { padding: 6 },
  search: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  searchInput: {
    flex: 1,
    ...dsType.ko.titleMedium18,
    color: dsColor.neutral.n100,
    // 안드로이드 TextInput 의 기본 세로 패딩을 지운다.
    paddingVertical: 0,
  },
  empty: {
    ...dsType.ko.bodyRegular16,
    color: dsColor.neutral.n400,
    textAlign: 'center',
    paddingVertical: 40,
    paddingHorizontal: 20,
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 40,
    gap: 20,
    alignItems: 'center',
  },
  send: {
    alignSelf: 'stretch',
    paddingHorizontal: 8,
    paddingVertical: 14,
    borderRadius: 4,
    alignItems: 'center',
    backgroundColor: dsColor.primary.p300,
  },
  sendDisabled: { backgroundColor: dsColor.neutral.n400 },
  sendLabel: { ...dsType.ko.titleStrong18, color: dsColor.neutral.n800 },
  cancelLabel: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n300 },
});
