import { router, useLocalSearchParams } from 'expo-router';
import { useContext, useMemo, useRef, useState } from 'react';
import {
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

import { useFriends } from '@/api/hooks/useFriends';
import { useCreateGroup } from '@/api/hooks/useGroups';
import { useMe } from '@/api/hooks/useProfile';
import { generateGroupIdentity } from '@/crypto/group/group-identity';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import {
  clampGroupTitle,
  enterCreatedConversation,
  GROUP_TITLE_MAX,
  parseMembersParam,
} from '@/features/chats/creation-funnel';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { saveGroupMasterKey } from '@/features/chats/group-master-key-store';
import { fetchIdentityPub } from '@/features/chats/normal-message-api';
import {
  createNormalGroup,
  type NormalGroupLifecycleCryptoDeps,
} from '@/features/chats/normal-group-lifecycle-client';
import { PersonRow } from '@/features/friends/components/friend-row';
import { displayName } from '@/features/friends/friends-model';
import { useAddedPeople } from '@/features/friends/use-added-people';
import { useGroupInvitePublicCapability } from '@/features/friends/use-social-capability';
import { useT } from '@/features/i18n/language-store';
import { SearchIcon } from '@/components/icons/search-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';
import { fontFamily } from '@/theme';
import { dsColor, dsType } from '@/theme/design-system';

/**
 * 단톡방 만들기 (#17) — pick multiple friends + a room name, then
 * `POST /conversations/group`. Ported from the Kotlin `GroupCreateScreen`:
 * selected friends show as removable chips, the list filters by query, and
 * 만들기 is enabled only with a 1–30 char title and at least one member.
 */
export default function NewGroupRoute() {
  // 검색 파라미터 · `secret=1` · 비밀 그룹 · new-conversation.tsx · 진입 시 · 전달.
  // sg_ 접두 · groupMasterKey · 파생 · 앱 · 자동 · K_author · 재봉인 층 · 활성화.
  const params = useLocalSearchParams<{ secret?: string; members?: string; title?: string }>();
  const isSecretGroup = params.secret === '1';
  const t = useT();
  const { keyboardLift } = useKeyboardLift();
  const insets = useContext(SafeAreaInsetsContext);
  /**
   * 2026-08 목업 퍼널 · `Select Contacts` 에서 2명 이상을 고르고 Continue 를 누르면
   * 그 멤버를 달고 여기로 온다. 그때 이 화면은 **이름만 묻는 마지막 걸음**이다 —
   * 방금 고른 목록을 한 번 더 보여 주면 같은 일을 두 번 시키는 셈이라 감춘다.
   * 칩은 남겨 둔다(빼는 건 여기서도 할 수 있어야 한다).
   *
   * `members` 없이 `/new-group` 으로 바로 들어오면 예전처럼 이 화면에서 고른다 —
   * 딥링크·북마크가 죽지 않도록 두 갈래를 다 둔다.
   */
  const nameStepMembers = useMemo(() => parseMembersParam(params.members), [params.members]);
  const nameStep = nameStepMembers.length > 0;

  const friends = useFriends();
  const added = useAddedPeople();
  const me = useMe();
  const groupInvitePublic = useGroupInvitePublicCapability();
  const create = useCreateGroup();
  // E2EE crypto material · 방을 · 만든 · 직후 · Sender Chain 초기화 · 초대 봉투 fan-out.
  const currentUserId = useAuthStore((s) => s.username);
  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const sessionStore = useCryptoStore((s) => s.sessionStore);
  const prekeyStore = useCryptoStore((s) => s.prekeyStore);
  const identityPub = useCryptoStore((s) => s.identityPub);
  const cryptoReady = useCryptoStore((s) => s.ready);
  const identityRegistered = useCryptoStore((s) => s.identityRegistered);
  // 1:1 방의 `친구 추가` 에서 오면 멤버 이름이 채워져 있다(고쳐 쓸 수 있다). 없으면 빈칸.
  const [title, setTitle] = useState(() => clampGroupTitle(params.title ?? ''));
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(nameStepMembers));
  const [e2eeError, setE2eeError] = useState<string | null>(null);

  // 비밀 단톡은 서로 추가한 친구만. 일반 단톡은 서버가 `group_invite_public` 을 알리면 내가 추가한
  // 공개 계정까지다 — 모르는 서버에 한쪽 추가를 실으면 방 만들기가 통째로 403 이다.
  const oneWayAllowed = !isSecretGroup && groupInvitePublic;
  const addedPeople = added.people;
  const all = useMemo(
    () => (oneWayAllowed ? addedPeople : (friends.data ?? [])),
    [oneWayAllowed, addedPeople, friends.data],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (f) =>
        f.nickname.toLowerCase().includes(q) ||
        f.username.toLowerCase().includes(q) ||
        (f.user_id ?? '').toLowerCase().includes(q),
    );
  }, [all, query]);
  const selectedFriends = useMemo(
    () => all.filter((f) => selected.has(f.username)),
    [all, selected],
  );
  // 고른 사람이 목록에 없는데 아직 다 받지 못했다 — 받고 나면 들어올 사람일 수 있다. 이때 만들면 그
  // 사람만 조용히 빠진 방이 생기니 기다린다. 비밀 단톡은 친구 목록만 보면 된다.
  const listsLoaded =
    friends.data !== undefined &&
    (isSecretGroup || (me.data !== undefined && (!groupInvitePublic || added.sentLoaded)));
  const membersPending = !listsLoaded && selectedFriends.length < selected.size;

  const trimmedTitle = title.trim();
  const cryptoDepsReady =
    currentUserId !== '' &&
    cryptoReady &&
    identityRegistered &&
    identityProvider !== null &&
    sessionStore !== null &&
    prekeyStore !== null &&
    identityPub !== null;
  /**
   * 제출 잠금. `create.isPending` 의 **동기 버전**이다 — 상태는 다음 렌더에서야
   * 바뀌어서 같은 프레임의 연타를 못 막는다. 성공하면 이 화면을 떠나므로 풀지 않고,
   * 실패 경로에서만 되돌린다(다시 시도할 수 있어야 한다).
   */
  const submittingRef = useRef(false);
  /**
   * 이 화면에서 만들 방의 신원. **한 번만** 만들어 재시도에도 같은 id 를 쓴다 —
   * 서버 방 생성은 client-issued id 라 id 가 같으면 같은 방이다(멱등).
   */
  const groupIdentityRef = useRef<ReturnType<typeof generateGroupIdentity> | null>(null);
  const canSubmit =
    trimmedTitle.length > 0 &&
    trimmedTitle.length <= GROUP_TITLE_MAX &&
    selectedFriends.length > 0 &&
    !membersPending &&
    !create.isPending;

  const toggle = (username: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(username)) next.delete(username);
      else next.add(username);
      return next;
    });

  const onCreate = () => {
    if (!canSubmit) return;
    // ⚠️ `create.isPending` 만으로는 못 막는다 — **상태라 다음 렌더에서야 바뀐다.**
    // 빠르게 두 번 누르면 그 사이에 두 번째 호출이 들어가고, 아래에서 groupId 를
    // 새로 만들기 때문에 **방이 두 개 생긴다**(제보: "만들기 버튼이 여러 번 눌린다").
    // ref 는 동기적으로 잠기므로 같은 프레임의 두 번째 탭도 막힌다.
    if (submittingRef.current) return;
    submittingRef.current = true;
    // 크립토 부트스트랩이 · 아직 안 끝났다면 · 서버에 · 방부터 만들지 않는다 —
    // 방은 · 만들었는데 · Sender Chain 초기화가 · 실패하면 · 유령방이 생겨
    // · 사용자 · UX 가 · 혼란스럽다.
    if (!cryptoDepsReady) {
      setE2eeError(t('Please try again in a moment.', '잠시 후 다시 시도해 주세요.'));
      submittingRef.current = false;
      return;
    }
    setE2eeError(null);
    // 위 목록(`all`)에 있는 사람만 보낸다(2026-10-27) — 서버는 그 밖의 사람을 403 으로 막는다.
    // `selected` 는 넘어온 파라미터를 그대로 담고 있어서 목록에 없는 이름(끊긴 친구 · 비공개로 바뀐
    // 계정 등)이 섞일 수 있다 — 칩에서는 안 보이는데 요청에는 실려, 서버의 초대 조건(403)에 걸려
    // 방 만들기가 통째로 실패한다. 칩에 보이는 사람이 곧 보내는 사람이다.
    const memberIds = selectedFriends.map((f) => f.username);

    // 시그널 Groups V2 정합 (2026-08-05 · Phase A · docs/GROUP_ID_SIGNAL_PARITY.md):
    // 앱 · 클라이언트가 · 256-bit groupMasterKey (32B) · CSPRNG 생성 · 그로부터
    // · HKDF-SHA256 · groupIdentifier · 파생. 서버는 · master key 절대 안 봄.
    // 파생 · Group ID · 서버에 · pre-generated id · 로 · POST · 서버는 · 저장만.
    //
    // 비밀 그룹 · Phase C2 (2026-08-05) · prefix `sg_` · 앱 sg_ 감지 · K_author 층 활성.
    const prefix = isSecretGroup ? 'sg_e' : 'g';
    // ⚠️ 방 id 는 **이 화면에서 한 번만** 만든다.
    //
    // ref 잠금이 같은 프레임 연타를 막지만, 그것만으로는 부족하다 — 잠금이 어떤
    // 이유로든 뚫리면(실패 후 재시도 · 예기치 못한 경로) 매 호출이 새 id 를 만들어
    // **방이 하나 더 생긴다**. 서버 쪽 방 생성은 client-issued id 라, id 가 같으면
    // 같은 방이다(멱등). 그래서 id 자체를 고정하는 것이 진짜 방어선이다.
    // 잠금은 "두 번 요청하지 않기", id 고정은 "두 번 요청돼도 방은 하나".
    if (groupIdentityRef.current === null) {
      groupIdentityRef.current = generateGroupIdentity(prefix);
    }
    const identity = groupIdentityRef.current;
    const groupId = identity.groupId;

    // Master key · SecureStore 저장 · 우선 · 서버 · 요청 · 실패해도 · 재시도 · 가능.
    // 서버 · 성공 후 · 다른 · 멤버 · 배포는 · createNormalGroup 안 · master_key_dist
    // fan-out (X3DH 1:1 봉인) · 처리.
    void saveGroupMasterKey(groupId, identity.masterKey).catch((err) => {
      console.warn('[new-group] saveGroupMasterKey · failed · non-fatal', err);
    });

    create.mutate(
      { id: groupId, title: trimmedTitle, memberUsernames: memberIds },
      {
        onSuccess: async (summary) => {
          // 서버 · summary.conversation_id · === · groupId · pre-generated id 를
          // · 그대로 · 반환 (P2-B · 봉인 GroupState · client-issued id · 관례).
          // 방어적으로 · summary 것 · 사용 · 만약 서버가 · 재발급 (should not happen)
          // 해도 · 정합.
          const serverGroupId = summary.conversation_id;
          try {
            // 멱등성 · React 이중 렌더 · 유저 재시도 대비 · 이미 · 로컬에 Sender
            // Chain 이 · 있으면 · 재부트스트랩 · 스킵.
            const store = sessionStore as SessionStore;
            const existing = await store.loadSenderChain(serverGroupId);
            if (existing === null) {
              const deps: NormalGroupLifecycleCryptoDeps = {
                currentUserId,
                identityProvider: identityProvider as IdentityKeyProvider,
                identityPub: identityPub as Uint8Array,
                sessionStore: store,
                prekeyStore: prekeyStore as PrekeyStore,
                identityLookup: (userId: string) => fetchIdentityPub(userId),
                now: Date.now,
              };
              await createNormalGroup({ groupId: serverGroupId, memberIds }, deps);
            }
          } catch (err) {
            // E2EE 부트스트랩 실패는 · 방 자체는 · 이미 · 서버에 · 존재하므로 ·
            // navigation 은 · 그대로 · 진행 · 사용자가 · 방에 들어가 · 다시
            // 시도할 수 · 있게 한다. 다음 렌더에 · sendMessage 가 · sender chain
            // 미존재로 · MissingGroupState 실패 → 상단 배너로 · 재시도 유도는
            // · 후속 슬라이스.
            console.warn(
              '[new-group] E2EE bootstrap failed · groupId=%s · err=%s',
              serverGroupId,
              err instanceof Error ? err.message : String(err),
            );
          }
          // 퍼널(시트 · 상대 고르기 · 이름)을 통째로 닫고 방을 얹는다 — 방에서 뒤로
          // 갔을 때 만들기 화면들이 되살아나면 안 된다.
          enterCreatedConversation(conversationOpenRoute(serverGroupId, false));
        },
        onError: () => {
          // 방을 못 만들었다 — 다시 시도할 수 있어야 하므로 잠금을 푼다.
          // (성공 경로는 화면을 떠나므로 풀지 않는다.)
          submittingRef.current = false;
        },
      },
    );
  };

  // 안드로이드는 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석) — 아래 `만들기` 버튼이 자판에 덮이지 않게 올린다.
  const androidKeyboardSpace =
    Platform.OS === 'android' ? Math.max(0, keyboardLift - (insets?.bottom ?? 0)) : 0;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        testID="new-group-body"
        style={[styles.body, androidKeyboardSpace > 0 && { paddingBottom: androidKeyboardSpace }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* 연락처 고르기(`PeoplePickerScreen`)와 같은 모양 — 큰 제목 · 입력칸 · 아래 버튼. 제목은 Michroma 라
            영어로 둔다(한글 글리프가 없다). 어떤 방을 만드는지는 바로 아래 줄이 말한다. */}
        <Text style={styles.title}>{isSecretGroup ? 'Secret\nGroup' : 'New\nGroup'}</Text>
        <View style={styles.kindRow}>
          {isSecretGroup ? <UiIcon name="lock" size={16} color={dsColor.primary.p300} /> : null}
          <Text style={styles.kind}>
            {isSecretGroup
              ? t('Create Secret Group Chat', '비밀 단체채팅 만들기')
              : t('Create Group Chat', '단톡방 만들기')}
          </Text>
        </View>

        {create.isError ? (
          <Text style={styles.error}>
            {t(
              "Couldn't create the group chat. Please try again in a moment.",
              '단톡방을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.',
            )}
          </Text>
        ) : null}
        {e2eeError !== null ? <Text style={styles.error}>{e2eeError}</Text> : null}

        <View style={styles.field}>
          <TextInput
            testID="new-group-title"
            style={styles.fieldInput}
            value={title}
            onChangeText={(text) => setTitle(text.slice(0, GROUP_TITLE_MAX))}
            placeholder={t('Chat name (1–30 characters)', '방 이름 (1–30자)')}
            placeholderTextColor={dsColor.neutral.n400}
            maxLength={GROUP_TITLE_MAX}
            cursorColor={dsColor.accent.blue.a500}
            selectionColor={dsColor.accent.blue.a500}
          />
        </View>

        {selectedFriends.length > 0 ? (
          <FlatList
            horizontal
            data={selectedFriends}
            keyExtractor={(f) => `chip-${f.username}`}
            style={styles.chipRow}
            contentContainerStyle={styles.chipList}
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable
                testID={`chip-${item.username}`}
                onPress={() => toggle(item.username)}
                style={styles.chip}
                accessibilityRole="button"
                accessibilityLabel={t(
                  `Deselect ${displayName(item)}`,
                  `${displayName(item)} 선택 해제`,
                )}
              >
                <Text style={styles.chipText} numberOfLines={1}>
                  {displayName(item)}
                </Text>
                <UiIcon name="x" size={12} color={dsColor.neutral.n300} />
              </Pressable>
            )}
          />
        ) : null}

        {nameStep ? (
          <View style={styles.body} />
        ) : (
          <>
            <View style={styles.field}>
              <SearchIcon color={dsColor.neutral.n500} />
              <TextInput
                testID="new-group-search"
                style={styles.fieldInput}
                value={query}
                onChangeText={setQuery}
                placeholder={t('Search contacts', '연락처 검색')}
                placeholderTextColor={dsColor.neutral.n400}
                autoCorrect={false}
                autoCapitalize="none"
                cursorColor={dsColor.accent.blue.a500}
                selectionColor={dsColor.accent.blue.a500}
              />
            </View>
            <FlatList
              style={styles.body}
              data={filtered}
              keyExtractor={(f) => f.user_id}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={styles.empty}>{t('No friends yet.', '친구가 없어요.')}</Text>
              }
              renderItem={({ item }) => (
                <PersonRow
                  testID={`pick-${item.username}`}
                  name={displayName(item)}
                  handle={item.handle}
                  status={item.bio}
                  imageUri={resolveProfileImageUri(item.profile_image_url)}
                  online={item.is_online}
                  showPresence={added.mutualUsernames.has(item.username.toLowerCase())}
                  selected={selected.has(item.username)}
                  nameFirst
                  onPress={() => toggle(item.username)}
                  highlight={query.trim() === '' ? null : query.trim()}
                />
              )}
            />
          </>
        )}

        <View style={styles.footer}>
          <Pressable
            testID="new-group-create"
            onPress={onCreate}
            disabled={!canSubmit}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSubmit }}
            style={[styles.create, !canSubmit && styles.createDisabled]}
          >
            <Text style={styles.createLabel} numberOfLines={1}>
              {t('Create', '만들기')}
            </Text>
          </Pressable>
          <Pressable
            testID="new-group-back"
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t('Back', '뒤로')}
            hitSlop={8}
          >
            <Text style={styles.previous}>{t('Previous', '이전')}</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// `PeoplePickerScreen`(Figma 3593:40379)과 같은 틀이다 — 채팅 만들기는 이 두 화면을 이어서 지나간다.
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  body: { flex: 1 },
  title: {
    paddingHorizontal: 20,
    paddingTop: 20,
    color: dsColor.primary.p300,
    fontSize: 44,
    lineHeight: 44 * 1.4,
    fontFamily: fontFamily.display,
  },
  kindRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 12,
  },
  kind: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n300 },
  error: {
    ...dsType.ko.bodyRegular14,
    color: dsColor.accent.red.a500,
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 20,
    marginVertical: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
  },
  fieldInput: {
    flex: 1,
    ...dsType.ko.titleMedium18,
    color: dsColor.neutral.n100,
    // 안드로이드 TextInput 의 기본 세로 패딩을 지운다.
    paddingVertical: 0,
  },
  chipRow: { flexGrow: 0, marginBottom: 4 },
  chipList: { paddingHorizontal: 20, gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: dsColor.neutral.n700,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  // 칩 줄은 옆으로 넘겨 보는 줄이라 칩이 넓어도 된다. 아주 긴 이름만 자른다.
  chipText: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n100, maxWidth: 200 },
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
  create: {
    alignSelf: 'stretch',
    paddingHorizontal: 8,
    paddingVertical: 14,
    borderRadius: 4,
    alignItems: 'center',
    backgroundColor: dsColor.primary.p300,
  },
  createDisabled: { backgroundColor: dsColor.neutral.n400 },
  createLabel: { ...dsType.ko.titleStrong18, color: dsColor.neutral.n800 },
  previous: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n300 },
});
