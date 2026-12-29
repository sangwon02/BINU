import { dsColor } from './design-system';
import { fontFamily } from './typography';

/**
 * 2026-08 리디자인 공용 토큰.
 *
 * ⚠️ 2026-11-02: 값은 전부 디자인 시스템(`./design-system.ts`)으로 다시 묶었다. 이름은 그대로
 * 두어 600여 곳의 사용처를 건드리지 않았다. 아래 설명의 hex 는 옛 값 기록이다.
 * 다크 역할 매핑(Figma Components 다크 프레임 기준): 화면 n800 · 카드/시트/모달 n700 ·
 * 카드 안 버튼·입력칸 n600 · 테두리/핸들/구분선 n500 · 흐린 글자 n400 · 보조 글자 n300.
 * 반경: 버튼·카드·입력 8(`sm`), 바텀 시트 위 모서리 16(`cta`).
 *
 * 왜 새 파일인가: 리디자인 값이 지금까지 `features/onboarding/onboarding-tokens.ts`
 * 와 `features/auth/components/welcome-view.tsx` 의 로컬 `const LIME` 두 군데에
 * 흩어져 있었다. 리디자인이 적용될 화면이 계속 늘어나는데 화면마다 로컬 상수를
 * 또 만들면 `#D8F859` 같은 값이 오타 하나로 갈라진다. 그래서 공용 모듈로 뽑았다.
 *
 * ⚠️ 값이 중복인 것은 **의도된 것**이다. 위 두 파일은 팀원이 리디자인하며 넣은
 * 정본이라 이번 작업에서 건드리지 않기로 했고(같은 파일을 동시에 고치면 충돌한다),
 * 그래서 값을 옮기지 않고 **복사**했다. 나중에 정본 두 파일이 이 모듈을 import
 * 하도록 한쪽으로 합칠 수 있다 — 그때까지는 여기 값을 바꾸면 저쪽도 같이 바꿔야
 * 한다. 여기 있는 값은 전부 정본 3파일(onboarding-tokens.ts / onboarding-view.tsx
 * / welcome-view.tsx)에서 실제로 쓰이는 것만 가져왔다. 없는 값은 짓지 않았다.
 *
 * ⚠️⚠️ 라임 색이 두 개다. 리디자인 라임은 `#D8F859`(여기), 레거시 팔레트의
 * `palette.binuLime` 은 `#D6FE51` 로 **서로 다른 색**이다. `palette` 쪽은 레거시
 * 안드로이드 Color.kt 를 1:1 이식한 표라서 리디자인 값을 거기 섞으면 이식 대조가
 * 깨진다. 리디자인 화면에서는 `palette.binuLime` 을 쓰지 마라. 반대로 레거시
 * 화면(채팅 리스트 등)에 이 라임을 넣지도 마라.
 */
export const redesignColors = {
  /** 화면 배경 — 검정. onboarding `heroBackground`, welcome `authTokens.background`. */
  background: dsColor.neutral.n800,
  /**
   * 검정 위에 얹는 어두운 서피스. 온보딩 브랜드 마크 fill(`markFill`)에서 온 값으로,
   * 현재는 마크 외 용도가 없다. 카드/구분 블록에 쓸 때는 이 출처를 기억해라.
   */
  surface: dsColor.neutral.n700,

  /** 리디자인 라임 — 레거시 `palette.binuLime`(#D6FE51) 과 다른 색이다. 위 경고 참조. */
  lime: dsColor.primary.p300,

  /** 라임 카드 위 텍스트 (온보딩 카드 headline/body). */
  onLimeHeadline: dsColor.neutral.n800,
  onLimeBody: dsColor.neutral.n500,

  /** CTA — 라임 배경 + 거의 검정 텍스트 (welcome `ctaButton`/`ctaText`, 온보딩 `cta`). */
  ctaBackground: dsColor.primary.p300,
  ctaText: dsColor.neutral.n800,

  /**
   * 어두운(검정) 배경 위 텍스트.
   * - accent: 히어로/타이틀에 쓰는 라임 (onboarding `heroText`, welcome title·subtitle)
   * - primary/secondary/placeholder: 각각 `authTokens.heading`(#FFFFFF),
   *   `authTokens.subtleGray`(#AAAAAA — welcome 의 "Don't have an account?"),
   *   `authTokens.placeholder`(#A8A8A8). secondary 와 placeholder 가 1 계단 차이라
   *   눈으로는 거의 같지만, 정본이 둘을 구분해 쓰고 있어 그대로 뒀다.
   */
  onDarkAccent: dsColor.primary.p300,
  onDarkPrimary: dsColor.neutral.n0,
  onDarkSecondary: dsColor.neutral.n300,
  onDarkPlaceholder: dsColor.neutral.n300,
  /**
   * 탭 헤더 아이콘(검색·추가·설정)과 비활성 탭 라벨의 회색. 정본 3파일이 아니라
   * 채팅 목록 목업 실측값이다 — 채팅·친구 탭 헤더가 같은 색이어야 해서 여기 모았다.
   */
  onDarkMuted: dsColor.neutral.n400,

  /**
   * 구분선/외곽선. 리디자인 정본 3파일에는 구분선이 없어서, 이미 검정 화면에서
   * 쓰이고 있는 `palette.binuChatDarkOutline`(rgba(255,255,255,0.5)) 과 같은 값을
   * 썼다 — 새로 지어낸 값이 아니다.
   */
  divider: dsColor.neutral.n500,
} as const;

/**
 * 검정 위에 올라오는 **깊이 단계**. `redesignColors` 는 `background`(검정)와
 * `surface`(#232321) 두 단계뿐인데, 목업의 시트·다이얼로그는 그 위에 카드가 얹히고
 * 그 카드 안에 또 입력칸이 얹혀서 단계가 넷까지 간다 — 두 값만으로는 카드와 입력칸이
 * 같은 색이 되어 경계가 사라진다.
 *
 * ⚠️ 위 `redesignColors` 와 달리 이 값들은 정본 3파일에서 **가져온 것이 아니라**
 * `surface`(#232321)를 균일하게 밝혀 만든 파생값이다. 그래서 표를 따로 뒀다 —
 * 어느 것이 목업 실측이고 어느 것이 우리가 계산한 값인지 나중에 구분되어야 한다.
 * 그럼에도 여기 모아 둔 이유는 화면마다 로컬 상수로 두면 `#34332F` 가 오타 하나로
 * 갈라지기 때문이다(이 파일 상단 주석의 문제의식과 같다).
 */
export const redesignSurfaces = {
  /** `surface` 위 1단 — 다이얼로그의 Cancel 버튼처럼 카드 안의 눌리는 면. */
  raised: dsColor.neutral.n600,
  /** 2단 — 입력칸, 그리고 편집 시트의 카드 행. 화면에서 가장 밝은 면이다. */
  field: dsColor.neutral.n600,
} as const;

/**
 * Figma "다캡디-V2" 의 색 변수(Neutral/Primary) — **디자인 파일에서 그대로 읽은 값**이다
 * (2026-10-22 일정 등록 목업 · Figma MCP). 위 `redesignSurfaces` 는 우리가 계산한 파생값이라
 * 섞지 않고 따로 둔다. 새 화면이 Figma 변수를 쓰면 여기서 가져간다.
 */
export const figmaNeutral = {
  n100: '#F2F2F2',
  n200: '#E8E9EB',
  n300: '#C5C6CB',
  n400: '#787878',
  n500: '#414143',
  n600: '#333736',
  n700: '#232321',
  n800: '#030303',
} as const;

/**
 * 라운드 반경 — 2026-11-02 디자인 시스템(Figma Components)에 맞췄다(옛 값 sm 12 · cta 18).
 * - `sm` 8 — 버튼(medium) · 모달 · 카드 · 입력칸
 * - `cta` 16 — 바텀 시트 위 두 모서리. 이름은 옛 welcome CTA 에서 왔지만 지금 쓰는 곳은
 *   전부 시트다. 화면 하단 큰 CTA(large 버튼)는 디자인 시스템에서 각진 모서리(0)다.
 */
export const redesignRadius = {
  sm: 8,
  cta: 16,
} as const;

/**
 * 레이아웃 상수. 정본 두 화면이 공통으로 쓰는 값만.
 * - `screenPaddingX` 24 — 온보딩 hero/page, welcome root 의 좌우 여백
 * - `ctaHeight` 54 — 디자인 시스템 large 버튼 높이(2026-11-02, 옛 값 56)
 */
export const redesignLayout = {
  screenPaddingX: 24,
  ctaHeight: 54,
} as const;

/**
 * 타입 스케일 항목. `@/theme` 의 `TextStyleToken` 과 달리 `lineHeight` 가 선택
 * 항목인데, 정본이 CTA·라벨류에는 lineHeight 를 안 주기 때문이다(아래 주석 참조).
 */
export interface RedesignTextStyle {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight?: number;
  readonly letterSpacing?: number;
}

/**
 * 타입 스케일. 디스플레이 페이스는 Michroma(`fontFamily.display`), 본문은
 * Pretendard 다. 값은 전부 정본에서 그대로 가져왔다:
 * - displayHero 40/60 (+letterSpacing 0.5) — onboarding-view `heroLine`
 * - displayTitle 56/80 — welcome-view `title`
 * - headline 26/32 — onboarding 카드 headline
 * - subtitle 26/40 — welcome-view `subtitle`
 * - body 20/28 — onboarding 카드 body
 * - pageIndicator 22 — onboarding 도트 숫자
 * - ctaLabel 18 / label 16 / labelMuted 16 — CTA·가입 링크·가입 안내 문구
 *
 * ⚠️ ctaLabel 아래 3개는 정본이 `lineHeight` 를 안 준다(RN 기본값을 쓴다).
 * 여기서 임의로 채우면 정본 화면과 1~2px 어긋나므로 일부러 비워 뒀다.
 */
export const redesignType = {
  displayHero: {
    fontFamily: fontFamily.display,
    fontSize: 40,
    lineHeight: 60,
    letterSpacing: 0.5,
  },
  displayTitle: { fontFamily: fontFamily.display, fontSize: 56, lineHeight: 80 },
  headline: { fontFamily: fontFamily.bold, fontSize: 26, lineHeight: 32 },
  subtitle: { fontFamily: fontFamily.medium, fontSize: 26, lineHeight: 40 },
  body: { fontFamily: fontFamily.medium, fontSize: 20, lineHeight: 28 },
  pageIndicator: { fontFamily: fontFamily.semibold, fontSize: 22 },
  ctaLabel: { fontFamily: fontFamily.semibold, fontSize: 18 },
  label: { fontFamily: fontFamily.semibold, fontSize: 16 },
  labelMuted: { fontFamily: fontFamily.medium, fontSize: 16 },
} as const satisfies Record<string, RedesignTextStyle>;

export type RedesignColorToken = keyof typeof redesignColors;
export type RedesignTypeToken = keyof typeof redesignType;
