import { useQueryClient } from '@tanstack/react-query';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { LimeToggle } from '@/components/lime-toggle';
import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { useSheetActionLaunch } from '@/components/use-sheet-action-launch';
import { DsSheetButton, DsSheetFooter } from '@/components/ds';
import { useT, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';

import { useNotificationMuteStore } from '@/features/notifications/notification-mute-store';
import { leaveConversation } from '../leave-conversation';
import { useConversations } from '@/api/hooks/useConversations';
import { useAuthStore } from '@/store/auth-store';
import { allowNavigate, hrefKey } from '@/lib/navigate-once';
import { LimeRoomSettings } from '@/features/assistant/settings/lime-room-settings';

import { useModuleGateSwitchUsable } from '@/features/module/option-b/module-registration-history';

import { moduleGateOn, useModuleGateRoomStore } from '../module-gate-room-store';
import { useTapToRevealStore } from '../tap-to-reveal-store';
import {
  DESTRUCTIVE_KIND,
  destructiveConfirmCopy,
  executeDestructiveAction,
  resolveDestructiveActions,
  type DestructiveAction,
} from '../secret-destructive-model';

import {
  blastSecretConversation,
  canBlastConversation,
  type BlastSecretConversationResult,
} from '../secret-blast';
import { groupAddFriendsRoute } from '../creation-funnel';
import { canManageGroup, isGroupRoomId, isSecretGroupRoomId } from '../group-model';
import { groupInfoRoute, inviteMembersRoute } from '../group-routes';
import {
  cachedGroupInvitePublic,
  cachedGroupPeer,
  cachedMutualFriend,
  loadGroupPeer,
  loadMutualFriend,
} from '../secret-mutual-gate';
import { purgeSecretRoomLocal } from '../secret-room-purge';
import { SecretPinSection } from './secret-pin-section';
import { dsColor, dsSheet } from '@/theme/design-system';

/** 설정 시트의 "내 메시지 잠금" 줄 — 상태와 토글은 스레드가 갖고 시트는 그리기만 한다. */
interface MyMessageLockSetting {
  on: boolean;
  onToggle: () => void;
}

interface ConversationSettingsSheetProps {
  roomId: string;
  isSecretRoom: boolean;
  /**
   * `GET /conversations/{id}/secret-key-meta` 를 부를 가치가 있는가.
   *
   * P2-CD Step 1 에서 비밀 1:1 의 서버 방이 사라지며 이 경로는 410 Gone 이 됐고,
   * **P2-E 에서 비밀 그룹까지 SecretConversationKey 를 버렸다** (GKEK + K_author
   * 재봉인으로 재설계). 즉 지금 이 조회가 200 을 받는 곳은 없다.
   *
   * 그런데 기본값이 true 로 남아 비밀 그룹 설정을 열 때마다 죽는 조회가 나갔다
   * (2026-08-06 실기기 · 서버 로그에 410 반복). 재설계가 끝난 뒤 이 플래그의
   * 기본값을 안 따라간 자리다 — 남은 호출부를 정리하면 이 prop 자체를 없앤다.
   *
   * false 면 방장 배지/폭파 라인을 그리지 않고 나가기 버튼만 노출한다.
   */
  hasSecretKeyMeta?: boolean;
  /**
   * 1:1 상대 username. 비밀 1:1 은 `roomId` 가 방 id(`sd_…`)라 상대를 되꺼낼 수
   * 없는데, 폭파 권한 판정(방 id 도출)과 peer 축 신호 라우팅이 둘 다 상대 이름을
   * 요구한다. 그룹/일반방은 안 넘겨도 된다.
   */
  peerUserId?: string;
  /**
   * "내 메시지 잠금"(2026-11-05 상단바에서 옮겨 옴). **넘긴 방에서만** 줄이 그려진다 —
   * 비밀방에만 있는 개념이라 일반방 스레드는 넘기지 않는다.
   *
   * 다른 설정과 달리 스레드가 값을 쥔다. 1:1 은 서버 조회 · 낙관적 토글 · 실패 시 되돌림이
   * `useCopresenceSetting` 에 있고, 방을 나갈 때의 회수 신호도 스레드의 재실 로직이 이
   * 값을 읽기 때문이다. 시트는 닫히면 사라지니 거기로 옮기면 안 된다.
   */
  myMessageLock?: MyMessageLockSetting;
  /**
   * 파일 모아보기를 연다 — 넘긴 방에서만 줄이 보인다. 모아보기는 스레드 안의 모달이라(비밀방
   * 관문 안에 남아야 한다) 시트는 진입만 맡는다(`ChatFilesModal` 주석).
   */
  onOpenFiles?: () => void;
  onClose: () => void;
}

/**
 * 채팅 설정 시트 — 네 방 유형(정상 1:1 · 정상 그룹 · 비밀 1:1 · 비밀 그룹)이 공유한다.
 *
 * 구성은 위에서부터 참여자 · 친구 추가(1:1 만) → 설정 셋(알림 · 눌러서 보기 · 화면잠금) →
 * 나가기/폭파다. 설정 셋은 전부 로컬 스토어라 서버 왕복이 없다 — 예전엔 여기서
 * `GET /conversations/{id}/policy` 를 불렀고, 그 자원이 일반 그룹에만 남아 있어
 * 방 유형별로 폼이 갈렸다(자세한 경위는 `SettingsForm` 주석).
 */
export function ConversationSettingsSheet({
  roomId,
  isSecretRoom,
  hasSecretKeyMeta = true,
  peerUserId,
  myMessageLock,
  onOpenFiles,
  onClose,
}: ConversationSettingsSheetProps) {
  const t = useT();
  // 파일 모아보기는 **두 번째 RN Modal** 이다. iOS 는 시트 모달이 내려가는 중에 다른 모달을
  // present 하면 조용히 버린다(`useSheetActionLaunch`). 그런데 스레드는 `onClose` 를 받는 순간
  // 이 시트를 언마운트하므로 시트의 `onDismiss` 를 기다릴 수 없다. 그래서 이 줄만은 시트를
  // 먼저 **숨기고**(`visible=false` → 내려간 뒤 모달 해제 → `onDismiss`) 그다음에 닫고 연다.
  // Android 는 기다릴 이유가 없어 훅이 그 자리에서 실행한다.
  const [hiding, setHiding] = useState(false);
  const { launch, onDismissed } = useSheetActionLaunch();
  const openFiles =
    onOpenFiles === undefined
      ? undefined
      : () =>
          launch(
            () => setHiding(true),
            () => {
              onClose();
              onOpenFiles();
            },
          );
  // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임). 닫기 버튼 · 바깥 탭 ·
  // 드래그는 `close`(내려간 뒤 onClose), 다른 화면으로 옮겨 가는 줄들은 `onClose` 를 바로
  // 부른다 — 기다리면 안드로이드에서 새 화면이 시트 뒤에 깔린다.
  return (
    <BottomSheetModal
      visible={!hiding}
      onClose={onClose}
      // iOS 전용 — 모아보기 열기를 시트 모달이 완전히 사라진 뒤로 미룬다(위 주석).
      onDismiss={onDismissed}
      sheetWrapStyle={isSecretRoom ? styles.sheetWrapSecret : styles.sheetWrap}
      backdropTestID="settings-sheet-backdrop"
    >
      {({ close, pan }) => (
        <View style={styles.card}>
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false} testID="settings-sheet-handle">
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <View style={styles.contents}>
            <Text style={styles.title}>Chat Settings</Text>
            {/* 2026-09-28 목업 순서: Participants → Chat Password → Notifications →
          Tap to View → Leave Chat → Cancel. 참여자 줄은 스크롤 밖 · 제목 바로 아래에
          둔다 — 토글 목록 안에 넣으면 첫 화면에서 안 보여, 정책 토글이 그랬듯 아무도
          찾지 못한다. */}
            <ConversationPeopleRow
              roomId={roomId}
              isSecretRoom={isSecretRoom}
              peerUserId={peerUserId}
              onClose={onClose}
            />
            {isGroupRoomId(roomId) ? (
              <ConversationInviteRow
                roomId={roomId}
                isSecretRoom={isSecretRoom}
                onClose={onClose}
              />
            ) : (
              <ConversationAddFriendRow
                roomId={roomId}
                isSecretRoom={isSecretRoom}
                peerUserId={peerUserId}
                onClose={onClose}
              />
            )}
            {openFiles !== undefined ? <ConversationFilesRow onPress={openFiles} /> : null}
            <SettingsForm
              roomId={roomId}
              isSecretRoom={isSecretRoom}
              myMessageLock={myMessageLock}
              onClose={onClose}
            />
            <DestructiveSection
              roomId={roomId}
              isSecretRoom={isSecretRoom}
              hasSecretKeyMeta={hasSecretKeyMeta}
              peerUserId={peerUserId}
              onClose={onClose}
            />
          </View>
          {/* 저장 버튼이 아니라 닫기다 — 설정은 토글하는 순간 저장된다(SettingsForm 주석).
          testID 는 예전 "완료" 버튼 것을 그대로 쓴다(settings-apply-on-toggle.test). */}
          <DsSheetFooter>
            <DsSheetButton
              testID="settings-done"
              label={t('Cancel', '취소')}
              onPress={() => close()}
            />
          </DsSheetFooter>
        </View>
      )}
    </BottomSheetModal>
  );
}

/**
 * 1:1 방의 상대 id. 비어 있으면 상대를 모른다.
 *
 * 1:1 은 방 id 축이 곧 상대다(P2-CD 이후 일반 1:1 은 roomId ≡ 상대 username). 비밀 1:1 만 방 id 가
 * 해시라 상대를 역산할 수 없어 prop 에 의존한다.
 */
function directPeerId(roomId: string, isSecretRoom: boolean, peerUserId?: string): string {
  return (peerUserId ?? '').trim() || (isSecretRoom ? '' : roomId);
}

/**
 * 단톡방 정보 화면(`/group/[conversationId]`)으로 가는 **유일한 진입점**.
 *
 * 왜 여기인가 — 헤더가 아니라 설정 시트인 이유:
 *   `ChatRoomHeader` 는 일반 1:1 · 일반 그룹 · 비밀 그룹 세 화면이 공유한다. 거기에
 *   액션 슬롯을 새로 뚫으면 그 세 방의 상단바가 전부 바뀐다(`normal-group-thread-
 *   e2ee.tsx` 의 멤버 초대 주석이 같은 이유로 헤더를 피해 입력창을 골랐다). 설정
 *   시트는 이미 네 방 유형 전부에서 톱니 하나로 열리고, 방 단위 설정이 모이는
 *   자리라 "방 정보" 가 여기 있는 것이 사용자 기대에도 맞는다.
 *
 * 일반 그룹(`g_`)과 비밀 그룹(`sg_`) **양쪽**에서 보인다 — 비밀 그룹도 서버에
 * 방·멤버·공지가 있고 같은 REST 를 탄다(`isSecretGroupRoomId` 주석 참조). 다만
 * 그 경계를 시트에서 한 줄로 미리 말해 준다: 방 이름과 공지는 서버가 본다.
 *
 * ## 1:1 에서는 무엇을 가리키나
 *
 * 상대가 한 명뿐이라 "명단" 화면은 의미가 없다. 그래서 **상대 프로필**
 * (`/friend/[friendId]`)로 보낸다 — 그 화면은 이미 있고 친구 관계가 아니어도 열린다
 * (서버 `GET /friends/{id}` 가 username 존재만 본다).
 *
 * 상대를 못 풀면(peerUserId 가 비면) **아무것도 그리지 않는다**. `sd_<hex64>` 를
 * friendId 로 넘기면 프로필 화면이 404 를 그린다 — 침묵이 낫다.
 *
 * ⚠️ 여기에 조회 훅(useQuery)을 넣지 마라. 이 시트를 렌더하는 스위트 여럿이
 * `QueryClientProvider` 를 안 씌운다. 프로필 조회는 **도착 화면**이 갖고 있다.
 */
function ConversationPeopleRow({
  roomId,
  isSecretRoom,
  peerUserId,
  onClose,
}: {
  roomId: string;
  isSecretRoom: boolean;
  peerUserId?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useT();
  const isGroup = isGroupRoomId(roomId);
  const friendId = directPeerId(roomId, isSecretRoom, peerUserId);
  if (!isGroup && friendId.length === 0) return null;
  return (
    <View>
      <Pressable
        // ⚠️ testID 를 바꾸지 마라 — 진입점이 지워졌다 되살아난 사고를 이 id 로 지킨다
        // (settings-group-entry.test.tsx).
        testID={isGroup ? 'settings-group-info' : 'settings-people-profile'}
        accessibilityRole="button"
        onPress={() => {
          // 모달 위에 화면을 push 하면 안드로이드에서 새 화면이 시트 뒤에 깔린다 —
          // 먼저 닫고 나서 이동한다(같은 파일의 `exitRoom` 과 같은 순서).
          onClose();
          if (isGroup) router.push(groupInfoRoute(roomId));
          else router.push({ pathname: '/friend/[friendId]', params: { friendId } });
        }}
        style={styles.groupRow}
      >
        <View style={styles.rowText}>
          <Text style={styles.rowLabel}>{t('Participants', '참여자')}</Text>
          <Text style={styles.rowDescription}>
            {t('View participants’ profiles', '참여자 프로필 보기')}
          </Text>
        </View>
        <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkMuted} />
      </Pressable>
      {isSecretGroupRoomId(roomId) ? (
        <Text testID="settings-group-secret-note" style={styles.note}>
          {t(
            'The group name and notices are stored on the server. Only messages stay unreadable to it.',
            '단톡방 이름과 공지는 서버에 저장돼요. 서버가 읽을 수 없는 건 메시지뿐이에요.',
          )}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * 1:1 방의 `친구 추가` — 친구를 더해 새 단체방을 만든다(카카오톡의 1:1 초대와 같다). 원래 방은
 * 그대로 남는다. 일반 1:1 · 비밀 1:1 에서만 보이고, 상대를 모르거나 나와의 방이면 안 그린다.
 *
 * 비밀 1:1 은 서로 추가한 친구만 함께할 수 있다. 일반 1:1 은 서버가 `group_invite_public` 을 알리면
 * 내가 추가한 공개 계정도 함께할 수 있다(2026-11-05 · 그 밖은 서버 403). 상대가 그렇지 않으면 **줄은
 * 그대로 두고** 누를 때 이유를 알린다 — 숨기면 왜 없는지 알 길이 없다. 판정은 누르는 순간의 목록이다.
 *
 * ⚠️ 조회 훅을 넣지 마라(`ConversationPeopleRow` 주석). 전역 쿼리 캐시를 직접 읽는
 * `secret-mutual-gate` 로 판정한다.
 */
function ConversationAddFriendRow({
  roomId,
  isSecretRoom,
  peerUserId,
  onClose,
}: {
  roomId: string;
  isSecretRoom: boolean;
  peerUserId?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useT();
  const myUsername = useAuthStore((s) => s.username);
  /** 친구 목록을 받는 동안 다시 누르면 무시한다 — 기다림이 연타 가드(0.8초)보다 길 수 있다. */
  const checkingRef = useRef(false);
  /** 친구 목록을 받는 사이 시트를 닫았으면 뒤늦게 이동하거나 알림을 띄우지 않는다. */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (isGroupRoomId(roomId)) return null;
  const friendId = directPeerId(roomId, isSecretRoom, peerUserId);
  if (friendId.length === 0 || friendId.toLowerCase() === myUsername.toLowerCase()) return null;

  const route = groupAddFriendsRoute(friendId, isSecretRoom);

  const proceed = (eligible: boolean | null) => {
    if (eligible === true) {
      // 모달 위에 화면을 push 하면 안드로이드에서 새 화면이 시트 뒤에 깔린다 — 먼저 닫는다.
      onClose();
      router.push(route);
      return;
    }
    if (eligible === false) {
      Alert.alert(
        t("Can't create a group chat", '단체방을 만들 수 없어요'),
        !isSecretRoom && cachedGroupInvitePublic()
          ? t(
              'Only friends who added each other or public accounts can be in a group chat.',
              '서로 추가한 친구나 공개 계정만 단체방에 함께할 수 있어요.',
            )
          : t(
              'Only friends who added each other can be in a group chat. Add each other first, then try again.',
              '단체방에는 서로 추가한 친구만 함께할 수 있어요. 서로 친구가 된 뒤에 다시 시도해 주세요.',
            ),
      );
      return;
    }
    // 친구 목록을 못 받았다. 여기서 들여보내면 고를 사람이 없는 화면만 나온다.
    Alert.alert(
      t("Can't check your friends", '친구 목록을 확인하지 못했어요'),
      t('Please try again in a moment.', '잠시 후 다시 시도해 주세요.'),
    );
  };

  const onPress = () => {
    if (checkingRef.current || !allowNavigate(hrefKey(route))) return;
    const cached = isSecretRoom ? cachedMutualFriend(friendId) : cachedGroupPeer(friendId);
    if (cached !== null) {
      proceed(cached);
      return;
    }
    checkingRef.current = true;
    void (isSecretRoom ? loadMutualFriend(friendId) : loadGroupPeer(friendId)).then((loaded) => {
      checkingRef.current = false;
      if (mountedRef.current) proceed(loaded);
    });
  };

  return (
    <Pressable
      testID="settings-add-friend"
      accessibilityRole="button"
      onPress={onPress}
      style={styles.groupRow}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{t('Add Friends', '친구 추가')}</Text>
        <Text style={styles.rowDescription}>
          {t('Add friends to start a group chat', '친구를 더해 단체방을 만들어요')}
        </Text>
      </View>
      <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkMuted} />
    </Pressable>
  );
}

/**
 * 단체방 `친구 추가` — 목록에서 친구를 골라 초대를 보낸다(`Invite Members`). 입력창 초대 버튼과 같은
 * 규칙이다: 일반 단톡은 멤버 누구나, 비밀 단톡은 방장 · 부방장만(서버도 같은 검사를 한다).
 */
function ConversationInviteRow({
  roomId,
  isSecretRoom,
  onClose,
}: {
  roomId: string;
  isSecretRoom: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useT();
  const myUsername = useAuthStore((s) => s.username);
  const conversations = useConversations();
  const summary = conversations.data?.find((c) => c.conversation_id === roomId);
  const owned = summary?.owner_username?.toLowerCase() === myUsername.toLowerCase();
  const canInvite =
    !isSecretRoom || (summary?.my_role != null ? canManageGroup(summary.my_role) : owned);
  if (!canInvite) return null;
  return (
    <Pressable
      testID="settings-invite-friends"
      accessibilityRole="button"
      onPress={() => {
        // 모달 위에 화면을 push 하면 안드로이드에서 새 화면이 시트 뒤에 깔린다 — 먼저 닫는다.
        onClose();
        router.push(inviteMembersRoute(roomId));
      }}
      style={styles.groupRow}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{t('Add Friends', '친구 추가')}</Text>
        <Text style={styles.rowDescription}>
          {t('Choose friends to invite to this chat', '친구를 골라 이 방에 초대해요')}
        </Text>
      </View>
      <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkMuted} />
    </Pressable>
  );
}

/**
 * 파일 모아보기 진입 — 참여자 · 친구 추가 줄 아래, 같은 모양(라벨 + 설명 + 꺾쇠).
 *
 * 누르면 시트를 **먼저 닫고** 모아보기를 연다 — 순서와 iOS 대기는 `ConversationSettingsSheet`
 * 의 `openFiles` 가 맡는다.
 */
function ConversationFilesRow({ onPress }: { onPress: () => void }) {
  const t = useT();
  return (
    <Pressable
      testID="settings-files"
      accessibilityRole="button"
      onPress={onPress}
      style={styles.groupRow}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{t('Files', '파일 모아보기')}</Text>
        <Text style={styles.rowDescription}>
          {t(
            'Photos, videos and files shared in this chat',
            '이 대화에서 주고받은 사진·동영상·파일',
          )}
        </Text>
      </View>
      <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkMuted} />
    </Pressable>
  );
}

/**
 * 채팅 설정 — **알림 · 눌러서 보기 · 화면잠금** 셋.
 *
 * ## 왜 셋뿐인가 (2026-08-14)
 *
 * 예전에는 방 종류에 따라 폼이 둘로 갈렸다. 일반 그룹만 서버 정책(`PUT /policy`)을 받아
 * 토글 여섯 개를 그렸고, 나머지 세 종류(정상 1:1 · 비밀 1:1 · 비밀 그룹)는 서버 방이
 * 없어 알림과 PIN 만 보여 줬다. 같은 "채팅 설정" 인데 방을 옮기면 항목이 달라졌다.
 *
 * 남긴 셋은 전부 **내 기기에서 내 화면을 통제하는** 설정이라 방 종류를 가릴 이유가 없고,
 * 서버에 둘 이유도 없다(→ `use-room-policy` 의 로컬 축 전환). 내린 셋은 이렇게 된다:
 *
 *   - 사라지는 메시지 기본 시간 → 컴포저의 타이머(메시지 단위)가 유일한 경로
 *   - 읽음 알림 → 항상 전달
 *   - 다운 금지 → 저장을 막지 않는다
 *
 * ## 즉시 반영
 *
 * "적용" 버튼을 따로 두지 않는다. 예전에 그렇게 했더니 토글만 바꾸고 닫아서 아무것도
 * 저장되지 않는 일이 반복됐다(2026-07-28: "눌러서 보기가 안 된다" 의 정체). 이제 셋 다
 * 로컬 스토어라 실패할 왕복 자체가 없다 — 아래 "완료" 는 저장이 아니라 닫기다.
 */
function SettingsForm({
  roomId,
  isSecretRoom,
  myMessageLock,
  onClose,
}: {
  roomId: string;
  isSecretRoom: boolean;
  myMessageLock?: MyMessageLockSetting;
  onClose: () => void;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  // 비밀 **1:1** 만 무알림 규율의 대상이다. 비밀 그룹은 content-free 알림을 띄우도록
  // 돼 있어(별도 채널) 스위치가 값을 갖는다 — 함께 숨기면 안 된다.
  const t = useT();
  const formScrollRef = useRef<ScrollView>(null);
  const isSecretDirect = isSecretRoom && !isGroupRoomId(roomId);
  const muted = useNotificationMuteStore((s) => s.muted[roomId] === true);
  const setMuted = useNotificationMuteStore((s) => s.setMuted);
  const tapToReveal = useTapToRevealStore((s) => s.enabled[roomId] === true);
  const setTapToReveal = useTapToRevealStore((s) => s.setEnabled);
  const moduleGate = useModuleGateRoomStore((s) => moduleGateOn(s, roomId));
  const setModuleGate = useModuleGateRoomStore((s) => s.setRoom);
  // 실제 모듈을 처음 등록한 뒤부터 쓸 수 있다(2026-11-12). 이미 켜진 방은 끌 수 있게 둔다.
  const moduleGateUsable = useModuleGateSwitchUsable();
  const moduleGateLocked = !moduleGateUsable && !moduleGate;

  // 스토어는 lazy hydrate 라, 시트를 열자마자 옛 값(전부 꺼짐)이 한 번 그려지는 걸 막는다.
  useEffect(() => {
    void useTapToRevealStore.getState().hydrate();
    void useModuleGateRoomStore.getState().hydrate();
  }, []);

  return (
    // 스크롤은 **설정 항목까지만**. 아래 Leave Chat · Cancel 은 항상 보이도록 밖에 둔다.
    // 비밀방은 줄이 많아 작은 폰에서 넘친다. 아래에 더 있다는 걸 스크롤바로 알린다 — 안드로이드는
    // 계속, 아이폰은 켜지거나 내용이 늘 때 잠깐(iOS 에는 계속 보이게 하는 옵션이 없다).
    <ScrollView
      ref={formScrollRef}
      testID="settings-form-scroll"
      style={styles.formScroll}
      persistentScrollbar={isSecretRoom}
      onContentSizeChange={
        isSecretRoom ? () => formScrollRef.current?.flashScrollIndicators() : undefined
      }
    >
      {isSecretRoom ? (
        <Text style={[styles.noteTop, { color: mc.background }]}>
          {t('Settings for this secret chat.', '이 비밀 대화의 설정이에요.')}
        </Text>
      ) : null}

      {/* Chat Password = 이 방의 비밀번호(예전 이름 '화면잠금'). 별도 토글을 두지 않는다 —
        예전엔 비밀번호와 "화면잠금" 스위치가 따로 있어서, 스위치만 켠 사람은 잠갔다고 믿는데
        실제로는 탭 한 번이면 열리는 커버였다. 비밀번호가 곧 잠금이고, 걸린 방은 백그라운드
        복귀 시에도 자동으로 가려진다(`ScreenLockCover` ← `use-room-policy`). */}
      <SecretPinSection roomId={roomId} onClose={onClose} />

      {/* 비밀 1:1 은 알림을 **정책적으로** 안 띄운다 — `chat-notifications.ts` 의
          `post()` 진입부가 `if (isSecret) return;` 으로 OS 알림과 인앱 배너를 모두
          막는다. 스위치를 그리면 켜도 꺼도 아무 일이 없는 거짓 UI 가 된다. */}
      {isSecretDirect ? (
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text style={styles.rowLabel}>{t('Notifications', '알림')}</Text>
            <Text testID="settings-no-notify-note" style={styles.rowDescription}>
              {t(
                'Secret 1:1 chats never send notifications. New messages show only as a count in the chat list.',
                '비밀 1:1 대화는 알림을 보내지 않아요. 새 메시지는 채팅 목록의 숫자로만 표시돼요.',
              )}
            </Text>
          </View>
        </View>
      ) : (
        <SwitchRow
          label={t('Notifications', '알림')}
          description={t('Get new message notifications', '새 메시지 알림 받기')}
          value={!muted}
          onValueChange={(v) => setMuted(roomId, !v)}
        />
      )}
      <SwitchRow
        label={t('Tap to View', '눌러서 보기')}
        description={t('Tap to reveal the message', '눌러야 메시지가 보여요')}
        value={tapToReveal}
        onValueChange={(v) => setTapToReveal(roomId, v)}
      />
      {/* 내 메시지 잠금 — 비밀방만. 켜고 끌 때마다 지금 상태가 바로 보이게 설명에 적는다.
          이 기능에서 가장 나쁜 상태는 "켠 줄 알았는데 안 켜져 있는" 것이다. */}
      {myMessageLock ? (
        <SwitchRow
          testID="copresence-toggle"
          label={t('My message lock', '내 메시지 잠금')}
          description={myMessageLockDescription(myMessageLock.on, isGroupRoomId(roomId), t)}
          value={myMessageLock.on}
          onValueChange={() => myMessageLock.onToggle()}
        />
      ) : null}
      {/* 일반 채팅 모듈 보호(2026-11-03) — 방마다 · 내 글만 · 기본 꺼짐. 비밀 대화는 원래 모듈이 있어야 열린다. */}
      {isSecretRoom ? null : (
        // 켜고 끌 때마다 지금 상태가 무엇을 하는지 바로 보이게(2026-11-03 사용자 요청).
        <SwitchRow
          label={t('Hide without module', '모듈 없으면 가리기')}
          testID="room-module-gate-toggle"
          disabled={moduleGateLocked}
          description={
            moduleGateLocked
              ? t(
                  'Available after you register a module. Register a real module in Settings › Security module.',
                  '모듈을 등록하면 쓸 수 있어요. 설정 › 보안 모듈에서 실제 모듈을 등록해 주세요.',
                )
              : moduleGate
                ? t(
                    'On · Your messages in this chat, including earlier ones, show to others only while your module is connected.',
                    '켜짐 · 이 방에서 내가 보낸 메시지(이전 메시지 포함)는 내 모듈이 연결돼 있을 때만 상대에게 보여요.',
                  )
                : t(
                    'Off · Your messages in this chat show to others as usual.',
                    '꺼짐 · 이 방에서 내 메시지가 상대에게 그대로 보여요.',
                  )
          }
          value={moduleGate}
          onValueChange={(v) => setModuleGate(roomId, v)}
        />
      )}
      {/* 라임이 — 이 방에서 AI 가 기억한 것 · 찾은 약속(일반 방만, 있을 때만 그린다). 스위치들 아래에 둔다. */}
      {isSecretRoom ? null : <LimeRoomSettings roomId={roomId} onClose={onClose} />}
      {isSecretRoom ? (
        <Text style={styles.note}>
          {t(
            'Screenshots and screen recording are always blocked here.',
            '이 대화에서는 화면 캡처와 화면 녹화가 항상 막혀요.',
          )}
        </Text>
      ) : null}
    </ScrollView>
  );
}

/** 지금 상태를 앞에 말한다 — 1:1 은 상대, 단톡은 멤버. */
function myMessageLockDescription(on: boolean, isGroup: boolean, t: Translate): string {
  if (on) {
    return isGroup
      ? t(
          "On · Members can read your messages only while you're in this chat.",
          '켜짐 · 내가 이 방에 있을 때만 멤버가 내 메시지를 읽을 수 있어요.',
        )
      : t(
          "On · The other person can read your messages only while you're in this chat.",
          '켜짐 · 내가 이 방에 있을 때만 상대가 내 메시지를 읽을 수 있어요.',
        );
  }
  return isGroup
    ? t(
        "Off · Members can read your messages even when you're not in this chat.",
        '꺼짐 · 내가 방에 없어도 멤버가 내 메시지를 읽을 수 있어요.',
      )
    : t(
        "Off · The other person can read your messages even when you're not in this chat.",
        '꺼짐 · 내가 방에 없어도 상대가 내 메시지를 읽을 수 있어요.',
      );
}

function SwitchRow({
  label,
  description,
  value,
  onValueChange,
  testID,
  disabled,
}: {
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  testID?: string;
  disabled?: boolean;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {description ? <Text style={styles.rowDescription}>{description}</Text> : null}
      </View>
      <LimeToggle
        testID={testID}
        value={value}
        onValueChange={onValueChange}
        accessibilityLabel={label}
        disabled={disabled}
        style={disabled ? styles.toggleDisabled : undefined}
      />
    </View>
  );
}

/**
 * Danger section (legacy ConversationSettingsSheet bottom): secret-room OWNER →
 * blast; secret non-owner / any normal room → leave. Confirmed before acting.
 */
function DestructiveSection({
  roomId,
  isSecretRoom,
  hasSecretKeyMeta,
  peerUserId,
  onClose,
}: {
  roomId: string;
  isSecretRoom: boolean;
  hasSecretKeyMeta: boolean;
  peerUserId?: string;
  onClose: () => void;
}) {
  // 일반방은 언제나 나가기 — 폭파라는 개념이 없다.
  if (!isSecretRoom) {
    return (
      <DestructiveActions roomId={roomId} isSecret={false} canBlast={false} onClose={onClose} />
    );
  }
  return <SecretDestructive roomId={roomId} peerUserId={peerUserId} onClose={onClose} />;
}

/**
 * 비밀방의 파괴 액션 — 나가기는 언제나, 폭파는 권한이 있을 때 **추가로**.
 *
 * 폭파 권한 판정 (2026-08-10 재정의 · 방장별 방 분리):
 *   - **비밀 1:1** — **방장만** 폭파. 같은 상대와 방이 둘이고 각자 자기 방의 주인이다.
 *     판정 근거는 방 id 도출(`resolveSecretDirectOwner`)이라 서버 조회가 없다.
 *   - **비밀 그룹** — 방장만 폭파. 방장은 방을 처음 만든 사람이고, 판정 근거는
 *     이 기기에 방장 서명키가 있는지다 (`canBlastConversation`). 서버는 방장이
 *     누구인지 모른다 — owner_id 는 봉인 blob 안에만 있다.
 *
 * 예전에는 `secret-key-meta` 의 `created_by` 로 판정했는데 그 조회가 410 이 되면서
 * **폭파 버튼이 통째로 사라져 있었다** (P2-CD/P2-E 재설계를 UI 가 못 따라감).
 * 그걸 고치면서 이번엔 반대로 나가기가 사라졌다 — 둘을 배타로 뒀기 때문이다.
 * 두 액션은 결과가 다르다 (나가기는 나만, 폭파는 모두) 니 함께 있어야 한다.
 */
function SecretDestructive({
  roomId,
  peerUserId,
  onClose,
}: {
  roomId: string;
  peerUserId?: string;
  onClose: () => void;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  const [canBlast, setCanBlast] = useState<boolean | null>(null);
  const isGroup = isGroupRoomId(roomId);
  const username = useAuthStore((s) => s.username);
  // 위임받은 방장은 서명키가 없다 — 서버 역할이 유일한 근거다(2026-08-20).
  const conversations = useConversations();
  const myRole = conversations.data?.find((c) => c.conversation_id === roomId)?.my_role ?? null;

  useEffect(() => {
    let cancelled = false;
    void canBlastConversation(roomId, { selfUserId: username, peerUserId, myRole }).then(
      (allowed) => {
        if (!cancelled) setCanBlast(allowed);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [roomId, username, peerUserId, myRole]);

  return (
    <>
      {/* 왜 내 화면에는 폭파가 없는지 묻지 않아도 되도록 근거를 먼저 적는다. */}
      {canBlast !== null ? (
        <Text
          testID="secret-owner-line"
          style={[
            styles.ownerLine,
            canBlast ? [styles.ownerLineMine, { color: mc.background }] : null,
          ]}
        >
          {isGroup
            ? canBlast
              ? t(
                  'You created this group, so you can destroy it for everyone.',
                  '내가 만든 단톡방이라 모두에게서 폭파할 수 있어요.',
                )
              : t(
                  'The owner created this group, so you can only leave it.',
                  '방장이 만든 단톡방이라 나가기만 할 수 있어요.',
                )
            : canBlast
              ? t(
                  'You created this chat, so you can destroy it for everyone.',
                  '내가 만든 대화라 모두에게서 폭파할 수 있어요.',
                )
              : t(
                  'The other person created this chat, so you can only leave it.',
                  '상대가 만든 대화라 나가기만 할 수 있어요.',
                )}
        </Text>
      ) : null}
      <DestructiveActions
        roomId={roomId}
        isSecret
        canBlast={canBlast === true}
        peerUserId={peerUserId}
        onClose={onClose}
      />
    </>
  );
}

/**
 * 이 방에서 가능한 파괴 액션을 **전부** 그린다. 하나만 그리면 (예전처럼) 권한이
 * 늘어난 순간 다른 하나가 조용히 사라진다.
 */
/**
 * 비밀 1:1 폭파 뒤 상대에게 지시를 지금 전달하지 못했을 때의 안내. 전달됐으면 null.
 * 보관해 다시 보내는 경우만 "나중에 지워진다" 고 말한다 — 지키지 못할 약속은 하지 않는다.
 */
function secretBlastPeerNotice(result: BlastSecretConversationResult, t: Translate): string | null {
  if (result.peerNotified) return null;
  if (!result.willRetry) {
    return t(
      "Destroyed on your phone. It couldn't be removed from the other person's phone.",
      '내 폰에서는 폭파됐어요. 상대 폰에서는 지우지 못했어요.',
    );
  }
  if (result.peerNoRelation) {
    return t(
      "Destroyed on your phone. It couldn't be removed from the other person's phone because you're no longer connected. BINU will try again when you're both online.",
      '내 폰에서는 폭파됐어요. 더 이상 연결된 사이가 아니라 상대 폰에서는 지우지 못했어요. 둘 다 온라인이 되면 BINU 가 다시 시도할게요.',
    );
  }
  return t(
    "Destroyed on your phone. It will be removed from the other person's phone the next time you're both online.",
    '내 폰에서는 폭파됐어요. 다음에 둘 다 온라인이 되면 상대 폰에서도 지워져요.',
  );
}

function DestructiveActions({
  roomId,
  isSecret,
  canBlast,
  peerUserId,
  onClose,
}: {
  roomId: string;
  isSecret: boolean;
  /** 이 방을 폭파할 권한이 있는가 — 1:1 · 그룹 모두 **방장만**. */
  canBlast: boolean;
  /** 비밀 1:1 상대 username — peer 축 신호 라우팅에 필요. */
  peerUserId?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const t = useT();
  const actions = resolveDestructiveActions({ isSecret, canBlast });

  const exitRoom = () => {
    onClose();
    router.back();
  };

  const run = (resolved: DestructiveAction) => {
    // Single source of truth for the purge decision (executeDestructiveAction →
    // destructivePurgesLocal), so the security-relevant wipe is mutation-guarded.
    executeDestructiveAction(resolved, isSecret, roomId, {
      // 폭파 — 참여자에게 폐기 지시 릴레이 → (그룹이면) 서버 row 삭제 →
      // 로컬 전체 폐기 → author_offline. `blastSecretConversation` 이 그 순서를
      // 들고 있다 (순서가 틀리면 릴레이 대상이 안 잡힌다).
      //
      // 실패하면 **로컬을 지우지 않는다** — 실패한 폭파에 내 것만 날리면 상대
      // 기기에는 남은 채 나만 못 보는 최악의 상태가 된다. (성공 시 오는 자기
      // 에코 `room_blast` 신호 처리는 멱등이라 두 번 지워도 안전하다.)
      // 비밀 1:1 상대에게 지금 전달하지 못한 것은 실패가 아니다 — 내 쪽 폭파는 끝났고,
      // 지시는 보관됐다가 다시 보내진다(`secretBlastPeerNotice`).
      blast: (id, onConfirmed) => {
        void blastSecretConversation({
          conversationId: id,
          username,
          ...(peerUserId !== undefined && peerUserId !== '' && { peerUserId }),
        })
          .then((result) => {
            onConfirmed();
            // 말없이 나가면 상대 폰에 방이 남은 것을 방장이 실패로 읽는다.
            const notice = secretBlastPeerNotice(result, t);
            if (notice !== null) Alert.alert(t('Destroy Chat', '대화 폭파'), notice);
          })
          .catch((err: unknown) => {
            console.warn('[secret-blast] FAILED', err);
            // 서버의 권한 거부는 영어다("Only the owner can blast this room" ·
            // "blast requires signature or owner role") — 한글 '방장' 만 찾으면 이 갈래에
            // 영영 들어오지 못한다.
            Alert.alert(
              t('Destroy Chat', '대화 폭파'),
              err instanceof Error && /owner|방장/i.test(err.message)
                ? t('Only the owner can destroy this chat.', '방장만 이 대화를 폭파할 수 있어요.')
                : t(
                    "Couldn't destroy the chat. Please try again later.",
                    '대화를 폭파하지 못했어요. 잠시 후 다시 시도해 주세요.',
                  ),
            );
          });
      },
      // Leave: WS `leave` frame — server NULLs our wrap (CASCADE-drops if both null).
      // 일반방은 나가면서 로컬 히스토리 캐시(디스크 rows + 메모리 쿼리)도 정리한다
      // (비밀방은 clearRoom 경로 담당).
      //
      // 비밀방 · 나가기 · 시 · `sendAuthorOffline(self)` · 자석 뗌과 · 동일 · semantic ·
      // 재사용. 서버 · `_handle_author_offline` · 이 · leaver 의 · 현재 · RoomMember · 조회
      // · 남은 참여자에게 · revoke_kauthor · broadcast. 나간 방 · leaver · 이미 · RoomMember
      // · 아님 · 다른 방만 · 나중에 · `sendAuthorOnline` 시 · 자연 복구 · 이 방 · 영구 폐기.
      // 목록 스와이프 [나가기] 와 같은 함수를 탄다 — 복붙하면 보안상 중요한 단계
      // (로컬 폐기 · author_offline)가 한쪽에만 빠지는 순간 조용히 새는 경로가 된다.
      // 여기서는 폐기를 아래 clearRoom seam 이 맡으므로 skipLocalPurge.
      leave: (id) =>
        leaveConversation({
          roomId: id,
          isSecret,
          username,
          ...(peerUserId !== undefined && peerUserId !== '' && { peerUserId }),
          queryClient,
          skipLocalPurge: true,
        }),
      // 옛 · SQLite + 새 · SQLCipher (K_author 이중봉인) + K_author RAM cache · 통합 정리.
      clearRoom: (id) => void purgeSecretRoomLocal(id),
      exit: exitRoom,
    });
  };

  const confirm = (action: DestructiveAction) => {
    const copy = destructiveConfirmCopy(action, isSecret);
    Alert.alert(copy.title, copy.message, [
      { text: t('Cancel', '취소'), style: 'cancel' },
      { text: copy.confirmLabel, style: 'destructive', onPress: () => run(action) },
    ]);
  };

  return (
    <View style={styles.dangerGroup}>
      {actions.map((action) => {
        const isBlast = action.kind === DESTRUCTIVE_KIND.blast;
        return (
          <Pressable
            key={action.kind}
            // 폭파가 생긴 뒤에도 기존 테스트/자동화가 나가기를 집을 수 있도록
            // 액션별 testID 를 준다. 대표 id 는 첫 액션(=나가기)이 갖는다.
            testID={isBlast ? 'conversation-destructive-blast' : 'conversation-destructive'}
            onPress={() => confirm(action)}
            accessibilityRole="button"
            style={[styles.danger, isBlast && styles.dangerBlast]}
          >
            <Text style={[styles.dangerText, isBlast && styles.dangerTextBlast]}>
              {/* 목업 문구 — 모델의 `buttonLabel` 과 같다. */}
              {isBlast ? t('Destroy Chat', '대화 폭파') : t('Leave Chat', '대화 나가기')}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 목업의 빨강(Leave Chat 글자). 실측 #DF6566. */
const LEAVE_RED = dsColor.accent.red.a500;

/**
 * 2026-09-28 목업 실측(375pt 프레임 · 2.03배 캡처). 제목은 다른 오버레이와 같은
 * Michroma 20(`OVERLAY_TITLE_SIZE`), 시트 면은 `redesignColors.surface`(#232321),
 * 설명·꺾쇠 회색은 `onDarkMuted`(#787878) — 전부 기존 토큰과 정확히 일치했다.
 */
const styles = StyleSheet.create({
  gestureRoot: { flex: 1 },
  // ⚠️ 높이 제한은 **이 래퍼가** 갖는다 (원래는 `card` 의 `maxHeight: '80%'` 였다).
  //
  // 드래그용 `Animated.View` 를 사이에 끼우면 카드의 퍼센트 높이가 풀리지 않는다 —
  // 퍼센트는 부모의 **확정된** 높이를 기준으로 계산되는데, 래퍼의 높이는 자식(카드)
  // 내용으로 정해지므로 순환이 된다. 그러면 카드가 화면을 넘치고 안쪽 ScrollView 도
  // 기준 높이를 잃어 하단 항목이 잘린다(2026-09-02 노트8 실측 · 뒤집힌 좌표로 클리핑).
  //
  // 백드롭은 `flex: 1` 이라 높이가 확정돼 있다. 그래서 제한을 래퍼에 두면 퍼센트가
  // 제대로 풀리고, 카드는 `flexShrink` 로 그 안에서 줄어든다.
  sheetWrap: { maxHeight: '85%' },
  // 비밀방은 내 메시지 잠금 · 친구 추가 · 폭파 안내까지 줄이 많아 85% 면 맨 아래 안내가 잘린다.
  sheetWrapSecret: { maxHeight: '90%' },
  // 그랩바를 감싸는 손가락 면적 — 바 자체(4pt)만으로는 잡기 어렵다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975) — 아래 버튼 줄 · 홈 바는 `DsSheetFooter`.
  card: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
    // 높이 제한은 `sheetWrap` 이 갖는다 — 그 주석 참고. 여기서는 그 안에서 줄어들기만 한다.
    flexShrink: 1,
  },
  // 내용만 줄어들게 — 손잡이 · Cancel 줄은 그대로 둔다.
  contents: { flexShrink: 1, paddingHorizontal: 20 },
  handle: dsSheet.handle,
  title: {
    marginTop: 14,
    marginBottom: 10,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  noteTop: {
    color: redesignColors.lime,
    fontSize: 12,
    fontFamily: fontFamily.medium,
    marginBottom: 4,
  },
  note: {
    color: redesignColors.onDarkMuted,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.medium,
    marginBottom: 8,
  },
  // 한 줄 = 라벨 + 설명 두 줄, 줄 간격 61pt(목업).
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    gap: 12,
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    gap: 12,
  },
  rowText: { flex: 1, gap: 2 },
  rowLabel: { color: redesignColors.onDarkPrimary, fontSize: 16, fontFamily: fontFamily.medium },
  rowDescription: {
    color: redesignColors.onDarkMuted,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.medium,
  },
  // 아직 쓸 수 없는 스위치(모듈 등록 전 '모듈 없으면 가리기') — 눌리지 않는다는 걸 흐리게 보여 준다.
  toggleDisabled: { opacity: 0.4 },
  // 토글 목록만 스크롤한다 — 아래 Leave Chat · Cancel 은 항상 보이도록 밖에 둔다.
  formScroll: { flexShrink: 1 },
  ownerLine: {
    color: redesignColors.onDarkMuted,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.medium,
    marginBottom: 8,
  },
  ownerLineMine: { color: redesignColors.lime },
  dangerGroup: { marginTop: 22, gap: 10 },
  // 목업: 가로 꽉 참 · 높이 49 · 버튼 면 #34332F(field) · 빨간 글자.
  danger: {
    height: 49,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignSurfaces.field,
  },
  // 폭파는 목업 밖이다 — 되돌릴 수 없는 쪽이라 면 자체를 빨갛게 칠해 나가기와 갈라 둔다.
  dangerBlast: { backgroundColor: LEAVE_RED },
  dangerText: { color: LEAVE_RED, fontSize: 16, fontFamily: fontFamily.semibold },
  dangerTextBlast: { color: '#FFFFFF' },
});
