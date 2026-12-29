/**
 * Option B · 초기화 코드 보관소 (폰 사본).
 *
 * ## 왜 폰에도 저장하나
 *
 * 코드는 사용자가 등록 때 직접 정하지만, 몇 달 뒤 초기화할 때는 잊었을 수 있다.
 * 폰에 사본을 두면 **설정 → 모듈 초기화 화면에서 꺼내 볼 수 있다.**
 *
 * 저장해도 안전한 이유: 코드가 막는 상대는 **모듈만 가진 사람**이다. 그 사람에게
 * 폰 저장소는 보이지 않는다. 폰을 가진 사람은 이미 주인(device 키 보유)이라
 * 코드가 있든 없든 달라지는 것이 없다.
 *
 * ⚠️ **폰 사본은 편의일 뿐, 기억이 최종 보관처다.** 앱을 지우거나 폰을 잃으면 이
 * 사본도 사라진다 — 초기화 코드가 정말 필요한 상황이 바로 "폰을 잃었을 때"다.
 * 등록·초기화 화면은 "잊으면 모듈을 초기화할 수 없다" 를 분명히 말한다.
 *
 * ## 저장 정책
 *
 * - Key: `binu.module.reset.code.v1` — JSON `{ code, moduleIdentityPubHex }`
 *   (v1 레코드의 `acknowledged` 필드는 "카드에 적었습니다" 확인용이었다 — 사용자가
 *   직접 정한 코드에는 필요 없어 읽지 않는다. 남아 있어도 무해하다.)
 * - `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: 백업으로 다른 폰에 넘어가지 않는다.
 *   코드는 이 폰·이 모듈 조합의 것이고, 백업 경로는 device 키 정책과 맞춘다.
 * - 삭제 시점: 모듈 초기화 성공 직후(`module-reset.ts`) · 로그아웃 정리
 *   (`sign-out-cleanup.ts` — 다음 로그인 유저에게 보이면 그 유저가 모듈을 파괴할 수 있다).
 */

import * as SecureStore from 'expo-secure-store';

import { bytesToHex } from '@noble/ciphers/utils.js';

/** SecureStore key · v1 스키마. */
const SS_RESET_CODE_KEY = 'binu.module.reset.code.v1';

interface StoredResetCode {
  /** 사용자가 정한 코드 원문. */
  code: string;
  /** 이 코드가 등록된 모듈의 identity_pub (hex 64자) — 어느 모듈 것인지 표시용. */
  moduleIdentityPubHex: string;
}

/**
 * 등록 직전에 호출 — 코드와 대상 모듈을 함께 저장한다.
 *
 * `0x70` 을 **보내기 전에** 저장한다 (2026-08-29 Codex ②). 순서를 뒤집으면 ACK 와
 * 저장 사이에 앱이 죽었을 때 모듈에는 지문이 박혔는데 폰에는 코드가 없다. 사용자가
 * 정한 코드라 기억에는 남아 있겠지만, 사본이 있어야 할 자리에 없는 상태는 피한다.
 * 등록이 실패해 고아 레코드가 남아도 다음 성공이 덮어쓴다.
 */
export async function storeResetCode(code: string, moduleIdentityPub: Uint8Array): Promise<void> {
  const record: StoredResetCode = {
    code,
    moduleIdentityPubHex: bytesToHex(moduleIdentityPub),
  };
  await SecureStore.setItemAsync(SS_RESET_CODE_KEY, JSON.stringify(record), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

/** 저장된 코드. 없거나 레코드가 손상됐으면 null. */
export async function getStoredResetCode(): Promise<{
  code: string;
  moduleIdentityPubHex: string;
} | null> {
  const raw = await SecureStore.getItemAsync(SS_RESET_CODE_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredResetCode>;
    if (typeof parsed.code !== 'string' || typeof parsed.moduleIdentityPubHex !== 'string') {
      return null;
    }
    // v1 로 저장된 코드는 **표시용 하이픈**이 섞여 있다(`ABCDE-23456`). v1 의 verifier 는
    // 하이픈을 걷어낸 형태로 계산됐으므로, 여기서 정규화해 돌려주면 그대로 맞는다.
    //
    // 안 하면 사용자가 저장해 둔 자기 코드를 **영영 제출할 수 없다** — [입력란에 넣기] 가
    // 하이픈째 채우는데 새 검증기(`validateResetCode`)가 "영문과 숫자만" 으로 막는다.
    // 반대로 `submitReplace` 는 폰 사본과 문자열 비교라 하이픈을 **쳐야** 통과했다.
    // 한쪽은 빼야 하고 한쪽은 넣어야 하는 상태였다(2026-09-09 코드리뷰).
    //
    // v2(사용자 지정)는 검증에서 영숫자만 통과하므로 이 정규화가 값을 바꾸지 않는다.
    return {
      code: parsed.code.replace(/[^0-9A-Za-z]/g, ''),
      moduleIdentityPubHex: parsed.moduleIdentityPubHex,
    };
  } catch {
    return null;
  }
}

/** 삭제 — 모듈 초기화 완료 · 로그아웃 정리에서 호출. */
export async function clearStoredResetCode(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_RESET_CODE_KEY);
}
