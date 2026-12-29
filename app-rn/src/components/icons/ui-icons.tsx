import Svg, { Path } from 'react-native-svg';

import { redesignColors } from '@/theme/redesign';

/**
 * 2026-08 리디자인용 stroke 아이콘 세트.
 *
 * 왜 만들었나: 지금 UI 가 아이콘 자리에 이모지(📷 🎬 📄 👤 🤝 🔒 ⏱ ▶ +)를 그대로
 * 쓰고 있다. 이모지는 OS·기기·폰트 버전마다 모양과 색이 제각각이라(안드로이드는
 * 노토 이모지, iOS 는 애플 컬러 이모지) 검정+라임 톤에서 특히 튀고, 크기도
 * 텍스트 메트릭에 끌려다녀 정렬이 안 맞는다. 여기 아이콘은 전부 같은 24×24
 * 그리드·같은 stroke 두께로 그려서 화면 어디에 놓아도 톤이 일정하다.
 *
 * 왜 `./index.tsx`(+`./icon-paths.ts`) 에 넣지 않았나: 그쪽은 레거시 안드로이드
 * 드로어블에서 뽑아온 "frozen" 표라서 테스트(`__tests__/icons/icon-paths.test.ts`)
 * 가 원본 XML 의 pathData 와 바이트 단위로 대조한다. 원본이 없는 새 아이콘을
 * 거기 손으로 끼워 넣으면 그 대조 테스트가 깨진다. 그래서 파일을 분리했다.
 *
 * 그리는 규칙: 24×24 viewBox, fill 이 아니라 **stroke** 기반, 상하좌우 1.5~2px
 * 여백, 끝·꺾임은 둥글게. 경로는 선·원·사각·폴리라인 조합으로 직접 그렸다.
 *
 * lucide 와의 관계(2026-08 결정): **이 표가 1순위다.** 여기 있는 아이콘은 계속
 * 여기 것을 쓴다. 여기 **없는 아이콘만** `./lucide-icon.tsx` 가 lucide 에서
 * 가져와 같은 스타일(24 그리드 · stroke 1.75 · round cap)로 감싸 보충한다.
 * 전면 교체가 아니라서 이름이 겹치면 안 되고, 겹침은 lucide 쪽 테스트가 막는다.
 */

const VIEW_BOX = '0 0 24 24';

/**
 * 원을 path 로. `<Circle>` 을 쓰지 않고 path 로 통일한 이유는, 아이콘마다
 * "경로 문자열 배열" 이라는 한 가지 모양만 갖게 해서 테스트와 렌더 코드가
 * 갈래를 안 타게 하려는 것이다.
 */
function circlePath(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;
}

export type UiIconName =
  | 'camera'
  | 'video'
  | 'fileText'
  | 'user'
  | 'users'
  | 'lock'
  | 'clock'
  | 'send'
  | 'plus'
  | 'paperclip'
  | 'download'
  | 'check'
  | 'chevronLeft'
  | 'chevronUp'
  | 'chevronDown'
  | 'moreHorizontal'
  | 'search'
  | 'shield'
  | 'image'
  | 'play'
  | 'trash'
  | 'edit'
  | 'x'
  | 'pin'
  | 'key';

/** 아이콘 이름 → 그 아이콘을 이루는 stroke 경로들. 렌더 순서 = 배열 순서. */
export const UI_ICON_PATHS: Record<UiIconName, readonly string[]> = {
  // 본체(둥근 사각) + 렌즈 + 상단 뷰파인더 돌출부.
  camera: [
    'M5.5 7.25h13a2.25 2.25 0 0 1 2.25 2.25v8.25a2.25 2.25 0 0 1-2.25 2.25h-13a2.25 2.25 0 0 1-2.25-2.25V9.5A2.25 2.25 0 0 1 5.5 7.25Z',
    'M9.25 7.25 10.6 4.5h2.8l1.35 2.75',
    circlePath(12, 13.5, 3.25),
  ],
  // 캠코더: 본체 + 오른쪽으로 튀어나온 렌즈 사다리꼴.
  video: [
    'M4.75 6.25h9a2.25 2.25 0 0 1 2.25 2.25v7a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-7A2.25 2.25 0 0 1 4.75 6.25Z',
    'M16 10.75 21.25 7.5v9L16 13.25Z',
  ],
  // 문서: 모서리 접힌 종이 + 본문 줄 2개.
  fileText: [
    'M7 3.25h6L18 8.25V20a1.75 1.75 0 0 1-1.75 1.75H7A1.75 1.75 0 0 1 5.25 20V5A1.75 1.75 0 0 1 7 3.25Z',
    'M13 3.25v5h5',
    'M8.5 13.25h6.25',
    'M8.5 17h4',
  ],
  // 사람: 머리 원 + 어깨 반원.
  user: [circlePath(12, 8.25, 3.5), 'M4.75 20.25a7.25 7.25 0 0 1 14.5 0'],
  // 두 사람: 앞사람 전체 + 뒷사람은 반쪽만 그려 겹침을 표현.
  users: [
    circlePath(9.5, 8.25, 3.25),
    'M3.25 20.25a6.25 6.25 0 0 1 12.5 0',
    'M16.25 5.35a3.25 3.25 0 0 1 0 5.8',
    'M17.5 14.5a5.5 5.5 0 0 1 3.25 5',
  ],
  // 자물쇠: 고리 + 몸통 + 열쇠구멍.
  lock: [
    'M8.25 10.25V7.75a3.75 3.75 0 0 1 7.5 0v2.5',
    'M5.75 10.25h12.5a1.5 1.5 0 0 1 1.5 1.5v6.75a1.5 1.5 0 0 1-1.5 1.5H5.75a1.5 1.5 0 0 1-1.5-1.5v-6.75a1.5 1.5 0 0 1 1.5-1.5Z',
    'M12 13.75v2.5',
  ],
  // 시계: 테두리 원 + 12시/4시 방향 바늘.
  clock: [circlePath(12, 12, 9), 'M12 6.75V12l3.5 2.25'],
  // 종이비행기: 바깥 윤곽 + 안쪽 접힌 선.
  send: ['M20.75 3.25 2.5 9.75l7.75 3.5 3.5 7.5 7-17.5Z', 'M20.75 3.25 10.25 13.25'],
  plus: ['M12 4.75v14.5', 'M4.75 12h14.5'],
  // 클립: 바깥 U → 안쪽 U 로 두 번 접히는 곡선.
  paperclip: [
    'M19.75 11.5 12 19.25a4.6 4.6 0 0 1-6.5-6.5l8.25-8.25a3.1 3.1 0 0 1 4.4 4.4l-8.25 8.25a1.55 1.55 0 0 1-2.2-2.2l7.5-7.5',
  ],
  // 다운로드: 아래로 향한 화살표 + 받침 트레이.
  download: [
    'M12 3.75v11.5',
    'M7.5 10.75 12 15.25l4.5-4.5',
    'M4.5 15.5v3a1.75 1.75 0 0 0 1.75 1.75h11.5A1.75 1.75 0 0 0 19.5 18.5v-3',
  ],
  check: ['M4.75 12.5 9.5 17.25 19.25 6.75'],
  chevronLeft: ['M15 4.75 7.75 12 15 19.25'],
  // 검색 결과 이동(이전/다음). chevronLeft 를 90도 돌린 같은 그리드 위 좌표다.
  chevronUp: ['M4.75 15 12 7.75 19.25 15'],
  chevronDown: ['M4.75 9 12 16.25 19.25 9'],
  // 점 3개(…). 지름 2.8px 라 stroke 로 그리면 뭉치므로 작은 원 3개로.
  moreHorizontal: [circlePath(5.5, 12, 1.4), circlePath(12, 12, 1.4), circlePath(18.5, 12, 1.4)],
  // 돋보기: 렌즈 원 + 45° 손잡이.
  search: [circlePath(10.75, 10.75, 6.5), 'M15.4 15.4 20.5 20.5'],
  // 방패: 위 꼭짓점에서 좌우로 벌어졌다가 아래에서 모이는 윤곽.
  shield: [
    'M12 2.75 4.75 5.75v6.1c0 4.4 2.95 7.65 7.25 9.4 4.3-1.75 7.25-5 7.25-9.4v-6.1L12 2.75Z',
  ],
  // 사진: 액자 + 해(작은 원) + 산 능선.
  image: [
    'M5.25 4.5h13.5a1.75 1.75 0 0 1 1.75 1.75v11.5a1.75 1.75 0 0 1-1.75 1.75H5.25a1.75 1.75 0 0 1-1.75-1.75V6.25A1.75 1.75 0 0 1 5.25 4.5Z',
    circlePath(8.5, 9, 1.5),
    'M3.5 16.5 8.75 11.5l4.25 4 2.75-2.25 5 4.25',
  ],
  play: ['M8.25 5.25 19 12 8.25 18.75Z'],
  // 휴지통: 뚜껑선 + 손잡이 + 통 + 세로 홈 2개.
  trash: [
    'M4.5 6.5h15',
    'M9.5 6.5V4.75A1.25 1.25 0 0 1 10.75 3.5h2.5a1.25 1.25 0 0 1 1.25 1.25V6.5',
    'M6.75 6.5l.85 12.6a1.75 1.75 0 0 0 1.75 1.65h5.3a1.75 1.75 0 0 0 1.75-1.65l.85-12.6',
    'M10.25 10.25v6.5',
    'M13.75 10.25v6.5',
  ],
  // 연필: 몸통 + 촉/지우개 경계선.
  edit: ['M4.25 19.75h3.5L19.4 8.1a2.475 2.475 0 0 0-3.5-3.5L4.25 16.25v3.5Z', 'M14.9 5.6l3.5 3.5'],
  x: ['M6.25 6.25 17.75 17.75', 'M17.75 6.25 6.25 17.75'],
  // 위치 핀(teardrop) — 고정된 대화 표식. 📌 이모지 대신. paperclip(첨부)과 혼동되지
  // 않게 별도 아이콘으로 뺐다.
  pin: [
    'M12 21s6.25-5.35 6.25-10.5a6.25 6.25 0 0 0-12.5 0C5.75 15.65 12 21 12 21Z',
    circlePath(12, 10.5, 2.25),
  ],
  // 열쇠 — 비밀번호(PIN)로 잠근 방 표식. shield(모듈 연결)·lock(비밀 E2EE 방)과
  // 뜻이 겹치지 않게 분리했다.
  key: [
    circlePath(8, 9, 3.75),
    'M10.65 11.65 20 21',
    'M17.5 18.5 19.5 16.5',
    'M15.25 16.25 17 14.5',
  ],
};

/** 테스트·팔레트 화면에서 쓰라고 노출한다. 선언 순서를 그대로 따른다. */
export const UI_ICON_NAMES = Object.keys(UI_ICON_PATHS) as UiIconName[];

export interface UiIconProps {
  name: UiIconName;
  /** 정사각 렌더 크기(px). 기본 24 = viewBox 와 1:1. */
  size?: number;
  /** stroke 색. 라임 카드 위에 올릴 때는 `redesignColors.onLimeHeadline` 을 넘겨라. */
  color?: string;
  /** 1.75 가 기본. 아주 크게 쓸 때만 2 정도로. */
  strokeWidth?: number;
  /** 기본값은 `ui-icon-<name>`. 테스트에서 찾기 쉬우라고 항상 붙는다. */
  testID?: string;
}

/**
 * ⚠️ 아이콘 자체에는 accessibilityLabel 을 붙이지 않는다(장식 요소). 아이콘만 있는
 * 버튼이라면 **감싸는 Pressable 쪽**에 accessibilityLabel 을 달아라 — 라벨이 두
 * 겹이면 스크린리더가 같은 말을 두 번 읽는다.
 */
export function UiIcon({
  name,
  size = 24,
  color = redesignColors.onDarkPrimary,
  strokeWidth = 1.75,
  testID,
}: UiIconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox={VIEW_BOX}
      fill="none"
      testID={testID ?? `ui-icon-${name}`}
    >
      {UI_ICON_PATHS[name].map((d) => (
        <Path
          key={d}
          d={d}
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      ))}
    </Svg>
  );
}
