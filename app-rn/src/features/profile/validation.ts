import { translate } from '@/features/i18n/language-store';

/**
 * 프로필 식별자 검증. 서버 `services/profile_validation.py` 의 규칙과 1:1 매칭.
 * 서버가 최종 결정이므로 이 파일은 서버 요청 전 사전 피드백만 담당한다.
 *
 * 문구는 부르는 순간의 언어로 고른다(`translate`). 문구로 사유를 가르면 언어가 바뀔 때
 * 분기가 깨지므로, 사유는 `code` 로 본다.
 */

const HANDLE_PATTERN = /^[a-z0-9._]{1,30}$/;
export const NICKNAME_MAX_LEN = 30;
export const BIO_MAX_LEN = 200;

/** 실패 사유 — 문구가 아니라 이것으로 분기한다(가입 화면의 마침표 안내 등). */
export type ValidationFailureCode =
  | 'empty'
  | 'uppercase'
  | 'charset'
  | 'period-edge'
  | 'period-repeat'
  | 'too-long';

export type ValidationResult =
  | { ok: true; normalized: string }
  | { ok: false; message: string; code: ValidationFailureCode };

/**
 * 규칙(스펙 §2.1): 영문 소문자/숫자/마침표/언더스코어 1~30자.
 * 마침표는 시작·끝·연속 사용 불가. 대문자는 명시적으로 거부(자동 소문자화하지 않음).
 */
export function validateHandle(raw: string): ValidationResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'empty',
      message: translate('Please enter an ID.', 'username을 입력해 주세요.'),
    };
  }
  // Kotlin HandleValidator 와 동일: 대문자는 자동 변환하지 않고 명시적으로 거부.
  if (/[A-Z]/.test(trimmed)) {
    return {
      ok: false,
      code: 'uppercase',
      message: translate(
        "Uppercase letters aren't allowed. Use lowercase letters only.",
        '대문자는 사용할 수 없어요. 영문 소문자만 가능합니다.',
      ),
    };
  }
  if (!HANDLE_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: 'charset',
      message: translate(
        'Use only lowercase letters, numbers, periods (.), and underscores (_) (1–30 characters).',
        '영문 소문자, 숫자, 마침표(.), 언더스코어(_) 만 사용할 수 있어요 (1~30자).',
      ),
    };
  }
  if (trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return {
      ok: false,
      code: 'period-edge',
      message: translate(
        "An ID can't start or end with a period (.).",
        '마침표(.)로 시작하거나 끝날 수 없어요.',
      ),
    };
  }
  if (trimmed.includes('..')) {
    return {
      ok: false,
      code: 'period-repeat',
      message: translate(
        "An ID can't have two periods (.) in a row.",
        '마침표(.)를 연속으로 사용할 수 없어요.',
      ),
    };
  }
  return { ok: true, normalized: trimmed };
}

/** 규칙(스펙 §2.2): 공백 trim 후 1자 이상, 30자 이하. 한글/이모지 자유. */
export function validateNickname(raw: string): ValidationResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'empty',
      message: translate('Please enter a name.', '닉네임을 입력해 주세요.'),
    };
  }
  if (trimmed.length > NICKNAME_MAX_LEN) {
    return {
      ok: false,
      code: 'too-long',
      message: translate(
        `Names can be up to ${NICKNAME_MAX_LEN} characters.`,
        `닉네임은 최대 ${NICKNAME_MAX_LEN}자입니다.`,
      ),
    };
  }
  return { ok: true, normalized: trimmed };
}

/**
 * 상태메시지(bio) — 빈 문자열 허용(=삭제). 길이 0~150.
 * null/undefined 도 빈 문자열로 정규화.
 */
export function validateBio(raw: string | null | undefined): ValidationResult {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length > BIO_MAX_LEN) {
    return {
      ok: false,
      code: 'too-long',
      message: translate(
        `Status messages can be up to ${BIO_MAX_LEN} characters.`,
        `상태메시지는 최대 ${BIO_MAX_LEN}자입니다.`,
      ),
    };
  }
  return { ok: true, normalized: trimmed };
}
