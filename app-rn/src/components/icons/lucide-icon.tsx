import type { LucideProps } from 'lucide-react-native';
import AtSign from 'lucide-react-native/icons/at-sign';
import BatteryLow from 'lucide-react-native/icons/battery-low';
import Calendar from 'lucide-react-native/icons/calendar';
import Clock from 'lucide-react-native/icons/clock';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import EyeOff from 'lucide-react-native/icons/eye-off';
import Delete from 'lucide-react-native/icons/delete';
import Dices from 'lucide-react-native/icons/dices';
import ExternalLink from 'lucide-react-native/icons/external-link';
import Link2Off from 'lucide-react-native/icons/link-2-off';
import LockKeyhole from 'lucide-react-native/icons/lock-keyhole';
import LockKeyholeOpen from 'lucide-react-native/icons/lock-keyhole-open';
import MapPin from 'lucide-react-native/icons/map-pin';
import MessageCircleOff from 'lucide-react-native/icons/message-circle-off';
import MessageCirclePlus from 'lucide-react-native/icons/message-circle-plus';
import MessageSquare from 'lucide-react-native/icons/message-square';
import MessageSquareLock from 'lucide-react-native/icons/message-square-lock';
import MessageSquareText from 'lucide-react-native/icons/message-square-text';
import Search from 'lucide-react-native/icons/search';
import Pin from 'lucide-react-native/icons/pin';
import QrCode from 'lucide-react-native/icons/qr-code';
import Settings from 'lucide-react-native/icons/settings';
import Smile from 'lucide-react-native/icons/face-slightly-smiling';
import ShieldAlert from 'lucide-react-native/icons/shield-alert';
import TextSearch from 'lucide-react-native/icons/text-search';
import Undo2 from 'lucide-react-native/icons/undo-2';
import Redo2 from 'lucide-react-native/icons/redo-2';
import FlipHorizontal2 from 'lucide-react-native/icons/flip-horizontal-2';
import Info from 'lucide-react-native/icons/info';
import TriangleAlert from 'lucide-react-native/icons/triangle-alert';
import UserRoundPlus from 'lucide-react-native/icons/user-round-plus';
import UserRoundPen from 'lucide-react-native/icons/user-round-pen';
import UserRoundX from 'lucide-react-native/icons/user-round-x';
import Files from 'lucide-react-native/icons/files';
import Inbox from 'lucide-react-native/icons/inbox';
import ImageIcon from 'lucide-react-native/icons/image';
import MessageSquareMore from 'lucide-react-native/icons/message-square-more';
import Plus from 'lucide-react-native/icons/plus';
import UsersRound from 'lucide-react-native/icons/users-round';
import Video from 'lucide-react-native/icons/video';
import X from 'lucide-react-native/icons/x';
import Ban from 'lucide-react-native/icons/ban';
import Bell from 'lucide-react-native/icons/bell';
import BellOff from 'lucide-react-native/icons/bell-off';
import BellRing from 'lucide-react-native/icons/bell-ring';
import ContactRound from 'lucide-react-native/icons/contact-round';
import KeyRound from 'lucide-react-native/icons/key-round';
import Languages from 'lucide-react-native/icons/languages';
import MessageCircle from 'lucide-react-native/icons/message-circle';
import PersonStanding from 'lucide-react-native/icons/person-standing';
import SendHorizontal from 'lucide-react-native/icons/send-horizontal';
import ShieldOff from 'lucide-react-native/icons/shield-off';
import ShieldUser from 'lucide-react-native/icons/shield-user';
import ScrollText from 'lucide-react-native/icons/scroll-text';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Volume2 from 'lucide-react-native/icons/volume-2';
import type { ComponentType } from 'react';
import { View } from 'react-native';

import { redesignColors } from '@/theme/redesign';

/**
 * lucide 아이콘을 **집 스타일로 감싼** 어댑터.
 *
 * 정책(2026-08 결정): 아이콘의 1순위는 여전히 `./ui-icons.tsx` 의 손으로 그린
 * 세트다. lucide 는 **그 표에 없는 것만** 보충한다 — 전면 교체가 아니다. 그래서
 * 여기 REGISTRY 에는 `UiIconName` 과 겹치는 이름을 넣으면 안 되고, 테스트
 * (`__tests__/icons/lucide-icon.test.tsx`)가 그 겹침을 막는다.
 *
 * `ui-icons.tsx` 의 주석은 "아이콘 라이브러리에서 복사해 오면 의존성·라이선스가
 * 따라온다"고 적어 두었는데, lucide 는 ISC 라 그 걱정이 실제로는 없다. 다만
 * 라이브러리 하나를 통째로 켜는 대신 **쓰는 아이콘만 deep import** 한다
 * (`lucide-react-native/icons/<kebab-name>`). 배럴(`from 'lucide-react-native'`)로
 * 가져오면 Metro 가 1,500여 개 아이콘 모듈을 전부 그래프에 올린다.
 *
 * 왜 `UiIcon` 에 합치지 않았나: 호출부에서 이 아이콘이 어느 출처인지 보이는 편이
 * 낫다. 나중에 손으로 그려 `ui-icons.tsx` 로 옮기면 import 한 줄만 바뀐다.
 *
 * 테스트 주의: lucide 의 `react-native` export condition 은 ESM(`.mjs`)을 가리키는데
 * jest-expo 의 transform 패턴은 `\.[jt]sx?$` 라서 `.mjs` 를 아예 안 거친다. 그래서
 * package.json 의 `jest.moduleNameMapper` 가 테스트에서만 같은 롤업의 CJS 빌드로
 * 돌려놓는다. Metro 는 그대로 ESM 을 쓴다 — 산출물은 같은 소스에서 나온 것이다.
 */

/** 스타일 계약은 `UiIcon` 과 동일하게 맞춘다 — 24 그리드 · stroke · round cap. */
export type LucideIconName =
  | 'addPlus'
  | 'alertTriangle'
  | 'documentFiles'
  | 'atSign'
  | 'batteryLow'
  | 'calendarEvent'
  | 'clockOutline'
  | 'closeX'
  | 'chevronRight'
  | 'eyeOff'
  | 'delete'
  | 'dices'
  | 'inbox'
  | 'externalLink'
  | 'linkOff'
  | 'lockKeyhole'
  | 'lockKeyholeOpen'
  | 'messageCircleOff'
  | 'messageCirclePlus'
  | 'messageSquare'
  | 'messageSquareLock'
  | 'magnifier'
  | 'mapPin'
  | 'messageSquareMore'
  | 'messageSquareText'
  | 'photoImage'
  | 'pushpin'
  | 'qrCode'
  | 'settings'
  | 'smile'
  | 'shieldAlert'
  | 'textSearch'
  | 'undo2'
  | 'redo2'
  | 'flipHorizontal'
  | 'infoCircle'
  | 'userRoundPlus'
  | 'usersRound'
  | 'videoCamera'
  | 'userRoundPen'
  | 'userRoundX'
  | 'ban'
  | 'bell'
  | 'bellOff'
  | 'bellRing'
  | 'contactRound'
  | 'keyRound'
  | 'languages'
  | 'messageCircle'
  | 'personStanding'
  | 'sendHorizontal'
  | 'shieldOff'
  | 'shieldUser'
  | 'scrollText'
  | 'sparkles'
  | 'volume2';

const REGISTRY: Record<LucideIconName, ComponentType<LucideProps>> = {
  // ── 첨부 시트(Add Files) 한 벌 — 2026-09-29 사용자 지정 이미지. 집 세트에도 비슷한 이름
  //    (`image` · `video` · `users` · `plus`)이 있어 겹치지 않게 이름을 따로 붙였다.
  // 십자 — 첨부 행 오른쪽 `+`.
  addPlus: Plus,
  // 두 장 겹친 문서 — Documents.
  documentFiles: Files,
  // 액자 속 산 — Photos(라이브러리를 여니까 카메라가 아니다).
  photoImage: ImageIcon,
  // 둥근 두 사람 — Share Friend.
  usersRound: UsersRound,
  // 비디오 카메라 — Videos.
  videoCamera: Video,
  // 점 세 개 든 네모 말풍선 — Contacts(목업 그대로).
  messageSquareMore: MessageSquareMore,
  // 느낌표 삼각형 — 친구 탭의 "Connection Error" 히어로가 쓴다. 집 세트에 경고
  // 계열 글리프가 하나도 없다(shield 는 뜻이 다르다).
  //
  // ⚠️ 모듈 이름은 `alert-triangle` 이 아니라 **`triangle-alert`** 다. lucide v1 이
  // 명사-우선 규칙으로 이름을 뒤집었다. 여기 키를 `alertTriangle` 로 둔 것은
  // 호출부에서 읽히는 이름이 더 자연스럽기 때문이고, 파일명과 다른 것은 의도된 것이다.
  alertTriangle: TriangleAlert,
  // @ 기호 — 내 프로필 편집 시트의 "Handle" 행. 집 세트에 `@` 글리프가 없고,
  // 텍스트로 '@' 를 찍으면 옆줄의 stroke 아이콘들과 굵기·크기가 안 맞는다.
  atSign: AtSign,
  // 눈금 하나 남은 배터리 — 설정의 "배터리 교체" 경고 배너와 모듈 카드 뱃지.
  // 집 세트에도 lucide 보충분에도 전원/배터리 계열 글리프가 하나도 없었다.
  // `alertTriangle` 로 대신하면 "무언가 잘못됐다" 까지만 말하고 **무엇을 해야
  // 하는지**(갈아 끼워라)를 못 말한다 — 배터리 모양이 그 자체로 행동을 지시한다.
  batteryLow: BatteryLow,
  // 뒤로가기(chevronLeft)는 집 세트에 있는데 오른쪽 짝은 없다. group 상세의
  // "초대 링크 만들기" 행이 이것 때문에 `›` 글리프를 쓰고 있었다.
  chevronRight: ChevronRight,
  // 눌러서 보기 — 연 사진을 다시 가리는 버튼. 손으로 그린 세트에 눈 아이콘이 없다.
  eyeOff: EyeOff,
  // 주사위 두 개 — 회원가입의 "@Handle" 행, 랜덤 핸들 생성 버튼. 집 세트의
  // `DiceIcon`(점 3개짜리 손그림 주사위 하나)은 목업이 그린 것과 다르다.
  dices: Dices,
  // 받은 상자 — 친구 탭 헤더의 "친구 요청 모아보기"(2026-10-22). 집 세트에 없다.
  inbox: Inbox,
  // 모서리가 열린 네모 + 밖으로 나가는 화살표 — 채팅의 비밀채팅 바로가기 카드(2026-10-15
  // 목업). "다른 방으로 넘어간다" 를 말한다. 집 세트에 이동 계열 글리프가 없다.
  externalLink: ExternalLink,
  // 왼쪽을 향한 꼬리표 안의 × — 숫자 키패드(`NumberKeypad`)의 지우기 키. 집 세트의
  // `x` 는 "닫기" 로 읽혀서 "한 글자 지우기" 를 말하지 못한다.
  delete: Delete,
  // 끊어진 링크 — 예전 모듈 연결 해제 바텀시트의 마크(2026-10-16 스피너로 바뀌어 지금은 안 쓰인다).
  // 집 세트의 `shield` 는 "보호됨" 을 말하는 아이콘이라 "연결이 끊겼다" 는 반대
  // 뜻에는 안 맞고, `paperclip` 은 첨부 뜻이라 헷갈린다.
  linkOff: Link2Off,
  // 열쇠구멍 자물쇠 한 쌍 — 채팅 설정 시트의 "Chat Password" 상태(Locked / Unlocked).
  // 목업이 그린 것은 가로로 넓은 몸통 + 동그란 열쇠구멍이다. 집 세트의 `lock` 은 세로
  // 몸통에 막대 열쇠구멍이라 모양이 다르고, 열린 짝도 없다. 두 상태가 같은 모양이어야
  // 해서 잠긴 쪽도 이 세트로 맞췄다.
  lockKeyhole: LockKeyhole,
  lockKeyholeOpen: LockKeyholeOpen,
  // 말풍선+플러스 — 채팅 목록 헤더의 "새 대화". 집 세트의 `edit`(연필)를 쓰던
  // 자리인데, 목업이 그린 것은 둥근 말풍선 안의 +다. `plus` 와 말풍선을 따로
  // 겹칠 수는 없다(집 세트에 말풍선 자체가 없다).
  // 말풍선에 빗금 — 미리보기 시트의 "No messages yet". 집 세트에 말풍선 계열이
  // 없고, `x`(닫기)로 대신하면 "없다" 가 아니라 "지운다" 로 읽힌다.
  messageCircleOff: MessageCircleOff,
  messageCirclePlus: MessageCirclePlus,
  // 말풍선 / 자물쇠 달린 말풍선 — 비밀방 머리줄의 "내 메시지 잠금" 꺼짐 / 켜짐 (2026-10-21).
  // 예전엔 "내 메시지 잠금" 글자 알약이라 머리줄을 차지해 방 이름이 "QA-에…" 까지만 보였다.
  // 켜짐 · 꺼짐을 색만이 아니라 **모양**으로도 가른다(자물쇠 유무). 채팅방 비밀번호의
  // 열쇠구멍 자물쇠(`lockKeyhole`)와는 다른 그림이라 두 기능이 섞여 보이지 않는다.
  messageSquare: MessageSquare,
  messageSquareLock: MessageSquareLock,
  // 말풍선+글줄 — 편집 시트의 "Status Message" 행. 집 세트에는 말풍선 계열이
  // 하나도 없다(`fileText` 는 문서라 뜻이 다르다).
  messageSquareText: MessageSquareText,
  // 돋보기만 — 친구 탭 헤더의 검색(2026-09-29 지시). 집 세트의 `search` 도 같은 모양이지만
  // 박스를 덜 채워서 같은 24 를 줘도 옆 헤더 아이콘(lucide)보다 작게 그려진다. 이름은 집
  // 세트와 겹치지 않게 `magnifier`.
  magnifier: Search,
  // 압정 — 상단 고정된 채팅방 표식(목록 행 · 방 머리글, 2026-09-29 목업). 목업은 속이
  // 찬 압정이라 호출부가 `fill` 을 같이 준다. 집 세트의 `pin` 과 이름이 겹치지 않게
  // `pushpin` 으로 둔다(두 세트 이름은 겹치면 안 된다).
  pushpin: Pin,
  // QR — 친구 추가 메뉴의 "QR로 추가". 집 세트에 QR 모양이 없다.
  qrCode: QrCode,
  // 톱니 — 집 세트에 gear/cog 가 아예 없다. 친구 탭 헤더의 설정 버튼은 그동안
  // `MenuIcon`(둥근 사각 + 플러스, 레거시 드로어블)을 대신 쓰고 있었는데 톱니와
  // 닮은 데가 없다.
  settings: Settings,
  // 입력창 이모티콘 판 열기(`features/stickers`). ⚠️ lucide 의 `smile` 은 설치본에 파일이 없어
  // 같은 모양의 `face-slightly-smiling` 을 쓴다.
  smile: Smile,
  // 방패 안에 느낌표 — 미리보기 시트의 "Secret Chat"(본문을 안 보여주는 이유).
  // 집 세트의 `shield` 는 빈 방패라 "보호됨" 까지만 말하고, 목업이 그린 것은
  // "그래서 여기서는 못 본다" 를 같이 말하는 느낌표가 든 쪽이다.
  shieldAlert: ShieldAlert,
  // ── 일정 등록 한 벌 — 2026-10-22 Figma "다캡디-V2" 1939-18220 · 2070-19102. Figma 의 아이콘이
  //    lucide 24 그리드를 0.854 배 한 것과 좌표가 같다(strokeWidth 2) — 대체가 아니라 같은 아이콘이다.
  //    집 세트의 `clock` · `pin` · `x` 는 손으로 그린 다른 모양이라 이름을 따로 붙였다.
  // 달력 — 시트의 "Title" 행.
  calendarEvent: Calendar,
  // 시계 — 시트의 "Date" 행.
  clockOutline: Clock,
  // 위치 핀 — 시트의 "Place" 행.
  mapPin: MapPin,
  // 엑스 — 보내기 전 겹침 배너 닫기.
  closeX: X,
  // 글줄+돋보기 — 채팅 목록 헤더의 "검색". 집 세트의 `search` 는 돋보기 하나뿐이라
  // "무엇을 뒤지는 검색인가" 가 안 드러난다. 목업은 대화 목록을 뒤진다는 뜻으로
  // 글줄이 붙은 쪽을 그렸다.
  textSearch: TextSearch,
  // 되돌림 화살표 — 말풍선을 밀 때 뒤에서 드러나는 답장 표식(2026-09-29 목업). 집 세트에
  // 휘어 돌아오는 화살표가 없다(`chevronLeft` 는 뒤로가기라 뜻이 다르다).
  undo2: Undo2,
  // 마스티콘 만들기 판의 도구 줄(2026-10-23 Figma) — 되돌리기(`undo2`)의 짝 · 좌우대칭 · 사용법.
  redo2: Redo2,
  flipHorizontal: FlipHorizontal2,
  infoCircle: Info,
  // 둥근 머리 사람+ — 친구 탭 헤더의 "친구 추가"(2026-09-29 지시 · lucide user-round-plus).
  // 예전엔 각진 `user-plus` 였다. 집 세트의 `user`(사람)와 `plus`(십자)는 따로 있지만
  // 합쳐진 글리프는 없다.
  userRoundPlus: UserRoundPlus,
  // 사람+펜 — 편집 시트의 "User Name" 행. `user` 와 `edit` 가 따로 있지만 합쳐진
  // 글리프는 없고, 두 개를 나란히 놓으면 한 행의 아이콘 칸이 두 배로 넓어진다.
  // 목업이 그린 것은 둥근 머리(`user-round-*`) 쪽이다.
  userRoundPen: UserRoundPen,
  userRoundX: UserRoundX,
  // ── 설정 줄 앞 아이콘 한 벌 — 2026-11-09 사용자 지시("관련된 아이콘을 텍스트 왼쪽에, Lucide 로").
  //    집 세트의 `shield` · `send` · `lock` 과 이름이 겹치지 않게 lucide 이름을 그대로 붙였다.
  // 차단한 사용자.
  ban: Ban,
  // 알림 받기(켜짐 / 꺼짐) · 설정 메인의 "알림 및 소리".
  bell: Bell,
  bellOff: BellOff,
  // 알림음.
  bellRing: BellRing,
  // 연락처로 친구 자동 추가.
  contactRound: ContactRound,
  // 모듈 등록 / 초기화.
  keyRound: KeyRound,
  // 앱 언어.
  languages: Languages,
  // 설정 메인의 "채팅".
  messageCircle: MessageCircle,
  // 채팅 아바타 모션.
  personStanding: PersonStanding,
  // 보낼 때 소리.
  sendHorizontal: SendHorizontal,
  // 모듈 없으면 가리기.
  shieldOff: ShieldOff,
  // 설정 메인의 "개인정보".
  shieldUser: ShieldUser,
  // 개인정보 처리방침 (설정 › 개인정보).
  scrollText: ScrollText,
  // 라임이 (AI).
  sparkles: Sparkles,
  // 받을 때 소리.
  volume2: Volume2,
};

/** 테스트·팔레트 화면용. 선언 순서를 그대로 따른다. */
export const LUCIDE_ICON_NAMES = Object.keys(REGISTRY) as LucideIconName[];

export interface LucideIconProps {
  name: LucideIconName;
  /** 정사각 렌더 크기(px). 기본 24 = viewBox 와 1:1. */
  size?: number;
  /** stroke 색. lucide 기본값은 `currentColor` 인데 RN 은 그걸 모른다 — 항상 넘긴다. */
  color?: string;
  /** lucide 기본은 2 지만 집 세트에 맞춰 1.75 로 낮춘다. */
  strokeWidth?: number;
  /**
   * 속을 채울 색 — 목업이 **채운** 모양을 그린 아이콘만(예: 고정 압정). 기본은 채우지
   * 않는다(lucide 는 선 아이콘이다).
   */
  fill?: string;
  /** 기본값은 `ui-icon-<name>` — 집 세트와 같은 규칙이라 테스트가 출처를 안 타도 된다. */
  testID?: string;
}

/**
 * ⚠️ `UiIcon` 과 달리 `<View>` 로 한 겹 감싼다. lucide 의 `Icon` 은 `testID` 를
 * 웹용 `data-testid` 로 바꿔 달아서 RN 트리에서는 `getByTestId` 로 안 잡힌다.
 * 스타일 없는 View 라 크기는 내용물에 맞춰진다.
 *
 * 접근성 규칙도 집 세트와 같다 — 아이콘엔 라벨을 달지 말고, 감싸는 Pressable 에 달아라.
 */
export function LucideIcon({
  name,
  size = 24,
  color = redesignColors.onDarkPrimary,
  strokeWidth = 1.75,
  fill = 'none',
  testID,
}: LucideIconProps) {
  const Glyph = REGISTRY[name];
  return (
    <View testID={testID ?? `ui-icon-${name}`}>
      <Glyph size={size} color={color} strokeWidth={strokeWidth} fill={fill} />
    </View>
  );
}
