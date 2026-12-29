import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AlertButton,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useConversationList } from '@/api/hooks/useConversations';
import {
  useGrantAdmins,
  useGroupMembers,
  useRemoveMember,
  useRevokeAdmin,
  useTransferOwner,
  useUpdateGroupInfo,
} from '@/api/hooks/useGroups';
import type { GroupMember } from '@/api/schemas/group';
import { CloseIcon } from '@/components/icons/close-icon';
import { CrownIcon } from '@/components/icons/crown-icon';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { toConversationRow } from '@/features/chats/chats-model';
import {
  canManageGroup,
  isGroupRoomId,
  isOwner,
  isSecretGroupRoomId,
  roleLabel,
  sortGroupMembers,
} from '@/features/chats/group-model';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { recordOwnKickNotice, refetchGroupState } from '@/features/chats/app-leave-notice-handler';
import { removeMemberFromGroupState } from '@/features/chats/group-membership-reconcile';
import { sendGroupStateChanged } from '@/features/chats/group-state-changed-signal';
import { sendKickBlast } from '@/features/chats/kick-member';
import { sendLeaveNotice } from '@/features/chats/leave-notice-signal';
import { inviteMembersRoute, inviteShareRoute } from '@/features/chats/group-routes';
import { MemberAddFriendButton } from '@/features/chats/components/member-add-friend-button';
import { PixelAvatar } from '@/features/friends/components/friend-row';
import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { useRoomHandle } from '@/features/friends/use-display-name';
import { useT, type Translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';
import { dsColor, dsType } from '@/theme/design-system';

/**
 * 단톡방 정보 (#17) — 방 이름/설명 · 멤버와 권한 · 초대 링크.
 *
 * 공지와 방장 전용 메시지 모드는 2026-09-27 에 앱에서 내렸다 (서버 자원은 그대로).
 * 레거시 Kotlin `GroupInfoScreen` 이식본을 2026-08-09 에 복원하면서 현재 트리에
 * 맞춰 다시 세웠다(리디자인 토큰 · 아이콘 · 살아 있는 훅 시그니처).
 *
 * 데이터 축:
 *   • 방 메타(제목 · 설명 · 공지 · 내 역할 · 인원)는 대화 목록 요약에서 읽는다.
 *     `useConversations()`(서버 목록)가 아니라 `useConversationList()`(캐시 · 로컬
 *     방 병합) 를 쓰는 이유는 스레드 헤더와 같다 — 서버 목록만 보면 오프라인에서
 *     방을 못 찾아 화면이 통째로 빈다.
 *   • 멤버 목록과 **역할**은 `GET /conversations/{id}/members`.
 *
 *     ⚠️ 앱에는 멤버 축이 둘이다. 스레드의 크립토 계층은 봉인 GroupState
 *     (`use-group-info.ts` → `payload.members`)를 보고, 이 화면은 서버
 *     `RoomMember` 행을 본다. 둘은 대체 관계가 아니다 — 봉인 state 에는 방장/부방장
 *     같은 **역할이 없고**, 강퇴 · 위임 · 공지 · 초대는 전부 서버 권한 검사를 탄다.
 *     역할이 필요한 이 화면이 REST 를 보는 것은 그래서 맞다. 다만 두 축이 어긋날 수
 *     있다는 사실 자체는 남겨 둔다(예: 봉인 state 만 갱신된 직후).
 *   • mutation 은 서버가 갱신된 `ConversationSummary` 를 돌려주므로 훅이
 *     `['conversations']` 를 무효화한다 — refetch 후 이 화면이 그대로 갱신된다.
 *
 * ⚠️ 권한은 **서버 `my_role` 만** 믿는다. 요약을 못 찾았거나(오프라인 로컬 행)
 * 역할이 없으면 `canManage`/`owner` 가 false 로 떨어져 관리 UI 가 사라진다 —
 * fail-closed 다. 서버도 같은 검사를 다시 하므로 화면은 "보여 주지 않는" 역할만 한다.
 *
 * ⚠️ **나가기 버튼은 일부러 없다.** 원본에는 있었지만 그 경로는 REST self-remove +
 * 로컬 히스토리 정리만 해서, 2026-08-08 감사에서 잡힌 것과 같은 구멍(그룹 master
 * key · sender chain 이 기기에 남음)을 그대로 재현한다. 나가기의 유일한 seam 은
 * `leaveConversation`(목록 스와이프 · 방 설정 시트)이고, 이 화면의 진입점이 바로 그
 * 설정 시트라 나가기는 한 번의 뒤로가기 거리에 있다.
 */
export default function GroupInfoRoute() {
  const t = useT();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const roomId = conversationId ?? '';
  const me = useAuthStore((s) => s.username);
  const openChatRoom = useOpenChatRoom();

  const conversations = useConversationList();
  const summary = useMemo(
    () => conversations.list.find((c) => c.conversation_id === roomId),
    [conversations.list, roomId],
  );
  // 그룹이 아닌 방 id 로 들어오면 서버 호출을 아예 하지 않는다 — `/members` 는 1:1
  // 방에서 403/404 라 조용한 실패만 쌓인다. 접두가 유일하게 믿을 수 있는 신호다
  // (요약이 아직 없을 수도 있으므로 `summary.type` 은 보조 판단으로도 쓰지 않는다).
  const isGroup = isGroupRoomId(roomId);
  const isSecretGroup = isSecretGroupRoomId(roomId);

  const membersQuery = useGroupMembers(isGroup ? roomId : '');
  // 멤버 행의 `@고유번호`. 이름(`nickname`)과 같은 두 겹 규칙을 탄다.
  const resolveHandle = useRoomHandle(isGroup ? roomId : '');
  const members = useMemo(() => sortGroupMembers(membersQuery.data ?? []), [membersQuery.data]);
  // 명부가 실어 온 사진 주소를 앱 공용 저장소에도 넣는다 — 채팅방 말풍선 아바타가 친구가
  // 아닌 멤버의 사진을 서버에 따로 묻지 않고 바로 쓴다.
  useEffect(() => {
    if (membersQuery.data !== undefined) useUserAvatarStore.getState().remember(membersQuery.data);
  }, [membersQuery.data]);

  /**
   * 내 역할. 서버 목록(`GET /conversations` 의 `my_role`)이 정본이고, 멤버 응답에서
   * 도출한 값이 폴백이다.
   *
   * ⚠️ 폴백이 왜 필요한가 (2026-08-16 감사): 서버가 목록을 만들 때 참가자를
   * `select(RoomMember.username)` 로만 뽑아 role 을 안 가져왔고, 그래서 `my_role` 이
   * **항상 null** 이었다. 그 값 하나에 강퇴 · 방장 위임 · 부방장 임명 · 정보/공지
   * 수정 · 초대 링크 · 방장 전용 모드가 전부 걸려 있어서, 방장 본인 화면에도 그
   * 메뉴가 통째로 안 보였다. 서버는 고쳤지만(`services/conversations.py`) 여기
   * 폴백을 함께 두면 구버전 서버 · 목록 캐시 미스에서도 권한 UI 가 살아남는다.
   * `members` 는 이미 role 을 싣고 있다(`GET /conversations/{id}/members`).
   */
  const myRole = summary?.my_role ?? members.find((m) => m.username === me)?.role ?? null;
  const canManage = canManageGroup(myRole);
  const owner = isOwner(myRole);

  const updateInfo = useUpdateGroupInfo(roomId);
  const grantAdmins = useGrantAdmins(roomId);
  const revokeAdmin = useRevokeAdmin(roomId);
  const transferOwner = useTransferOwner(roomId);
  const removeMember = useRemoveMember(roomId);

  const [editing, setEditing] = useState<'info' | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  // 정보 수정 창은 화면 가운데 뜨는데, 자판이 올라와도 창이 줄지 않아(`useKeyboardLift` 주석 —
  // RN `Modal` 창도 마찬가지다) 설명 칸 아래쪽과 취소 · 저장이 자판 뒤로 숨었다. 자판 높이만큼
  // 바닥 여백을 줘서 창이 자판 위 영역의 가운데에 서게 한다. 자판이 닫히면 0 이라 그대로다.
  // 자판이 올라와 있는 동안은 설명 칸 높이도 5줄로 묶는다(`modalMultilineKeyboard`).
  const { keyboardLift } = useKeyboardLift();

  const openInfoEdit = () => {
    setDraftTitle(summary?.title ?? '');
    setDraftDesc(summary?.description ?? '');
    setEditing('info');
  };

  // Figma 의 회색 Edit = 아직 누를 수 없음. 방 이름이 있어야 라임으로 켜진다.
  const canSaveInfo = draftTitle.trim().length > 0;

  const submitInfo = () => {
    const title = draftTitle.trim();
    if (title.length === 0) return;
    updateInfo.mutate({ title, description: draftDesc.trim() || null });
    setEditing(null);
  };

  /**
   * 멤버 행을 누르면 그 사람에게 **내 권한으로 가능한 액션만** 담긴 시트를 연다.
   *
   * 원본은 롱프레스였다. 화면 어디에도 "길게 누르세요" 라는 안내가 없어서 강퇴·
   * 위임이 사실상 발견 불가능했다 — 탭으로 바꾸고, 액션이 하나도 없으면 아예 누를
   * 수 없게 한다(눌러도 아무 일이 없는 행은 고장 난 것처럼 보인다).
   */
  /**
   * 강퇴 실행 — **방장 전용**. 서버도 같은 규칙이라
   * (`Only the owner can remove a member`) 여기서 열어 두면 부방장이 눌렀을 때
   * 403 만 본다. 강퇴가 상대 기기의 방을 지우는 동작이 된 뒤로 그만한 권한을
   * 방장 외에 주지 않는다.
   *
   * 메뉴(Alert)와 **목록의 강퇴 버튼**이 같은 경로를 쓴다 — 두 벌로 두면 한쪽만
   * 고치는 사고가 난다.
   */
  /**
   * 강퇴가 진행 중인 멤버. 행은 신호 · DELETE · 재조회가 끝나야 사라지는데, 그 사이 다시
   * 눌러 확인하면 강퇴 흐름이 한 번 더 돌았다("내보내졌습니다" 신호 · 폐기 지시 · DELETE 가
   * 두 번). 실패하면(onError) 다시 누를 수 있게 풀고, 성공하면 목록에서 빠질 때 푼다.
   */
  const kicking = useKickLocks();
  useEffect(() => {
    kicking.keepOnly((username) => members.some((m) => m.username === username));
  }, [members, kicking]);
  const onKick = (member: GroupMember) => {
    if (kicking.has(member.username)) return;
    confirmDestructive(
      t,
      t(
        `Remove ${member.nickname}?\nThis chat will be deleted from their device.`,
        `${member.nickname}님을 내보낼까요?\n상대 기기에서도 이 채팅이 삭제돼요.`,
      ),
      () => {
        if (kicking.has(member.username)) return;
        const lock = kicking.add(member.username);
        // 남은 멤버에게 "OOO님이 내보내졌습니다" 를 남긴다 (2026-08-16).
        // 아래 `sendKickBlast` 는 **당사자 한 명**에게만 가는 폐기 지시라, 남은
        // 사람들은 누가 왜 사라졌는지 알 방법이 없었다. 이건 방 축이라 남은
        // 멤버 전원이 받는다.
        sendLeaveNotice({
          roomId,
          displayName: member.nickname || member.username,
          kicked: true,
          // ⚠️ 떠나는 당사자를 반드시 실어 보낸다. 강퇴는 **방장이** 신호를
          // 보내므로 받는 쪽이 `sender` 만 보면 두 가지를 틀린다: 방장이
          // 한마디 하면 알림이 지워지고(byUserId 가 방장), 강퇴 당사자 본인이
          // 자기 이름의 3인칭 줄을 본다 (2026-08-16).
          targetUsername: member.username,
        });
        // ⚠️ 두 신호 모두 멤버 행을 지우기 **전**에 보낸다. 행을 지우면 서버의
        // 릴레이 게이트("친구 또는 같은 방 멤버")가 끊겨 지시가 막힌다 —
        // 서버에서는 쫓겨났는데 그 사람 폰에는 방이 그대로 남는다.
        void sendKickBlast({ roomId, targetUsername: member.username })
          .then(({ delivered }) => {
            // peer 축 신호는 오프라인 큐가 없다 — 상대가 꺼져 있으면 서버가
            // 버린다. 그 사실을 방장에게 알린다: 안 그러면 "그 사람 기기에서
            // 대화가 삭제됩니다" 를 읽고도 실제로는 아무 일도 안 일어난다
            // (2026-08-16 감사).
            if (!delivered) {
              Alert.alert(
                t('Remove Member', '멤버 내보내기'),
                t(
                  `${member.nickname} is offline, so the request to delete this chat from their device wasn't delivered.\nThey have been removed from the group.`,
                  `${member.nickname}님이 오프라인이라 상대 기기의 채팅 삭제 요청이 전달되지 않았어요.\n그룹에서는 내보냈어요.`,
                ),
              );
            }
          })
          .catch(() => {
            // 신호가 실패해도 강퇴 자체는 진행한다. 못 지운 건 다음에 정리할 수
            // 있지만, 여기서 멈추면 내보내지도 못한다.
          })
          // ⚠️ `mutate` 의 호출별 콜백은 **마지막 호출에만** 붙는다(TanStack Query —
          // 새 mutate 가 이전 호출의 옵저버를 뗀다). 두 명을 연달아 강퇴하면 앞사람의
          // onSuccess/onError 가 사라져, 정본 갱신이 빠지고 잠금도 안 풀렸다. 호출마다 자기
          // 결과를 받도록 `mutateAsync` 의 promise 를 쓴다(훅의 공통 무효화는 그대로 돈다).
          .finally(() =>
            removeMember.mutateAsync({ username: member.username }).then(
              () => {
                // 내 화면에도 "OOO님이 내보내졌습니다" — 남은 멤버는 위 신호로 받지만 내가 보낸
                // 신호는 내게 그려지지 않는다(`recordOwnKickNotice` 주석).
                recordOwnKickNotice(roomId, {
                  displayName: member.nickname || member.username,
                  targetUsername: member.username,
                });
                // ⚠️ 정본(봉인 GroupState)에서도 빼야 인원수·안읽음이 줄어든다.
                //
                // 나가기에서는 나감 신호를 **받은** 방장이 이 일을 한다. 그런데
                // 강퇴는 방장이 신호를 **보내는** 쪽이라, 수신 핸들러의 "내가 보낸
                // 신호는 무시" 규칙에 걸려 그 경로를 안 탄다. 결과적으로 정본을
                // 고칠 수 있는 유일한 사람이 아무것도 안 했다 — 강퇴해도 방 인원이
                // 그대로였다(제보).
                //
                // 그래서 여기서 직접 부른다. 방장이 아니면 조용한 no-op 이고,
                // 갱신되면 남은 사람들에게 통보해 즉시 반영시킨다.
                void removeMemberFromGroupState(roomId, member.username).then((result) => {
                  if (!result.updated) return;
                  // 내 화면도 다시 받아온다 — 통보는 남에게 가는 것이고, 정본을 고친
                  // 나 자신은 여기서 갱신해야 인원수가 즉시 줄어든다.
                  refetchGroupState(roomId);
                  sendGroupStateChanged(roomId);
                });
              },
              // 실패하면 다시 시도할 수 있어야 한다. 성공하면 재조회 뒤 위 effect 가 푼다.
              () => {
                kicking.release(member.username, lock);
              },
            ),
          );
      },
    );
  };

  const memberActions = (member: GroupMember): AlertButton[] => {
    if (!canManage || member.username === me) return [];
    const buttons: AlertButton[] = [];
    // 강퇴는 **방장만**. 서버도 같은 규칙이라(`Only the owner can remove a member`)
    // 여기서 열어 두면 부방장이 눌렀을 때 403 만 본다. 강퇴가 상대 기기의 방을 지우는
    // 동작이 된 뒤로 그만한 권한을 방장 외에 주지 않는다.
    if (owner && member.role !== 'owner') {
      buttons.push({
        text: t('Remove', '내보내기'),
        style: 'destructive',
        onPress: () => onKick(member),
      });
    }
    if (owner && member.role === 'member') {
      buttons.push({
        text: t('Make Admin', '관리자로 지정'),
        // 받은 사람 화면이 자기 역할(`my_role`)을 다시 받게 알린다 — 안 그러면 부방장이 된
        // 사람에게 초대 버튼이 방을 다시 열거나 앱을 다시 켤 때까지 안 생긴다(2026-10-21
        // 실기기: 서버는 admin · 그 기기 캐시는 member). 위임과 같은 통보다.
        onPress: () =>
          grantAdmins.mutate(
            { usernames: [member.username] },
            { onSuccess: () => sendGroupStateChanged(roomId) },
          ),
      });
    }
    if (owner && member.role === 'admin') {
      buttons.push({
        text: t('Remove Admin', '관리자 해제'),
        onPress: () =>
          revokeAdmin.mutate(
            { username: member.username },
            { onSuccess: () => sendGroupStateChanged(roomId) },
          ),
      });
    }
    if (owner && member.role !== 'owner') {
      buttons.push({
        text: t('Transfer Ownership', '방장 넘기기'),
        onPress: () =>
          confirmDestructive(
            t,
            t(
              `Transfer ownership to ${member.nickname}? You will lose your owner permissions.`,
              `${member.nickname}님에게 방장을 넘길까요? 내 방장 권한은 사라져요.`,
            ),
            () =>
              transferOwner.mutate(
                { newOwnerUsername: member.username },
                {
                  onSuccess: () => {
                    // 남은 멤버들에게 "이 방 정보가 바뀌었다" 고 알린다 — 안 그러면
                    // 각자 방을 다시 열기 전까지 옛 방장을 계속 그린다.
                    sendGroupStateChanged(roomId);
                    // 위임한 사람은 **더 이상 방장이 아니다.** 방장 전용 화면(멤버
                    // 관리)에 그대로 두면 눌러도 전부 403 이 나는 버튼들만 남는다.
                    //
                    // ⚠️ `router.back()` 이 아니라 **대화를 새로 연다.** back 은
                    // 스택 깊이에 달려 있어서(설정 시트 → 그룹 정보 → …) 한 칸 뒤가
                    // 채팅방이라는 보장이 없다 — 실제로 설정 화면에 남았다.
                    // 예전엔 replace 였는데, 그룹 정보는 방 **위에** 쌓여 있어서 같은 방이
                    // 두 겹이 됐다(뒤로가기 → 같은 방 · 비밀방은 비밀번호를 또 물음).
                    // `openChatRoom` 은 [목록, 방] 하나로 끝낸다 (2026-10-21).
                    openChatRoom(conversationOpenRoute(roomId, isSecretGroupRoomId(roomId)));
                  },
                },
              ),
          ),
      });
    }
    return buttons;
  };

  /** 참여자 프로필 — 친구가 아니어도 열린다(말풍선 아바타와 같은 화면 · 같은 username 축). */
  const openProfile = (member: GroupMember) =>
    router.push({ pathname: '/friend/[friendId]', params: { friendId: member.username } });

  /**
   * 참여자 줄을 눌렀을 때 (2026-11-03): 관리할 것이 없으면 바로 프로필, 방장이면 메뉴 맨 위에
   * "프로필 보기" 를 얹는다 — 강퇴 · 임명 · 위임은 여전히 이 메뉴에만 있다.
   */
  const onMemberPress = (member: GroupMember) => {
    if (member.username === me) return;
    const buttons = memberActions(member);
    if (buttons.length === 0) {
      openProfile(member);
      return;
    }
    Alert.alert(member.nickname, undefined, [
      { text: t('View Profile', '프로필 보기'), onPress: () => openProfile(member) },
      ...buttons,
      { text: t('Cancel', '취소'), style: 'cancel' },
    ]);
  };

  // 제목은 목록·헤더와 **같은 순수 함수**로 뽑는다 — 방 이름이 없는 단톡방을 목록은
  // 참여자 나열로 보여 주는데 여기만 '단톡방' 으로 떨어뜨리면 같은 방이 화면마다
  // 다른 이름을 갖는다.
  const title =
    summary === undefined ? t('Group Chat', '단톡방') : toConversationRow(summary, me).title;
  // 서버 요약의 `member_count` 는 멤버 조회보다 오래된 값일 수 있다(강퇴 직후 등).
  // 실제 목록이 도착했으면 그쪽이 정본이다.
  const memberCount = members.length > 0 ? members.length : (summary?.member_count ?? 0);

  if (!isGroup) {
    return (
      <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="group-info-not-group">
        <View style={styles.emptyBox}>
          <Text style={styles.muted}>
            {t(
              'Group info is only available for group chats.',
              '그룹 정보는 단톡방에서만 볼 수 있어요.',
            )}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="group-info-root">
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.screenTitle}>Participants</Text>
        <View style={styles.groupHeader}>
          {/* 방 사진은 없다 — 친구 탭과 같은 픽셀 B 마크(Figma 82 · 모서리 7). */}
          <PixelAvatar online={false} showBadge={false} size={GROUP_AVATAR} />
          <Text style={styles.groupTitle} numberOfLines={1}>
            {title}
          </Text>
          {summary?.description ? (
            <Text style={styles.groupDesc}>{summary.description}</Text>
          ) : null}
          {canManage ? (
            <Pressable testID="group-edit-info" onPress={openInfoEdit} accessibilityRole="button">
              <Text style={styles.editLink}>{t('Edit Info', '정보 수정')}</Text>
            </Pressable>
          ) : null}
        </View>

        {/* 비밀 그룹에서 서버가 보는 것/못 보는 것. 이 경계를 말하지 않으면 사용자는
            "비밀" 이라는 이름만 보고 방 이름·멤버까지 서버가 모른다고 믿는다. */}
        {isSecretGroup ? (
          <Text testID="group-info-secret-note" style={styles.secretNote}>
            {t(
              "Even in a secret group, the group name and member list are stored on the server. The server can't see the content of your messages or attachments.",
              '비밀 그룹이어도 그룹 이름과 멤버 목록은 서버에 저장돼요. 메시지와 첨부 파일 내용은 서버가 볼 수 없어요.',
            )}
          </Text>
        ) : null}

        {/* 초대 링크는 방을 넓히는 액션이라 방장/부방장만. 서버도 같은 검사를 한다. */}
        {canManage ? (
          <Pressable
            testID="group-invite"
            onPress={() => router.push(inviteShareRoute(roomId))}
            style={styles.linkCard}
            accessibilityRole="button"
          >
            <Text style={styles.linkCardText}>{t('Create Invite Link', '초대 링크 만들기')}</Text>
            {/* `›` 글리프였다 — 손으로 그린 세트(`ui-icons.tsx`)에 chevronRight 가
                없어서였는데, 글리프는 폰트마다 두께·세로 위치가 달라 왼쪽 텍스트와
                베이스라인이 안 맞았다. 이제 lucide 보충 세트가 그 자리를 채운다. */}
            <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
          </Pressable>
        ) : null}

        <View style={styles.divider} />
        <View style={styles.countRow}>
          <Text style={styles.countText} testID="group-member-count">
            <Text style={styles.countNumber}>{memberCount}</Text>
            {t(memberCount === 1 ? ' member' : ' members', '명')}
          </Text>
          {/* 방장만 사람을 더 부른다(2026-11-03 사용자 지시) — Figma 의 이 줄 오른쪽 빈 자리.
              누르면 Invite Members 화면(Figma 3593:40379)에서 여러 명을 고른다. */}
          {owner ? (
            <Pressable
              testID="group-invite-members"
              onPress={() => router.push(inviteMembersRoute(roomId))}
              accessibilityRole="button"
              hitSlop={8}
              style={styles.inviteButton}
            >
              <UiIcon name="plus" size={20} color={dsColor.primary.p300} />
              <Text style={styles.inviteText}>{t('Invite Members', '멤버 초대')}</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.section}>
          {membersQuery.isError ? (
            <Text testID="group-members-error" style={styles.error}>
              {t("Couldn't load the member list.", '멤버 목록을 불러오지 못했어요.')}
            </Text>
          ) : null}
          {members.map((member) => {
            const badge = roleLabel(member.role);
            // 내 줄만 누를 수 없다(나가기는 설정 시트의 단일 seam). 남의 줄은 프로필 · 관리 메뉴.
            const isMe = member.username === me;
            const manageable = memberActions(member).length > 0;
            return (
              <Pressable
                key={member.username}
                testID={`member-${member.username}`}
                onPress={() => onMemberPress(member)}
                disabled={isMe}
                accessibilityRole={isMe ? 'text' : 'button'}
                {...(!isMe && {
                  accessibilityHint: manageable
                    ? t(
                        'Opens the profile, role and remove menu',
                        '프로필 · 역할 · 내보내기 메뉴를 열어요',
                      )
                    : t('Opens the profile', '프로필을 열어요'),
                })}
                style={styles.memberRow}
              >
                {/* 친구 탭과 같은 아바타 — 사진이 없으면 픽셀 B 마크. 사진은 친구 여부와 상관없이
                    명부가 싣고 온다. 접속 배지는 그리지 않는다 — 명부에 접속 상태가 없어 모두
                    "오프라인" 회색으로 거짓말하게 된다. */}
                <PixelAvatar
                  imageUri={resolveProfileImageUri(member.profile_image_url ?? null)}
                  online={false}
                  showBadge={false}
                  imageTestID={`member-avatar-image-${member.username}`}
                  imageAccessibilityLabel={t(
                    `${member.nickname} profile photo`,
                    `${member.nickname} 프로필 사진`,
                  )}
                />
                <View style={styles.memberText}>
                  <Text style={styles.memberName} numberOfLines={1}>
                    {member.nickname}
                    {member.username === me ? ' (ME)' : ''}
                  </Text>
                  {/* ⚠️ `member.username` 을 그대로 찍지 마라 — 그건 서버가 발급한
                      난수(`uxe99po2s1p6x`)고, 사용자가 보는 것은 handle 이다.
                      멤버 명부 → 친구 캐시 → username 순으로 떨어진다(`useRoomHandle`).
                      친구 캐시를 한 겹 더 보는 이유는 그 훅 주석 참조. */}
                  <Text style={styles.memberHandle} numberOfLines={1}>
                    @{resolveHandle(member.username)}
                  </Text>
                </View>
                {/* Figma: 방장은 라임 왕관. 부방장은 그림이 없어 글자 배지로 남긴다. */}
                {member.role === 'owner' ? (
                  <View
                    testID={`member-badge-${member.username}`}
                    accessible
                    accessibilityLabel={badge}
                  >
                    <CrownIcon color={dsColor.primary.p300} />
                  </View>
                ) : badge ? (
                  <Text testID={`member-badge-${member.username}`} style={styles.roleBadge}>
                    {badge}
                  </Text>
                ) : null}
                {/* 친구가 아닌 참여자는 여기서 바로 추가 · 수락(프로필 화면과 같은 규칙). */}
                {member.username !== me ? (
                  <MemberAddFriendButton
                    username={member.username}
                    name={member.nickname || member.username}
                  />
                ) : null}
                {/* 강퇴는 **보이는 버튼**이어야 한다. 예전엔 행을 눌러야 나오는 Alert
                    메뉴 안에만 있어서, 방장조차 그런 기능이 있는 줄 몰랐다(위임도 같은
                    이유로 안 보였다). 메뉴는 그대로 두고 — 위임·부방장은 거기 남는다 —
                    가장 자주 쓰는 강퇴만 밖으로 꺼낸다.
                    ⚠️ 행 전체가 Pressable 이라 이 버튼의 탭이 위로 새면 메뉴가 같이
                    뜬다. Pressable 을 겹쳐 두면 안쪽이 먼저 먹으므로 그대로 두되,
                    자리를 오른쪽 끝으로 떼어 오조작을 줄인다. */}
                {owner && member.role !== 'owner' && member.username !== me ? (
                  <Pressable
                    testID={`kick-${member.username}`}
                    onPress={() => onKick(member)}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      `Remove ${member.nickname || member.username}`,
                      `${member.nickname || member.username} 내보내기`,
                    )}
                    style={styles.kickButton}
                  >
                    <Text style={styles.kickButtonText}>{t('Remove', '내보내기')}</Text>
                  </Pressable>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>

      <Modal
        visible={editing !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setEditing(null)}
      >
        <View
          style={[styles.modalBackdrop, { paddingBottom: keyboardLift }]}
          testID="edit-info-backdrop"
        >
          {/* Figma `Edit Info` 모달(3630:25460, 2026-11-03): 폭 360 · 안쪽 20 × 24 · 모서리 4 ·
              제목 Michroma 22 + 닫기 X · 칸 이름 M 18(필수는 라임 *) · 칸 Neutral 600 · 버튼 두 개. */}
          <View style={styles.modalCard}>
            {editing === 'info' ? (
              <>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle} numberOfLines={1}>
                    Edit Info
                  </Text>
                  <Pressable
                    testID="edit-info-close"
                    onPress={() => setEditing(null)}
                    accessibilityRole="button"
                    accessibilityLabel={t('Close', '닫기')}
                    hitSlop={10}
                  >
                    <CloseIcon color={dsColor.neutral.n300} />
                  </Pressable>
                </View>
                <View style={styles.modalFields}>
                  <View style={styles.modalField}>
                    <View style={styles.modalLabelRow}>
                      <Text style={styles.modalLabel}>{t('Group Name', '그룹 이름')}</Text>
                      <Text style={styles.modalRequired}>*</Text>
                    </View>
                    <TextInput
                      testID="edit-title"
                      style={styles.modalInput}
                      value={draftTitle}
                      onChangeText={(v) => setDraftTitle(v.slice(0, TITLE_MAX))}
                      placeholder={t('Enter your group name', '그룹 이름을 입력하세요')}
                      placeholderTextColor={dsColor.neutral.n400}
                      maxLength={TITLE_MAX}
                      cursorColor={dsColor.primary.p300}
                      selectionColor={dsColor.primary.p300}
                    />
                  </View>
                  <View style={styles.modalField}>
                    <Text style={styles.modalLabel}>{t('Description', '설명')}</Text>
                    <TextInput
                      testID="edit-desc"
                      style={[
                        styles.modalInput,
                        styles.modalMultiline,
                        keyboardLift > 0 && styles.modalMultilineKeyboard,
                      ]}
                      value={draftDesc}
                      onChangeText={setDraftDesc}
                      placeholder={t('Enter your description', '설명을 입력하세요')}
                      placeholderTextColor={dsColor.neutral.n400}
                      maxLength={DESC_MAX}
                      multiline
                      cursorColor={dsColor.primary.p300}
                      selectionColor={dsColor.primary.p300}
                    />
                    <Text style={styles.modalHint}>
                      {t(`Up to ${DESC_MAX} characters`, `${DESC_MAX}자 이내`)}
                    </Text>
                  </View>
                </View>
                <View style={styles.modalActions}>
                  <Pressable
                    onPress={() => setEditing(null)}
                    accessibilityRole="button"
                    style={[styles.modalButton, styles.modalButtonCancel]}
                  >
                    <Text style={[styles.modalButtonText, styles.modalCancel]} numberOfLines={1}>
                      {t('Cancel', '취소')}
                    </Text>
                  </Pressable>
                  <Pressable
                    testID="edit-info-save"
                    onPress={submitInfo}
                    disabled={!canSaveInfo}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: !canSaveInfo }}
                    style={[
                      styles.modalButton,
                      canSaveInfo ? styles.modalButtonSave : styles.modalButtonSaveDisabled,
                    ]}
                  >
                    <Text style={[styles.modalButtonText, styles.modalSave]} numberOfLines={1}>
                      {t('Edit', '수정')}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

/** 서버 `UpdateGroupInfoPayload.title` 은 255자까지 받지만 방 만들기 화면이 30자다. */
const TITLE_MAX = 30;

/** 설명 길이 — Figma 안내 문구 "under 200 characters". 서버는 2000자까지 받는다. */
const DESC_MAX = 200;

/** 방 사진 자리 — Figma 82. */
const GROUP_AVATAR = 82;

/**
 * 설명 칸 높이. 평소는 Figma 그대로 146(칸 묶음 209 − 이름 24 − 사이 8 × 2 − 안내 한 줄 22.4).
 *
 * 자판이 올라와 있는 동안은 3줄(줄 25 × 3 + 위아래 14 × 2 = 103)로 줄인다. 창은 자판 위 영역의
 * 가운데에 서는데(`keyboardLift`), 자판 위 영역은 작은 화면에서 400pt 남짓이라 146 그대로면 창이
 * 위아래로 넘쳐 포커스된 칸은 화면 위로, 취소 · 수정은 자판 뒤로 숨는다(2026-10-29 리뷰 S6-1).
 * 넘친 설명은 칸 안에서 스크롤된다.
 */
const DESC_HEIGHT = 146;
const DESC_KEYBOARD_HEIGHT = 25 * 3 + 14 * 2;

/** 강퇴 잠금의 상한 — 이보다 오래 걸린 요청은 걸린 것으로 보고 다시 누를 수 있게 한다. */
const KICK_LOCK_MAX_MS = 30_000;

/**
 * 강퇴가 진행 중인 멤버 집합. 동기 빗장이라 ref 에 두되, 렌더 중에 호출되는 `memberActions`
 * 가 이 함수들을 품고 있으므로 ref 를 직접 만지지 않게 이벤트에서만 쓰는 메서드로 감싼다.
 */
function useKickLocks() {
  // 사람별 잠금 + 그 잠금을 저절로 푸는 타이머.
  const locks = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const current = locks.current;
    return () => {
      current.forEach((timer) => clearTimeout(timer));
      current.clear();
    };
  }, []);
  return useMemo(() => {
    /** `token` 을 주면 그 잠금일 때만 푼다 — 30초 뒤 저절로 풀린 다음 다시 건 잠금을, 늦게 온
     *  첫 요청의 실패가 지우지 않게 한다. */
    const release = (username: string, token?: ReturnType<typeof setTimeout>) => {
      const timer = locks.current.get(username);
      if (token !== undefined && timer !== token) return;
      if (timer !== undefined) clearTimeout(timer);
      locks.current.delete(username);
    };
    return {
      has: (username: string) => locks.current.has(username),
      /** 잠그고, 이 잠금의 표식(token)을 돌려준다. */
      add: (username: string) => {
        release(username);
        // 신호나 DELETE 가 응답 없이 걸리면(fetch 타임아웃이 없다) 화면을 나갈 때까지 다시
        // 누를 수 없게 된다 — 충분히 기다린 뒤에는 저절로 푼다.
        const token = setTimeout(() => {
          if (locks.current.get(username) === token) locks.current.delete(username);
        }, KICK_LOCK_MAX_MS);
        locks.current.set(username, token);
        return token;
      },
      release,
      /** 목록에서 빠진 사람(강퇴 성공 → 재조회 완료)의 잠금을 푼다. 다시 초대되면 또 강퇴할 수 있다. */
      keepOnly: (alive: (username: string) => boolean) => {
        [...locks.current.keys()].forEach((username) => {
          if (!alive(username)) release(username);
        });
      },
    };
  }, []);
}

/** 되돌릴 수 없는 액션 앞의 2단계 확인. */
function confirmDestructive(t: Translate, message: string, onConfirm: () => void) {
  Alert.alert(t('Confirm', '확인'), message, [
    { text: t('Cancel', '취소'), style: 'cancel' },
    { text: t('Confirm', '확인'), style: 'destructive', onPress: onConfirm },
  ]);
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  // 파괴적 동작 — 테두리만 있는 경고색이라 시선을 먼저 끌지 않으면서도 찾을 수 있다
  // (친구 삭제 버튼과 같은 규칙).
  kickButton: {
    marginLeft: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: dsColor.accent.red.a500,
  },
  kickButtonText: { color: dsColor.accent.red.a500, fontSize: 13, fontFamily: fontFamily.semibold },
  /**
   * Figma 참여자 화면(3630:25817, 2026-11-03). 창 제목은 Michroma 44 라임(다른 창 제목과
   * 같은 규칙) · 안쪽 20.
   */
  // 뒤로가기 버튼은 두지 않는다(2026-11-03 사용자 지시) — iOS 는 왼쪽 끝 밀기, 안드로이드는
  // 시스템 뒤로가기로 돌아간다. 그래서 제목이 상태바 바로 아래 안쪽 20 에서 시작한다.
  screenTitle: {
    paddingTop: 20,
    paddingHorizontal: 20,
    paddingBottom: 20,
    color: dsColor.primary.p300,
    fontSize: 44,
    lineHeight: 44 * 1.4,
    fontFamily: fontFamily.display,
  },
  scroll: { paddingBottom: 40 },
  emptyBox: { padding: 24 },
  // 방 정보: 위아래 24 · 좌우 20 · 사진과 이름 사이 16.
  groupHeader: { alignItems: 'center', paddingVertical: 24, paddingHorizontal: 20, gap: 16 },
  groupTitle: {
    ...dsType.ko.titleStrong18,
    fontSize: 20,
    lineHeight: 28,
    color: dsColor.neutral.n200,
  },
  // 구분선: 16 칸 가운데 0.5 · 좌우 16 · Neutral 500.
  divider: {
    marginHorizontal: 16,
    marginVertical: 7.75,
    height: 0.5,
    backgroundColor: dsColor.neutral.n500,
  },
  // "{n} members" 줄 — 높이 54 · 좌우 20 · SB 18 숫자 + M 18 글자.
  countRow: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
  inviteButton: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  inviteText: { ...dsType.ko.bodyMedium16, color: dsColor.primary.p300 },
  countText: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n0 },
  countNumber: { fontFamily: dsType.ko.titleStrong18.fontFamily },
  groupDesc: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    textAlign: 'center',
    marginTop: 4,
  },
  editLink: {
    color: redesignColors.onDarkAccent,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
    marginTop: 6,
  },
  secretNote: {
    marginHorizontal: 20,
    marginBottom: 4,
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  section: {},
  sectionHeadRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
  muted: { color: redesignColors.onDarkSecondary, fontSize: 13 },
  error: { color: dsColor.accent.red.a500, fontSize: 13, paddingHorizontal: 20 },
  linkCard: {
    marginHorizontal: 20,
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.surface,
  },
  linkCardText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  settingText: { flex: 1, gap: 2 },
  settingLabel: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.medium,
  },
  // 멤버 줄 — 좌우 20 · 위아래 14 · 사이 12 · 이름 SB 20 Neutral 200 · @handle R 16 Neutral 300.
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  memberText: { flex: 1 },
  memberName: {
    fontFamily: dsType.ko.titleStrong18.fontFamily,
    fontSize: 20,
    lineHeight: 28,
    color: dsColor.neutral.n200,
  },
  memberHandle: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n300 },
  roleBadge: {
    ...dsType.ko.bodyMedium14,
    color: dsColor.primary.p300,
    borderWidth: 1,
    borderColor: dsColor.primary.p300,
    borderRadius: 4,
    paddingHorizontal: 6,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: dsColor.neutral.n700,
    borderRadius: 4,
    paddingHorizontal: 20,
    paddingVertical: 24,
    gap: 24,
    boxShadow: '0 4px 10px rgba(0,0,0,0.05)',
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  modalTitle: {
    flex: 1,
    color: dsColor.neutral.n0,
    fontSize: 22,
    lineHeight: 22 * 1.4,
    fontFamily: fontFamily.display,
  },
  modalFields: { gap: 28 },
  modalField: { gap: 8 },
  modalLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  modalLabel: { ...dsType.ko.titleMedium18, color: dsColor.neutral.n0 },
  modalRequired: { ...dsType.ko.titleMedium18, color: dsColor.primary.p300 },
  modalInput: {
    ...dsType.ko.titleMedium18,
    color: dsColor.neutral.n200,
    backgroundColor: dsColor.neutral.n600,
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  modalMultiline: { minHeight: DESC_HEIGHT, maxHeight: DESC_HEIGHT, textAlignVertical: 'top' },
  modalMultilineKeyboard: { minHeight: DESC_KEYBOARD_HEIGHT, maxHeight: DESC_KEYBOARD_HEIGHT },
  modalHint: { ...dsType.ko.bodyRegular16, color: dsColor.neutral.n300 },
  modalActions: { flexDirection: 'row', gap: 12 },
  modalButton: {
    flex: 1,
    paddingHorizontal: 8,
    paddingVertical: 14,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalButtonCancel: { backgroundColor: dsColor.neutral.n600 },
  modalButtonSave: { backgroundColor: dsColor.primary.p300 },
  modalButtonSaveDisabled: { backgroundColor: dsColor.neutral.n400 },
  modalButtonText: { ...dsType.ko.titleStrong18 },
  modalCancel: { color: dsColor.neutral.n200 },
  modalSave: { color: dsColor.neutral.n800 },
  modalDanger: { color: dsColor.accent.red.a500 },
});
