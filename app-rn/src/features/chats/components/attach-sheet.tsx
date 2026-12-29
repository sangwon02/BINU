import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { OVERLAY_TITLE_SIZE } from '@/components/action-sheet';
import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { LUCIDE_ICON_NAMES, LucideIcon, type LucideIconName } from '@/components/icons/lucide-icon';
import { UI_ICON_NAMES, UiIcon, type UiIconName } from '@/components/icons/ui-icons';
import { useSheetActionLaunch } from '@/components/use-sheet-action-launch';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces, redesignType } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';
import { dsSheet } from '@/theme/design-system';

/**
 * 첨부 바텀시트 — 2026-08 "채팅 파일 추가" 목업 적용본.
 *
 * 목업이 정한 것 (스펙 그대로):
 *   - 입력창의 `+` 를 누르면 **Add Files** 바텀시트가 올라온다.
 *   - Photos · Videos · Documents · Contacts → 휴대폰에 저장된 항목,
 *     Share Friend → 서비스 안 친구 목록에서 골라 공유. (항목 자체는 호출부가
 *     정한다 — 이 파일은 그릇이다.)
 *   - 닫는 길은 **핸들을 아래로 드래그** 하거나 **시트 밖 탭** 둘뿐이다.
 *     그래서 예전의 '취소' 줄을 없앴다(목업에 없다 · `ActionSheet` 와 같은 규칙).
 *   - 행은 어두운 카드 안에 아이콘 → 라벨 → 오른쪽 `+` 다. `+` 는 "여기서 골라
 *     더한다" 는 표식이라 라벨보다 흐리다.
 *
 * ⚠️ 공용 {@link ActionSheet}(`components/action-sheet.tsx`)를 쓰지 않는다. 겉이
 * 비슷하지만 목업이 셋을 다르게 찍었다 — 안내 문구 줄이 없고, 오른쪽 글리프가
 * `›` 가 아니라 `+` 이고, 행 높이가 60 이 아니라 50 이다(항목이 여섯까지 간다).
 * 저쪽 치수를 이쪽에 맞추면 프로필·친구 시트가 같이 틀어진다. 대신 **제목 크기**
 * (`OVERLAY_TITLE_SIZE`)와 그랩바 치수처럼 화면끼리 갈리면 안 되는 값은 공유한다.
 *
 * ⚠️ iOS 에서 항목 동작은 시트가 **완전히 닫힌 뒤에** 실행된다
 * ({@link useSheetActionLaunch}). 닫는 즉시 피커를 띄우면 iOS 가 present 요청을
 * 조용히 버려서 "눌러도 아무 일도 안 일어나는" 상태가 된다 — 자세한 이유는 그 훅에.
 */
export interface AttachOption {
  key: string;
  /**
   * 아이콘 **이름**이다(이모지 문자열이 아니다). union 이라 오타(`'imgae'`)가
   * 컴파일 타임에 걸린다 — 예전엔 그냥 `string` 이라 오타든 빈 칸이든 그대로
   * 화면에 나갔다. 집 세트(`UiIcon`)와 lucide 보충 세트 둘 다 받는다 — 2026-09-29 첨부
   * 시트 아이콘은 전부 lucide 다.
   */
  icon: UiIconName | LucideIconName;
  label: string;
  onPress: () => void;
}

/**
 * 시트가 실제로 받아 주는 항목. `icon` 이 `AttachOption` 보다 넓다.
 *
 * 왜 좁히지 않았나: 죽은 레거시 스레드 3종(`normal-chat-thread` ·
 * `normal-e2e-chat-thread` · `secret-chat-thread`)이 각자 자기 안에서 이모지
 * 문자열 목록을 만들어 이 시트에 넘긴다. 그 파일들은 이번 작업 범위 밖이라
 * 손대지 않기로 했는데, 프롭까지 `UiIconName` 으로 좁히면 세 파일이 전부
 * 타입체크에서 깨진다(= merge gate 가 막힌다). 그래서 **새로 쓰는 쪽이 지나는
 * 계약(`AttachOption`)만** 좁히고 시트는 넓게 받아 런타임에 갈라준다.
 * 레거시 3파일이 지워지는 날 이 타입도 같이 지우고 프롭을 `AttachOption` 으로
 * 바꿔라.
 */
interface AttachSheetItem {
  key: string;
  icon: string;
  label: string;
  onPress: () => void;
}

const isUiIconName = (icon: string): icon is UiIconName =>
  (UI_ICON_NAMES as readonly string[]).includes(icon);
const isLucideIconName = (icon: string): icon is LucideIconName =>
  (LUCIDE_ICON_NAMES as readonly string[]).includes(icon);

export function AttachSheet({
  visible,
  options,
  onClose,
}: {
  visible: boolean;
  options: readonly AttachSheetItem[];
  onClose: () => void;
}) {
  const t = useT();
  const insets = useSafeInsets();
  const { launch, onDismissed } = useSheetActionLaunch();

  // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임).
  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      testID="attach-sheet-modal"
      closeLabel={t('Close attachment menu', '첨부 메뉴 닫기')}
      // iOS 전용. 여기서 미뤄 둔 동작(피커 열기)이 실행된다 — 위 ⚠️ 참조.
      onDismiss={onDismissed}
    >
      {({ pan }) => (
        // 시트 본체를 누른 것이 백드롭까지 올라가면 고르려다 닫힌다(껍데기가 막는다).
        <View
          testID="attach-sheet"
          // 홈 인디케이터가 있는 기기에서 마지막 행이 바닥에 붙지 않게. 모달
          // 안에서는 SafeAreaView 가 0 을 재므로 컨텍스트 값을 직접 얹는다.
          style={[
            styles.sheet,
            styles.sheetInner,
            { paddingBottom: insets.bottom + SHEET_BOTTOM_GAP },
          ]}
        >
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false} testID="attach-sheet-handle">
              <View style={styles.handle} />
            </View>
          </GestureDetector>

          <Text style={styles.title}>Add Files</Text>

          <View style={styles.rows}>
            {options.map((opt) => (
              <Pressable
                key={opt.key}
                testID={`attach-${opt.key}`}
                // 항목을 고르면 부모가 visible 을 내린다 → 껍데기가 내려간 뒤 치운다.
                onPress={() => launch(onClose, opt.onPress)}
                style={styles.row}
                accessibilityRole="button"
                // 아이콘은 장식이라 이름을 안 읽어 준다. 예전엔 이모지가 읽히는
                // 바람에 스크린리더가 "카메라 사진" 처럼 두 번 말했다.
                accessibilityLabel={opt.label}
              >
                {isLucideIconName(opt.icon) ? (
                  <LucideIcon
                    name={opt.icon}
                    size={ROW_ICON}
                    color={redesignColors.onDarkPrimary}
                  />
                ) : isUiIconName(opt.icon) ? (
                  <UiIcon name={opt.icon} size={ROW_ICON} color={redesignColors.onDarkPrimary} />
                ) : (
                  // 위 AttachSheetItem 주석의 레거시 경로. 죽은 코드가 되살아나도
                  // 빈 줄이 나가지 않게만 해 둔다.
                  <Text style={styles.legacyIcon}>{opt.icon}</Text>
                )}
                <Text style={styles.label}>{opt.label}</Text>
                {/* 오른쪽 `+` 는 장식이다 — 행에 이미 accessibilityLabel 이
                    있어서 여기까지 읽히면 스크린리더가 같은 줄을 두 번 말한다.
                    testID 는 항목마다 갈라 둔다(한 화면에 다섯 개가 뜬다). */}
                <View style={styles.plus}>
                  <LucideIcon
                    name="addPlus"
                    size={ROW_ICON}
                    color={redesignColors.onDarkSecondary}
                    testID={`attach-${opt.key}-plus`}
                  />
                </View>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </BottomSheetModal>
  );
}

/** 마지막 행과 홈 인디케이터 사이. 목업 실측(시트 바닥 여백 58 − 인디케이터 34). */
const SHEET_BOTTOM_GAP = 24;
/** 행 아이콘 · 오른쪽 `+` 공통 크기. 목업 실측 ≈22pt. */
const ROW_ICON = 22;

const styles = StyleSheet.create({
  // 화면 배경이 검정(redesignColors.background)이라 시트도 검정으로 칠하면
  // 반투명 백드롭과 경계가 안 보인다. 그래서 검정 위에 얹는 서피스 토큰을 쓴다
  // (목업 실측 #232321 = redesignColors.surface).
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
  },
  // 좌우 20 은 목업 실측이다(행 바깥 여백). 패딩을 이 Pressable 이 들고 있어야
  // 가장자리를 눌러도 백드롭으로 새지 않는다.
  sheetInner: { paddingHorizontal: 20, paddingTop: 4 },
  // 핸들은 **잡는 자리**라 손가락만 한 여백을 둔다 — 4pt 선만 노리게 하면 못 잡는다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 8 },
  // 그랩바 치수는 `ActionSheet` · `ChatPreviewSheet` 와 같은 값이다. 시트마다
  // 조금씩 다르면 같은 앱의 다른 화면처럼 보인다.
  handle: {
    ...dsSheet.handle,
  },
  // 화면 위에 뜨는 창들의 제목은 전부 Michroma 20 이다(`OVERLAY_TITLE_SIZE` 주석).
  title: {
    marginTop: 16,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  rows: { marginTop: 20, gap: 12 },
  // 높이 50 · 좌우 20 은 목업 실측(라운드는 2026-09-29 지시로 4). `ActionSheet` 의 행(60/10/18)과
  // 다른 이유는 파일 상단 ⚠️ 참조.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 50,
    paddingHorizontal: 20,
    // 2026-09-29 지시: 각진 카드(4). 예전 목업 실측은 8.
    borderRadius: 4,
    backgroundColor: redesignSurfaces.field,
  },
  legacyIcon: { fontSize: 20, width: ROW_ICON, textAlign: 'center' },
  // flex: 1 이라 라벨이 남은 폭을 다 먹고, `+` 는 항상 오른쪽 끝에 붙는다.
  label: { ...redesignType.label, color: redesignColors.onDarkPrimary, flex: 1 },
  // 목업의 `+` 는 라벨보다 확실히 흐리다(실측 ≈#787878 = onDarkSecondary 를 이
  // 정도로 죽인 값). 새 색을 만들지 않고 토큰을 흐리게 쓴다.
  plus: { opacity: 0.6 },
});
