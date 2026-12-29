import { Alert } from 'react-native';

import { translate } from '@/features/i18n/language-store';

/**
 * 강제 로그아웃 직후 바로 띄우는 안내창들.
 *
 * 사유는 로그인 화면에도 남지만(`auth.ts` 의 `*_MESSAGE`), 강제 로그아웃 뒤에는 시작 화면으로
 * 가서 그 문구를 못 본다. 그래서 사용자는 아무 설명 없이 로그아웃된 것으로 읽는다 — "위젯을
 * 누르면 로그아웃된다" 는 제보가 그랬다(2026-10-27). 사유마다 안내창을 하나씩 둔다.
 *
 * 한 번만 뜨는 것은 부르는 쪽이 보장한다(`auth.ts` 의 `forceSignOut` — 로그인 상태이고 로그아웃
 * 중이 아닐 때만 로그아웃을 시작하므로 같은 사건의 401 이 여러 개 와도 창은 하나다).
 */

/** 서버에 내 계정이 없어 로그아웃했을 때 (2026-10-24). 다시 가입해야 한다는 것까지 알린다. */
export function showAccountGoneNotice(): void {
  Alert.alert(
    translate('Account not found', '계정을 찾을 수 없어요'),
    translate(
      "This account no longer exists on the server, so you've been signed out and this device's data was cleared. Please sign up again.",
      '서버에 이 계정이 없어서 로그아웃했어요. 이 기기의 데이터도 지웠어요. 다시 가입해 주세요.',
    ),
    [{ text: translate('OK', '확인') }],
  );
}

/** 토큰 수명이 다해 서버가 401(Token expired)을 냈을 때. 대화 · 키는 그대로라 다시 로그인하면 된다. */
export function showSessionExpiredNotice(): void {
  Alert.alert(
    translate('Session expired', '로그인이 만료됐어요'),
    translate(
      'Your session has expired. Please sign in again.',
      '로그인 시간이 만료되어 다시 로그인해 주세요.',
    ),
    [{ text: translate('OK', '확인') }],
  );
}

/**
 * 다른 기기에서 같은 계정으로 로그인해 이 기기가 끊겼을 때 (단일 세션 정책 · 2026-09-08).
 * 한국어 본문은 로그인 화면 사유(`SESSION_SUPERSEDED_MESSAGE`)와 같은 문장이다.
 */
export function showSessionSupersededNotice(): void {
  Alert.alert(
    translate('Signed out', '로그아웃되었어요'),
    translate(
      'You were signed out because your account was signed in on another device.',
      '다른 기기에서 로그인되어 이 기기는 로그아웃되었습니다.',
    ),
    [{ text: translate('OK', '확인') }],
  );
}
