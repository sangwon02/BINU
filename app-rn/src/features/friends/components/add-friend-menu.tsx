import { ActionSheet, type SheetAction } from '@/components/action-sheet';
import { useT } from '@/features/i18n/language-store';

/**
 * 친구 탭 `친구 추가` 버튼의 방법 고르기 시트 — ID · QR.
 *
 * - Handle 은 기존 아이디 입력 경로(`/add-friend`)다.
 * - QR 은 Find(`/find`)다. 내 QR 을 보여주거나 친구 QR 을 스캔하면 Handle 과 같은 확인 · 요청
 *   흐름으로 이어진다.
 *
 * iOS · Android 둘 다 이 시트를 연다. 껍데기는 내 프로필 편집 시트와 같은 `ActionSheet` 다.
 * iOS 에서 행 동작은 시트가 완전히 닫힌 뒤에 실행되므로, 화면 이동이 닫히는 모달과 겹치지 않는다.
 * 문구는 #167 언어 설정을 따른다 — 제목 `Add Contact` 만 Michroma 라 영어 그대로다.
 */
export interface AddFriendMenuProps {
  visible: boolean;
  onAddByHandle: () => void;
  onAddByQr: () => void;
  onClose: () => void;
}

export function AddFriendMenu(props: AddFriendMenuProps) {
  const t = useT();
  const actions: SheetAction[] = [
    {
      key: 'handle',
      label: t('Add by ID', 'ID로 추가'),
      icon: 'atSign',
      onPress: props.onAddByHandle,
    },
    {
      // 같은 Find 화면이다 — 레이더가 주변을 찾고, 아래에서 QR 도 쓴다. 박람회처럼 마주 보고
      // 추가할 때 "QR" 보다 먼저 찾게 따로 둔다.
      key: 'nearby',
      label: t('Find BINU Users Nearby', '주변 BINU 유저 찾기'),
      icon: 'usersRound',
      onPress: props.onAddByQr,
    },
    {
      key: 'qr',
      label: t('Add by QR Code', 'QR로 추가'),
      icon: 'qrCode',
      onPress: props.onAddByQr,
    },
  ];

  return (
    <ActionSheet
      visible={props.visible}
      title="Add Contact"
      subtitle={t('Choose how to add a contact.', '연락처를 추가할 방법을 고르세요.')}
      actions={actions}
      testIDPrefix="add-friend-menu"
      closeLabel={t('Close add contact menu', '친구 추가 메뉴 닫기')}
      onClose={props.onClose}
    />
  );
}
