import { aesGcm } from './aes-gcm';
import { hkdfSha256 } from './normal/primitives/hkdf';
import { randomBytes } from './normal/primitives';

export interface SecretDrmContext {
  kind: 'direct' | 'group';
  conversationId: string;
  authorId: string;
}

// Independent file envelope: never reuse the message ct_double nonce/key domain.
const MAGIC = new TextEncoder().encode('BINUKA01');
const PREFIX_SIZE = 8 + 16 + 12;

function binding(context: SecretDrmContext, messageId: Uint8Array): Uint8Array {
  if (!context.conversationId || !context.authorId || messageId.length !== 16)
    throw new Error('비밀 파일의 대화·작성자 정보를 확인할 수 없습니다.');
  return new TextEncoder().encode(
    JSON.stringify([
      'binu-e2ee-secret-drm-file-v1',
      context.kind,
      context.conversationId,
      context.authorId,
      Array.from(messageId),
    ]),
  );
}

export function sealSecretDrmFile(
  kAuthor: Uint8Array,
  context: SecretDrmContext,
  messageId: Uint8Array,
  bytes: Uint8Array,
): Uint8Array {
  if (kAuthor.length !== 32) throw new Error('K_author must be 32 bytes');
  const aad = binding(context, messageId);
  const key = hkdfSha256(kAuthor, messageId, 'binu-e2ee-secret-drm-file-v1', 32);
  try {
    const nonce = randomBytes(12);
    const sealed = aesGcm.seal(key, nonce, bytes, aad);
    const result = new Uint8Array(PREFIX_SIZE + sealed.length);
    result.set(MAGIC);
    result.set(messageId, 8);
    result.set(nonce, 24);
    result.set(sealed, PREFIX_SIZE);
    sealed.fill(0);
    return result;
  } finally {
    key.fill(0);
  }
}

export function openSecretDrmFile(
  kAuthor: Uint8Array,
  context: SecretDrmContext,
  messageId: Uint8Array,
  bytes: Uint8Array,
): Uint8Array {
  if (kAuthor.length !== 32) throw new Error('K_author must be 32 bytes');
  const aad = binding(context, messageId);
  if (
    bytes.length < PREFIX_SIZE + 16 ||
    !MAGIC.every((v, i) => bytes[i] === v) ||
    !messageId.every((v, i) => bytes[8 + i] === v)
  )
    throw new Error('올바른 비밀 파일이 아닙니다.');
  const key = hkdfSha256(kAuthor, messageId, 'binu-e2ee-secret-drm-file-v1', 32);
  try {
    return aesGcm.open(key, bytes.slice(24, 36), bytes.subarray(PREFIX_SIZE), aad);
  } finally {
    key.fill(0);
  }
}
