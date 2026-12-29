import {
  openSecretDrmFile,
  sealSecretDrmFile,
  type SecretDrmContext,
} from '@/crypto/secret-drm-file';
import { translate } from '@/features/i18n/language-store';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';

function currentKey(context: SecretDrmContext): Uint8Array {
  if (
    useSecretModuleStore.getState().phase !== 'ready' ||
    useSecretVaultStore.getState().phase !== 'open'
  )
    throw new Error(
      translate(
        'Connect your security module and unlock the secret chat.',
        '보안 모듈을 연결하고 비밀채팅 잠금을 해제해 주세요.',
      ),
    );
  const key =
    context.kind === 'group'
      ? useGroupKAuthorSessionStore.getState().peek(context.conversationId, context.authorId)
      : useKAuthorSessionStore.getState().peek(context.authorId, context.conversationId);
  if (!key) {
    throw new Error(
      translate(
        'The author’s K_author is missing, so this secret file can’t be opened or sent.',
        '작성자의 K_author가 없어 비밀 파일을 열거나 보낼 수 없습니다.',
      ),
    );
  }
  return key.bytes;
}

/**
 * crypto 층(`secret-drm-file`)은 문구를 언어별로 고르지 않는다. 뷰어 화면에 그대로 뜰 수 있는
 * 두 오류만 여기서 지금 언어로 바꿔 다시 던진다. 나머지 오류는 그대로 둔다.
 */
const SECRET_FILE_ERROR_EN: Record<string, string> = {
  '비밀 파일의 대화·작성자 정보를 확인할 수 없습니다.':
    'Couldn’t verify the chat or author of this secret file.',
  '올바른 비밀 파일이 아닙니다.': 'This isn’t a valid secret file.',
};

function localizedSecretFileError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const en = SECRET_FILE_ERROR_EN[error.message];
  if (en === undefined) return error;
  const message = translate(en, error.message);
  return message === error.message ? error : new Error(message, { cause: error });
}

export function assertSecretDrmAccess(context: SecretDrmContext): void {
  currentKey(context);
}

export function protectSecretDrmBytes(
  context: SecretDrmContext,
  messageId: Uint8Array,
  bytes: Uint8Array,
): Uint8Array {
  try {
    return sealSecretDrmFile(currentKey(context), context, messageId, bytes);
  } catch (error) {
    throw localizedSecretFileError(error);
  }
}

export function openSecretDrmBytes(
  context: SecretDrmContext,
  messageId: Uint8Array,
  bytes: Uint8Array,
): Uint8Array {
  try {
    return openSecretDrmFile(currentKey(context), context, messageId, bytes);
  } catch (error) {
    throw localizedSecretFileError(error);
  }
}
