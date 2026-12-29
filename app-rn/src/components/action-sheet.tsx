import { useEffect, useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { useSheetDragDismiss } from '@/components/use-sheet-drag-dismiss';
import { useSheetMotion } from '@/components/use-sheet-entrance';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { LucideIcon, type LucideIconName } from '@/components/icons/lucide-icon';
import { UI_ICON_NAMES, UiIcon, type UiIconName } from '@/components/icons/ui-icons';
import { useSheetActionLaunch } from '@/components/use-sheet-action-launch';
import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignSurfaces, redesignType } from '@/theme/redesign';
import { dsColor, dsSheet } from '@/theme/design-system';

/**
 * 2026-08 목업의 **바닥 시트** 공통 몸통 — 그랩바 → 제목(Michroma) → 안내 한 줄 →
 * 아이콘·라벨·`›` 카드 행들.
 *
 * 원래 이 모양은 내 프로필의 `ProfileEditSheet` 안에만 있었는데, 친구 프로필의
 * `Start Conversation` 시트가 **같은 목업 부품**이라 두 번째 사본이 생길 참이었다.
 * 시트 껍데기를 복사하면 그랩바 폭·제목 크기·행 높이가 화면마다 조용히 갈린다
 * (`theme/redesign.ts` 첫 주석이 색에 대해 말하는 문제와 같다). 그래서 껍데기를
 * 여기로 올리고, `ProfileEditSheet` 는 이 컴포넌트를 감싸는 얇은 껍질로 남겼다.
 *
 * testID 는 화면마다 다르므로 {@link ActionSheetProps.testIDPrefix} 로 받는다 —
 * 프로필 시트가 물려받은 `profile-edit-*` 계약이 그대로 살아야 하기 때문이다.
 *
 * ⚠️ 목업에 '취소' 줄이 없어서 넣지 않았다. 닫는 길은 백드롭 탭이고, 스크린리더에는
 * 백드롭의 `accessibilityLabel`(= `closeLabel`)이 그 역할을 알린다.
 *
 * ⚠️ iOS 에서 행의 동작은 시트가 **완전히 닫힌 뒤에** 실행된다
 * ({@link useSheetActionLaunch}). 닫는 즉시 네이티브 피커나 두 번째 모달을 띄우면
 * iOS 가 그 present 요청을 조용히 버린다 — 내 프로필의 `Change Profile Photo` 가
 * 아이폰에서만 먹통이던 이유가 이것이다. 자세한 사정은 그 훅의 주석에.
 */

/**
 * 행의 색 갈래. `default`(흰색) 외의 둘은 **뜻이 다르다** —
 * `destructive` 는 되돌릴 수 없는 동작(사진 삭제), `accent` 는 목업이 라임으로
 * 강조해 둔 행(비밀 대화)이다. 색만 같으면 될 일이라도 이름을 갈라 둔 이유는,
 * 나중에 색을 조정할 때 "경고라서 빨강" 과 "강조라서 라임" 이 섞이지 않게 하려는 것이다.
 */
export const ACTION_TONE = {
  default: 'default',
  destructive: 'destructive',
  accent: 'accent',
} as const;
export type ActionTone = (typeof ACTION_TONE)[keyof typeof ACTION_TONE];

export interface SheetAction {
  key: string;
  label: string;
  /** 왼쪽 아이콘. 집 세트(`UiIcon`)에 있으면 그걸, 없으면 lucide 보충 세트를 쓴다. */
  icon: UiIconName | LucideIconName;
  /** 기본값 `default`(흰색). {@link ACTION_TONE} 참조. */
  tone?: ActionTone;
  disabled?: boolean;
  onPress: () => void;
}

export interface ActionSheetProps {
  visible: boolean;
  title: string;
  subtitle: string;
  actions: readonly SheetAction[];
  /**
   * 행들 맨 위에 끼울 것(선택). 번역 시트의 켜기/끄기 토글 줄처럼 `›` 행이 아닌 줄이 필요할 때만 쓴다 —
   * 행 목록과 같은 간격으로 놓인다. 안 주면 예전과 똑같다.
   */
  header?: ReactNode;
  /** 행 testID 앞머리 — 행은 `${testIDPrefix}-${action.key}` 로 찾힌다. */
  testIDPrefix: string;
  /** 백드롭(닫기)의 스크린리더 라벨. 화면마다 다른 말이라 프롭으로 받는다. */
  closeLabel: string;
  onClose: () => void;
}

/**
 * 아이콘 이름이 어느 세트 것인지는 **런타임에** 가른다. 타입만으로 갈라내려면
 * 호출부가 세트를 알고 있어야 하는데, 그건 이 시트를 쓰는 쪽이 알 필요 없는 사정이다.
 */
const isUiIconName = (icon: string): icon is UiIconName =>
  (UI_ICON_NAMES as readonly string[]).includes(icon);

/** 파괴적 동작 색 — 내 프로필 화면의 Sign Out / 에러 문구와 같은 빨강이다(새 색 아님). */
const DESTRUCTIVE = dsColor.accent.red.a500;

const TONE_COLOR: Readonly<Record<ActionTone, string>> = {
  [ACTION_TONE.default]: redesignColors.onDarkPrimary,
  [ACTION_TONE.destructive]: DESTRUCTIVE,
  [ACTION_TONE.accent]: redesignColors.onDarkAccent,
};

export function ActionSheet(props: ActionSheetProps) {
  const { visible, testIDPrefix, onClose } = props;
  // 행 동작 미루기는 **바깥**에 둔다 — iOS 는 모달이 완전히 사라진 뒤(onDismiss) 동작을
  // 실행하는데, 그때는 안쪽 몸통이 이미 언마운트돼 있다.
  const { launch, onDismissed } = useSheetActionLaunch();
  /**
   * 모달이 실제로 떠 있는지. `visible` 이 false 가 되어도 **닫히는 애니메이션이 끝날
   * 때까지** 모달을 붙들고 있어야 시트가 내려가는 모습이 보인다 — 그래서 `visible` 을
   * 그대로 쓰지 않고, 몸통이 퇴장을 마치면(onExited) 그때 내린다. 열 때는 바로 올린다.
   */
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);

  return (
    <Modal
      visible={shown}
      transparent
      // 모달 자체는 움직이지 않는다 — 어둠은 제자리에서 짙어지고 시트만 아래에서
      // 올라오게 몸통이 그린다(useSheetMotion 주석). "slide" 는 어둠까지 밀어 올렸다.
      animationType="none"
      testID={`${testIDPrefix}-sheet-modal`}
      onRequestClose={onClose}
      // iOS 전용. 여기서 미뤄 둔 행 동작이 실행된다 — 위 ⚠️ 참조.
      onDismiss={onDismissed}
    >
      <ActionSheetBody {...props} launch={launch} onExited={() => setShown(false)} />
    </Modal>
  );
}

/** 모달 안쪽. 열릴 때마다 새로 마운트되므로 등장 애니메이션도 매번 처음부터 돈다. */
function ActionSheetBody({
  visible,
  title,
  subtitle,
  actions,
  header,
  testIDPrefix,
  closeLabel,
  onClose,
  launch,
  onExited,
}: ActionSheetProps & {
  launch: (close: () => void, action: () => void) => void;
  onExited: () => void;
}) {
  /**
   * ⚠️ `Modal` 은 화면 트리 **바깥**에 그려진다 — 화면 루트의 `SafeAreaView`
   * (`edges={['top','bottom']}`)가 여기까지 닿지 않는다. 그래서 아래 고정
   * `paddingBottom` 만으로는 **화면 내 내비게이션 바가 있는 기기에서 마지막 행이
   * 가려진다** (2026-09-02 갤럭시 노트8 · 버튼 내비 · `Secret Conversation` 행이
   * 잘렸다). 제스처 내비 기기는 inset 이 작아 증상이 안 드러나므로, 에뮬(Pixel 6)
   * 에서만 보면 멀쩡해 보인다.
   *
   * 고정값을 없애지 않고 **더한다**: 목업의 시트 아래 여백(36)은 그대로 두고
   * 시스템이 요구하는 만큼만 밀어낸다.
   */
  const insets = useSafeInsets();

  // 그랩바를 아래로 끌면 닫힌다. 임계값·스프링은 시트끼리 같아야 해서 훅에 있다.
  const { pan, sheetStyle: dragStyle } = useSheetDragDismiss(onClose);
  const { scrimStyle, sheetStyle, onSheetLayout, animateOut } = useSheetMotion();

  // 부모가 닫으라고 하면(백드롭 · 행 · 드래그 · 백 버튼 전부 onClose → visible=false)
  // 거꾸로 돌린 뒤 모달을 내린다.
  useEffect(() => {
    if (!visible) animateOut(onExited);
  }, [visible, animateOut, onExited]);

  return (
    /* RN `Modal` 은 별도 뷰 계층이라 앱 루트의 root view 가 닿지 않는다 —
       제스처를 쓰려면 여기서 한 번 더 감싸야 한다(`attach-sheet` 와 같은 이유). */
    <GestureHandlerRootView style={styles.root}>
      <Animated.View style={[styles.scrim, scrimStyle]} />
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
      >
        {/* 바깥 = 등장·퇴장, 안쪽 = 손가락 드래그. 두 transform 이 한 View 에서 겹치면
            어느 한쪽이 덮어쓴다. */}
        <Animated.View style={sheetStyle} onLayout={onSheetLayout}>
          <Animated.View style={dragStyle}>
            {/* 시트 본체를 누른 것이 백드롭까지 올라가면 항목을 고르려다 닫힌다. */}
            <Pressable
              style={[styles.sheet, { paddingBottom: SHEET_PADDING_BOTTOM + insets.bottom }]}
              onPress={() => {}}
            >
              <GestureDetector gesture={pan}>
                <View
                  style={styles.grabArea}
                  collapsable={false}
                  testID={`${testIDPrefix}-sheet-handle`}
                >
                  <View style={styles.grabBar} />
                </View>
              </GestureDetector>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>{subtitle}</Text>

              <View style={styles.rows}>
                {header}
                {actions.map((action) => {
                  const tint = TONE_COLOR[action.tone ?? ACTION_TONE.default];
                  return (
                    <Pressable
                      key={action.key}
                      testID={`${testIDPrefix}-${action.key}`}
                      accessibilityRole="button"
                      accessibilityLabel={action.label}
                      disabled={action.disabled}
                      onPress={() => launch(onClose, action.onPress)}
                      style={[styles.row, action.disabled ? styles.rowDisabled : null]}
                    >
                      {isUiIconName(action.icon) ? (
                        <UiIcon name={action.icon} size={20} color={tint} />
                      ) : (
                        <LucideIcon name={action.icon} size={20} color={tint} />
                      )}
                      <Text style={[styles.rowLabel, { color: tint }]}>{action.label}</Text>
                      {/* 오른쪽 `›` 는 장식이다 — 행 자체에 accessibilityLabel 이 있어서
                          아이콘 이름까지 읽히면 스크린리더가 같은 줄을 두 번 말한다. */}
                      <LucideIcon
                        name="chevronRight"
                        size={18}
                        color={redesignColors.onDarkSecondary}
                        testID={`${testIDPrefix}-${action.key}-chevron`}
                      />
                    </Pressable>
                  );
                })}
              </View>
            </Pressable>
          </Animated.View>
        </Animated.View>
      </Pressable>
    </GestureHandlerRootView>
  );
}

/**
 * 화면 위에 뜨는 창 제목의 공용 크기. 바닥 시트 · 변경 창 · 로그아웃 확인 창이 같이 쓴다.
 *
 * ⚠️ 왜 20 인가 (SIZE_NOTE): Michroma 는 자당 ≈0.74em 으로 폭이 넓다. 이 창들의
 * 제목 중 가장 긴 "Edit Status Message" 는 ≈13.3em 이고, 가장 좁은 그릇(변경 창의
 * 제목 칸 — 카드 안쪽 폭에서 오른쪽 `×` 를 뺀 ≈273pt @375pt 화면)에 들어가려면
 * em ≤ 20.5 여야 한다. 그래서 22/24 가 아니라 20 이다. 그보다 좁은 기기에서는 두
 * 줄로 접히는데, 잘리는 것보다 낫다.
 *
 * 창들이 **같은 크기**를 쓰는 것도 의도다 — 시트에서 변경 창으로 넘어갈 때 제목이
 * 커졌다 작아졌다 하면 안 된다(친구 탭 히어로가 네 상태에 한 크기를 쓰는 것과 같은 이유).
 */
export const OVERLAY_TITLE_SIZE = 20;

/** 목업의 시트 아래 여백. 기기 안전영역(내비바)은 여기에 **더해서** 쓴다. */
const SHEET_PADDING_BOTTOM = 36;

const styles = StyleSheet.create({
  root: { flex: 1 },
  // 그랩바를 감싸는 **손가락이 닿는 면적** — 바 자체(4pt)만으로는 잡기 어렵다.
  grabArea: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 8 },
  // 어둠은 백드롭(누르는 면)과 **따로** 둔다 — 어둠만 서서히 짙어져야 해서 opacity 를
  // 줄 판이 필요한데, 백드롭에 주면 그 안의 시트까지 같이 투명해진다.
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.55)' },
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
    paddingHorizontal: redesignLayout.screenPaddingX - 8,
    // 4 + 그랩 면적 위 8 = 손잡이까지 12 (Figma 2419:6975 위 안쪽).
    paddingTop: 4,
    // 실제 하단 여백은 여기에 안전영역 inset 을 더한 값이다 — 위 `insets` 주석 참고.
    paddingBottom: SHEET_PADDING_BOTTOM,
  },
  grabBar: {
    ...dsSheet.handle,
  },
  // 화면 위에 뜨는 창들(이 시트 · 변경 창 · 로그아웃 확인)의 제목은 전부 Michroma
  // 20 이다. 크기를 하나로 묶은 이유는 {@link OVERLAY_TITLE_SIZE} 참조.
  title: {
    marginTop: 26,
    color: redesignColors.onDarkPrimary,
    fontSize: OVERLAY_TITLE_SIZE,
    fontFamily: fontFamily.display,
  },
  subtitle: {
    marginTop: 8,
    ...redesignType.labelMuted,
    color: redesignColors.onDarkSecondary,
  },
  rows: { marginTop: 22, gap: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    height: 60,
    paddingHorizontal: 18,
    borderRadius: 8,
    backgroundColor: redesignSurfaces.field,
  },
  rowDisabled: { opacity: 0.5 },
  // flex: 1 이라 라벨이 남은 폭을 다 먹고, `›` 는 항상 오른쪽 끝에 붙는다.
  rowLabel: { ...redesignType.label, flex: 1 },
});
