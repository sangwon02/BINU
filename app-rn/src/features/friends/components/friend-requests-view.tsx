import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { FriendRequest } from '@/api/schemas/friends';
import { UiIcon } from '@/components/icons/ui-icons';
import { ListHero, HERO_MARK } from '@/components/list-hero';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import { displayName, friendHandle } from '../friends-model';
import { GUTTER, PixelAvatar } from './friend-row';
import { dsColor } from '@/theme/design-system';

/**
 * 친구 요청 모아보기 — 친구 탭 헤더의 요청 아이콘이 여는 화면(2026-10-22).
 *
 * 예전엔 친구 탭 안에 `Requests N ▼` · `보낸 요청 N ▼` 접이식 구역이 있었다. 받은 요청은
 * 이제 Contact Request 모달이 하나씩 띄우고, ×로 미뤄 둔 것까지 **한곳에서** 처리하는
 * 자리가 이 화면이다. 보낸 요청도 같이 둔다 — 친구 탭에서 빠지면 갈 곳이 없다.
 *
 * 행 모양은 친구 목록 행(`PersonRow`)과 같은 축(아바타 · 이름 @핸들 · 상태메시지)이고,
 * 받은 요청만 그 아래에 Contact Request 모달과 같은 Decline / Accept 버튼이 붙는다.
 *
 * ── 한쪽 추가 (2026-10-27) ────────────────────────────────────────────────
 * 구역이 셋이 된다(순서 고정): 받은 요청(내가 비공개라 승인 대기) → 나를 추가한 사람(공개인 나를
 * 추가함 · 나도 추가 / 삭제) → 보낸 요청(비공개 계정에 보낸 승인 대기 · 취소). 옛 서버는 요청 줄에
 * 상태가 없어 가운데 구역이 비고, 취소 버튼도 안 넘어온다 — 예전 두 구역 그대로다.
 * 줄을 누르면 그 사람 프로필로 간다.
 */
export interface FriendRequestsViewProps {
  /** 받은 요청(승인 대기). 옛 서버면 받은 줄 전부. */
  requests: FriendRequest[];
  /** 나를 추가한 사람(받은 줄 중 이미 유효한 추가). 없거나 비면 구역을 안 그린다. */
  followers?: FriendRequest[];
  /** 보낸 요청(승인 대기). 옛 서버면 보낸 줄 전부. */
  sentRequests: FriendRequest[];
  /** 수락·거절(그리고 나도 추가 · 삭제 · 취소)이 나가는 중 — 버튼을 잠근다. */
  isSubmitting: boolean;
  onAccept: (requestId: string) => void;
  onReject: (requestId: string) => void;
  /** 나를 추가한 사람을 나도 추가한다 — 서로 추가가 된다. */
  onFollowBack?: (request: FriendRequest) => void;
  /** 나를 추가한 사람을 지운다(그 사람의 Follow 를 지운다 = 거절 경로). */
  onRemoveFollower?: (requestId: string) => void;
  /** 보낸 요청 취소. 서버가 지원할 때만 넘긴다 — 없으면 예전처럼 흐린 "Pending" 만 그린다. */
  onCancelSent?: (request: FriendRequest) => void;
  /** 줄을 눌렀다 — 그 사람 프로필로. 없으면 줄이 눌리지 않는다. */
  onOpenPerson?: (username: string) => void;
  onBack: () => void;
}

export function FriendRequestsView(props: FriendRequestsViewProps) {
  const t = useT();
  const followers = props.followers ?? [];
  const empty =
    props.requests.length === 0 && followers.length === 0 && props.sentRequests.length === 0;
  const openPerson = props.onOpenPerson;
  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          testID="friend-requests-back"
          onPress={props.onBack}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          hitSlop={8}
          style={styles.back}
        >
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
        </Pressable>
        <Text style={styles.title}>Requests</Text>
      </View>

      <ScrollView contentContainerStyle={[styles.body, empty ? styles.bodyFill : null]}>
        {empty ? (
          <ListHero
            testID="friend-requests-empty"
            mark={<OnboardingPixelMark width={84} height={88} color={HERO_MARK} />}
            title="No Requests"
            body={'Contact requests you receive\nwill appear here'}
          />
        ) : null}

        {props.requests.length > 0 ? (
          <Text style={styles.section}>
            {t('Received', '받은 요청')}{' '}
            <Text style={styles.sectionCount}>{props.requests.length}</Text>
          </Text>
        ) : null}
        {props.requests.map((request) => (
          <View
            key={request.request_id}
            testID={`request-${request.request_id}`}
            style={styles.row}
          >
            <RequestPerson request={request} onOpen={openPerson} />
            <View style={styles.actions}>
              <Pressable
                testID={`reject-${request.request_id}`}
                onPress={() => props.onReject(request.request_id)}
                disabled={props.isSubmitting}
                accessibilityRole="button"
                accessibilityState={{ disabled: props.isSubmitting }}
                style={[styles.action, styles.actionGhost]}
              >
                <Text style={styles.actionGhostText}>Decline</Text>
              </Pressable>
              <Pressable
                testID={`accept-${request.request_id}`}
                onPress={() => props.onAccept(request.request_id)}
                disabled={props.isSubmitting}
                accessibilityRole="button"
                accessibilityState={{ disabled: props.isSubmitting }}
                style={[
                  styles.action,
                  props.isSubmitting ? styles.actionBusy : styles.actionPrimary,
                ]}
              >
                <Text style={styles.actionPrimaryText}>Accept</Text>
              </Pressable>
            </View>
          </View>
        ))}

        {followers.length > 0 ? (
          <Text style={[styles.section, props.requests.length > 0 ? styles.sectionGap : null]}>
            {t('Added You', '나를 추가한 사람')}{' '}
            <Text style={styles.sectionCount}>{followers.length}</Text>
          </Text>
        ) : null}
        {followers.map((request) => (
          <View
            key={request.request_id}
            testID={`follower-${request.request_id}`}
            style={styles.row}
          >
            <RequestPerson request={request} onOpen={openPerson} />
            <View style={styles.actions}>
              {props.onRemoveFollower !== undefined ? (
                <Pressable
                  testID={`remove-follower-${request.request_id}`}
                  onPress={() => props.onRemoveFollower?.(request.request_id)}
                  disabled={props.isSubmitting}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: props.isSubmitting }}
                  style={[styles.action, styles.actionGhost]}
                >
                  <Text style={styles.actionGhostText}>{t('Remove', '삭제')}</Text>
                </Pressable>
              ) : null}
              {props.onFollowBack !== undefined ? (
                <Pressable
                  testID={`follow-back-${request.request_id}`}
                  onPress={() => props.onFollowBack?.(request)}
                  disabled={props.isSubmitting}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: props.isSubmitting }}
                  style={[
                    styles.action,
                    props.isSubmitting ? styles.actionBusy : styles.actionPrimary,
                  ]}
                >
                  <Text style={styles.actionPrimaryText}>{t('Add Back', '나도 추가')}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ))}

        {props.sentRequests.length > 0 ? (
          <Text
            style={[
              styles.section,
              props.requests.length > 0 || followers.length > 0 ? styles.sectionGap : null,
            ]}
          >
            {t('Sent', '보낸 요청')}{' '}
            <Text style={styles.sectionCount}>{props.sentRequests.length}</Text>
          </Text>
        ) : null}
        {props.sentRequests.map((request) => (
          <View
            key={request.request_id}
            testID={`sent-request-${request.request_id}`}
            style={[styles.row, styles.sentRow]}
          >
            <RequestPerson request={request} onOpen={openPerson} />
            {props.onCancelSent !== undefined ? (
              <Pressable
                testID={`cancel-sent-${request.request_id}`}
                onPress={() => props.onCancelSent?.(request)}
                disabled={props.isSubmitting}
                accessibilityRole="button"
                accessibilityState={{ disabled: props.isSubmitting }}
                style={[styles.action, styles.actionGhost, styles.actionCompact]}
              >
                <Text style={styles.actionGhostText}>{t('Cancel', '취소')}</Text>
              </Pressable>
            ) : (
              // 옛 서버 — 보낸 요청에 내가 할 일이 없다. 누를 것처럼 보이지 않게 흐린 글자만.
              <Text style={styles.pending}>Pending</Text>
            )}
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * 아바타 · 이름 @핸들 · 상태메시지 — 친구 목록 행과 같은 배치. `onOpen` 이 있으면 눌러서 그
 * 사람 프로필로 간다(버튼 줄은 이 바깥이라 버튼을 누른 것이 프로필 이동으로 새지 않는다).
 */
function RequestPerson({
  request,
  onOpen,
}: {
  request: FriendRequest;
  onOpen?: (username: string) => void;
}) {
  if (onOpen === undefined) return <RequestPersonBody request={request} />;
  return (
    <Pressable
      testID={`open-request-person-${request.request_id}`}
      accessibilityRole="button"
      onPress={() => onOpen(request.username)}
      style={styles.personPress}
    >
      <RequestPersonBody request={request} />
    </Pressable>
  );
}

function RequestPersonBody({ request }: { request: FriendRequest }) {
  return (
    <View style={styles.person}>
      <PixelAvatar
        imageUri={resolveProfileImageUri(request.profile_image_url ?? null)}
        // 요청 응답에는 접속 상태가 없다 — 회색(오프라인) 배지로 둔다.
        online={false}
      />
      <View style={styles.personBody}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={1}>
            {displayName(request)}
          </Text>
          <Text style={styles.handle} numberOfLines={1}>
            @{friendHandle(request)}
          </Text>
        </View>
        {request.bio ? (
          <Text style={styles.status} numberOfLines={1}>
            {request.bio}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  // 친구 검색 화면과 같은 틀 — ‹ 상자(36)를 왼쪽 8 에 붙인다.
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 8,
    paddingRight: GUTTER,
    paddingBottom: 10,
  },
  back: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { color: redesignColors.onDarkPrimary, fontSize: 20, fontFamily: fontFamily.bold },

  body: { paddingBottom: 24 },
  bodyFill: { flexGrow: 1 },
  // 친구 탭의 `Contacts {n}` 줄과 같은 말투 — 숫자만 라임.
  section: {
    paddingHorizontal: GUTTER,
    paddingTop: 6,
    paddingBottom: 4,
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  sectionGap: { marginTop: 16 },
  sectionCount: { color: redesignColors.lime },

  row: { paddingHorizontal: GUTTER, paddingVertical: 12, gap: 12 },
  sentRow: { flexDirection: 'row', alignItems: 'center' },
  person: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 16 },
  // 누르는 줄일 때 바깥 상자 — 안쪽 `person` 이 하던 늘어남(flex 1)을 대신 맡는다.
  personPress: { flex: 1 },
  personBody: { flex: 1, gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'baseline', gap: 9 },
  name: {
    color: redesignColors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.bold,
    flexShrink: 1,
  },
  // 핸들은 이름이 길어도 안 줄어든다 — 목록 행과 같은 규칙.
  handle: {
    color: redesignColors.onDarkSecondary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
    flexShrink: 0,
  },
  status: { color: redesignColors.onDarkSecondary, fontSize: 15, fontFamily: fontFamily.regular },

  // 버튼 줄은 이름 글자 시작선(아바타 48 + 간격 16)에 맞춘다.
  actions: { flexDirection: 'row', gap: 10, marginLeft: 64 },
  // Contact Request 모달과 같은 색 · 모서리, 높이만 목록에 맞게 낮췄다.
  action: {
    flex: 1,
    height: 40,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPrimary: { backgroundColor: redesignColors.ctaBackground },
  actionBusy: { backgroundColor: dsColor.neutral.n400 },
  actionPrimaryText: { color: redesignColors.ctaText, fontSize: 15, fontFamily: fontFamily.bold },
  actionGhost: { backgroundColor: dsColor.neutral.n600 },
  // 보낸 요청 줄 오른쪽 끝의 취소 — 줄 안에 붙는 버튼이라 늘어나지 않는다.
  actionCompact: { flex: 0, paddingHorizontal: 16 },
  actionGhostText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
  pending: { color: redesignColors.onDarkSecondary, fontSize: 14, fontFamily: fontFamily.regular },
});
