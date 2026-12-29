/**
 * Option B · 모듈 초기화 코드 (Phase 3 · v2 · 사용자 지정).
 *
 * 설계: docs/PHASE3_MODULE_BINDING_FSM.md § 8.5.
 *
 * ## 왜 필요한가
 *
 * 기기 인수(QR)는 **옛 폰이 살아 있어야** 한다. 옛 폰이 서명을 만들어 줘야 새 폰이
 * 모듈의 주인이 되기 때문이다. 그런데 폰을 잃어버리거나 고장 나면 그 서명을 만들
 * 방법이 없고, 그러면 **모듈도 함께 버려야 한다.**
 *
 * 초기화 코드는 그 상황의 유일한 출구다. 모듈을 "새 제품" 상태로 되돌려 다시 등록할
 * 수 있게 한다. 대신 **과거 데이터는 살리지 못한다** — 모듈이 `K_seal` 을 새로
 * 만들기 때문이다. 그게 인수와 초기화의 차이다.
 *
 * ## 코드는 사용자가 정한다 (2026-09-09 · v2)
 *
 * 최초 등록 때 사용자가 비밀번호처럼 직접 정한다. v1 은 앱이 무작위 10자를 만들어
 * 동봉 카드에 적게 했는데, 카드는 폰과 함께 사라지기 쉽고 "적어 두라" 는 안내는
 * 지켜지지 않는다. 사용자가 기억하는 값이 더 오래 남는다. 폰에도 사본을 저장해
 * 설정에서 확인할 수 있다 (`reset-code-store.ts`) — 단 폰을 잃으면 사본도 없으므로
 * **기억이 최종 보관처**다. 화면은 "잊으면 모듈을 초기화할 수 없다" 를 분명히 말한다.
 *
 * ## 형식 — 영문·숫자 6자 이상 · 대소문자 구분 · 입력한 그대로
 *
 * 문자 집합을 ASCII 영문·숫자로 좁힌 이유: 자유 문자열은 같은 글자를 쳐도 입력기에
 * 따라 바이트가 달라질 수 있다 (한글 NFC/NFD · zero-width · 전각 문자). 지문은
 * 바이트로 계산하므로 그 차이가 그대로 "코드 불일치" 가 된다. 영문·숫자만 받으면
 * 그 문제가 없다. 앞뒤 공백만 걷어내고 나머지는 **입력한 그대로** 쓴다 — v1 처럼
 * 앱이 고치면(대문자화 · `O→0`) 사용자는 자기가 정한 코드가 왜 안 맞는지 알 수 없다.
 *
 * 강도 요구가 낮은 이유: 코드를 맞혀 얻는 것은 **데이터 접근이 아니라 파괴**뿐이고,
 * 그러려면 모듈을 손에 넣어야 하며, 모듈이 5회/전원주기로 시도를 끊는다.
 *
 * v1(앱 생성 · Crockford 10자) 로 등록된 개발용 모듈: 그 코드를 하이픈 없이 대문자로
 * 입력하면 지문이 같아 초기화된다 (v1 정규화 결과와 바이트가 같다).
 *
 * ## 모듈에는 코드가 아니라 verifier 가 저장된다
 *
 * 모듈에 원문을 두면 NVS 를 덤프당했을 때 코드가 그대로 나온다. 그래서 해시를
 * 저장하고, 초기화할 때 앱이 같은 방식으로 계산한 값을 보내 대조한다.
 *
 * verifier 에 **모듈 identity_pub 을 섞는다.** 같은 코드를 다른 모듈에 써도 값이
 * 달라지므로, 한 모듈에서 얻은 verifier 로 다른 모듈을 초기화할 수 없다.
 */

import { sha256 } from '@noble/hashes/sha2.js';

import { SecretModuleRequestError } from './types';

/** 최소 길이. 6자 미만은 실수로 정하기 쉬운 값(`1234`)을 막는 정도의 하한이다. */
export const RESET_CODE_MIN_LEN = 6;

/**
 * 최대 길이. 해시 입력이라 기술적 상한은 없지만, 입력칸·저장 레코드 크기와
 * "너무 길어 본인도 못 치는 코드" 를 막기 위해 둔다.
 */
export const RESET_CODE_MAX_LEN = 32;

/** 허용 문자 — ASCII 영문·숫자. 대소문자는 서로 다른 글자다. */
const RESET_CODE_PATTERN = /^[0-9A-Za-z]+$/;

/**
 * verifier 도메인 구분자.
 *
 * 다른 용도의 해시와 값이 겹치지 않게 한다. 이 문자열이 바뀌면 **이미 등록된 모듈의
 * 초기화가 전부 불가능해지므로** 절대 바꾸면 안 된다.
 */
const RESET_DOMAIN = 'binu_ob_reset_v1';

/** 모듈에 저장되는 verifier 길이 (펌웨어 `BINU_OB_KEY_LEN`). */
export const RESET_VERIFIER_LEN = 32;

/**
 * 사용자가 입력한 초기화 코드를 검사하고, 지문 계산에 쓸 형태로 돌려준다.
 *
 * 하는 일은 **앞뒤 공백 제거뿐**이다. 대소문자 변환 · 혼동 글자 치환은 하지 않는다 —
 * 사용자가 정한 값을 앱이 바꾸면 안 된다.
 *
 * @throws 길이가 범위 밖이거나 영문·숫자 외의 글자가 있으면 (`malformed`).
 *         메시지는 화면에 그대로 보여 줄 수 있는 문장이다.
 */
export function validateResetCode(input: string): string {
  const code = input.trim();
  if (code.length < RESET_CODE_MIN_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `초기화 코드는 ${RESET_CODE_MIN_LEN}자 이상이어야 합니다 (입력: ${code.length}자)`,
    );
  }
  if (code.length > RESET_CODE_MAX_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `초기화 코드는 ${RESET_CODE_MAX_LEN}자 이하여야 합니다 (입력: ${code.length}자)`,
    );
  }
  if (!RESET_CODE_PATTERN.test(code)) {
    throw new SecretModuleRequestError(
      'malformed',
      '초기화 코드는 영문과 숫자만 쓸 수 있습니다 (공백 · 한글 · 특수문자 불가)',
    );
  }
  return code;
}

/**
 * 모듈에 저장/제시할 verifier 를 계산한다.
 *
 *   verifier = SHA-256( "binu_ob_reset_v1" ‖ module_identity_pub(32) ‖ code(ASCII) )
 *
 * 등록할 때(`0x70`)와 초기화할 때(`0x73`) **같은 함수**를 써야 값이 맞는다.
 *
 * @param code             사용자가 입력한 코드 (앞뒤 공백만 제거 · 나머지 그대로)
 * @param moduleIdentityPub 이번 세션에서 확인한 모듈 공개키 32B
 * @throws 코드 형식이 틀리면 {@link validateResetCode} 의 오류를 그대로
 */
export function deriveResetVerifier(code: string, moduleIdentityPub: Uint8Array): Uint8Array {
  if (moduleIdentityPub.length !== 32) {
    throw new SecretModuleRequestError(
      'malformed',
      `deriveResetVerifier: moduleIdentityPub must be 32B, got ${moduleIdentityPub.length}`,
    );
  }
  const validated = validateResetCode(code);
  const domain = new TextEncoder().encode(RESET_DOMAIN);
  const codeBytes = new TextEncoder().encode(validated);

  const msg = new Uint8Array(domain.length + 32 + codeBytes.length);
  msg.set(domain, 0);
  msg.set(moduleIdentityPub, domain.length);
  msg.set(codeBytes, domain.length + 32);

  const out = sha256(msg);
  msg.fill(0);
  codeBytes.fill(0);
  return out;
}
