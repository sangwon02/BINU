import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { HighlightedText } from '@/components/highlighted-text';
import { FilledLockIcon } from '@/components/icons/filled-lock-icon';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import type { ChatRow } from '@/features/chats/chats-model';
import { unreadBadgeLabel } from '@/features/chats/chats-selectors';
import { ownerLineLabel } from '@/features/chats/secret-room-owner';
import { PixelAvatar } from '@/features/friends/components/friend-row';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/**
 * 대화 목록의 **한 줄**. 채팅 목록(`chats-home-view`)과 채팅 검색 화면이 같이 쓴다.
 *
 * 원래 이 JSX 는 목록 화면의 `renderItem` 안에 통째로 들어 있었는데, 2026-08 목업의
 * 채팅 검색 화면이 "최근 검색 기록" 을 **목록과 똑같은 행**으로 그리라고 정하면서
 * 두 번째 사본이 생길 참이었다. 행을 복사하면 아바타 크기 · 날짜 자리 · (ME) 표식 ·
 * 안읽음 배지가 화면마다 조용히 갈린다(친구 목록이 `FriendRow` 하나로 세 화면을
 * 그리는 것과 같은 이유). 그래서 행만 여기로 떼어냈다.
 *
 * 스와이프(고정/나가기)는 **여기 없다** — 목록 화면만 `SwipeableChatRow` 로 감싼다.
 * 검색 화면의 기록 행에는 그 동작이 없기 때문이다.
 */

/** 목록 좌우 여백. 행과 헤더·탭 줄이 같은 값을 써야 세로선이 맞는다. */
export const GUTTER = 20;

/**
 * 행 앞머리 표식(고정·잠금·비밀)의 접근성 라벨.
 *
 * 예전엔 제목 문자열 앞에 이모지('📌 ' '🔑 ' '🔒 ')를 그냥 붙여 놨다. 화면에서는
 * OS 이모지 폰트가 제멋대로 렌더돼(안드로이드 노토 vs iOS 애플 컬러) 검정+라임
 * 톤에서 혼자 알록달록하게 튀었고, 스크린리더는 이모지 이름을 그대로 읽어 "압정
 * 열쇠 자물쇠 홍길동" 같은 소리가 났다. 이제 `UiIcon` 으로 그리고, 아이콘 자체는
 * 장식이라 라벨이 없으므로 감싸는 View 에 이 라벨을 붙인다.
 */
const ROW_FLAG_LABEL = {
  pinned: { en: 'Pinned chat', ko: '고정된 대화' },
  locked: { en: 'Password-protected chat', ko: '비밀번호가 걸린 대화' },
  secret: { en: 'Secret chat', ko: '비밀 대화' },
} as const;

/** 제목 옆 "(ME)" — 내가 만든 방. 스크린리더에는 글자 대신 뜻을 읽힌다. */
const OWNED_BY_ME_LABEL = { en: 'Created by me', ko: '내가 만든 방' } as const;

export interface ChatListRowProps {
  row: ChatRow;
  /** 안읽음 개수. 합산 규칙(`rowUnreadCount`)은 부르는 쪽이 든다 — 화면마다 소스가 다르다. */
  unread: number;
  /** 접속 점. 1:1 상대의 `is_online` 축이다(그룹은 항상 false). */
  online: boolean;
  avatarUri?: string | null;
  pinned?: boolean;
  locked?: boolean;
  /**
   * 미리보기 줄을 다른 글자로 바꾼다 — 검색 결과 행이 "마지막 메시지" 대신 **찾은
   * 대목**을 보여줘야 하기 때문이다. 안 주면 방의 마지막 메시지 그대로.
   */
  preview?: string;
  onPress: () => void;
  /**
   * 검색 화면에서만 넘긴다 — 제목·미리보기에서 일치 조각을 라임으로 칠한다
   * (스펙: "검색어와 일치하는 텍스트 Highlight 처리").
   */
  highlight?: string | null;
  /** 목록 화면의 롱프레스 미리보기. 검색 화면은 안 넘긴다. */
  onLongPress?: () => void;
}

export function ChatListRow(props: ChatListRowProps) {
  const { row } = props;
  const t = useT();
  // 방장이 나인 방은 제목 옆 "(ME)" 로, 상대 방인 방은 아래 줄 알약으로 갈린다 —
  // 목업이 제목 줄에 (ME) 만 그렸기 때문이다. 두 자리 다 조건은 예전 알약과 같다
  // (그룹·비밀방 + owner 를 아는 방에만).
  const ownerKnown =
    (row.isSecret || row.isSecretGroup || row.isGroup) && row.ownerUsername !== null;
  return (
    <Pressable
      testID={`conversation-${row.id}`}
      onLongPress={props.onLongPress}
      delayLongPress={280}
      onPress={props.onPress}
      style={styles.row}
    >
      {/* 친구 탭과 **같은 아바타 컴포넌트**다 — 사진이 없으면 이니셜이 아니라
        픽셀 마크, 오른쪽 위에는 원이 아니라 사각 배지(접속 라임 / 미접속
        회색). 예전엔 여기만 이니셜 + 온라인일 때만 뜨는 둥근 점이라, 같은
        사람이 두 탭에서 다르게 그려졌다. */}
      {/* 단톡방(일반·비밀)은 접속 배지를 아예 안 그린다 — 방에는 "접속"이 없어서 회색
        사각형이 늘 "오프라인"으로 읽혔다. 1:1 만 라임/회색 배지. */}
      <PixelAvatar
        imageUri={props.avatarUri ?? null}
        online={props.online}
        showBadge={!(row.isGroup || row.isSecretGroup)}
      />
      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <View style={styles.rowTitleLine}>
            {/* 2026-09-29 목업: 비밀번호가 걸린 방은 속이 찬 회색 자물쇠(예전엔 열쇠). */}
            {props.locked === true ? (
              <View
                accessible
                accessibilityRole="image"
                accessibilityLabel={t(ROW_FLAG_LABEL.locked.en, ROW_FLAG_LABEL.locked.ko)}
                testID={`row-locked-${row.id}`}
              >
                <FilledLockIcon size={16} color={redesignColors.onDarkMuted} />
              </View>
            ) : null}
            {/* 비밀방 표식만 라임이다 — 이 목록에서 "지금 여는 게 비밀방인가"
              가 가장 잘못 누르기 쉬운 판단이라, 유일하게 색으로도 튀게 뒀다.
              고정·잠금은 부가 정보라 무채색. */}
            {row.isSecret || row.isSecretGroup ? (
              <RowFlag
                icon="lock"
                label={t(ROW_FLAG_LABEL.secret.en, ROW_FLAG_LABEL.secret.ko)}
                color={redesignColors.lime}
                testID={`row-secret-${row.id}`}
              />
            ) : null}
            <Text style={styles.rowTitle} numberOfLines={1}>
              <HighlightedText text={row.title} query={props.highlight} />
              {(row.isGroup || row.isSecretGroup) && row.memberCount ? (
                <Text style={styles.rowGroupCount}> · {row.memberCount}</Text>
              ) : null}
            </Text>
            {/* 목업의 라임 "(ME)" = 내가 만든 방. 비밀 1:1 은 같은 상대와도
              방이 여러 개 생기고 제목(상대 닉네임)이 전부 같아서, 이 표식이
              "어느 쪽이 내 방인지" 를 알려 주는 유일한 단서다. 방장만
              폭파가 가능하다는 권한 차이도 여기서 미리 드러난다.
              스크린리더에는 괄호 글자 대신 뜻을 읽힌다. */}
            {ownerKnown && row.isOwnedByMe ? (
              <Text
                testID={`owner-me-${row.id}`}
                accessibilityLabel={t(OWNED_BY_ME_LABEL.en, OWNED_BY_ME_LABEL.ko)}
                style={styles.rowMine}
              >
                (ME)
              </Text>
            ) : null}
            {/* 2026-09-29 목업: 고정된 방은 이름(과 "(ME)") **뒤**에 속이 찬 회색 압정(lucide pin). */}
            {props.pinned === true ? (
              <View
                accessible
                accessibilityRole="image"
                accessibilityLabel={t(ROW_FLAG_LABEL.pinned.en, ROW_FLAG_LABEL.pinned.ko)}
                testID={`row-pinned-${row.id}`}
              >
                <LucideIcon
                  name="pushpin"
                  size={15}
                  color={redesignColors.onDarkMuted}
                  fill={redesignColors.onDarkMuted}
                />
              </View>
            ) : null}
          </View>
          <Text style={styles.rowTime}>{row.timeLabel}</Text>
        </View>
        <View style={styles.rowBottom}>
          {/* 다른 사람이 만든 단톡방 · 비밀 그룹만 아래 줄에 회색 "Owner · 이름" 을 쓴다(내 방은 위
            "(ME)"). 알약 · 왕관 이모지 없이 글자만 — 앱 문구가 영어이고, 목록의 다른 보조 정보와
            같은 톤이다.

            비밀 1:1 은 쓰지 않는다 — 제목이 이미 상대 닉네임이라 이름이 겹치고, "(ME)" 가 없으면
            상대가 만든 방이라는 게 드러난다. 방장을 모르는 방(owner=null)도 쓰지 않는다.

            ⚠️ 일반 단톡방(g_)도 포함한다 (2026-08-16 감사). 서버는 `ctype == 'group'` 인
            **모든** 방에 owner_username 을 채워 내려준다(serialization.py:151).
            ⚠️ 닉네임(`ownerLabel`)을 먼저 쓴다. `ownerUsername` 은 서버 발급 난수
            (`uxe99po2s1p6x`)라 사람이 못 읽는다 (2026-08-17). */}
          {ownerKnown && !row.isOwnedByMe && (row.isGroup || row.isSecretGroup) ? (
            <Text testID={`owner-badge-${row.id}`} style={styles.ownerLine} numberOfLines={1}>
              {ownerLineLabel(row.ownerLabel ?? row.ownerUsername ?? '')}
            </Text>
          ) : null}
          {(row.previewHidden === true || row.previewLock === true) &&
          props.preview === undefined ? (
            // 가려진 보호 글(일반 1:1 모듈 보호) · 비밀채팅 바로가기 — 이모지 대신 자물쇠 아이콘 + 한 줄.
            <View
              style={styles.previewHidden}
              testID={`row-preview-${row.previewLock === true ? 'lock' : 'hidden'}-${row.id}`}
            >
              <UiIcon name="lock" size={14} color={redesignColors.onDarkSecondary} />
              <Text style={styles.rowPreview} numberOfLines={1}>
                {row.preview}
              </Text>
            </View>
          ) : (
            <Text style={styles.rowPreview} numberOfLines={1}>
              <HighlightedText text={props.preview ?? row.preview} query={props.highlight} />
            </Text>
          )}
          {props.unread > 0 ? (
            <UnreadBadge
              count={props.unread}
              testID={`unread-${row.id}`}
              style={styles.rowUnread}
            />
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

/**
 * 행 앞머리 표식 하나. 아이콘은 장식이라 `UiIcon` 에 라벨이 없으므로, 뜻은 감싸는
 * View 가 들고 있어야 한다(위 ROW_FLAG_LABEL 주석 참조).
 */
function RowFlag(props: { icon: 'lock'; label: string; color: string; testID: string }) {
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.label}
      testID={props.testID}
    >
      <UiIcon name={props.icon} size={15} color={props.color} />
    </View>
  );
}

/**
 * 라임 배지 하나 — 탭 옆 숫자와 행 오른쪽 안읽음 배지가 **같은 상자**를 쓴다.
 * 목업 실측이 둘 다 34.4 × 16.8pt / 라임 바탕 / 거의 직각이라, 한 컴포넌트로 두면
 * 한쪽만 손대서 어긋날 자리가 없다.
 */
export function UnreadBadge(props: {
  count: number;
  testID: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.badge, props.style]} testID={props.testID}>
      <Text style={styles.badgeText}>{unreadBadgeLabel(props.count)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // 16 = 아바타와 글자 사이(친구 탭과 같은 값), 14 = 위아래 여백. 아바타 48 과 합쳐
  // 행 피치 76pt — 목업 실측 77.4pt.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: GUTTER,
    paddingVertical: 14,
  },
  rowBody: { flex: 1, gap: 4 },
  // 날짜는 제목보다 **위쪽**에 걸린다(목업) — center 로 맞추면 21pt 제목 한가운데로
  // 내려와 목업보다 7pt 아래에 선다. 그래서 flex-start 다.
  rowTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  // 표식 아이콘들과 제목을 한 줄에 세운다. 예전엔 이모지를 제목 문자열 안에 붙여
  // 놔서 numberOfLines={1} 로 줄일 때 표식이 먼저 잘려 나갈 수 있었다 — 이제
  // 아이콘은 고정 폭이고 제목만 줄어든다.
  rowTitleLine: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  // 21 = 목업 실측(x-하이트 11.0pt). 친구 탭의 이름 줄과 같은 크기다.
  rowTitle: {
    flexShrink: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 21,
    fontFamily: fontFamily.bold,
  },
  rowGroupCount: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
  },
  // "(ME)" 는 제목이 길어도 **안 줄어든다**(flexShrink 0) — 줄어드는 쪽은 제목뿐이다.
  rowMine: {
    flexShrink: 0,
    color: redesignColors.lime,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  // 12 + 자간 0.4 = 목업의 대문자 날짜(`AUG 22, 2026`) 실측. 문자열 자체가 이미
  // 대문자라 textTransform 은 안 쓴다(HH:MM 에는 영향이 없어야 한다).
  rowTime: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.medium,
    letterSpacing: 0.4,
  },
  rowBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  // 다른 사람이 만든 그룹의 "Owner · 이름" — 미리보기보다 작고 흐린 보조 정보.
  ownerLine: {
    flexShrink: 0,
    maxWidth: '45%',
    color: redesignColors.onDarkMuted,
    fontSize: 13,
    fontFamily: fontFamily.semibold,
  },
  rowPreview: {
    flex: 1,
    color: redesignColors.onDarkSecondary,
    fontSize: 16,
    fontFamily: fontFamily.regular,
  },
  previewHidden: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  // 안읽음/탭 배지 — 라임 바탕 + #111111. 검정 화면에서 대비가 가장 크고, 워드마크·
  // 비밀 표식과 같은 규칙이라 "라임은 지금 주목할 것" 으로 일관되게 읽힌다.
  // 34.4 × 16.8pt(목업) → 높이 17 · 좌우 여백 7 · 반경 2(거의 직각).
  badge: {
    height: 17,
    minWidth: 24,
    borderRadius: 2,
    backgroundColor: redesignColors.lime,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 7,
  },
  badgeText: {
    color: redesignColors.onLimeHeadline,
    fontSize: 12,
    fontFamily: fontFamily.bold,
  },
  rowUnread: { marginLeft: 8 },
});
