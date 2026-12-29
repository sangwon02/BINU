import { useMe } from '@/api/hooks/useProfile';
import type { MeResponse } from '@/api/schemas/profile';

/**
 * 서버가 한쪽 추가 · 비공개 계정 · 차단을 아는가 (2026-10-27).
 *
 * 새 서버는 `GET /me` 에 `is_private` 를 싣고, 옛 서버는 안 싣는다 — 이 칸이 **있느냐 없느냐**가
 * 신호다. 따로 묻지 않는다: `/me` 는 앱 셸이 이미 받아 두는 쿼리라 요청이 늘지 않는다.
 *
 * 거짓(옛 서버 · 아직 `/me` 를 못 받음)이면 화면은 예전 그대로다 — 차단 · 비공개 스위치 ·
 * 추가 취소/요청 취소 버튼을 그리지 않는다. 옛 서버에서 그 버튼들은 404 로 실패한다.
 *
 * ⚠️ 탐지를 404 로 하지 마라. 정확히 `GET /me` 의 404 는 "서버에 계정이 없다" 로 읽혀 로컬
 * 데이터를 지우고 로그아웃한다(`client.ts` 의 `isAccountGone`).
 */
export function isSocialCapable(me: Pick<MeResponse, 'is_private'> | undefined): boolean {
  return me?.is_private !== undefined;
}

export function useSocialCapability(): boolean {
  return isSocialCapable(useMe().data);
}

/** `GET /me` 의 `features` 에 실리는 연락처 자동 추가 표시 (2026-10-31 · 서버 `SERVER_FEATURES`). */
export const CONTACTS_SYNC_FEATURE = 'contacts_sync';

/**
 * 서버에 연락처로 친구 자동 추가(`POST /friends/contacts/sync`)가 있는가 (2026-10-31).
 *
 * 한쪽 추가(`is_private`)만 아는 서버에도 이 경로는 없을 수 있다 — 그 서버에서 묻고 OS 연락처 권한까지
 * 받은 뒤 404 로 조용히 끝나던 것을 막는다. 시험 요청(빈 번호 목록)으로 알아보면 하루 한도를 한 번
 * 쓰므로, 앱 셸이 이미 받아 두는 `/me` 의 `features` 를 본다. 옛 서버는 칸이 없다 = 기능 없음.
 */
export function isContactSyncCapable(me: Pick<MeResponse, 'features'> | undefined): boolean {
  return me?.features?.includes(CONTACTS_SYNC_FEATURE) === true;
}

export function useContactSyncCapability(): boolean {
  return isContactSyncCapable(useMe().data);
}

/** `GET /me` 의 `features` 에 실리는 공개 계정 단톡 초대 표시 (2026-11-05 · 서버 `SERVER_FEATURES`). */
export const GROUP_INVITE_PUBLIC_FEATURE = 'group_invite_public';

/**
 * 일반 단톡에 내가 한쪽으로 추가한 공개 계정도 초대할 수 있는 서버인가 (2026-11-05).
 *
 * 옛 서버는 서로 추가한 친구 밖의 사람이 섞이면 초대 · 방 만들기 전체를 403 으로 막는다. 그래서 거짓
 * (옛 서버 · 아직 `/me` 를 못 받음)이면 초대 화면은 예전처럼 서로 추가한 친구만 보여 준다. 비밀 단톡은
 * 이 값과 상관없이 서로 추가한 친구만이다 — 부르는 쪽이 방 종류부터 본다.
 */
export function isGroupInvitePublicCapable(me: Pick<MeResponse, 'features'> | undefined): boolean {
  return me?.features?.includes(GROUP_INVITE_PUBLIC_FEATURE) === true;
}

/** `GET /me` 의 `features` — 회원 탈퇴(`DELETE /me`) · 사용자 신고(`POST /reports`) (2026-12-10). */
export const ACCOUNT_DELETE_FEATURE = 'account_delete';
export const USER_REPORT_FEATURE = 'user_report';

export function useGroupInvitePublicCapability(): boolean {
  return isGroupInvitePublicCapable(useMe().data);
}
