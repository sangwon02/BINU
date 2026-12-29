import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { UiIcon } from '@/components/icons/ui-icons';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { useSheetEntrance } from '@/components/use-sheet-entrance';
import { isModuleBonded } from '@/features/chats/chats-selectors';
import { selectContactsRoute } from '@/features/chats/creation-funnel';
import { NEW_CONVERSATION_MODE } from '@/features/chats/new-conversation';
import { useT } from '@/features/i18n/language-store';
import { useModuleStore } from '@/store/module-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';
import { dsColor, dsSheet } from '@/theme/design-system';

/**
 * Start Conversation — 2026-08 목업(`채팅 생성`)의 첫 걸음.
 *
 * 목록 헤더의 말풍선+ 를 누르면 목록 **위에** 올라오는 바텀시트다. 전체 화면을
 * 덮던 예전 '새 대화' 모달을 대체한다(`(app)/_layout` 에서 `transparentModal` 로
 * 띄운다 — 뒤 목록이 비쳐야 목업과 같다).
 *
 * ## 4줄이 2줄이 된 이유
 *
 * 예전에는 일반 1:1 · 단톡방 · 비밀 1:1 · 비밀 단톡방 **4줄**이었다. 목업은 종류를
 * General / Secret **둘**로만 묻고, 다음 걸음인 Select Contacts 를 다중 선택으로
 * 그린다 — 즉 1:1 이냐 단톡이냐는 **고른 사람 수**가 정한다(1명이면 1:1, 2명 이상이면
 * 단톡방). 그래서 기능은 넷 다 살아 있고 묻는 횟수만 줄었다. 분기는
 * `friend-picker/[mode]` 의 Continue 가 한다.
 *
 * ## Secret 이 모듈에 걸려 있는 것은 그대로다
 *
 * 목업에 비활성 상태 그림은 없지만, 보안 모듈이 안 붙어 있으면 비밀 대화는 시작할
 * 수 없다(키가 모듈 안에 있다). 게이트를 UI 에서 빼면 눌린 다음에야 실패한다.
 */
export default function NewConversationRoute() {
  const moduleStatus = useModuleStore((state) => state.status);
  const secretAvailable = isModuleBonded(moduleStatus);
  const t = useT();
  // 어둠은 제자리에서 짙어지고 시트만 아래에서 올라온다 — 라우트 자체는 애니메이션
  // 없이 뜬다(`(app)/_layout`). 이유는 useSheetEntrance 주석.
  const entrance = useSheetEntrance(router.back);
  const insets = useSafeInsets();

  return (
    <View style={styles.root}>
      {/* 시트 밖을 누르면 닫힌다 — 목업의 "바텀시트를 닫으면". */}
      <Animated.View style={[styles.scrim, entrance.scrimStyle]}>
        <Pressable
          testID="new-conversation-scrim"
          style={styles.fill}
          onPress={entrance.close}
          accessibilityRole="button"
          accessibilityLabel={t('Close', '닫기')}
        />
      </Animated.View>

      {/* 홈 인디케이터 여백은 useSafeInsets(앱 윈도우 기준) + SHEET_BOTTOM_GAP 이 준다 —
          예전 SafeAreaView + 16 은 시트가 바닥에 묻혀 보였다(2026-10-16). 모달 안
          SafeAreaView 는 자기 윈도우로 재서 0 이 잡힐 수도 있다. Attach 시트와 같은 여백. */}
      <Animated.View style={entrance.sheetStyle} onLayout={entrance.onSheetLayout}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + SHEET_BOTTOM_GAP }]}>
          <View style={styles.handle} />
          <Text style={styles.title}>Start Conversation</Text>
          <Text style={styles.subtitle}>
            {t('Choose a conversation type', '대화 종류를 고르세요')}
          </Text>

          <Pressable
            testID="start-normal"
            onPress={() => router.push(selectContactsRoute(NEW_CONVERSATION_MODE.normal))}
            accessibilityRole="button"
            style={[styles.row, styles.rowFirst]}
          >
            {/* 목록 헤더의 '새 대화' 와 같은 말풍선+ — 같은 동작이면 같은 글리프다. */}
            <LucideIcon name="messageCirclePlus" size={20} color={redesignColors.onDarkPrimary} />
            <Text style={styles.rowLabel}>{t('General Conversation', '일반 대화')}</Text>
            <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
          </Pressable>

          <Pressable
            testID="start-secret"
            disabled={!secretAvailable}
            onPress={() => router.push(selectContactsRoute(NEW_CONVERSATION_MODE.secret))}
            accessibilityRole="button"
            accessibilityState={{ disabled: !secretAvailable }}
            style={[styles.row, !secretAvailable && styles.rowDisabled]}
          >
            {/* 방패 = 모듈/비밀 표식. 목록 헤더·채팅방 헤더와 같은 뜻으로 쓴다. */}
            <UiIcon name="shield" size={20} color={redesignColors.lime} />
            <Text style={[styles.rowLabel, styles.rowLabelSecret]}>
              {t('Secret Conversation', '비밀 대화')}
            </Text>
            <LucideIcon name="chevronRight" size={20} color={redesignColors.onDarkSecondary} />
          </Pressable>

          {secretAvailable ? null : (
            <Text style={styles.hint}>
              {t(
                'Connect the security module to start a secret conversation.',
                '비밀 대화를 시작하려면 보안 모듈을 연결하세요.',
              )}
            </Text>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

/** 시트 밖 어둠. 뒤 목록이 비치되 시트가 앞으로 나와야 한다(목업 실측 톤). */
const SCRIM = 'rgba(0, 0, 0, 0.6)';
/** 줄 바탕 — 시트(#232321)보다 한 단계 밝다. 모듈 연결 시트의 ghost 버튼과 같은 값. */
const ROW_BG = dsColor.neutral.n600;
/** 홈 인디케이터 위 여백 — Attach 시트와 같은 값. */
const SHEET_BOTTOM_GAP = 24;

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: SCRIM },
  fill: { flex: 1 },
  // 바깥 모양은 Figma `Bottom Sheet`(2419:6975).
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingTop: dsSheet.paddingTop,
    paddingHorizontal: 20,
  },
  handle: { ...dsSheet.handle, alignSelf: 'center' },

  // 제목과 부제는 **왼쪽 정렬**이다(모듈 연결 시트는 가운데) — 목업이 그렇게 그렸고,
  // 아래 줄들이 왼쪽 축에 서 있어서 가운데로 옮기면 축이 둘로 갈린다.
  title: {
    marginTop: 18,
    color: redesignColors.onDarkPrimary,
    fontSize: 24,
    lineHeight: 30,
    fontFamily: fontFamily.display,
  },
  subtitle: {
    marginTop: 8,
    color: redesignColors.onDarkSecondary,
    fontSize: 16,
    fontFamily: fontFamily.regular,
  },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 16,
    height: 46,
    paddingHorizontal: 20,
    borderRadius: 8,
    backgroundColor: ROW_BG,
  },
  // 부제와 첫 줄 사이만 한 단계 넓다(목업 실측 27 vs 줄 간격 16).
  rowFirst: { marginTop: 24 },
  rowDisabled: { opacity: 0.5 },
  rowLabel: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  rowLabelSecret: { color: redesignColors.lime },
  hint: {
    marginTop: 10,
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
  },
});
