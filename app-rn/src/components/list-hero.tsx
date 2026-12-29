import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 목록이 비었을 때의 공용 히어로: 마크 → 제목(Michroma) → 안내 한 줄 → (있으면) 라임 CTA.
 *
 * 로딩 / 에러 / 검색무결과 / 항목 0개가 **같은 틀**을 쓴다. 목업이 로딩과 에러를 같은
 * 축·같은 타이포로 그려 놓았고, 로딩→에러/빈 화면 전환에서 마크가 튀지 않으려면 네
 * 화면이 한 틀이어야 한다. 그래서 이 히어로를 쓰는 화면은 공용 `ListStatus`(회색
 * 스피너 + 한국어 "다시 시도")를 더 이상 쓰지 않는다.
 *
 * ⚠️ 원래 이름은 `FriendsHero`(features/friends)였다. 2026-08-23 채팅 목록 빈 화면
 * 목업이 **같은 히어로**(같은 본문 카피·같은 "Add Contact" CTA, 제목만 "No Chats Yet")로
 * 그려져 오면서 공용 자리로 옮겼다 — 친구 탭 컴포넌트를 채팅 탭이 import 하면 화면
 * 이름과 파일 이름이 서로 어긋난다.
 *
 * 지금 쓰는 곳: 친구 목록 · 친구 검색 · 채팅 목록.
 */

/** 히어로 마크(픽셀 B·경고 삼각형) 색 — 2026-11-02 Figma 빈 화면(2191:7674) Neutral 500. */
export const HERO_MARK = dsColor.neutral.n500;
/** 히어로 제목 색. 마크보다 한 단계 밝아서 검정 위에서 글자가 먼저 읽힌다. */
export const HERO_TITLE = dsColor.neutral.n400;

/**
 * 좌우 여백. 친구 쪽 `GUTTER`(friend-row.tsx)와 같은 16 을 **값으로** 들고 있다.
 *
 * import 하지 않는 이유: 공용 컴포넌트가 features/friends 를 거꾸로 참조하게 되고,
 * 채팅 목록은 좌우 여백이 20 이라 어느 쪽을 가져와도 한쪽과는 어긋난다. 히어로는
 * 내용이 가운데 정렬이라 이 값이 하는 일은 **줄바꿈 한계뿐**이다(본문은 호출부가
 * `\n` 으로 직접 끊어 넘긴다).
 */
const HERO_PADDING_X = 20; // 2026-11-02 Figma Empty State 좌우 20

export interface ListHeroProps {
  testID: string;
  /** 제목 위 그림. 검색 무결과처럼 목업에 그림이 없는 자리는 안 넘기면 된다. */
  mark?: ReactNode;
  title: string;
  body: string;
  ctaLabel?: string;
  ctaTestID?: string;
  /** 없으면 버튼을 아예 안 그린다 — `onRetry` 를 안 넘긴 화면이 있다. */
  onCta?: () => void;
}

/**
 * ⚠️ CTA 에 `accessibilityLabel` 을 달지 마라. 안에 이미 "Add Contact"/"Try Again"
 * 텍스트가 있어서 스크린리더가 그걸 읽는다. 라벨을 덧붙이면 헤더의 "친구 추가"
 * 버튼과 같은 이름이 화면에 둘이 되어 음성 탐색에서 구분이 안 된다.
 *
 * ⚠️ `title` 은 **ASCII 만** 넣어라. Michroma(`fontFamily.display`)에는 한글 글리프가
 * 없어서 한국어를 넣으면 폰트가 깨진다 — 한국어로 말해야 하는 문장은 `body` 로
 * 내려라(본문은 Pretendard 다).
 */
export function ListHero({ testID, mark, title, body, ctaLabel, ctaTestID, onCta }: ListHeroProps) {
  return (
    <View testID={testID} style={styles.hero}>
      {mark}
      <Text style={styles.heroTitle}>{title}</Text>
      <Text style={styles.heroBody}>{body}</Text>
      {ctaLabel && onCta ? (
        <Pressable
          testID={ctaTestID}
          onPress={onCta}
          accessibilityRole="button"
          style={styles.heroCta}
        >
          <Text style={styles.heroCtaText}>{ctaLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 남은 높이를 다 먹고 그 안에서 가운데. 목업의 로딩·에러 시트가 마크를 화면
  // 중앙에 놓았고, 로딩 → 빈 화면/에러로 넘어갈 때 마크가 위아래로 튀지 않는다.
  //
  // ⚠️ flexGrow 는 **부모가 남는 높이를 줄 때만** 동작한다. 호출부가 스크롤
  // 컨테이너의 contentContainerStyle 에 `flexGrow: 1` 을 같이 켜 줘야 한다
  // (히어로가 뜰 때만 — 목록이 차 있으면 넘쳐서 의미가 없다).
  hero: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: HERO_PADDING_X,
    paddingVertical: 32,
  },
  // 2026-11-02 Figma 빈 화면(2191:7674): 마크 → 24 → 제목 Michroma 24 → 14 → 본문 Regular 18,
  // 둘 다 Neutral 400 · 줄높이 140%. (옛 값: 22 · 위 30 / 본문 15 · 위 18 · Neutral 300.)
  // ⚠️ `adjustsFontSizeToFit` 를 걸지 마라. 이 상자는 폭이 내용 기준(가운데 정렬)이라 iOS 가
  // 맞출 폭을 못 잡고 제목을 몇 pt 로 쪼그라뜨린다(2026-11-02 시뮬레이터에서 확인).
  heroTitle: {
    marginTop: 24,
    color: HERO_TITLE,
    fontSize: 24,
    lineHeight: 34,
    fontFamily: fontFamily.display,
    textAlign: 'center',
  },
  heroBody: {
    marginTop: 14,
    color: HERO_TITLE,
    fontSize: 18,
    fontFamily: fontFamily.regular,
    lineHeight: 25,
    textAlign: 'center',
  },
  // 화면 폭에 맞춰 늘리지 않는다 — 글자 폭 + 좌우 여백만큼만 차지하고 가운데 선다.
  // 고정 폭이나 퍼센트 대신 내용 기반으로 둔 이유: 글자 크기 설정을 키운 기기에서도
  // 라벨이 잘리지 않고 버튼만 같이 넓어진다. minWidth 는 "Try Again" 처럼 짧은
  // 라벨이 목업보다 좁아 보이지 않게 받쳐 주는 값이다.
  heroCta: {
    marginTop: 40,
    alignSelf: 'center',
    minWidth: 220,
    height: 50,
    paddingHorizontal: 44,
    // 4 = 이 앱의 정본 CTA 반경(auth-primary-button.tsx). 목업의 둥근 모서리보다
    // 각지지만, 로그인·회원가입 버튼과 같은 모양으로 맞춘다.
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.ctaBackground,
  },
  heroCtaText: {
    color: redesignColors.ctaText,
    fontSize: 17,
    fontFamily: fontFamily.bold,
  },
});
