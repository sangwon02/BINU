import { Linking } from 'react-native';

import { useToastStore } from '@/components/toast';
import { translate } from '@/features/i18n/language-store';

/**
 * QA 게시판의 외부 페이지. 의견은 구글 폼으로, 활성 공지가 없을 때는 노션으로 넘긴다.
 * 공지 상세 시트에서도 기존 노션 공지를 열 수 있다. 주소를 바꿀 때는 여기만 고친다.
 */
export const QA_BOARD_LINKS = {
  /** QA 개선사항 · 의견 보내기. */
  feedback:
    'https://docs.google.com/forms/d/e/1FAIpQLSd7AFMW71H3HzeYhH-puy_Nj2p3P4YGwb9t03VPn1rdbqsY1A/viewform',
  /** 운영자 공지방 — 업데이트 내역 등. */
  notice: 'https://rust-slice-c46.notion.site/BINU-40702b4300c680688e62c4eaa0bacfc1',
} as const;

export type QaBoardLink = keyof typeof QA_BOARD_LINKS;

/** 기기 브라우저로 연다. 열 앱이 없으면 토스트로 알린다. */
export async function openQaBoardLink(link: QaBoardLink): Promise<void> {
  try {
    await Linking.openURL(QA_BOARD_LINKS[link]);
  } catch {
    useToastStore.getState().show(translate("Couldn't open the page.", '페이지를 열지 못했어요.'));
  }
}
