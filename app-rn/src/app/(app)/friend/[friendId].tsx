import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';

import { ApiRequestError } from '@/api/client';
import {
  useAcceptFriendRequest,
  useFriendProfile,
  useRejectFriendRequest,
  useRemoveFriend,
  useReportUser,
} from '@/api/hooks/useFriends';
import { useMe } from '@/api/hooks/useProfile';
import {
  TOAST_PLACEMENT,
  TOAST_VARIANT,
  useToastStore,
  type ToastVariant,
} from '@/components/toast';
import { friendNormalChatRoute, openConversationFromProfile } from '@/features/chats/entry-routes';
import { conversationRoute } from '@/features/chats/new-conversation';
import { useStartSecretConversation } from '@/features/chats/use-start-secret-conversation';
import { FriendProfileView } from '@/features/friends/components/friend-profile-view';
import type { UserReportForm } from '@/features/friends/components/report-user-sheet';
import { followRequestId } from '@/features/friends/follow-model';
import { FRIEND_RELATION, resolveFriendRelation } from '@/features/friends/friend-relation';
import { useNewFollowerSeenStore } from '@/features/friends/new-follower-seen';
import { useFriendRelationLists } from '@/features/friends/use-friend-relation-lists';
import { UNFOLLOW_KIND, useRelationActions } from '@/features/friends/use-relation-actions';
import { USER_REPORT_FEATURE } from '@/features/friends/use-social-capability';
import { usePeerModuleDeviceState } from '@/features/module/option-b/peer-module-presence';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { translate, useT } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

export default function FriendProfileRoute() {
  const { friendId } = useLocalSearchParams<{ friendId: string }>();
  const id = friendId ?? '';
  const t = useT();
  const profile = useFriendProfile(id);
  // Option B 이관 · 모듈 연결 여부는 · 옛 useModuleStore.status 가 아니라
  // K_seal vault 부트스트랩 phase 로 판정. Software 세션이 · store.status=ready
  // 로 · 즉시 넘어가더라도 · 실제 · 비밀 채팅 크립토가 · 준비된 신호는
  // useSecretModuleStore.phase='ready' (bootstrapSecretModule + vault open 완료)
  // 하나뿐이라 · 이 값을 · 진리원으로 사용.
  const secretPhase = useSecretModuleStore((state) => state.phase);
  // 상대 모듈 부착 여부 — `/kauthor/relay` 의 revoke/restore 프레임이 바로 반영된다.
  // 내 모듈 상태(`secretPhase`)와 **다른 축**이다. 예전엔 배지가 내 상태를 그려서
  // 상대가 자석을 떼도 "모듈 연결됨" 이 그대로였다.
  //
  // 서버가 기억하는 값(`module_state`)과 합친다 — 비밀 대화를 한 번도 안 연 친구는 실시간
  // 신호를 못 받아 늘 "알 수 없음" 이었다(2026-10-21).
  const peerModuleState = usePeerModuleDeviceState(
    id,
    profile.data !== undefined
      ? { state: profile.data.module_state, at: profile.dataUpdatedAt }
      : undefined,
  );
  const startSecret = useStartSecretConversation();
  const [secretError, setSecretError] = useState(false);
  const removeFriend = useRemoveFriend();
  const report = useReportUser();
  const canReport = useMe().data?.features?.includes(USER_REPORT_FEATURE) === true;

  // 대화는 친구일 때만 새로 시작할 수 있다 — 친구가 아니면 그 자리에 친구 추가가 온다
  // (`friend-relation`). 입구마다 id 가 달라(user_id · username) 프로필이 실어 온 값도 함께 본다.
  // 2026-10-27: 차단 목록까지 넷을 앱 전역 목록으로 본다(`useFriendRelationLists`). 서버가 프로필에
  // "내가 차단했다" 를 실어 오면 목록보다 먼저 믿는다 — 목록이 도착하기 전에도 차단 화면이 맞다.
  const lists = useFriendRelationLists();
  const { capable } = lists;
  const me = useAuthStore((state) => state.username);
  const resolved = resolveFriendRelation({
    targetIds: [id, profile.data?.username, profile.data?.user_id, profile.data?.handle],
    me,
    friends: lists.friends,
    sentRequests: lists.sentRequests,
    receivedRequests: lists.receivedRequests,
    blocks: lists.blocks,
  });
  const relation =
    profile.data?.blocked_by_me === true && resolved.relation !== FRIEND_RELATION.self
      ? FRIEND_RELATION.blocked
      : resolved.relation;
  const incomingRequestId = resolved.incomingRequestId;
  const actions = useRelationActions();
  const acceptRequest = useAcceptFriendRequest();
  const rejectRequest = useRejectFriendRequest();
  const addingFriend = actions.following || acceptRequest.isPending || rejectRequest.isPending;
  // 관계를 바꾸는 호출의 상대 — 서버 username 이 정본이다(열린 id 는 핸들일 수도 있다).
  const target = profile.data?.username ?? id;

  const onAddFriend = useCallback(() => {
    if (addingFriend) return;
    const toast = (message: string, variant: ToastVariant) =>
      useToastStore.getState().show(message, { variant, placement: TOAST_PLACEMENT.top });

    // 상대가 먼저 보낸 요청이 있으면 수락이 곧 친구 추가다.
    if (relation === FRIEND_RELATION.incoming && incomingRequestId !== null) {
      acceptRequest.mutate(
        { requestId: incomingRequestId },
        {
          onSuccess: () =>
            toast(translate('Friend added.', '친구가 추가됐어요.'), TOAST_VARIANT.success),
          onError: () =>
            toast(
              translate(
                'Friend request failed. Please try again in a moment.',
                '친구 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.',
              ),
              TOAST_VARIANT.error,
            ),
        },
      );
      return;
    }
    if (target === '') return;
    // 추가 · 요청 · 맞추가 — 결과(`follow_state`)에 맞는 토스트는 `useRelationActions` 가 띄운다
    // (추가했어요 · 요청을 보냈어요 · 친구가 됐어요, 옛 서버는 예전 문구). 그 사이 상대도 나를
    // 추가했다면 서로 추가가 되어 바로 친구다 — 관계 목록은 훅이 다시 받는다.
    actions.follow(target);
  }, [addingFriend, relation, incomingRequestId, acceptRequest, actions, target]);

  /** 받은 요청 거절 — 프로필에서도 수락 옆에 거절이 있다(요청 화면과 같은 일). */
  const onDeclineRequest = useCallback(() => {
    if (incomingRequestId === null || rejectRequest.isPending) return;
    rejectRequest.mutate(
      { requestId: incomingRequestId },
      {
        onSuccess: () =>
          useToastStore.getState().show(translate('Request declined.', '요청을 거절했어요.'), {
            variant: TOAST_VARIANT.success,
            placement: TOAST_PLACEMENT.top,
          }),
        onError: () =>
          useToastStore
            .getState()
            .show(
              translate(
                "Couldn't decline the request. Please try again in a moment.",
                '요청을 거절하지 못했습니다. 잠시 후 다시 시도해 주세요.',
              ),
              { variant: TOAST_VARIANT.error, placement: TOAST_PLACEMENT.top },
            ),
      },
    );
  }, [incomingRequestId, rejectRequest]);

  /**
   * 친구 삭제 — 되돌릴 수 없다.
   *
   * 옛 서버: 서버가 양방향 Follow 를 지운다(`DELETE /friends/{id}`). 한쪽만 지우면 삭제한 사람이
   * 곧바로 "받은 요청" 으로 되살아나기 때문이다.
   * 새 서버(2026-10-27): **내 줄만** 지운다(`DELETE /follows/{u}`). 상대는 "나를 추가한 사람" 으로
   * 남는다 — 이제 그건 요청이 아니라 정상 상태다. 완전히 끊으려면 차단한다. 다만 남은 상대 줄을
   * 방금 지운 사람이 **새로** 요청한 것처럼(비공개: Contact Request 모달 · 공개: 친구 탭 배지)
   * 다시 알리면 사용자가 한 행동과 정반대라, 성공하면 그 줄을 "이미 본 사람" 으로 적어 둔다
   * (`new-follower-seen`). 받은 요청 · 나를 추가한 사람 목록에는 그대로 남는다. 그 줄은 아직 받은
   * 목록에 없어(서로 추가인 동안은 빠져 있다) **지금 있는 그 줄**로 미리 적는다 — 상대가 나중에
   * 추가를 취소했다가 다시 요청하면 새 줄이라 다시 알린다.
   * 대화 기록은 로컬에 그대로 남는다 — 친구 관계와 대화는 다른 축이고, 여기서 기록까지 지우면
   * 사용자가 예상하지 못한 손실이 난다.
   *
   * ⚠️ **확인은 이미 받은 뒤**다. 2026-08 목업이 OS 기본 `Alert` 을 화면 톤에 맞는
   * 확인 창(`ConfirmDialog`)으로 바꿨고, 그 창은 `FriendProfileView` 안에 있다 —
   * 여기로 오는 것은 사용자가 Delete 를 누른 순간뿐이다. 여기서 또 물으면 두 번 묻는다.
   */
  const onRemoveFriend = useCallback(() => {
    if (capable) {
      if (target === '' || actions.unfollowing) return;
      actions.unfollow(target, UNFOLLOW_KIND.removeFriend, {
        onSuccess: () => {
          if (me) useNewFollowerSeenStore.getState().markExisting(me, followRequestId(target, me));
          router.back();
        },
      });
      return;
    }
    if (id === '' || removeFriend.isPending) return;
    removeFriend.mutate(id, {
      // 목업의 확인 토스트. 삭제되면 이 화면은 사라지므로 알림을 화면 안에 둘 수
      // 없다 — 토스트는 전역이라 돌아간 친구 목록 위에 뜬다.
      onSuccess: () => {
        useToastStore.getState().show(translate('Contact deleted.', '연락처를 삭제했어요.'), {
          variant: TOAST_VARIANT.success,
          placement: TOAST_PLACEMENT.top,
        });
        router.back();
      },
      // 실패하면 확인 창은 열린 채로 둔다(닫으면 사용자가 다시 열어야 한다).
      onError: () => {
        const message = translate(
          "Couldn't delete. Please try again in a moment.",
          '삭제에 실패했습니다. 잠시 후 다시 시도해 주세요.',
        );
        useToastStore.getState().show(message, {
          variant: TOAST_VARIANT.error,
          placement: TOAST_PLACEMENT.top,
        });
      },
    });
  }, [capable, target, actions, me, id, removeFriend]);

  // 추가 취소(추가함) · 요청 취소(요청됨) — 둘 다 내 줄만 지운다. 확인 창은 뷰가 띄웠다.
  const onUnfollow = (onDone: () => void) => {
    if (target === '' || actions.unfollowing) return;
    // 창을 띄운 사이 관계가 바뀌었으면(상대가 요청을 수락해 친구가 됨 등) 지우지 않고 창만 닫는다 —
    // 친구의 내 줄을 지우는 것은 친구 삭제(`onRemoveFriend`)이고, 그 뒤에 할 일(남은 상대 줄을
    // "이미 본 사람" 으로 적기)이 따로 있다. 뷰도 이런 창을 닫지만 여기서 한 번 더 막는다.
    if (relation !== FRIEND_RELATION.requested && relation !== FRIEND_RELATION.following) {
      onDone();
      return;
    }
    const kind =
      relation === FRIEND_RELATION.requested ? UNFOLLOW_KIND.cancelRequest : UNFOLLOW_KIND.unfollow;
    actions.unfollow(target, kind, { onSuccess: onDone });
  };
  const onBlock = (onDone: () => void) => {
    if (target === '' || actions.blocking) return;
    actions.block(target, { onSuccess: onDone });
  };
  const onUnblock = (onDone: () => void) => {
    if (target === '' || actions.unblocking) return;
    actions.unblock(target, { onSuccess: onDone });
  };
  // 신고 (2026-12-10) — 신고가 들어간 뒤에 차단한다. 차단이 실패해도 신고는 남고, 차단 실패 토스트가 뜬다.
  const onReport = ({ reason, detail, block }: UserReportForm, onDone: () => void) => {
    if (target === '' || report.isPending) return;
    report.mutate(
      { username: target, reason, detail },
      {
        onSuccess: () => {
          onDone();
          useToastStore.getState().show(translate('Report sent.', '신고를 보냈어요.'), {
            variant: TOAST_VARIANT.success,
            placement: TOAST_PLACEMENT.top,
          });
          if (block) actions.block(target);
        },
        onError: (error) =>
          useToastStore
            .getState()
            .show(
              error instanceof ApiRequestError && error.status === 429
                ? translate(
                    "You've sent too many reports today. Please try again tomorrow.",
                    '오늘은 더 신고할 수 없어요. 내일 다시 해 주세요.',
                  )
                : translate(
                    "Couldn't send the report. Please try again in a moment.",
                    '신고를 보내지 못했어요. 잠시 후 다시 시도해 주세요.',
                  ),
              { variant: TOAST_VARIANT.error, placement: TOAST_PLACEMENT.top },
            ),
      },
    );
  };

  const errorMessage = secretError
    ? t(
        "Can't start a secret chat. Check your security module connection.",
        '비밀 채팅을 시작할 수 없습니다. 보안 모듈 연결을 확인해 주세요.',
      )
    : profile.isError
      ? t("Couldn't load the profile.", '프로필을 불러오지 못했습니다.')
      : null;

  return (
    <FriendProfileView
      profile={profile.data}
      isLoading={profile.isLoading}
      errorMessage={errorMessage}
      // 비밀 대화는 내 모듈이 준비됐고 **서로 추가한 친구**일 때만(2026-10-27) — 한쪽 추가만으로는
      // 상대 키를 받을 관계가 아니다.
      secretAvailable={secretPhase === 'ready' && relation === FRIEND_RELATION.friend}
      peerModuleState={peerModuleState}
      onBack={() => router.back()}
      relation={relation}
      onAddFriend={onAddFriend}
      addingFriend={addingFriend}
      socialCapable={capable}
      onDeclineRequest={onDeclineRequest}
      // 지울 관계가 있을 때만 — 친구가 아닌 사람의 프로필에 Delete Contact 가 뜨면 안 된다.
      onRemoveFriend={relation === FRIEND_RELATION.friend ? onRemoveFriend : undefined}
      removing={capable ? actions.unfollowing : removeFriend.isPending}
      // 추가 취소 · 요청 취소 · 차단 · 차단 해제는 새 서버에만 있다 — 옛 서버면 버튼 자체가 없다.
      onUnfollow={capable ? onUnfollow : undefined}
      onBlock={capable ? onBlock : undefined}
      onUnblock={capable ? onUnblock : undefined}
      relationBusy={actions.isSubmitting}
      onReport={canReport ? onReport : undefined}
      reporting={report.isPending}
      // Normal: P2-CD Step 4 · 서버 방을 만들지 않는다. peerUserId 로 바로
      // /chat 진입 · useNormalConversation 이 · storage key 로 peerUserId 를
      // 그대로 쓰므로 로컬 SQLCipher 대화 이력 · 세션 · 전부 · peer 축에서 · 재개.
      // QA#3 · push 로 프로필 위에 얹지 않고 · 채팅 목록 위에 방만 올린다
      // (뒤로가기 = 대화 목록).
      onOpenNormalChat={() => openConversationFromProfile(router, friendNormalChatRoute(id))}
      // Secret: create the room (key + ECIES wraps) first, then enter the gate
      // with the real conversation_id. A fail-closed throw (module unavailable)
      // or create error surfaces a message, never an unhandled rejection.
      onOpenSecretChat={() => {
        // 모듈 MINT(수 초) 동안 다시 누르면 같은 개설에 이동이 하나 더 붙는다 — 진행 중엔 무시.
        if (startSecret.isPending) return;
        setSecretError(false);
        void startSecret
          .start(id)
          .then((conversationId) => {
            if (conversationId) {
              openConversationFromProfile(router, conversationRoute('secret', conversationId, id));
            }
          })
          .catch((err: unknown) => {
            // 원인 없는 침묵 실패 금지 — UI 배너만으로는 진단 불가 (2026-08-06
            // MINT NVS_FULL 건 · 로그 부재로 펌웨어 원인 추적이 지연됐다).
            console.warn('[secret-start] start FAILED', err);
            setSecretError(true);
          });
      }}
    />
  );
}
