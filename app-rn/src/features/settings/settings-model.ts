import { translate, type Translate } from '@/features/i18n/language-store';
import { MODULE_STATUS, type ModuleStatus } from '@/features/module/types';

/**
 * Pure logic for the global settings screen, ported from the legacy
 * GlobalSettingsViewModel / GlobalSettingsUiState. Kept free of React/IO so it is
 * unit-testable (RNTL render is unavailable here, issue #16).
 */

/** Korean labels for the settings module-status row (legacy ModuleUiStatus copy). */
export const MODULE_STATUS_LABEL: Record<ModuleStatus, string> = {
  [MODULE_STATUS.off]: '모듈 꺼짐',
  [MODULE_STATUS.discovering]: '모듈 검색 중…',
  [MODULE_STATUS.connecting]: '모듈 연결 중…',
  [MODULE_STATUS.connected]: '모듈 연결됨',
  [MODULE_STATUS.authenticating]: '보안 인증 중…',
  [MODULE_STATUS.awaitingEnrollment]: '모듈 등록 대기',
  [MODULE_STATUS.ready]: '모듈 준비됨',
  [MODULE_STATUS.error]: '모듈 오류',
};

export function moduleStatusLabel(status: ModuleStatus): string {
  return MODULE_STATUS_LABEL[status] ?? MODULE_STATUS_LABEL[MODULE_STATUS.off];
}

/**
 * Row label while the settings screen AUTO-SEARCHES for the module
 * (useModuleAutoConnect): OFF/ERROR read as "검색 중…" — the loop is about to
 * (re)scan, so "모듈 꺼짐" would be a lie. Other states keep their own label.
 */
export function moduleStatusLabelWhileSearching(status: ModuleStatus): string {
  if (status === MODULE_STATUS.off || status === MODULE_STATUS.error) {
    return MODULE_STATUS_LABEL[MODULE_STATUS.discovering];
  }
  return moduleStatusLabel(status);
}

/** The fingerprint-binding dialog shows only while the module awaits enrollment. */
export function shouldShowEnrollmentDialog(status: ModuleStatus): boolean {
  return status === MODULE_STATUS.awaitingEnrollment;
}

export interface ModuleEntryInput {
  /** 이 폰에 신뢰 앵커(등록해 둔 모듈의 identity_pub)가 남아 있는가. */
  hasAnchor: boolean;
  /**
   * 모듈이 스스로 "주인 없음" 이라고 답했는가 (`errorKind === 'not_bound'`,
   * 펌웨어 `NOT_BOUND` 0x07). 모듈이 꺼져 있거나 아직 안 물어봤으면 false.
   */
  moduleUnbound: boolean;
}

/**
 * 설정의 모듈 행이 지금 무엇을 하는 자리인가 — **폰의 기억과 모듈의 답을 함께 본다.**
 *
 * 앵커만 보면 거짓말을 한다. 초기화 명령이 모듈에는 닿았는데 응답을 못 받으면
 * (2026-09-09 실기기: `0x73` 3초 타임아웃) 모듈은 주인 없음이 되고 폰에는 앵커가
 * 그대로 남는다. 그 상태에서 행은 "모듈 초기화" 라고 적혀 있지만 눌러 봐야 지울
 * 주인이 없다 — 사용자가 할 일은 **등록**이다.
 *
 * 그래서 모듈이 직접 `NOT_BOUND` 로 답했으면 그 답을 앵커보다 위에 둔다. 모듈이
 * 꺼져 있어 물어보지 못한 동안에는 앵커가 유일한 근거이므로 예전과 같이 동작한다.
 */
export function moduleEntryMode(input: ModuleEntryInput): 'register' | 'reset' {
  if (input.moduleUnbound) return 'register';
  return input.hasAnchor ? 'reset' : 'register';
}

/** 모듈 행 · 등록 화면 제목의 공통 이름. 부르는 순간의 표시 언어로 고른다. */
export function moduleEntryLabel(mode: 'register' | 'reset'): string {
  return mode === 'reset'
    ? translate('Reset Module', '모듈 초기화')
    : translate('Register Module', '모듈 등록');
}

export interface SettingsInput {
  username: string;
  nickname: string;
  /** 프로필 handle. 없으면(=legacy 세션) username 을 fallback 으로 사용. */
  handle?: string;
  moduleStatus: ModuleStatus;
  moduleFailureMessage?: string | null;
  /** Screen is auto-scanning for the module → OFF/ERROR display as 검색 중. */
  autoSearching?: boolean;
}

export interface SettingsView {
  displayName: string;
  handle: string;
  moduleStatusLabel: string;
  moduleFailureMessage: string | null;
  showEnrollmentDialog: boolean;
}

export function buildSettingsView(input: SettingsInput): SettingsView {
  // 스펙 §0: handle 이 있으면 우선, 없으면 username 을 임시 표시.
  const rawHandle = input.handle && input.handle.length > 0 ? input.handle : input.username;
  return {
    displayName: input.nickname || input.username || 'Me',
    handle: rawHandle ? `@${rawHandle}` : '',
    moduleStatusLabel: input.autoSearching
      ? moduleStatusLabelWhileSearching(input.moduleStatus)
      : moduleStatusLabel(input.moduleStatus),
    moduleFailureMessage: input.moduleFailureMessage ?? null,
    showEnrollmentDialog: shouldShowEnrollmentDialog(input.moduleStatus),
  };
}

export interface LogoutDeps {
  /** Drop this device's FCM token server-side so the next user of this phone does
   *  not receive the previous account's push notifications (#34). Needs the Bearer
   *  token, so it MUST run before `signOut`. */
  unregisterPush: () => Promise<void> | void;
  /** Wipe in-memory module state (room keys, status). */
  resetModule: () => void;
  /** Drop cached server data (TanStack Query). */
  clearQueries: () => void;
  /** Zero-fill + drop any RAM secret-media bytes (SecretMediaCache). */
  clearMediaCache: () => void;
  /** Clear the persisted auth session → drops to the welcome flow. */
  signOut: () => Promise<void> | void;
}

/**
 * Logout orchestration (legacy GlobalSettingsViewModel.logout): drop the push token
 * and in-memory state (module, query cache, RAM media) BEFORE clearing the session.
 * Each cleanup runs in its OWN try/catch so one failure never skips the others, and
 * sign-out always runs last (a failing cleanup must never strand the user signed-in).
 *
 * 저장된 대화 · 키는 지우지 않는다 (2026-10-20) — 같은 계정이 다시 로그인하면 그대로
 * 이어서 쓴다. 다른 계정이 로그인할 때 그 자리에서 전부 지운다(`auth.ts` ·
 * `wipeLocalDataIfAccountChanged`). 예전엔 여기서 비밀 저장소를 지워 같은 계정으로
 * 다시 들어와도 대화가 사라졌다.
 */
export async function performLogout(deps: LogoutDeps): Promise<void> {
  // First: still authenticated, so the DELETE can authorize. A network failure here
  // must not strand the user signed-in — hence the same best-effort try/catch.
  try {
    await deps.unregisterPush();
  } catch {
    // best-effort
  }
  try {
    deps.resetModule();
  } catch {
    // best-effort
  }
  try {
    deps.clearQueries();
  } catch {
    // best-effort
  }
  try {
    deps.clearMediaCache();
  } catch {
    // best-effort
  }
  await deps.signOut();
}

/**
 * 로그아웃 실패 토스트 문구. 2026-08 목업이 두 줄로 못 박아 놓은 값이다.
 *
 * 왜 두 개인가: 사용자가 **할 수 있는 일이 다르다**. 연결이 끊긴 것이면 와이파이를
 * 보면 되고, 그 밖이면 기다렸다 다시 누르는 수밖에 없다. 하나로 합치면 둘 중 하나는
 * 거짓말이 된다.
 */
export const LOGOUT_ERROR_MESSAGE = {
  offline: 'Check your internet connection and try again.',
  unknown: 'Something went wrong. Please try again later.',
} as const;

/** 위 두 문구의 한국어판 — 표시 언어가 한국어일 때 고른다. */
export const LOGOUT_ERROR_MESSAGE_KO = {
  offline: '인터넷 연결을 확인하고 다시 시도해 주세요.',
  unknown: '문제가 생겼어요. 잠시 후 다시 시도해 주세요.',
} as const;

/**
 * 로그아웃이 던진 것을 위 두 문구 중 하나로 판정한다.
 *
 * ⚠️ 상태 코드로는 가를 수 없다. `performLogout` 은 네트워크를 타는 단계
 * (`unregisterPush`)를 전부 best-effort 로 삼켜서, 여기까지 올라오는 것은 사실상
 * 세션 저장소(`storage.clear()`) 실패뿐이다. 그래도 RN `fetch` 가 오프라인에서
 * 던지는 `TypeError: Network request failed` 가 정리 단계 밖에서 새어 나올 길이
 * 남아 있어(정리 콜백 자체가 아니라 그 안에서 만든 promise), 문구로 가른다.
 *
 * 판정을 못 하면 `unknown` 이다 — 끊기지도 않았는데 "인터넷을 확인하라"고 하면
 * 사용자가 엉뚱한 곳을 고치게 된다.
 */
export function logoutErrorMessage(error: unknown): string {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  const offline =
    /network request failed|failed to fetch|network error|networkerror|timeout|timed out|econnrefused|enotfound/i;
  const kind = offline.test(text) ? 'offline' : 'unknown';
  return translate(LOGOUT_ERROR_MESSAGE[kind], LOGOUT_ERROR_MESSAGE_KO[kind]);
}

/**
 * 모듈 세션이 `failureMessage` 로 남기는 문장(한국어) → 영어. 저장값은 그대로 두고
 * 그릴 때만 옮긴다(2026-10-24) — 세션 코드 · 로그 · 진단은 이 문장을 그대로 쓴다.
 */
const MODULE_FAILURE_EN: ReadonlyMap<string, string> = new Map([
  [
    '블루투스 권한이 없어 모듈을 검색할 수 없습니다.',
    'Bluetooth permission is off, so the module can’t be found.',
  ],
  ['보안 모듈 연결이 끊어졌습니다.', 'The secure module was disconnected.'],
  ['보안 모듈이 분리되었습니다.', 'The secure module was removed.'],
  ['보안 모듈이 아직 준비되지 않았습니다.', 'The secure module isn’t ready yet.'],
  ['내 방 키를 가져오지 못했습니다.', 'Couldn’t get your room key.'],
  ['내 방 키 언랩에 실패했습니다.', 'Couldn’t unlock your room key.'],
  ['보안 모듈 서명 검증에 실패했습니다.', 'Couldn’t verify the secure module’s signature.'],
  [
    'BLE 세션 암호화를 초기화할 수 없습니다. 모듈을 다시 연결해 주세요.',
    'Couldn’t start the secure session. Please reconnect the module.',
  ],
  ['알 수 없는 오류가 발생했습니다.', 'An unknown error occurred.'],
]);

const HANGUL = /[\u3131-\u318E\uAC00-\uD7A3]/;

/**
 * 모듈 오류 본문 — 한국어 화면은 저장된 문장을 **그대로** 보여 준다. 영어 화면은 아는
 * 문장이면 영어로, 모르는 한국어 문장(하위 계층의 원문)이면 일반 안내로 대신한다.
 */
export function moduleFailureDisplayText(message: string, t: Translate = translate): string {
  const en = MODULE_FAILURE_EN.get(message);
  if (en !== undefined) return t(en, message);
  if (HANGUL.test(message)) {
    return t('Something went wrong. Try reconnecting.', message);
  }
  return message;
}
