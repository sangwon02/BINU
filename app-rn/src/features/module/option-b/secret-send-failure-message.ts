import { SecretGroupInsertError } from '@/features/chats/secret-group-message-db';
import { SecretSignalInsertError } from '@/features/chats/secret-signal-message-db';
import { translate } from '@/features/i18n/language-store';

import { SecretModuleRequestError } from './types';

/**
 * 비밀 메시지 발신 실패를 **사용자가 행동할 수 있는 문장**으로 바꾼다.
 *
 * ## 왜 필요
 *
 * 발신 실패 경로는 fail-closed 로 잘 막고 있었지만 화면에는 아무것도 뜨지 않았다
 * (`catch` 가 `console.warn` 만 했다). 그래서 모듈이 빠진 상태에서 보내면 사용자
 * 눈에는 "비밀 메시지가 그냥 안 보내진다" 로만 보였고, 원인을 알려면 logcat 을
 * 뒤져야 했다 (2026-08-06 실기기).
 *
 * 막는 것 자체는 옳다 — 모듈 없이 봉인이 나가면 그게 사고다. 다만 **왜** 막혔는지
 * 는 말해 줘야 한다.
 *
 * 실패 원인을 지어내지 않는다. 아는 종류만 구체적으로 말하고, 모르는 건 일반
 * 문구로 둔다 — 틀린 원인을 단정하면 사용자를 엉뚱한 조치로 보낸다.
 */
export function secretSendFailureMessage(error: unknown): string {
  if (error instanceof SecretModuleRequestError) {
    if (error.kind === 'not_connected') {
      return translate(
        'Your security module isn’t connected. Attach it and try sending again in a moment.',
        '보안 모듈이 연결되어 있지 않습니다. 모듈을 붙이고 잠시 뒤 다시 보내 주세요.',
      );
    }
    return translate(
      `Couldn’t communicate with the security module (${error.kind}). Check the module connection.`,
      `보안 모듈과 통신하지 못했습니다 (${error.kind}). 모듈 연결을 확인해 주세요.`,
    );
  }
  // ⚠️ 그룹 축은 **다른 오류 타입**을 던진다 (2026-09-27 에뮬 실측).
  //
  // 여기서 `SecretSignalInsertError` 만 보고 있어서, 비밀 **그룹** 발신이
  // `kauthor_missing_self` 로 죽어도 사용자는 "잠시 뒤 다시 시도해 주세요" 라는
  // 일반 문구만 봤다. 모듈·키 문제라는 말이 한 번도 나가지 않았다.
  //
  // 두 타입은 `kind` 문자열이 같으므로 같은 문구를 쓴다.
  if (error instanceof SecretGroupInsertError) {
    if (error.kind === 'kauthor_missing_self') return moduleNotReadyMessage();
    return peerKeyMissingMessage();
  }
  if (error instanceof SecretSignalInsertError) {
    if (error.kind === 'kauthor_missing_self') {
      // 내 K_author 가 없다 = 내 모듈이 없거나 아직 준비 전. 봉인할 키가 없어
      // 보낼 수 없다.
      return moduleNotReadyMessage();
    }
    // 상대 K_author 부재는 수신 경로 사정이라 발신에서 뜨면 드문 경우다.
    return peerKeyMissingMessage();
  }
  return translate(
    'Couldn’t send the message. Please try again in a moment.',
    '메시지를 보내지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  );
}

function moduleNotReadyMessage(): string {
  return translate(
    'Your security module isn’t ready, so the message can’t be sealed. Check the module connection.',
    '보안 모듈이 준비되지 않아 메시지를 봉인할 수 없습니다. 모듈 연결을 확인해 주세요.',
  );
}

function peerKeyMissingMessage(): string {
  return translate(
    'The other person’s security key hasn’t arrived yet. Please try again in a moment.',
    '상대의 보안 키를 아직 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  );
}
