import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { FriendProfile } from '@/api/schemas/friends';
import { ACTION_TONE, ActionSheet, type SheetAction } from '@/components/action-sheet';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { LucideIcon } from '@/components/icons/lucide-icon';
import {
  PEER_MODULE_DISPLAY,
  peerModuleDisplay,
  type PeerModuleDisplay,
  type PeerModuleState,
} from '@/features/module/option-b/peer-module-presence';
import { translate, useT, type Translate } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignType } from '@/theme/redesign';

import { memberKey } from '../friend-groups-model';
import { useFriendGroupsStore } from '../friend-groups-store';
import { FRIEND_RELATION, type FriendRelation } from '../friend-relation';
import { FriendGroupSheet } from './friend-group-sheet';
import { PixelAvatar } from './friend-row';
import { ReportUserSheet, type UserReportForm } from './report-user-sheet';
import { dsColor } from '@/theme/design-system';

/**
 * 친구 프로필 — 2026-08 목업 적용본.
 *
 * 내 프로필(`my-profile-screen.tsx`)과 **같은 틀**이다: 라임 Michroma 타이틀 →
 * 150pt 둥근 사각 아바타 → 이름 → @handle → 상태메시지 → 바닥에 눌린 버튼 묶음
 * (라임 CTA · 어두운 파괴 버튼 · "Back" 링크). 같은 사람이 두 화면에서
 * 다르게 보이면 안 되므로 아바타 폴백도 같은 픽셀 B 마크다.
 *
 * ── 목업이 바꾼 것: 대화 시작이 버튼 둘 → 시트 하나 ──────────────────────────
 * 예전엔 [일반 대화 시작] / [비밀 대화 시작] 두 버튼이 화면에 나란히 있었다. 목업은
 * 라임 버튼 하나(`Start Conversation`)가 바닥 시트를 열고 그 안에서 종류를 고르게
 * 한다 — 내 프로필의 `Edit Profile` 과 같은 짜임이라 시트 몸통도 공용
 * {@link ActionSheet} 를 쓴다.
 *
 * ⚠️ 비밀 대화 행은 **내 모듈이 준비됐을 때만** 그린다(`secretAvailable`). 목업에는
 * 두 행이 늘 그려져 있지만, 모듈 없이 누르면 fail-closed 로 실패하는 길이라 예전
 * 화면도 버튼을 아예 안 그렸다 — 그 규칙을 시트 안으로 그대로 옮겼다.
 *
 * ── 친구 삭제도 목업의 확인 창을 쓴다 ─────────────────────────────────────
 * 예전엔 OS 기본 `Alert.alert` 이 떴다. 목업은 로그아웃 확인과 **같은 카드**
 * (제목 + `×` + 안내 문단 + Cancel/Delete)를 쓰므로 공용 {@link ConfirmDialog} 로
 * 그린다. 확인을 누르면 그때 `onRemoveFriend` 가 불린다 — 버튼을 누른 것만으로는
 * 아무 일도 일어나지 않는다.
 *
 * ── 대화 시작은 친구에게만 (2026-10-17) ─────────────────────────────────────
 * 이 화면은 친구 검색 · 채팅방 참여자 · 말풍선 아바타에서도 열린다. 친구가 아니면
 * Start Conversation · Delete Contact 대신 친구 추가 버튼이 온다(`friend-relation`).
 * 관계를 아직 모르면 아무 버튼도 그리지 않는다 — 친구 아닌 사람에게 대화 버튼이
 * 스쳐 보이면 안 된다.
 *
 * ⚠️ 목업에 없는데 남긴 것: 접속 배지(아바타 오른쪽 위 사각형)와 상대 모듈 배지.
 * 목업의 프로필에는 상태메시지밖에 없지만, 이 화면에서만 볼 수 있는 사실이라
 * 지우면 정보가 앱에서 사라진다. 접속 배지는 친구 목록 행({@link PixelAvatar})과
 * **같은 컴포넌트**라 모양·색·비율이 같다.
 *
 * ── 한쪽 추가 · 비공개 · 차단 (2026-10-27) ──────────────────────────────────
 * 관계마다 바닥 버튼이 다르다:
 *   - 친구(서로 추가): 대화 시작(일반 + 모듈이 준비되면 비밀) · 친구 삭제 · 차단
 *   - 추가함(공개 계정을 한쪽으로): 대화 시작(일반만) + "서로 추가하면 비밀 대화를 쓸 수 있어요" ·
 *     추가 취소 · 차단
 *   - 요청됨(비공개 계정 승인 대기): "요청됨" — 누르면 확인 뒤 요청 취소
 *   - 나를 추가함: 나도 추가 + 메시지(일반 대화) · 차단
 *   - 받은 요청: 수락 / 거절
 *   - 없음: 추가(공개) · 요청(비공개)
 *   - 차단함: 차단 해제만
 * 모듈 배지는 친구일 때만 그린다 — 모듈 상태는 서로 추가한 사이에만 보이는 정보다(서버도 친구가
 * 아니면 안 싣는다). 비공개 계정이면 이름 아래에 자물쇠 + "비공개 계정" 을 붙인다.
 * 새 버튼(차단 · 추가 취소 · 요청 취소)은 콜백이 올 때만 그린다 — 옛 서버면 라우트가 안 넘긴다.
 */

export interface FriendProfileViewProps {
  profile: FriendProfile | undefined;
  isLoading: boolean;
  errorMessage: string | null;
  /**
   * **내** 보안 모듈이 준비됐는가 — 시트에 [Secret Conversation] 을 띄울지 가른다.
   *
   * ⚠️ 상대 모듈 상태가 아니다. 예전엔 이 값 하나로 "모듈 연결됨" 배지까지 그려서,
   * 내 모듈만 붙어 있으면 **상대가 자석을 떼도 배지가 계속 연결됨**이었다.
   */
  secretAvailable: boolean;
  /** 상대 모듈 부착 여부 — 배지 문구는 이걸로 그린다(자석 뗌/붙임이 즉시 반영). */
  peerModuleState: PeerModuleState;
  onBack: () => void;
  onOpenNormalChat: () => void;
  onOpenSecretChat: () => void;
  /**
   * 친구 삭제. 주지 않으면 버튼을 아예 안 그린다 — 이 화면은 친구가 아닌 사람의
   * 프로필로도 열릴 수 있어서, 지울 관계가 없을 때 버튼만 보여 주면 안 된다.
   */
  onRemoveFriend?: () => void;
  /** 삭제 진행 중 — 두 번 누르는 것을 막고 문구를 바꾼다. */
  removing?: boolean;
  /**
   * 나와 상대의 관계 — 바닥 버튼을 가른다. 대화 시작 · 친구 삭제는 친구일 때만 그리고,
   * 친구가 아니면 그 자리에 친구 추가(요청 보냄 · 수락)가 온다.
   */
  relation: FriendRelation;
  /**
   * 친구 추가 — 관계가 `none` 이면 추가(요청)하고, `incoming` 이면 상대 요청을 수락하고,
   * `follower` 면 나도 추가한다.
   */
  onAddFriend?: () => void;
  /** 요청 · 수락 진행 중 — 두 번 누르는 것을 막고 문구를 바꾼다. */
  addingFriend?: boolean;
  /**
   * 서버가 한쪽 추가 · 비공개 계정을 아는가(2026-10-27). 참이면 "없음" 의 버튼이 "추가" / "요청"
   * (상대가 비공개)으로 바뀐다. 거짓(옛 서버)이면 예전 "친구 추가" 그대로다.
   */
  socialCapable?: boolean;
  /** 받은 요청 거절. 주지 않으면 거절 버튼이 없다. */
  onDeclineRequest?: () => void;
  /**
   * 내 Follow 지우기 — 추가함이면 "추가 취소", 요청됨이면 "요청 취소". 확인 창을 거친 뒤에 불리고,
   * 끝나면 `onDone` 으로 확인 창을 닫는다. 주지 않으면(옛 서버) 버튼이 없고 요청됨은 눌리지 않는다.
   */
  onUnfollow?: (onDone: () => void) => void;
  /** 차단 — 확인 창 뒤에 불린다. 주지 않으면(옛 서버) 버튼이 없다. */
  onBlock?: (onDone: () => void) => void;
  /** 차단 해제 — 확인 창 뒤에 불린다. */
  onUnblock?: (onDone: () => void) => void;
  /** 추가 취소 · 차단 · 차단 해제 진행 중 — 확인 창을 잠근다. */
  relationBusy?: boolean;
  /** 신고 (2026-12-10) — 성공하면 `onDone` 으로 시트를 닫는다. 주지 않으면(옛 서버) 버튼이 없다. */
  onReport?: (form: UserReportForm, onDone: () => void) => void;
  /** 신고를 보내는 중. */
  reporting?: boolean;
}

/** 확인 창이 묻는 동작. 한 번에 하나만 뜬다. */
type PendingConfirm = 'remove' | 'unfollow' | 'cancelRequest' | 'block' | 'unblock';

/** 차단 버튼이 있는 관계 — 친구 · 추가함 · 나를 추가함. */
function blockable(relation: FriendRelation): boolean {
  return (
    relation === FRIEND_RELATION.friend ||
    relation === FRIEND_RELATION.following ||
    relation === FRIEND_RELATION.follower
  );
}

/**
 * 이 확인 창을 연 버튼이 지금 관계에도 있나 — 없으면 창이 묻는 말이 이미 틀렸다(2026-10-29 리뷰).
 * 예: 요청됨에서 요청 취소 창을 띄운 사이 상대가 수락해 친구가 됐는데 그대로 확인하면, 요청 취소가
 * 아니라 방금 생긴 친구 관계의 내 줄을 지운다(친구 삭제 뒤의 "이미 본 사람" 기록도 건너뛴다).
 */
function confirmFitsRelation(kind: PendingConfirm, relation: FriendRelation): boolean {
  switch (kind) {
    case 'remove':
      return relation === FRIEND_RELATION.friend;
    case 'unfollow':
      return relation === FRIEND_RELATION.following;
    case 'cancelRequest':
      return relation === FRIEND_RELATION.requested;
    case 'block':
      return blockable(relation);
    case 'unblock':
      return relation === FRIEND_RELATION.blocked;
  }
}

/** 표시 판정 → 배지 문구. 판정 자체는 `peerModuleDisplay` 한 곳에만 있다. */
const PEER_MODULE_LABEL: Readonly<Record<PeerModuleDisplay, { en: string; ko: string }>> = {
  [PEER_MODULE_DISPLAY.connected]: { en: 'Module connected', ko: '모듈 연결됨' },
  [PEER_MODULE_DISPLAY.disconnected]: { en: 'Module disconnected', ko: '모듈 해제됨' },
  [PEER_MODULE_DISPLAY.unknown]: { en: 'Module status unknown', ko: '모듈 상태 알 수 없음' },
};

/**
 * 상대 모듈 배지 — **연결됨 / 해제됨 / 알 수 없음 세 가지**. 항상 하나는 뜬다.
 *
 * 판정 규칙과 "왜 셋인가"(모르는 걸 해제됨이라 단정하면 관측하지 않은 사실을 말하는
 * 것이다)는 `peerModuleDisplay` 의 주석에 있다 — 대화 목록 행도 같은 함수를 쓴다.
 *
 * ⚠️ 반환 필드가 `online: boolean` 이 아니라 `display` 인 이유: 3분류를 boolean 으로
 * 되돌리면 호출부가 "알 수 없음" 과 "해제됨" 을 다시 구분할 수 없어, 색만 회색인데
 * 문구는 해제됨 같은 어긋난 조합이 나온다.
 */
export function peerModuleBadge(
  state: PeerModuleState,
  peerOnline: boolean,
  t: Translate = translate,
): { label: string; display: PeerModuleDisplay } {
  const display = peerModuleDisplay(state, peerOnline);
  const label = PEER_MODULE_LABEL[display];
  return { label: t(label.en, label.ko), display };
}

/** FriendProfileScreen — profile card + start-conversation actions. */
export function FriendProfileView(props: FriendProfileViewProps) {
  const { profile } = props;
  const t = useT();
  const [showStartSheet, setShowStartSheet] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const relation = props.relation;
  const isFriend = relation === FRIEND_RELATION.friend;
  const [showGroupSheet, setShowGroupSheet] = useState(false);
  const [showReportSheet, setShowReportSheet] = useState(false);
  const groups = useFriendGroupsStore((state) => state.groups);
  const profileMember = memberKey(profile?.username ?? '');
  const groupNames = groups.filter((g) => g.members.includes(profileMember)).map((g) => g.name);
  const closeConfirm = () => setConfirm(null);

  // 시트 행. 비밀 대화는 있을 때만 밀어 넣는다 — 위 주석의 fail-closed 규칙. 서로 추가한 친구가
  // 아니면(한쪽 추가) 모듈이 준비돼 있어도 비밀 대화는 없다 — 상대 키를 받을 관계가 아니다.
  const startActions: SheetAction[] = [
    {
      key: 'normal-chat',
      icon: 'messageCirclePlus',
      label: t('General Conversation', '일반 대화'),
      onPress: props.onOpenNormalChat,
    },
  ];
  if (props.secretAvailable && isFriend) {
    startActions.push({
      key: 'secret-chat',
      icon: 'shield',
      label: t('Secret Conversation', '비밀 대화'),
      // 목업이 이 행만 라임으로 찍어 뒀다 — 파괴적이라서가 아니라 강조라서다.
      tone: ACTION_TONE.accent,
      onPress: props.onOpenSecretChat,
    });
  }

  const avatarUri = resolveProfileImageUri(profile?.profile_image_url ?? null);
  // 모듈 배지는 친구에게만 — 친구가 아니면 서버도 모듈 상태를 안 싣는다. 그려 봐야 늘 "알 수
  // 없음" 이고, 한쪽 추가만으로 남의 모듈 상태를 엿보는 창처럼 보인다.
  const badge =
    profile && isFriend ? peerModuleBadge(props.peerModuleState, profile.is_online, t) : null;
  // 대화 시작(시트)은 서로 추가 · 한쪽 추가 모두. 나를 추가한 사람은 "메시지" 버튼이 따로 있다.
  const canStart = isFriend || relation === FRIEND_RELATION.following;
  const confirmBusy = confirm === 'remove' ? props.removing === true : props.relationBusy === true;
  // 관계가 바뀌어 창을 연 버튼이 사라졌으면 창도 닫는다 — 틀린 말을 묻는 창을 확인하지 않게. 진행
  // 중이면 그대로 둔다: 그 동작의 결과로 관계가 바뀌는 중이고, 실패하면 창이 열린 채로 남아야 한다.
  if (confirm !== null && !confirmBusy && !confirmFitsRelation(confirm, relation)) {
    setConfirm(null);
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.screenTitle}>Profile</Text>

        {props.errorMessage ? (
          <Text style={styles.errorText}>{props.errorMessage}</Text>
        ) : props.isLoading || !profile ? (
          <Text style={styles.loading}>{t('Loading…', '불러오는 중…')}</Text>
        ) : (
          <>
            {/* 친구 목록 행과 **같은 컴포넌트**다(2026-09-25 목업) — 크기만 150 으로 키우면
                모서리 · 마크 · 배지 · 배지 홈이 전부 비례로 따라온다. 배지는 뜻 없는
                장식이라 라벨을 달지 않는다(PixelAvatar 주석 참고). */}
            <View testID="friend-profile-avatar" style={styles.avatar}>
              <PixelAvatar imageUri={avatarUri} online={profile.is_online} size={AVATAR_SIZE} />
            </View>

            <Text style={styles.displayName}>{profile.nickname || profile.username}</Text>
            <Text style={styles.handle}>@{profile.handle || profile.username}</Text>

            {profile.is_private === true ? (
              <View testID="private-account-badge" style={styles.privateBadge}>
                <LucideIcon
                  name="lockKeyhole"
                  size={14}
                  color={redesignColors.onDarkSecondary}
                  strokeWidth={2}
                />
                <Text style={styles.privateBadgeText}>{t('Private account', '비공개 계정')}</Text>
              </View>
            ) : null}

            {badge ? (
              <Text
                testID="peer-module-badge"
                style={[
                  styles.badge,
                  // 연결됨만 라임(화면의 "지금 쓸 수 있다" 색), 해제됨은 빨강
                  // (관측된 사실이라 경고로 읽혀야 한다), 알 수 없음은 기본 무채색
                  // — 색만으로도 "확정 아님" 이 읽히게 아무 강조도 주지 않는다.
                  badge.display === PEER_MODULE_DISPLAY.connected && styles.badgeOnline,
                  badge.display === PEER_MODULE_DISPLAY.disconnected && styles.badgeOff,
                ]}
              >
                {badge.label}
              </Text>
            ) : null}

            <Text
              testID="friend-profile-bio"
              style={[styles.bio, profile.bio ? null : styles.bioEmpty]}
            >
              {profile.bio || t('No Status Message', '상태 메시지 없음')}
            </Text>
          </>
        )}

        {/* 버튼 묶음은 프로필을 못 불러왔을 때도 남는다 — 그때 화면을 빠져나가는
            유일한 길이 "Back" 라서, 에러 분기 안에 넣으면 갇힌다. */}
        <View style={styles.actions}>
          {profile && canStart ? (
            <Pressable
              testID="start-conversation"
              accessibilityRole="button"
              onPress={() => setShowStartSheet(true)}
              style={[styles.cta, styles.ctaPrimary]}
            >
              <Text style={styles.ctaPrimaryText}>{t('Start Conversation', '대화 시작')}</Text>
            </Pressable>
          ) : null}
          {profile && relation === FRIEND_RELATION.following ? (
            <Text testID="secret-mutual-hint" style={styles.friendHint}>
              {t('Add each other to use secret chats.', '서로 추가하면 비밀 대화를 쓸 수 있어요')}
            </Text>
          ) : null}

          {profile && canStart ? (
            <Pressable
              testID="friend-groups-open"
              accessibilityRole="button"
              onPress={() => setShowGroupSheet(true)}
              style={[styles.cta, styles.ctaSurface]}
            >
              <Text style={styles.ctaSurfaceText} numberOfLines={1}>
                {groupNames.length > 0 ? groupNames.join(' · ') : t('Add to Group', '그룹에 넣기')}
              </Text>
            </Pressable>
          ) : null}

          {profile ? (
            <AddFriendAction
              relation={relation}
              adding={props.addingFriend === true}
              onPress={props.onAddFriend}
              socialCapable={props.socialCapable === true}
              targetPrivate={profile.is_private === true}
              onDecline={props.onDeclineRequest}
              onCancelRequest={
                props.onUnfollow !== undefined ? () => setConfirm('cancelRequest') : undefined
              }
              onMessage={props.onOpenNormalChat}
              onUnblock={props.onUnblock !== undefined ? () => setConfirm('unblock') : undefined}
            />
          ) : null}

          {/* 파괴적 동작이라 대화 시작 버튼과 **색을 갈라** 둔다 — 목업의 어두운 면 +
              빨간 글씨다. 라임(주행동) 바로 아래지만 눈에 먼저 들어오지 않는다. */}
          {isFriend && props.onRemoveFriend !== undefined ? (
            <Pressable
              testID="remove-friend"
              onPress={() => setConfirm('remove')}
              disabled={props.removing === true}
              accessibilityRole="button"
              accessibilityState={{ disabled: props.removing === true }}
              style={[styles.cta, styles.ctaSurface, props.removing === true && styles.ctaBusy]}
            >
              <Text style={styles.ctaDangerText}>
                {props.removing === true
                  ? t('Removing…', '삭제하는 중…')
                  : t('Delete Contact', '친구 삭제')}
              </Text>
            </Pressable>
          ) : null}

          {profile && relation === FRIEND_RELATION.following && props.onUnfollow !== undefined ? (
            <Pressable
              testID="unfollow-user"
              onPress={() => setConfirm('unfollow')}
              disabled={props.relationBusy === true}
              accessibilityRole="button"
              accessibilityState={{ disabled: props.relationBusy === true }}
              style={[styles.cta, styles.ctaSurface, props.relationBusy === true && styles.ctaBusy]}
            >
              <Text style={styles.ctaDangerText}>{t('Remove', '추가 취소')}</Text>
            </Pressable>
          ) : null}

          {profile && props.onBlock !== undefined && blockable(relation) ? (
            <Pressable
              testID="block-user"
              onPress={() => setConfirm('block')}
              disabled={props.relationBusy === true}
              accessibilityRole="button"
              accessibilityState={{ disabled: props.relationBusy === true }}
              style={[styles.cta, styles.ctaSurface, props.relationBusy === true && styles.ctaBusy]}
            >
              <Text style={styles.ctaDangerText}>{t('Block', '차단')}</Text>
            </Pressable>
          ) : null}

          {profile &&
          props.onReport !== undefined &&
          relation !== FRIEND_RELATION.self &&
          relation !== FRIEND_RELATION.unknown ? (
            <Pressable
              testID="report-user"
              onPress={() => setShowReportSheet(true)}
              accessibilityRole="button"
              style={[styles.cta, styles.ctaSurface]}
            >
              <Text style={styles.ctaDangerText}>{t('Report', '신고')}</Text>
            </Pressable>
          ) : null}

          <Pressable
            testID="profile-back"
            accessibilityRole="button"
            onPress={props.onBack}
            style={styles.backLink}
          >
            <Text style={styles.backLinkText}>{t('Back', '뒤로가기')}</Text>
          </Pressable>
        </View>
      </ScrollView>

      <ActionSheet
        visible={showStartSheet}
        title="Start Conversation"
        subtitle={t('Choose a conversation type', '대화 종류를 고르세요')}
        actions={startActions}
        testIDPrefix="open"
        closeLabel={t('Close conversation type picker', '대화 종류 고르기 닫기')}
        onClose={() => setShowStartSheet(false)}
      />

      {showGroupSheet && profile ? (
        <FriendGroupSheet username={profile.username} onClose={() => setShowGroupSheet(false)} />
      ) : null}

      {showReportSheet ? (
        <ReportUserSheet
          canBlock={props.onBlock !== undefined && relation !== FRIEND_RELATION.blocked}
          busy={props.reporting === true}
          onSubmit={(form) => props.onReport?.(form, () => setShowReportSheet(false))}
          onClose={() => setShowReportSheet(false)}
        />
      ) : null}

      {/* 삭제는 되돌릴 수 없다(서버가 **양방향** Follow 를 지운다) — 그래서 실행과
          버튼 사이에 이 창이 있다. 진행 중에는 창을 닫지 않는다: 여기서 닫히면
          화면은 돌아왔는데 삭제는 그대로 진행되는 상태가 된다.
          2026-10-27: 추가 취소 · 요청 취소 · 차단 · 차단 해제도 같은 창을 쓴다(한 번에 하나).
          제목은 Michroma 라 영어로 둔다(한글 글리프가 없다). */}
      {confirm !== null ? (
        <ConfirmDialog
          visible
          {...confirmCopy(confirm, t)}
          cancelLabel={t('Cancel', '취소')}
          isPending={confirmBusy}
          onConfirm={() => {
            if (confirm === 'remove') props.onRemoveFriend?.();
            else if (confirm === 'unfollow' || confirm === 'cancelRequest') {
              props.onUnfollow?.(closeConfirm);
            } else if (confirm === 'block') props.onBlock?.(closeConfirm);
            else props.onUnblock?.(closeConfirm);
          }}
          onDismiss={closeConfirm}
        />
      ) : null}
    </SafeAreaView>
  );
}

/** 확인 창 문구 — 동작마다 제목 · 안내 · 버튼 글자 · testID 앞머리. */
function confirmCopy(
  kind: PendingConfirm,
  t: Translate,
): {
  title: string;
  body: string;
  confirmLabel: string;
  pendingLabel: string;
  testIDPrefix: string;
} {
  switch (kind) {
    case 'remove':
      return {
        title: 'Delete Contact',
        body: t(
          'Are you sure you want to delete this contact? You can add this contact again later if needed.',
          '이 연락처를 삭제할까요? 필요하면 나중에 다시 추가할 수 있어요.',
        ),
        confirmLabel: t('Delete', '삭제'),
        pendingLabel: t('Deleting…', '삭제하는 중…'),
        // 예전 testID 그대로 — 기존 계약(테스트 · e2e)이 이 이름을 쓴다.
        testIDPrefix: 'delete-contact',
      };
    case 'unfollow':
      return {
        title: 'Remove Contact',
        body: t(
          'Remove this person from your contacts? You can add them again later.',
          '추가를 취소할까요? 필요하면 나중에 다시 추가할 수 있어요.',
        ),
        confirmLabel: t('Remove', '추가 취소'),
        pendingLabel: t('Removing…', '취소하는 중…'),
        testIDPrefix: 'confirm-unfollow',
      };
    case 'cancelRequest':
      return {
        title: 'Cancel Request',
        body: t('Cancel your request to this account?', '보낸 요청을 취소할까요?'),
        confirmLabel: t('Cancel Request', '요청 취소'),
        pendingLabel: t('Canceling…', '취소하는 중…'),
        testIDPrefix: 'confirm-cancel-request',
      };
    case 'block':
      return {
        title: 'Block User',
        body: t(
          "Block this person? You'll be removed from each other's friends, and they won't be able to find or message you.",
          '차단할까요? 서로 추가가 모두 풀리고, 상대는 나를 찾거나 메시지를 보낼 수 없어요.',
        ),
        confirmLabel: t('Block', '차단'),
        pendingLabel: t('Blocking…', '차단하는 중…'),
        testIDPrefix: 'confirm-block',
      };
    case 'unblock':
      return {
        title: 'Unblock User',
        body: t(
          "Unblock this person? You'll need to add each other again.",
          '차단을 해제할까요? 다시 연락하려면 새로 추가해야 해요.',
        ),
        confirmLabel: t('Unblock', '차단 해제'),
        pendingLabel: t('Unblocking…', '해제하는 중…'),
        testIDPrefix: 'confirm-unblock',
      };
  }
}

/**
 * 친구가 아닐 때 대화 시작 자리에 오는 버튼 — 요청 보내기 · 수락 · 요청 보냄(누를 수 없음).
 * 2026-10-27: 나도 추가 + 메시지(나를 추가함) · 요청됨(누르면 취소) · 차단 해제(차단함)도 여기다.
 *
 * 친구 · 추가함 · 나 자신 · 관계를 아직 모를 때는 아무것도 그리지 않는다.
 */
function AddFriendAction({
  relation,
  adding,
  onPress,
  socialCapable,
  targetPrivate,
  onDecline,
  onCancelRequest,
  onMessage,
  onUnblock,
}: {
  relation: FriendRelation;
  adding: boolean;
  onPress: (() => void) | undefined;
  socialCapable: boolean;
  /** 상대가 비공개 계정 — "추가" 가 아니라 "요청" 이다. */
  targetPrivate: boolean;
  onDecline: (() => void) | undefined;
  /** 요청됨을 눌렀다 — 확인 창을 연다. 없으면(옛 서버) 누를 수 없다. */
  onCancelRequest: (() => void) | undefined;
  onMessage: () => void;
  onUnblock: (() => void) | undefined;
}) {
  const t = useT();
  if (relation === FRIEND_RELATION.requested) {
    const cancellable = onCancelRequest !== undefined;
    return (
      <>
        <Pressable
          testID="friend-request-sent"
          accessibilityRole="button"
          accessibilityState={{ disabled: !cancellable }}
          disabled={!cancellable}
          onPress={onCancelRequest}
          style={[styles.cta, styles.ctaPending]}
        >
          <Text style={styles.ctaMutedText}>{t('Requested', '요청됨')}</Text>
        </Pressable>
        <Text style={styles.friendHint}>
          {t(
            'You can start a conversation once they accept.',
            '상대가 수락하면 대화를 시작할 수 있어요.',
          )}
        </Text>
      </>
    );
  }
  if (relation === FRIEND_RELATION.blocked) {
    if (onUnblock === undefined) return null;
    return (
      <>
        <Pressable
          testID="unblock-user"
          accessibilityRole="button"
          onPress={onUnblock}
          style={[styles.cta, styles.ctaPrimary]}
        >
          <Text style={styles.ctaPrimaryText}>{t('Unblock', '차단 해제')}</Text>
        </Pressable>
        <Text testID="blocked-user-hint" style={styles.friendHint}>
          {t("You've blocked this person.", '차단한 사용자예요.')}
        </Text>
      </>
    );
  }
  if (relation === FRIEND_RELATION.follower) {
    return (
      <>
        <Pressable
          testID="follow-back"
          accessibilityRole="button"
          accessibilityState={{ disabled: adding }}
          disabled={adding}
          onPress={onPress}
          style={[styles.cta, styles.ctaPrimary, adding && styles.ctaBusy]}
        >
          <Text style={styles.ctaPrimaryText}>
            {adding ? t('Adding…', '추가하는 중…') : t('Add Back', '나도 추가')}
          </Text>
        </Pressable>
        {/* 상대가 나를 추가해 둬서 일반 메시지는 지금도 보낼 수 있다(서버 규칙). 비밀 대화는
            서로 추가가 된 뒤에. */}
        <Pressable
          testID="message-user"
          accessibilityRole="button"
          onPress={onMessage}
          style={[styles.cta, styles.ctaSurface]}
        >
          <Text style={styles.ctaSurfaceText}>{t('Message', '메시지')}</Text>
        </Pressable>
        <Text testID="friend-only-chat-hint" style={styles.friendHint}>
          {t('This person added you.', '나를 추가한 사람이에요.')}
        </Text>
      </>
    );
  }
  if (relation !== FRIEND_RELATION.none && relation !== FRIEND_RELATION.incoming) return null;

  const accepting = relation === FRIEND_RELATION.incoming;
  const label = adding
    ? accepting
      ? t('Accepting…', '수락하는 중…')
      : t('Sending…', '보내는 중…')
    : accepting
      ? t('Accept Friend Request', '친구 요청 수락')
      : !socialCapable
        ? t('Add Friend', '친구 추가')
        : targetPrivate
          ? t('Request', '요청')
          : t('Add', '추가');
  return (
    <>
      <Pressable
        testID={accepting ? 'accept-friend' : 'add-friend'}
        accessibilityRole="button"
        accessibilityState={{ disabled: adding }}
        disabled={adding}
        onPress={onPress}
        style={[styles.cta, styles.ctaPrimary, adding && styles.ctaBusy]}
      >
        <Text style={styles.ctaPrimaryText}>{label}</Text>
      </Pressable>
      {accepting && onDecline !== undefined ? (
        <Pressable
          testID="decline-friend"
          accessibilityRole="button"
          accessibilityState={{ disabled: adding }}
          disabled={adding}
          onPress={onDecline}
          style={[styles.cta, styles.ctaSurface, adding && styles.ctaBusy]}
        >
          <Text style={styles.ctaSurfaceText}>{t('Decline', '거절')}</Text>
        </Pressable>
      ) : null}
      <Text testID="friend-only-chat-hint" style={styles.friendHint}>
        {accepting
          ? t(
              'Accept their request to start a conversation.',
              '요청을 수락하면 대화를 시작할 수 있어요.',
            )
          : !socialCapable
            ? t(
                'Add as a friend to start a conversation.',
                '친구로 추가하면 대화를 시작할 수 있어요.',
              )
            : targetPrivate
              ? t(
                  'Private account. You can talk once they accept your request.',
                  '비공개 계정이에요. 상대가 수락하면 대화할 수 있어요.',
                )
              : t('Add them to start a conversation.', '추가하면 대화를 시작할 수 있어요.')}
      </Text>
    </>
  );
}

/** 내 프로필과 같은 값 — 두 화면의 아바타가 같은 크기여야 한다(목업 실측 150pt). */
const AVATAR_SIZE = 150;
/** 파괴적 문구 빨강 — 이미 검정 화면에서 쓰이는 값이다(새 색 아님). */
const DANGER = dsColor.accent.red.a500;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  body: {
    flexGrow: 1,
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingTop: 8,
    paddingBottom: 28,
    alignItems: 'center',
  },
  // 목업의 타이틀은 화면 왼쪽 끝에 붙어 있다. 가운데 정렬된 부모(body) 안이라
  // alignSelf 로 왼쪽에 못 박고, 폭을 100% 로 줘야 줄바꿈 기준이 화면 폭이 된다.
  screenTitle: {
    ...redesignType.displayHero,
    color: redesignColors.onDarkAccent,
    alignSelf: 'stretch',
  },
  avatar: { marginTop: 44 },
  displayName: {
    marginTop: 26,
    color: redesignColors.onDarkPrimary,
    fontSize: 20,
    fontFamily: fontFamily.bold,
  },
  handle: {
    marginTop: 8,
    color: redesignColors.onDarkSecondary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  badge: {
    marginTop: 12,
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.semibold,
    borderWidth: 1,
    borderColor: redesignColors.surface,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
    overflow: 'hidden',
  },
  badgeOnline: { color: redesignColors.lime, borderColor: redesignColors.lime },
  // 비공개 계정 표시 — 핸들 아래 흐린 한 줄(자물쇠 + 글자). 모듈 배지처럼 테두리를 두르지 않는다:
  // 상태가 아니라 계정 설정이다.
  privateBadge: { marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 5 },
  privateBadgeText: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  // 해제됨 전용 — 이 화면의 에러 문구와 같은 빨강이다. 새 색을 짓지 않았다.
  badgeOff: { color: DANGER, borderColor: DANGER },
  bio: {
    marginTop: 26,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    lineHeight: 24,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  bioEmpty: { color: redesignColors.onDarkSecondary },
  errorText: { marginTop: 40, color: DANGER, fontSize: 13, fontFamily: fontFamily.medium },
  loading: {
    marginTop: 40,
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
  },
  // 버튼 묶음은 항상 화면 아래쪽에 눌린다 — 상태메시지가 한 줄이든 다섯 줄이든
  // Start Conversation 이 같은 자리에 있어야 한다. body 의 flexGrow 와 짝이다.
  actions: { alignSelf: 'stretch', marginTop: 'auto', paddingTop: 40 },
  // 라운드 4 = 이 앱의 정본 CTA 반경(auth-primary-button.tsx). 내 프로필 버튼과
  // 같은 모양이다.
  cta: {
    height: redesignLayout.ctaHeight,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaPrimary: { backgroundColor: redesignColors.ctaBackground },
  ctaSurface: { backgroundColor: redesignColors.surface, marginTop: 12 },
  ctaBusy: { opacity: 0.5 },
  ctaPrimaryText: { ...redesignType.ctaLabel, color: redesignColors.ctaText },
  ctaDangerText: { ...redesignType.ctaLabel, color: DANGER },
  // 어두운 면 위의 보통 동작(메시지 · 거절) — 파괴적이지 않아 빨강이 아니다.
  ctaSurfaceText: { ...redesignType.ctaLabel, color: redesignColors.onDarkPrimary },
  // 요청을 보내 둔 상태 — 누를 수 없는 버튼이라 라임(주행동)이 아니라 어두운 면에 흐린 글씨.
  ctaPending: { backgroundColor: redesignColors.surface },
  ctaMutedText: { ...redesignType.ctaLabel, color: redesignColors.onDarkSecondary },
  friendHint: {
    marginTop: 12,
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  backLink: { marginTop: 20, paddingVertical: 8, alignItems: 'center' },
  backLinkText: { ...redesignType.label, color: redesignColors.onDarkPrimary },
});
