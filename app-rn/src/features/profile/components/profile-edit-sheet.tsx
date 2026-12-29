import { ACTION_TONE, ActionSheet, type SheetAction } from '@/components/action-sheet';
import type { LucideIconName } from '@/components/icons/lucide-icon';
import type { UiIconName } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';

/**
 * 내 프로필 편집 메뉴 시트 — 2026-08 목업 적용본.
 *
 * 왜 시트인가: 목업의 내 프로필 화면에는 버튼이 `Edit Profile` **하나**뿐인데, 실제로
 * 이 화면이 들고 있는 편집 동작은 사진 / 닉네임 / @고유번호 / 상태메시지 / 사진 삭제
 * 다섯 가지다. 목업대로 버튼을 하나로 줄이면서 기능을 잃지 않으려면 그 하나가
 * 나머지를 여는 입구가 되어야 한다.
 *
 * 시트의 **모양**(그랩바 → 제목 → 안내 한 줄 → 카드 행)은 이제 공용
 * {@link ActionSheet} 가 들고 있다 — 친구 프로필의 `Start Conversation` 시트가 같은
 * 부품이라 껍데기를 위로 올렸다. 여기 남은 것은 이 화면 고유의 것뿐이다: 기본 제목·
 * 안내 문구, `destructive` 플래그 → 색 갈래 변환, 그리고 `profile-edit-*` testID 계약.
 *
 * 라벨이 영어인 것은 목업이 그렇게 찍혀 있어서다(친구 탭 리디자인과 같은 규칙).
 * 다만 이 행들이 여는 다이얼로그 제목은 아직 한국어("닉네임 변경" 등)라 두 말이
 * 갈린다 — 다이얼로그까지 옮기는 것은 이번 범위 밖이다.
 */

export interface ProfileEditAction {
  key: string;
  label: string;
  /** 왼쪽 아이콘. 집 세트(`UiIcon`)에 있으면 그걸, 없으면 lucide 보충 세트를 쓴다. */
  icon: UiIconName | LucideIconName;
  /** 파괴적 동작(사진 삭제)만 빨강. 나머지는 흰색이다. */
  destructive?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

export interface ProfileEditSheetProps {
  visible: boolean;
  title?: string;
  subtitle?: string;
  actions: readonly ProfileEditAction[];
  onClose: () => void;
}

export function ProfileEditSheet({
  visible,
  title = 'Edit Profile',
  subtitle,
  actions,
  onClose,
}: ProfileEditSheetProps) {
  const t = useT();
  const sheetActions: SheetAction[] = actions.map((action) => ({
    key: action.key,
    label: action.label,
    icon: action.icon,
    tone: action.destructive ? ACTION_TONE.destructive : ACTION_TONE.default,
    disabled: action.disabled,
    onPress: action.onPress,
  }));

  return (
    <ActionSheet
      visible={visible}
      title={title}
      subtitle={subtitle ?? t("Choose what you'd like to edit.", '수정할 항목을 고르세요.')}
      actions={sheetActions}
      testIDPrefix="profile-edit"
      closeLabel={t('Close profile edit menu', '프로필 편집 메뉴 닫기')}
      onClose={onClose}
    />
  );
}
