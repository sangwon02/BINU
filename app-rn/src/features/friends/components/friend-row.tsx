import type { ReactNode } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import type { FriendSummary } from '@/api/schemas/friends';
import { HighlightedText } from '@/components/highlighted-text';
import { UiIcon } from '@/components/icons/ui-icons';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import { PokeButton } from '@/features/poke/components/poke-button';

import { displayName } from '../friends-model';
import { dsColor } from '@/theme/design-system';

/**
 * 사람 한 줄 — 친구 목록 · 내 카드 · 친구 검색이 **같은 컴포넌트**를 쓴다.
 *
 * 왜 파일을 뗐나: 스펙 Section B 가 "사용자 본인 프로필 정보 표시 → Section D와 동일
 * 구조" 라고 못 박는다. 예전에는 내 카드와 친구 행이 같은 스타일을 **각자 손으로**
 * 짜 맞춘 두 벌이라 이미 어긋나 있었다(이름 크기 22 vs 21, 이름 폴백 `'Me'` vs
 * `displayName()`, 아바타 URL 을 푸는 계층도 서로 달랐다). 한 컴포넌트로 합치면
 * "동일 구조" 가 규율이 아니라 **타입**이 된다 — 어긋날 자리가 없다.
 *
 * 친구 검색 화면(Section A)도 같은 줄을 그려야 해서 세 번째 사용처가 된다.
 */

/**
 * 화면 좌우 여백. 헤더·내 카드·구분선·Friends 행·목록 행·히어로가 **전부** 이 하나를
 * 쓴다(좌우 같은 값) — 목업이 그것들을 한 축에 세워 놓았기 때문이다.
 *
 * 16 = 목업 실측. 목업 PNG(766px 폭, 1pt = 1.88px)에서 아바타 왼쪽 변이 29.6px,
 * 구분선 오른쪽 끝이 오른쪽에서 29.3px — 둘 다 15.7pt 다.
 *
 * ⚠️ 공용 토큰 `redesignLayout.screenPaddingX`(24) 를 **일부러 안 쓴다.** 그 토큰은
 * 온보딩·welcome 이 같이 쓰는 값이라 여기서 16 으로 내리려고 토큰을 건드리면 저 두
 * 화면 여백까지 같이 움직인다. 그래서 친구 쪽만 로컬 상수로 떼어 냈다.
 *
 * 2026-11-02 Figma 친구 탭(2191:4518)·디자인 시스템 그리드 여백에 맞춰 16 → 20.
 */
export const GUTTER = 20;

/**
 * 아바타 한 변. 내 카드와 친구 행이 **같은 값**을 쓴다.
 *
 * 값은 눈대중이 아니라 목업 PNG 를 재서 나온 것이다: 89px = 47.3pt ≈ 48, 모서리
 * 반경 6, 행 피치 151px = 80.3pt = 48 + 위아래 16.
 *
 * 2026-11-02 Figma 친구 탭(2191:4518): 아바타 46 · 반경 4 · 행 높이 78(= 46 + 위아래 16,
 * Figma 는 배지까지 50 상자 + 위아래 14). 이름 글자 시작 x = 20 + 46 + 16 = 82 로 Figma 와 같다.
 */
export const AVATAR = 46;

/** 오프라인 배지. 목업에서 스포이드로 뽑은 값 — 라임 자리에 그대로 들어가는 회색이다. */
export const BADGE_OFFLINE = dsColor.neutral.n400; // Figma 친구 탭 Offline 배지

/**
 * 사진 없을 때의 바탕 · 픽셀 B 색. 2026-09-25 목업(아바타 112px 캡처)에서 스포이드로
 * 뽑은 값이다 — 예전(#1C1C1C / #5A5A5A)보다 바탕은 한 단계 밝고 마크는 훨씬 어두워서
 * B 가 바탕에 묻히듯 은은하게 보인다. 말풍선 아바타(message-bubble)도 이 값을 쓴다.
 */
export const AVATAR_FALLBACK_BG = dsColor.neutral.n700; // 2026-11-02 Figma 친구 탭 (옛 #20201E)
export const AVATAR_FALLBACK_MARK = dsColor.neutral.n500; // (옛 #39393B)

/** `nameFirst` 일 때 핸들이 줄어들 수 있는 최소 폭 — `@` 와 앞 너덧 글자("@qa_l…"). */
export const HANDLE_MIN_WIDTH = 56;

/** 안 고른 체크박스 바탕 — 목업 실측. 시트의 줄 바탕과 같은 값이다. */
const CHECKBOX_OFF = dsColor.neutral.n600;
/** 안 고른 칸의 흐린 체크 — 목업 실측. */
const CHECK_OFF = dsColor.neutral.n400;

export interface PersonRowProps {
  testID: string;
  /** 이름 줄. 스펙 D: 최대 1줄, 넘치면 말줄임. */
  name: string;
  /** `@` 없이 넘긴다 — 붙이는 건 이 컴포넌트 몫이다. 없으면 그 조각을 안 그린다. */
  handle?: string | null;
  /** 상태메시지. 스펙 D: 최대 1줄, 넘치면 말줄임. 없으면 그 줄을 안 그린다. */
  status?: string | null;
  /** **이미 절대 URL 로 푼** 프로필 사진. 없으면 기본 프로필(픽셀 B)이 들어간다. */
  imageUri?: string | null;
  /** 스펙 D 의 Online Status — Active(라임) / Offline(회색). */
  online: boolean;
  onPress: () => void;
  /**
   * 아이콘·아바타뿐인 줄이 아니라 이름이 이미 읽히므로 보통은 안 넘긴다.
   * 내 카드처럼 "이 줄이 누구인지" 가 이름만으로 안 드러나는 자리에서만 쓴다.
   */
  accessibilityLabel?: string;
  /**
   * 지금 검색 중인 문자열. 넘기면 이름·핸들에서 **일치하는 조각만** 라임으로 칠한다
   * (스펙 `친구 검색 - 일치 검색어 표시`). 검색 화면에서만 쓴다 — 친구 목록과 내
   * 카드, 최근 검색 기록은 검색어가 없으므로 안 넘긴다.
   */
  highlight?: string | null;
  /**
   * 다중 선택 목록(2026-08 목업 `Select Contacts`)에서만 넘긴다 — 줄 오른쪽 끝에
   * 체크박스를 그리고 역할을 `button` 대신 `checkbox` 로 바꾼다.
   *
   * `undefined` 면 체크박스 **자리 자체가 없다**. 친구 목록·검색·내 카드는 고르는
   * 화면이 아니라서 빈 사각형이 붙으면 "왜 안 눌리지" 가 된다.
   */
  selected?: boolean;
  /**
   * 이름을 먼저 지킨다 — 한 줄이 넘치면 **핸들이 먼저** 줄고(최소 {@link HANDLE_MIN_WIDTH}),
   * 그래도 모자라면 이름이 준다. 고르는 목록(Select Contacts)에서만 넘긴다: 오른쪽에 체크박스까지
   * 있어 줄이 좁아, 긴 이름이 "QA Long …" 으로 잘리고 핸들만 다 보였다(2026-10-23 QA). 누구를
   * 고르는지는 이름으로 읽는다. 친구 목록 · 검색 · 내 카드는 스펙 D 그대로(핸들은 안 줄인다).
   */
  nameFirst?: boolean;
  /**
   * 접속 배지를 그릴지. 기본은 그린다(친구 목록 · 검색 · 내 카드). 아이디 검색(친구 추가 화면)은
   * 친구 아닌 사람도 섞여서, 접속 상태를 알 수 없는 줄은 `false` 로 넘겨 배지 자리를 비운다 —
   * 회색 배지를 그리면 "오프라인" 으로 읽힌다.
   */
  showPresence?: boolean;
  /**
   * 줄 오른쪽 끝에 붙는 것(아이디 검색의 관계 칩 "친구" · "요청 보냄" 등). 없으면 아무것도 안 붙는다.
   * 체크박스(`selected`)와 같이 쓰는 곳은 없다.
   *
   * 넘기면 **핸들도 줄어든다**(최소 {@link HANDLE_MIN_WIDTH}, 끝 말줄임). 칩이 폭을 먹는데 핸들이
   * 안 줄면 이름만 눌려 사라지고, 긴 핸들은 줄 밖으로 넘쳐 칩 밑에 깔린다. 안 넘기면 스펙 D 그대로다.
   */
  trailing?: ReactNode;
  /**
   * 줄 오른쪽 끝의 작은 고정폭 버튼(친구 탭의 콕 버튼 · 2026-11-11). {@link trailing} 과 달리
   * **핸들 규칙(스펙 D: 말줄임 없음)을 바꾸지 않는다** — 폭이 일정한 아이콘이라 이름만 줄면 된다.
   */
  accessory?: ReactNode;
}

/**
 * 목록 한 줄 — 아바타 · (이름 @핸들) · 상태메시지.
 *
 * 이름과 핸들이 **한 줄에** 붙는 것이 목업의 요점이다(예전엔 위아래 두 줄이었다).
 * 그 한 줄 안에서 스펙이 요구하는 것은 비대칭이다 —
 *   - Username: "최대 1줄까지 표시, **Handle 영역을 유지하는 내에서** 말줄임 처리"
 *   - Handle:   "전체 텍스트 표시, **말줄임 처리하지 않음**"
 * 그래서 줄어드는 쪽은 이름 하나뿐이다({@link styles.handle} 의 `flexShrink: 0`).
 */
export function PersonRow(props: PersonRowProps) {
  const selectable = props.selected !== undefined;
  const hasTrailing = props.trailing !== undefined;
  return (
    <Pressable
      testID={props.testID}
      onPress={props.onPress}
      accessibilityRole={selectable ? 'checkbox' : 'button'}
      accessibilityState={selectable ? { checked: props.selected } : undefined}
      accessibilityLabel={props.accessibilityLabel}
      style={styles.personRow}
    >
      <PixelAvatar
        imageUri={props.imageUri}
        online={props.online}
        showBadge={props.showPresence !== false}
      />
      <View style={styles.rowBody}>
        <View style={styles.nameRow}>
          <Text style={styles.personName} numberOfLines={1} ellipsizeMode="tail">
            <HighlightedText text={props.name} query={props.highlight} />
          </Text>
          {props.handle ? (
            <Text
              style={[
                styles.handle,
                props.nameFirst === true && styles.handleShrinksFirst,
                hasTrailing && styles.handleShrinksWithName,
              ]}
              numberOfLines={1}
              ellipsizeMode={hasTrailing ? 'tail' : undefined}
            >
              {/* `@` 는 항상 회색이다 — 목업에서 `@ABC` 의 골뱅이는 안 칠해져 있다. */}
              @<HighlightedText text={props.handle} query={props.highlight} />
            </Text>
          ) : null}
        </View>
        {props.status ? (
          <Text style={styles.status} numberOfLines={1} ellipsizeMode="tail">
            {/* 상태 메시지로도 찾는다 — 걸린 글자는 라임(2026-09-29 친구 공유 목업). */}
            <HighlightedText text={props.status} query={props.highlight} />
          </Text>
        ) : null}
      </View>
      {props.trailing}
      {props.accessory}
      {selectable ? (
        <View style={[styles.checkbox, props.selected === true && styles.checkboxOn]}>
          {/* 2026-09-29 목업: 안 고른 칸에도 흐린 체크가 보인다(눌러서 고르는 칸이라는 표시).
              고르면 라임 채움 위 잉크색(ctaText) 체크. */}
          <UiIcon
            name="check"
            size={15}
            color={props.selected === true ? redesignColors.ctaText : CHECK_OFF}
          />
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * 친구 한 명을 {@link PersonRow} 로 옮기는 얇은 어댑터.
 *
 * `bio` 는 지금 `GET /friends` 가 안 내려준다(스키마 주석) — 그래서 실제로는 두 줄로
 * 보이고, 서버가 요약에 담기 시작하면 그날부터 저절로 세 줄이 된다.
 */
export function FriendRow({
  friend,
  onPress,
  highlight,
  showPresence,
  pokeable,
}: {
  friend: FriendSummary;
  onPress: () => void;
  /** 검색 화면에서만 넘긴다 — 일치 조각을 라임으로 칠한다. */
  highlight?: string | null;
  /**
   * 접속 배지를 그릴지. 기본은 그린다. 한쪽으로 추가한 사람(서로 추가가 아님)은 접속 상태를 몰라
   * `false` 로 넘긴다(2026-10-27) — {@link PersonRowProps.showPresence} 와 같은 규칙.
   */
  showPresence?: boolean;
  /**
   * 오른쪽 끝에 콕 버튼을 붙인다(2026-11-11). 서로 추가한 친구만 — 서버도 그 사이만 받는다.
   * 친구 탭 목록에서만 넘긴다(검색 · 고르는 목록에는 없다).
   */
  pokeable?: boolean;
}) {
  const name = displayName(friend);
  return (
    <PersonRow
      testID={`friend-${friend.user_id}`}
      name={name}
      handle={friend.handle}
      status={friend.bio}
      imageUri={resolveProfileImageUri(friend.profile_image_url)}
      online={friend.is_online}
      showPresence={showPresence}
      onPress={onPress}
      highlight={highlight}
      accessory={
        pokeable === true ? <PokeButton peerId={friend.username} peerName={name} /> : undefined
      }
    />
  );
}

/**
 * 목업의 사람 아바타. 사진이 없으면 이니셜이 아니라 **픽셀 B 마크**가 들어가고
 * (스펙 D "사진 업로드를 안했을 경우 기본 프로필 이미지 사용"), 오른쪽 위에는 원이
 * 아니라 **사각** 배지가 모서리에 걸친다.
 *
 * 배지는 접속 상태를 색으로만 말한다 — 온라인 라임, 오프라인 회색. 목업이 오프라인
 * 배지도 그리기 때문에 `is_online` 이 false 라도 사각형은 남는다(예전 구현은 온라인일
 * 때만 둥근 점을 찍어서, 배지가 없는 게 "오프라인"인지 "자리가 빈 것"인지 몰랐다).
 *
 * ⚠️ 배지에 `accessible`/`accessibilityLabel` 을 달지 마라. 이건 뜻이 없는 장식
 * 사각형인데, 감싸는 행 Pressable 이 이미 라벨돼 있다. 안드로이드는 `accessible` 을
 * `focusable=true` 로 매핑해서(ReactViewManager) TalkBack 이 버튼 안에서 **한 번 더
 * 멈춰** 장식 사각형을 읽는다 — 헤더 버튼 라벨 중복을 막는 것과 같은 이유다.
 */
export function PixelAvatar({
  imageUri,
  online,
  size = AVATAR,
  ringColor = redesignColors.background,
  onlineColor = redesignColors.lime,
  showBadge = true,
  imageTestID,
  imageAccessibilityLabel,
}: {
  imageUri?: string | null;
  /** 사진에 붙일 testID · 스크린리더 이름 — 단톡 참여자 화면이 사진 여부를 테스트로 지킨다. */
  imageTestID?: string;
  imageAccessibilityLabel?: string;
  online: boolean;
  /** false 면 접속 배지를 안 그린다 — 접속 상태를 모르는 사람(아이디 검색의 친구 아닌 줄). */
  showBadge?: boolean;
  /** 온라인 배지 색. 채팅방 말풍선 아바타는 설정의 마스티콘 색을 넘긴다(2026-10-02). */
  onlineColor?: string;
  /**
   * 한 변 길이. 기본값은 목록 행의 실측 48 이고, 나머지 기하(모서리 · 마크 · 배지)는
   * 전부 여기서 **비례로** 나온다 — 미리보기 시트가 같은 아바타를 44/22 로도 쓰기
   * 때문이다. 48 을 넘기면 아래 상수들과 같은 값이 나와 목록 행은 그대로다.
   */
  size?: number;
  /**
   * 배지 둘레 홈의 색 = 아바타가 놓인 **바탕색**. 홈은 배지를 아바타에서 떼어 보이게
   * 하는 틈이라, 바탕과 색이 다르면 틈이 아니라 테두리로 보인다. 기본은 검정 화면이고,
   * 미리보기 시트처럼 서피스 위에 얹을 때만 넘긴다.
   */
  ringColor?: string;
}) {
  const scale = size / AVATAR;
  const radius = Math.round(4 * scale);
  const box = { width: size, height: size, borderRadius: radius };
  const badgeSize = Math.max(4, Math.round(8 * scale));
  // 목업 실측: 배지 18px · 홈 7px (아바타 112px 기준) → 48 에서 3pt.
  const ring = Math.max(1, Math.round(3 * scale));
  return (
    <View style={[styles.avatarWrap, { width: size, height: size }]}>
      {imageUri ? (
        <Image
          source={{ uri: imageUri }}
          style={[styles.avatarImage, box]}
          {...(imageTestID !== undefined && { testID: imageTestID })}
          {...(imageAccessibilityLabel !== undefined && {
            accessibilityLabel: imageAccessibilityLabel,
          })}
        />
      ) : (
        <View style={[styles.avatarFallback, box]}>
          <OnboardingPixelMark
            width={Math.round(26 * scale)}
            height={Math.round(27 * scale)}
            color={AVATAR_FALLBACK_MARK}
          />
        </View>
      )}
      {/* 배지 + 홈을 한 상자로 그린다: 바깥 테두리(ring)가 바탕색이라 아바타 쪽(왼쪽·
          아래)에서는 파인 홈으로 보이고, 바깥쪽(위·오른쪽)은 바탕과 섞여 안 보인다.
          그래서 상자를 ring 만큼 밖으로 밀면 라임 사각형은 아바타 모서리에 딱 붙는다. */}
      {showBadge ? (
        <View
          style={[
            styles.badge,
            {
              top: -ring,
              right: -ring,
              width: badgeSize + ring * 2,
              height: badgeSize + ring * 2,
              borderWidth: ring,
              borderColor: ringColor,
              // Figma 친구 탭 Status: 14 상자(홈 포함) 네 귀 모두 반경 4 — 그래서 아바타에 파인
              // 홈 모서리도 둥글고, 안쪽 라임 사각형도 RN 이 (반경 - 테두리)로 살짝 굴린다.
              borderRadius: radius,
            },
            online ? { backgroundColor: onlineColor } : styles.badgeOffline,
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    // 16 = 목업 실측. 아바타 오른쪽 변 118.5px → 이름 글자 시작 150px = 16.5pt.
    // GUTTER(16) + AVATAR(48) + 16 = 80pt 지점에 글자가 서는데, 목업의 이름/상태
    // 글자가 정확히 그 자리(150px = 79.8pt)에서 시작한다.
    gap: 16,
    paddingHorizontal: GUTTER,
    paddingVertical: 16,
  },
  // Figma: 이름 줄(28) + 상태 줄(22.4)이 붙어 있다 — 사이 간격 0.
  rowBody: { flex: 1, gap: 0 },
  // 9 = 목업 실측(이름 끝 355px → `@` 시작 375px, 양쪽 사이드베어링 2px 를 뺀 값).
  nameRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 }, // Figma 8
  // ── 글자 크기는 전부 목업의 **글자 폭**으로 잡았다 ─────────────────────────
  // 높이(캡·x하이트)는 안티에일리어싱 때문에 1px 씩 흔들리는데 폭은 안 흔들린다.
  //   "{username}"   ink 205px = 109pt / SF Bold 5.25em  → 20.8 → 21
  //   "@{handle}"    ink 142px =  76pt / SF Reg 4.52em   → 16.8 → 17
  //   "{Status Message}" ink 241px = 128pt / SF Reg 7.57em → 17.0 → 17
  // 같은 자로 잰 워드마크가 "BINU" 폭 102pt(= fontSize 30)로 나와서, 이 셋만 예전
  // 값(17/14/14)이 한 단계씩 작았던 것이 확인된다.
  // 2026-11-02 Figma 친구 탭: 이름 SemiBold 20 · Neutral 200 / 핸들 Medium 16 · Neutral 400 /
  // 상태 Regular 16 · Neutral 300, 줄높이 140%. (위 21/17/17 실측은 옛 목업 기록이다.)
  personName: {
    color: dsColor.neutral.n200,
    fontSize: 20,
    lineHeight: 28,
    fontFamily: fontFamily.semibold,
    // 한 줄이 넘칠 때 **줄어드는 쪽은 이름뿐이다**(스펙 D).
    flexShrink: 1,
  },
  handle: {
    color: dsColor.neutral.n400,
    fontSize: 16,
    lineHeight: 22.4,
    fontFamily: fontFamily.medium,
    // ⚠️ 0 을 **명시**한다. Yoga 기본값이 이미 0 이라 지워도 같게 동작하지만, 예전에
    // 여기가 1 이어서 이름이 길면 핸들도 같이 눌려 `@verylo…` 로 잘렸다 — 스펙이
    // 금지하는 바로 그 동작이다. 다시 1 로 되돌리지 않도록 이유를 남긴다.
    // (이름과 핸들이 둘 다 shrink 면 Yoga 는 넘친 만큼을 `flexShrink × flexBasis`
    //  비율로 **양쪽에** 나눠 물린다. 한쪽만 0 이어야 그쪽이 온전히 남는다.)
    flexShrink: 0,
  },
  // `nameFirst` — 넘친 만큼을 거의 다 핸들이 문다(`flexShrink × flexBasis` 비율이라 1000 대 1).
  // 최소 폭에 닿으면 Yoga 가 핸들을 멈추고 나머지를 이름에 물린다 — 핸들이 통째로 사라지지 않는다.
  handleShrinksFirst: { flexShrink: 1000, minWidth: HANDLE_MIN_WIDTH },
  // `trailing` — 이름과 **같은 비율**로 문다(`flexShrink × flexBasis` 라 긴 쪽이 더 준다). 그래서 짧은
  // 이름이 핸들 때문에 통째로 사라지지 않고, 핸들도 최소 폭 아래로는 안 준다. 끝을 말줄임하는 이유:
  // 아이디 검색은 핸들 **앞부분**(정확 · 접두 일치)으로 찾으니 남는 쪽이 그 부분이어야 한다.
  handleShrinksWithName: { flexShrink: 1, minWidth: HANDLE_MIN_WIDTH },
  status: {
    color: dsColor.neutral.n300,
    fontSize: 16,
    lineHeight: 22.4,
    fontFamily: fontFamily.regular,
  },

  avatarWrap: { width: AVATAR, height: AVATAR },
  // 반경 6 = 목업 실측. 사진을 넣었을 때도 같은 모서리로 잘리도록 avatarImage 와
  // 반드시 같이 움직여야 한다.
  avatarFallback: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: 4,
    backgroundColor: AVATAR_FALLBACK_BG,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: { width: AVATAR, height: AVATAR, borderRadius: 4 },
  // 목업의 배지는 원이 아니라 **사각형**이다. 2026-09-25 목업부터는 아바타의 오른쪽
  // 위 모서리에 딱 맞물리고(위·오른쪽 변 일치), 왼쪽·아래로 바탕색 홈이 파인다.
  // 위치·크기·홈 두께는 크기 비례라 PixelAvatar 가 인라인으로 준다.
  badge: { position: 'absolute' },
  badgeOffline: { backgroundColor: BADGE_OFFLINE },

  // 24 = 목업 실측(`Select Contacts`). 꺼진 칸도 **바탕이 있다** — 목업의 빈 체크박스는
  // 테두리만 있는 사각형이 아니라 줄보다 한 단계 밝은 채움이다.
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    backgroundColor: CHECKBOX_OFF,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: redesignColors.lime },
});
