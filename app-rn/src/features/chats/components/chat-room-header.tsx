import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import type { TranslateLang } from '../../../../modules/binu-translate';

import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { chatRowKey } from '@/features/chats/chats-model';
import { usePinnedConversationsStore } from '@/features/chats/pinned-conversations-store';
import { isModuleBonded } from '@/features/chats/chats-selectors';
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { useT } from '@/features/i18n/language-store';
import { LANG_NAME } from '@/features/translate/translate-menu';
import { useModuleStore } from '@/store/module-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';
import { MasticonSprite } from '@/features/jumpjump/masticon-sprite';

/**
 * 채팅방 상단바 — 뒤로 · 제목(+부제) · 설정.
 *
 * 비밀 1:1 스레드에만 헤더가 있었고 일반 1:1 · 일반 그룹 · 비밀 그룹에는 **아예
 * 없었다**. 그래서 그 방들은 뒤로가기 버튼도, 방 설정(알림 · 사라지는 메시지 ·
 * 비밀번호 잠금 · 나가기)으로 들어갈 입구도 없었다.
 *
 * 비밀 1:1 헤더는 내 메시지 잠금 상태줄이 늘 붙어 있어 구조가 달라 그대로 두고, 나머지 셋이
 * 이 컴포넌트를 공유한다. 높이·간격·색을 한 곳에 두어 방마다 상단바가 미묘하게
 * 달라지는 것을 막는다.
 *
 * 2026-08 리디자인: 뒤로 `‹` · 설정 `⋯` 이 **글리프 텍스트**였다. 이 둘은 폰트에
 * 따라 굵기·세로 위치가 제각각이라(‹ 는 폰트마다 중심이 달라 실제로 위로 떠 보였다)
 * 44×44 히트영역 안에서 눈으로 안 맞았고, 리디자인 아이콘 세트와도 톤이 갈렸다.
 * 같은 24 그리드 stroke 아이콘(`UiIcon`)으로 바꾼다. 색·타입은 리디자인 토큰.
 *
 * ── 2026-08 목업(`채팅 화면`) 적용 ────────────────────────────────────────────
 * 스펙: "헤더: 뒤로가기, **상대 사용자 정보 표시**, **모듈 연결 표시**, 더보기 메뉴".
 * 목업이 그린 줄은 `‹ 🔒 {username} (ME) 📌 … 🛡 ⋯` 이다 —
 *  - 방 표식(자물쇠·(ME)·핀)은 **채팅 목록 행과 같은 뜻·같은 아이콘**이다. 목록에서
 *    보고 들어온 방인지 헤더에서 다시 확인할 수 있어야 한다(같은 상대와 비밀/일반
 *    방이 동시에 있을 수 있고, 제목은 둘 다 같은 이름이다).
 *  - 방패는 **내 모듈 연결 표시**다. 붙어 있을 때만 색이 켜진다 — 목록 헤더의 방패와 같은
 *    규칙이라 두 화면이 같은 말을 한다. 여기 색이 곧 "지금 비밀 대화가 되는가" 다.
 *  - 뒤로 · ⋯ 는 라임이 아니라 회색이다. 목업에서 라임은 "지금 주목할 것"(제목 옆
 *    (ME) · 방패 · 안읽음)이고, 늘 있는 이동 버튼은 무채색이다.
 *  - 아래쪽 구분선(hairline)은 목업에 없다 — 검정 위 검정이라 선 하나가 유일하게
 *    눈에 걸린다.
 *
 * ⚠️ 이 컴포넌트는 **일반 1:1 · 일반 그룹 · 비밀 그룹 세 화면 공용**이다. 여기를
 * 고치면 세 방이 같이 바뀐다(의도된 것). 다만 `chat-header-back` /
 * `chat-header-settings` testID 와 accessibilityLabel 은 그 세 화면의 테스트가
 * 붙들고 있으니 바꾸지 마라 — 아이콘 자체에는 라벨을 달지 않고(장식) 감싸는
 * Pressable 이 계속 라벨을 갖는다. 내 메시지 잠금 스위치(`copresence-toggle`)는 상단바가
 * 아니라 채팅 설정 시트에 있다(2026-11-05) — 여기에는 `lockOn` 상태줄만 남았다.
 */
/**
 * 모듈 연결 표시(방패). 스펙의 헤더 4요소 중 하나다.
 *
 * 목록 헤더의 방패와 **같은 판정**이다(`isModuleBonded`) — 두 화면이 다른 규칙을 쓰면
 * 목록에선 붙었다는데 방 안에선 아니라고 말하는 상태가 생긴다. 붙었을 때만 라임이고,
 * 안 붙었을 때도 자리를 지킨다(사라지면 "연결 안 됨" 이 정보로 안 남는다).
 *
 * 붙었을 때의 색은 **설정에서 고른 마스티콘의 색**이다(2026-10-02 요청) — 가려진 말풍선과
 * 방패가 같은 색이라 방 안에서 한 벌로 보인다. 기본은 라임이다(2026-10-16 전엔 문어=파랑).
 *
 * ⚠️ 비밀 1:1 스레드는 자기 헤더를 따로 그린다(잠금 상태줄 때문에 구조가 다르다).
 * 그 화면도 이 컴포넌트를 그대로 가져다 쓴다 — 방패가 두 모양으로 갈리면 안 된다.
 */
export function ModuleShieldFlag() {
  const t = useT();
  const moduleBonded = useModuleStore((state) => isModuleBonded(state.status));
  const bondedColor = useVeilPatternStore((state) => MASTICON_COLOR[state.pattern]);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={
        moduleBonded
          ? t('Module connected', '모듈 연결됨')
          : t('Module not connected', '모듈 연결 안 됨')
      }
      testID="chat-header-module"
      style={styles.flagBox}
    >
      <UiIcon name="shield" size={22} color={moduleBonded ? bondedColor : CHROME} />
    </View>
  );
}

export function ChatRoomHeader({
  title,
  subtitle,
  dotColor,
  onBack,
  onOpenSearch,
  onOpenSettings,
  lockOn,
  aiOn,
  onToggleAi,
  translateTarget,
  translatePreparing = false,
  onPressTranslate,
  roomId,
  isSecretRoom = false,
  isGroupRoom = false,
  ownedByMe = false,
}: {
  title: string;
  /**
   * 부제(참여 인원 등). `lockOn` 을 넘기는 방(비밀 그룹)에서는 잠금 상태
   * 문구 앞에 `n명 · 잠금 문구` 로 병기되고, 없는 방에서는 단독으로 표시된다.
   */
  subtitle?: string | null;
  /** 상대 presence 점 색. null 이면 점을 그리지 않는다. */
  dotColor?: string | null;
  onBack: () => void;
  /**
   * 방 안 내용 검색(돋보기). **넘긴 화면에만** 그려진다 — 검색은 로컬 메시지를 훑는
   * 기능이라 방 유형마다 배선이 다르고, 안 넘긴 방에 버튼만 생기면 눌러도 아무 일이
   * 없는 자리가 된다.
   */
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
  /**
   * "내 메시지 잠금" 상태. 넘긴 방에서만 부제 줄에 상태 문구가 그려진다 — 비밀방에만
   * 있는 개념이라 일반방에서는 아예 보이지 않아야 한다. 켜고 끄는 스위치는 채팅 설정
   * 시트에 있다.
   */
  lockOn?: boolean;
  /**
   * 라임이(AI 비서) 켜짐 — `onToggleAi` 를 준 방(일반 1:1 · 일반 그룹)에서만 방패 왼쪽에 그린다. 비밀방은 넘기지
   * 않는다(비밀방 대화는 분석하지 않는다).
   */
  aiOn?: boolean;
  onToggleAi?: () => void;
  /**
   * 대화 번역(한 · 영 · 일 · 중 · 아랍) — `onPressTranslate` 를 준 방에서만 그린다(일반 · 비밀 그룹. 비밀 1:1 은
   * 자기 상단바에 {@link TranslateHeaderButton} 을 직접 놓는다). 켜져 있으면(보는 언어가
   * 있으면) 라임이 칩처럼 채워진다. 언어팩을 받는 동안에는 도는 표시.
   */
  translateTarget?: TranslateLang | null;
  translatePreparing?: boolean;
  onPressTranslate?: () => void;
  /**
   * 방 id — 고정(핀) 표식을 찾는 데만 쓴다. 안 넘기면 핀을 안 그린다(옛 호출부 호환).
   * 고정 상태의 축은 목록과 **같은 `rowKey`** 다: bare id 로 찾으면 같은 상대의
   * 일반/비밀 방이 서로의 핀을 물려받는다.
   */
  roomId?: string;
  /** 비밀방인가 — 제목 앞 자물쇠. 목록 행의 같은 표식과 같은 뜻이다. */
  isSecretRoom?: boolean;
  /** 그룹방인가 — `rowKey` 계산에만 쓴다(고정 축이 방 종류별로 갈린다). */
  isGroupRoom?: boolean;
  /** 내가 만든 방인가 — 제목 옆 라임 `(ME)`. */
  ownedByMe?: boolean;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  const pinnedIds = usePinnedConversationsStore((state) => state.pinned);
  const pinned =
    roomId !== undefined &&
    pinnedIds[
      chatRowKey({
        id: roomId,
        isSecret: isSecretRoom && !isGroupRoom,
        isSecretGroup: isSecretRoom && isGroupRoom,
        isGroup: isGroupRoom,
      })
    ] !== undefined;

  return (
    <View style={styles.bar}>
      <Pressable
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel={t('Back', '뒤로')}
        testID="chat-header-back"
        style={styles.button}
        hitSlop={8}
      >
        <UiIcon name="chevronLeft" size={24} color={CHROME} />
      </Pressable>

      {dotColor ? (
        <View
          testID="chat-header-presence-dot"
          style={[styles.dot, { backgroundColor: dotColor }]}
        />
      ) : null}

      <View style={styles.center}>
        <View style={styles.titleLine}>
          {isSecretRoom ? (
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={t('Secret chat', '비밀 대화')}
              testID="chat-header-secret"
            >
              <UiIcon name="lock" size={16} color={CHROME} />
            </View>
          ) : null}
          {/* 자리가 모자라면 먼저 글자를 조금 줄이고(최대 20%), 그래도 넘치면 말줄임 —
              상단바에 버튼이 더 있던 때 "QA-에이전트…" 처럼 두세 글자가 잘렸다. */}
          <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {title}
          </Text>
          {/* 스크린리더에는 괄호 글자 대신 뜻을 읽힌다(목록 행과 같은 규율). */}
          {ownedByMe ? (
            <Text
              testID="chat-header-owner-me"
              accessibilityLabel={t('Created by me', '내가 만든 방')}
              style={[styles.owner, { color: mc.background }]}
            >
              (ME)
            </Text>
          ) : null}
          {pinned ? (
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={t('Pinned chat', '고정된 대화')}
              testID="chat-header-pinned"
            >
              {/* 목록 행과 같은 압정(lucide pin · 2026-09-29 목업). */}
              <LucideIcon name="pushpin" size={15} color={CHROME} fill={CHROME} />
            </View>
          ) : null}
        </View>
        {lockOn !== undefined ? (
          // 스위치는 채팅 설정 시트로 옮겼지만(2026-11-05) 이 줄은 방 안에 남긴다 — 잠금
          // 기능에서 가장 나쁜 상태는 "켠 줄 알았는데 안 켜져 있는" 것이다.
          //
          // subtitle(비밀 그룹의 인원수)이 함께 오면 잠금 문구 앞에 병기한다.
          // 잠금 문구가 이 줄을 독점하면 비밀 그룹에서만 인원수가 영영 안 보였다
          // (일반 그룹은 lockOn 이 없어 subtitle 이 그대로 보인다).
          <Text style={styles.subtitle} numberOfLines={1}>
            {[
              subtitle,
              lockOn === true
                ? t(
                    "Members can read only while I'm in this chat",
                    '내가 이 방에 있을 때만 멤버가 읽을 수 있음',
                  )
                : t('Members can read anytime', '멤버가 언제든 읽을 수 있음'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        ) : subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>

      {onPressTranslate ? (
        <TranslateHeaderButton
          target={translateTarget ?? null}
          preparing={translatePreparing}
          onPress={onPressTranslate}
        />
      ) : null}

      {onToggleAi ? (
        <Pressable
          onPress={onToggleAi}
          accessibilityRole="switch"
          accessibilityState={{ checked: aiOn === true }}
          accessibilityLabel={
            aiOn === true
              ? t('Lime (AI) on', '라임이(AI) 켜짐')
              : t('Lime (AI) off', '라임이(AI) 꺼짐')
          }
          testID="chat-header-ai"
          hitSlop={8}
          style={[styles.aiButton, aiOn === true ? styles.aiButtonOn : styles.aiButtonOff]}
        >
          {/* 라임이 얼굴 — 꺼짐은 회색, 켜짐은 라임 바탕 위 검정. */}
          <View style={styles.aiIcon}>
            <MasticonSprite
              frame="idle_r_0"
              color={aiOn === true ? redesignColors.ctaText : redesignColors.onDarkSecondary}
              outline={false}
            />
          </View>
        </Pressable>
      ) : null}

      <ModuleShieldFlag />

      {onOpenSearch ? (
        <Pressable
          onPress={onOpenSearch}
          accessibilityRole="button"
          accessibilityLabel={t('Search this chat', '대화 내용 검색')}
          testID="chat-header-search"
          style={styles.button}
          hitSlop={8}
        >
          <UiIcon name="search" size={22} color={CHROME} />
        </Pressable>
      ) : null}

      {onOpenSettings ? (
        <Pressable
          onPress={onOpenSettings}
          accessibilityRole="button"
          accessibilityLabel={t('Chat settings', '채팅방 설정')}
          testID="chat-header-settings"
          style={styles.button}
          hitSlop={8}
        >
          <UiIcon name="moreHorizontal" size={24} color={CHROME} />
        </Pressable>
      ) : (
        // 좌우 균형용 빈 자리 — 없으면 제목이 왼쪽으로 치우친다.
        <View style={styles.button} />
      )}
    </View>
  );
}

/**
 * 뒤로 · ⋯ · 방 표식의 무채색. 목업 실측 — 검정 위에서 라임(주목할 것)과 확실히 갈린다.
 * 채팅 목록 헤더의 회색(#787878)보다 한 단계 밝은데, 이 줄에는 글자가 같이 서 있어서
 * 같은 값을 쓰면 아이콘만 뒤로 물러나 보인다.
 */
export const HEADER_CHROME = dsColor.neutral.n400;
const CHROME = HEADER_CHROME;

/**
 * 상단바의 번역 칩 — 공용 헤더와 비밀 1:1 상단바(자기 상단바를 따로 그린다)가 같이 쓴다. 라임이 칩과 같은
 * 모양이고, 번역이 켜져 있으면 라임으로 채워진다. 언어팩을 받는 동안에는 도는 표시.
 */
export function TranslateHeaderButton({
  target,
  preparing,
  onPress,
}: {
  target: TranslateLang | null;
  preparing: boolean;
  onPress: () => void;
}) {
  const t = useT();
  return (
    <Pressable
      onPress={onPress}
      disabled={preparing}
      accessibilityRole="button"
      accessibilityState={{ busy: preparing }}
      accessibilityLabel={
        target
          ? t(
              `Translate chat (showing ${LANG_NAME[target][0]})`,
              `대화 번역 (${LANG_NAME[target][1]}로 보는 중)`,
            )
          : t('Translate chat', '대화 번역')
      }
      testID="chat-header-translate"
      hitSlop={8}
      style={[styles.aiButton, target ? styles.aiButtonOn : styles.aiButtonOff]}
    >
      {preparing ? (
        <ActivityIndicator size="small" color={CHROME} />
      ) : (
        <LucideIcon
          name="languages"
          size={17}
          color={target ? redesignColors.ctaText : redesignColors.onDarkSecondary}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: 6,
    paddingHorizontal: 8,
    backgroundColor: redesignColors.background,
  },
  // 자물쇠 · 제목 · (ME) · 핀이 한 줄에 선다. 줄어드는 쪽은 **제목뿐**이다
  // (목록 행의 이름/핸들 규칙과 같다).
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  owner: {
    color: redesignColors.lime,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
    flexShrink: 0,
  },
  flagBox: { width: 32, height: 44, alignItems: 'center', justifyContent: 'center' },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  center: { flex: 1, justifyContent: 'center' },
  // 제목은 리디자인 타입 스케일의 `label`(Pretendard SemiBold 16) 과 크기·굵기가
  // 같아서 토큰을 그대로 쓴다. `fontWeight` 를 따로 주지 않는 이유: Pretendard 는
  // 굵기별로 파일이 따로라 fontWeight 를 겹쳐 주면 안드로이드에서 합성 볼드가
  // 한 번 더 얹힌다.
  // 목업 실측 20/Bold. 예전엔 리디자인 `label`(16 SemiBold)이었는데, 목업의 제목은
  // 목록 행 이름(21 Bold)에 가까운 무게다.
  title: {
    color: redesignColors.onDarkPrimary,
    fontSize: 20,
    fontFamily: fontFamily.bold,
    flexShrink: 1,
  },
  // 부제(참여 인원 · 상태)는 리디자인 스케일에 대응하는 값이 없다(정본이 11pt 를
  // 안 쓴다). 없는 토큰을 지어내지 않고 색만 토큰으로 맞춘다.
  subtitle: { color: redesignColors.onDarkSecondary, fontSize: 11, marginTop: 2 },
  // 라임이 칩 — 켜짐은 리디자인 라임 채움(원래 #C6E96B 옛 라임이었다,
  // 두 라임이 갈라지지 않게 토큰으로 통일).
  aiButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    marginRight: 4,
  },
  aiButtonOn: { backgroundColor: redesignColors.lime, borderColor: redesignColors.lime },
  // 꺼짐 외곽선은 대응 토큰이 없다 — `divider`(백색 0.5) 는 꺼짐 상태치고 너무
  // 밝다. 없는 토큰을 지어내지 않고 값을 유지한다.
  aiButtonOff: { borderColor: dsColor.neutral.n600 },
  aiIcon: { transform: [{ scale: 0.62 }] },
});
