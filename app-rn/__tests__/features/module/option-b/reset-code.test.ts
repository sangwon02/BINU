/**
 * Option B · 초기화 코드 (v2 · 사용자 지정) · 골든 벡터 + 정책 검사.
 *
 * 이 파일이 지키는 것: **한 번 등록된 모듈을 나중에도 초기화할 수 있어야 한다.**
 *
 * verifier 계산 방식이 바뀌면 이미 등록된 모듈은 영영 초기화할 수 없게 된다 —
 * 모듈에는 옛 방식으로 만든 해시가 박혀 있고, 앱은 새 방식으로 계산해 보내기
 * 때문이다. 그래서 도메인 문자열 · 입력 순서 · "입력한 그대로" 규칙을 골든 벡터로 못박는다.
 *
 * v1(앱 생성 · Crockford 정규화) 골든 값을 그대로 유지한다 — v1 정규화 결과
 * `ABCDE23456` 을 v2 에서 그대로 입력하면 바이트가 같아야 개발용 모듈이 계속 초기화된다.
 */

import {
  deriveResetVerifier,
  RESET_CODE_MAX_LEN,
  RESET_CODE_MIN_LEN,
  RESET_VERIFIER_LEN,
  validateResetCode,
} from '@/features/module/option-b/reset-code';
import { SecretModuleRequestError } from '@/features/module/option-b/types';

/** 결정적 입력 — 모듈 공개키 자리에 고정 패턴을 쓴다. */
const MODULE_PUB = new Uint8Array(32);
for (let i = 0; i < 32; i += 1) MODULE_PUB[i] = i;

function hex(b: Uint8Array): string {
  return Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

describe('초기화 코드 · 정책 (validateResetCode)', () => {
  it('앞뒤 공백만 걷어내고 나머지는 그대로 돌려준다', () => {
    expect(validateResetCode('  Abc123  ')).toBe('Abc123');
    expect(validateResetCode('Abc123')).toBe('Abc123');
  });

  it('대소문자를 바꾸지 않는다 (사용자가 정한 값을 앱이 고치면 안 된다)', () => {
    expect(validateResetCode('abcdef')).toBe('abcdef');
    expect(validateResetCode('ABCDEF')).toBe('ABCDEF');
    expect(validateResetCode('abcdef')).not.toBe(validateResetCode('ABCDEF'));
  });

  it('혼동 글자를 치환하지 않는다 (v1 의 O→0 · I/L→1 은 폐기)', () => {
    expect(validateResetCode('O0OIL1')).toBe('O0OIL1');
  });

  it(`${RESET_CODE_MIN_LEN}자 미만이면 던진다`, () => {
    expect(() => validateResetCode('abc12')).toThrow(SecretModuleRequestError);
    expect(() => validateResetCode('')).toThrow(SecretModuleRequestError);
    expect(() => validateResetCode('     ')).toThrow(SecretModuleRequestError);
  });

  it(`${RESET_CODE_MAX_LEN}자를 넘으면 던진다`, () => {
    expect(() => validateResetCode('a'.repeat(RESET_CODE_MAX_LEN))).not.toThrow();
    expect(() => validateResetCode('a'.repeat(RESET_CODE_MAX_LEN + 1))).toThrow(
      SecretModuleRequestError,
    );
  });

  it('영문·숫자 외의 글자가 있으면 던진다 (공백 · 한글 · 특수문자 · 전각)', () => {
    expect(() => validateResetCode('abc 123')).toThrow(SecretModuleRequestError);
    expect(() => validateResetCode('abc-123')).toThrow(SecretModuleRequestError);
    expect(() => validateResetCode('한글코드입니다')).toThrow(SecretModuleRequestError);
    expect(() => validateResetCode('ａｂｃ１２３')).toThrow(SecretModuleRequestError);
    expect(() => validateResetCode('abc​123')).toThrow(SecretModuleRequestError);
  });

  it('오류 메시지는 화면에 그대로 보여 줄 문장이다', () => {
    try {
      validateResetCode('abc');
      throw new Error('unreachable');
    } catch (err) {
      expect(err).toBeInstanceOf(SecretModuleRequestError);
      expect((err as SecretModuleRequestError).kind).toBe('malformed');
      expect((err as Error).message.replace(/^.*?: /, '')).toMatch(/이상이어야 합니다/);
    }
  });
});

describe('초기화 코드 · verifier 골든 벡터', () => {
  // ⚠️ 이 값이 바뀌면 **이미 등록된 모듈을 초기화할 수 없게 된다.**
  //    바꿔야 한다면 마이그레이션 경로를 먼저 만들 것.
  // 아래 값은 Python 으로 SHA-256("binu_ob_reset_v1" ‖ pub(0..31) ‖ "ABCDE23456") 을
  // 따로 계산해 대조한 것이다 — 구현이 뱉은 값을 그대로 박아 넣은 것이 아니다.
  // v1 골든 입력 'ABCDE-23456' 의 정규화 결과가 'ABCDE23456' 이므로 값이 그대로다.
  it('고정 입력에 대해 고정 출력을 낸다', () => {
    const v = deriveResetVerifier('ABCDE23456', MODULE_PUB);
    expect(v.length).toBe(RESET_VERIFIER_LEN);
    expect(hex(v)).toMatchInlineSnapshot(
      `"ce58ccc5873ba54ecbe75f14af74f135abd9d5427810a9a1478ad85cfebc8f21"`,
    );
  });

  it('앞뒤 공백은 값에 영향을 주지 않는다', () => {
    const a = deriveResetVerifier('ABCDE23456', MODULE_PUB);
    const b = deriveResetVerifier('  ABCDE23456  ', MODULE_PUB);
    expect(hex(b)).toBe(hex(a));
  });

  it('대소문자가 다르면 다른 값이 나온다 (v1 과 달리 대문자화하지 않는다)', () => {
    const a = deriveResetVerifier('ABCDE23456', MODULE_PUB);
    const b = deriveResetVerifier('abcde23456', MODULE_PUB);
    expect(hex(b)).not.toBe(hex(a));
  });

  it('모듈이 다르면 같은 코드라도 값이 다르다', () => {
    // 한 모듈에서 얻은 verifier 로 다른 모듈을 초기화할 수 없어야 한다.
    const other = new Uint8Array(32).fill(0xaa);
    const a = deriveResetVerifier('ABCDE23456', MODULE_PUB);
    const b = deriveResetVerifier('ABCDE23456', other);
    expect(hex(b)).not.toBe(hex(a));
  });

  it('코드가 한 글자만 달라도 값이 완전히 달라진다', () => {
    const a = deriveResetVerifier('ABCDE23456', MODULE_PUB);
    const b = deriveResetVerifier('ABCDE23457', MODULE_PUB);
    expect(hex(b)).not.toBe(hex(a));
  });

  it('형식이 틀린 코드는 지문을 만들지 않고 던진다', () => {
    expect(() => deriveResetVerifier('abc', MODULE_PUB)).toThrow(SecretModuleRequestError);
    expect(() => deriveResetVerifier('ABCDE-23456', MODULE_PUB)).toThrow(SecretModuleRequestError);
  });

  it('모듈 공개키 길이가 32B 가 아니면 던진다', () => {
    expect(() => deriveResetVerifier('ABCDE23456', new Uint8Array(31))).toThrow(
      SecretModuleRequestError,
    );
  });
});
