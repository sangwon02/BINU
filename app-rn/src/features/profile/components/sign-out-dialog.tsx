import { ConfirmDialog } from '@/components/confirm-dialog';
import { useT } from '@/features/i18n/language-store';

/**
 * 로그아웃 확인 모달 (2026-08 목업).
 *
 * 왜 확인을 한 번 받나: 로그아웃은 이 앱에서 **되돌릴 수 없는 축**에 가깝다 —
 * `performLogout` 이 비밀 DB 와 그 SQLCipher 키까지 지우기 때문에 잘못 눌렀다고
 * 다시 로그인해도 그 방들의 지난 메시지는 돌아오지 않는다. 그래서 목업이 화면의
 * Sign Out 버튼과 실제 실행 사이에 이 창을 넣었다.
 *
 * 창의 **모양**(제목 + `×`, 안내 문단, 등폭 두 버튼)은 이제 공용
 * {@link ConfirmDialog} 가 들고 있다 — 친구 삭제 확인이 글자만 다른 같은 카드라
 * 껍데기를 위로 올렸다. 여기 남은 것은 이 동작 고유의 문구와 `sign-out-*` testID 계약뿐이다.
 */

export interface SignOutDialogProps {
  visible: boolean;
  /** 진행 중 — 두 버튼과 `×` 를 모두 잠근다(스펙: 중복 선택 방지). */
  isPending?: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}

export function SignOutDialog({ visible, isPending, onConfirm, onDismiss }: SignOutDialogProps) {
  const t = useT();
  return (
    <ConfirmDialog
      visible={visible}
      title="Sign Out"
      // 목업대로 물음표 뒤에서 줄을 끊는다. JSX 의 줄바꿈은 공백 하나로 접히므로
      // 문자열 안에 `\n` 을 명시해야 한다.
      body={t(
        'Are you sure you want to sign out?\nYou will need to sign in again to access your account.',
        '로그아웃할까요?\n계정을 쓰려면 다시 로그인해야 해요.',
      )}
      confirmLabel={t('Sign Out', '로그아웃')}
      pendingLabel={t('Signing out…', '로그아웃하는 중…')}
      cancelLabel={t('Cancel', '취소')}
      isPending={isPending}
      testIDPrefix="sign-out"
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}
