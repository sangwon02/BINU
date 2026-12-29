import { useQueryClient } from '@tanstack/react-query';
import { router, useIsFocused, useLocalSearchParams, useNavigation } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useAcceptFriendRequest, useCreateFriendRequest } from '@/api/hooks/useFriends';
import { useMe } from '@/api/hooks/useProfile';
import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { FIND_MODE, FindView, type FindMode } from '@/features/friend-qr/components/find-view';
import { backToFriends } from '@/features/friend-qr/back-to-friends';
import { MyQrCard } from '@/features/friend-qr/components/my-qr-card';
import { QrScanner } from '@/features/friend-qr/components/qr-scanner';
import { normalizeFriendUsername } from '@/features/friend-qr/qr-model';
import {
  AddFriendConfirmModal,
  AddFriendSentModal,
} from '@/features/friends/components/add-friend-modals';
import {
  FRIEND_RELATION,
  resolveFriendRelation,
  type FriendRelation,
} from '@/features/friends/friend-relation';
import {
  addFriendErrorMessage,
  describeSentFriendRequest,
  type SentFriendRequestNotice,
} from '@/features/friends/friends-model';
import { useAddFriendTarget } from '@/features/friends/use-add-friend-target';
import { useFriendRelationLists } from '@/features/friends/use-friend-relation-lists';
import { translate } from '@/features/i18n/language-store';
import { useNearbyFind } from '@/features/nearby/use-nearby-find';
import { useAuthStore } from '@/store/auth-store';

/**
 * Find — 주변 찾기(블루투스) · QR 로 친구 추가. 주변 찾기는 `features/nearby` 가 하고, 레이더 위
 * 사람을 누르면 확인 창 없이 바로 추가 · 요청한다(마주 보고 누르는 자리라 · 관계마다 모습과 결과는
 * `use-nearby-find`). QR 은 아래 흐름 그대로다.
 * 인증은 `(app)` 그룹 레이아웃이 한다 — 로그인 전 `binu://find?u=` 는
 * 로그인 화면으로 가고, 로그인 후 다시 스캔한다.
 *
 * 친구 추가 **흐름만** 있다(아이템 · 캐릭터 교환은 없다). 내 QR 을 보여주거나 친구 QR 을 스캔하면,
 * 그 다음은 Add Contact 와 **같은 확인 모달 · 같은 요청 API · 같은 보냄 모달**이다 — 상대를 조회해
 * 사람 카드로 보여주고, 누르면 친구 요청을 보내고, 상대가 #158 Contact Request 모달이나 요청
 * 화면(`/friend-requests`)에서 수락한다.
 * 관계는 친구 프로필 화면과 같은 규칙(`resolveFriendRelation`)으로 본다 — 이미 친구면 알리기만
 * 하고, 상대가 먼저 보낸 요청이 있으면 그 요청을 수락한다(서버의 요청 생성은 이 둘을 가르지 않는다).
 * iOS · Android 둘 다 연다.
 *
 * 문구는 #167 언어 설정을 따른다. 토스트는 띄우는 순간의 언어로 고른다(`translate`).
 */
export default function FindRoute() {
  const params = useLocalSearchParams<{ u?: string | string[] }>();
  // 중복 u 는 받지 않는다.
  const linkParam = typeof params.u === 'string' ? params.u : undefined;
  return <FindScreen linkParam={linkParam} />;
}

function FindScreen({ linkParam }: { linkParam?: string }) {
  const myUsername = useAuthStore((s) => s.username);
  const authHandle = useAuthStore((s) => s.handle);
  const me = useMe();
  const masticon = useVeilPatternStore((s) => s.pattern);
  const toast = useToastStore((s) => s.show);
  const active = useScreenActive();
  const navigation = useNavigation();

  const [mode, setMode] = useState<FindMode>(FIND_MODE.radar);
  // 스캐너를 닫으면 돌아갈 모드(레이더 / 내 QR).
  const [restoreMode, setRestoreMode] = useState<FindMode>(FIND_MODE.radar);
  // 스캔한 상대 username. 값이 있으면 확인 모달이 떠 있다.
  const [target, setTarget] = useState<string | null>(null);
  const [sentNotice, setSentNotice] = useState<SentFriendRequestNotice | null>(null);

  const create = useCreateFriendRequest();
  const accept = useAcceptFriendRequest();
  const queryClient = useQueryClient();
  // 친구 · 두 요청 목록 · 차단(새 서버) — 프로필 화면과 같은 목록 · 같은 규칙.
  const lists = useFriendRelationLists();
  const lookup = useAddFriendTarget(target ?? '', target !== null && sentNotice === null);
  const busy = target !== null || sentNotice !== null;
  const submitting = create.isPending || accept.isPending;

  /** 이 사람과의 관계 — 친구 프로필 화면과 같은 판정. 목록을 아직 못 받았으면 unknown. */
  const relationTo = (username: string) =>
    resolveFriendRelation({
      targetIds: [
        username,
        lookup.profile?.username,
        lookup.profile?.user_id,
        lookup.profile?.handle,
      ],
      me: myUsername ?? '',
      friends: lists.friends,
      sentRequests: lists.sentRequests,
      receivedRequests: lists.receivedRequests,
      blocks: lists.blocks,
    });

  /**
   * 확인 창 없이 알리고 끝나는 관계면 그 토스트를 띄우고 true (2026-10-27) — 이미 친구 · 이미
   * 추가함(공개 계정 한쪽 추가) · 차단함. 요청을 다시 보내면 서버가 "already" 로 답해 "이미 보낸
   * 요청" 처럼 보이거나(친구 · 추가함), 차단 때문에 실패한다.
   */
  const announceSettled = (relation: FriendRelation): boolean => {
    if (relation === FRIEND_RELATION.friend) {
      toast(translate("You're already friends.", '이미 친구예요'), {
        variant: TOAST_VARIANT.success,
      });
      return true;
    }
    if (relation === FRIEND_RELATION.following) {
      toast(translate('Already added.', '이미 추가했어요'), { variant: TOAST_VARIANT.success });
      return true;
    }
    if (relation === FRIEND_RELATION.blocked) {
      toast(
        translate(
          "You've blocked this person. Unblock them in Settings first.",
          '차단한 사용자예요. 설정에서 차단을 해제한 뒤 추가해 주세요',
        ),
      );
      return true;
    }
    return false;
  };

  const openTarget = (username: string) => {
    if (username === myUsername) {
      toast(
        translate(
          "That's your own QR code. Scan a friend's instead.",
          '내 QR이에요. 친구의 QR을 스캔해 주세요',
        ),
      );
      return;
    }
    // 이미 친구(또는 이미 추가함 · 차단함)면 확인 창 없이 알린다 — 요청을 다시 보내면 서버가
    // "already" 로 답해 '이미 보낸 요청' 처럼 보인다.
    if (announceSettled(relationTo(username).relation)) return;
    create.reset();
    accept.reset();
    setTarget(username);
  };

  const onScan = (username: string) => {
    if (busy) return;
    // 카메라를 닫고 스캔 전 화면 위에 확인 모달을 띄운다.
    setMode(restoreMode);
    openTarget(username);
  };

  // 로그인 상태의 `binu://find?u=` 진입. 스캔과 같은 확인을 거친다 — 자동 추가는 없다.
  // 처리한 링크 값은 지운다 — 남겨 두면 Find 가 떠 있는 동안 같은 QR 을 시스템 카메라로 다시
  // 열었을 때 값이 그대로라 아무 일도 안 일어난다. 지운 뒤의 빈 값에서 가드도 풀어 둔다.
  const handledLink = useRef<string | undefined>(undefined);
  const onLink = useEffectEvent((value: string) => {
    const username = normalizeFriendUsername(value);
    if (username) openTarget(username);
    else toast(translate("This isn't a BINU friend QR code.", 'BINU 친구 QR이 아니에요'));
  });
  useEffect(() => {
    if (!linkParam) {
      handledLink.current = undefined;
      return;
    }
    if (handledLink.current === linkParam) return;
    handledLink.current = linkParam;
    onLink(linkParam);
    router.setParams({ u: undefined });
  }, [linkParam]);

  const closeTarget = () => {
    setTarget(null);
    setSentNotice(null);
    create.reset();
    accept.reset();
  };

  // 보내는 중에는 닫지 않는다 — 닫으면서 요청 상태를 비우면 요청은 그대로 나가는데 결과
  // (보냄 창 · 실패 안내)가 사라져 사용자는 취소된 줄 안다.
  const cancelTarget = () => {
    if (submitting) return;
    closeTarget();
  };

  const failed = (error: unknown) => {
    // 실패하면 확인 창을 닫고 이유를 알린다(Add Contact 와 같은 판정 · 같은 한국어 문구).
    toast(addFriendErrorMessage(error instanceof Error ? error.message : ''), {
      variant: TOAST_VARIANT.error,
    });
    setTarget(null);
  };

  const submit = () => {
    if (target === null || submitting) return;
    const { relation, incomingRequestId } = relationTo(target);
    // 확인 창이 떠 있는 사이 목록이 도착해 이미 친구(추가함 · 차단함)로 판정된 경우.
    if (announceSettled(relation)) {
      setTarget(null);
      return;
    }
    // 상대가 먼저 보낸 요청이 있으면 수락이 곧 친구 추가다(친구 프로필 화면과 같은 규칙).
    if (relation === FRIEND_RELATION.incoming && incomingRequestId !== null) {
      accept.mutate(
        { requestId: incomingRequestId },
        {
          onSuccess: () => {
            toast(translate("You're now friends.", '친구가 됐어요'), {
              variant: TOAST_VARIANT.success,
            });
            setTarget(null);
          },
          onError: failed,
        },
      );
      return;
    }
    create.mutate(target, {
      onSuccess: (request) => {
        // 그 사이 상대도 요청을 보냈다면 서로 팔로우가 되어 바로 친구다 — 목록을 다시 받는다
        // (친구 프로필 화면과 같다).
        void queryClient.invalidateQueries({ queryKey: ['friends', 'list'] });
        setSentNotice(describeSentFriendRequest(request));
      },
      onError: failed,
    });
  };

  const handle = me.data?.handle || authHandle || null;

  // 주변 찾기 — 레이더가 보이는 동안만 블루투스로 알리고 듣는다(QR · 스캐너를 열면 멈춘다).
  // 관계는 QR 과 같은 목록(친구 · 두 요청 목록 · 차단)으로 본다 — 한쪽 추가 · 차단까지 가른다.
  const nearby = useNearbyFind({
    enabled: active && mode === FIND_MODE.radar,
    myUsername,
    relationLists: lists,
  });

  return (
    <>
      <FindView
        mode={mode}
        masticon={masticon}
        active={active}
        interactive={!busy}
        nearbyPeers={nearby.peers}
        nearbyNote={nearby.note}
        onNearbyPeerPress={nearby.press}
        onToggleQr={() => setMode(mode === FIND_MODE.myQr ? FIND_MODE.radar : FIND_MODE.myQr)}
        onOpenScanner={() => {
          if (mode !== FIND_MODE.scanner) setRestoreMode(mode);
          setMode(FIND_MODE.scanner);
        }}
        // 앱이 꺼진 상태에서 QR 링크로 바로 들어오면 아래에 친구 탭이 없다 — 그때는 친구 탭으로
        // 보낸다(`backToFriends`).
        onBack={() => backToFriends(navigation.getState())}
        qrSlot={
          myUsername ? <MyQrCard username={myUsername} handle={handle} masticon={masticon} /> : null
        }
        scannerSlot={
          <QrScanner
            active={active}
            locked={busy}
            onScan={onScan}
            onClose={() => setMode(restoreMode)}
          />
        }
      />
      <AddFriendConfirmModal
        visible={target !== null && sentNotice === null}
        handle={lookup.preview.handle}
        name={lookup.preview.name}
        statusMessage={lookup.preview.statusMessage}
        imageUri={lookup.preview.imageUri}
        needsApproval={lookup.preview.needsApproval}
        isSubmitting={submitting}
        onConfirm={submit}
        onCancel={cancelTarget}
      />
      <AddFriendSentModal
        visible={sentNotice !== null}
        alreadySent={sentNotice?.alreadySent ?? false}
        followState={sentNotice?.followState}
        onDone={closeTarget}
      />
    </>
  );
}

/**
 * 화면이 보이고 앱이 앞에 있는가 — 카메라는 이때만 켜고, 레이더의 마스티콘도 이때만 걷는다.
 * 앱이 막 뜬 직후 iOS 는 상태가 아직 `unknown` 일 수 있어 그때는 막지 않는다. 권한 창 · 제어
 * 센터(inactive)에서는 끈다.
 */
function useScreenActive(): boolean {
  const focused = useIsFocused();
  const [appState, setAppState] = useState<string | null | undefined>(() => AppState.currentState);
  useEffect(() => {
    const sub = AppState.addEventListener('change', setAppState);
    return () => sub.remove();
  }, []);
  return focused && appState !== 'background' && appState !== 'inactive';
}
