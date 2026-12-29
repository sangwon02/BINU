import {
  openSecretDrmFile,
  sealSecretDrmFile,
  type SecretDrmContext,
} from '@/crypto/secret-drm-file';
import { mediaOpen, mediaSeal } from '@/crypto/normal/media/media';
import { SECRET_DRM_MIME } from '@/features/media/drm-policy';

jest.mock('@/crypto/normal/primitives', () => ({
  ...jest.requireActual('@/crypto/normal/primitives'),
  randomBytes: (size: number) => new Uint8Array(size).fill(7),
}));
const context: SecretDrmContext = { kind: 'direct', conversationId: 'sd_test', authorId: 'alice' };
const key = new Uint8Array(32).fill(17),
  id = new Uint8Array(16).fill(34);
const plain = new TextEncoder().encode('test.binu');

it('matches an independent Node/OpenSSL HKDF-SHA256 + AES-256-GCM vector', () => {
  const result = sealSecretDrmFile(key, context, id, plain);
  expect(Array.from(result, (b) => b.toString(16).padStart(2, '0')).join('')).toBe(
    '42494e554b4130312222222222222222222222222222222207070707070707070707070710449622ef9197f87f8cc925d2650137953cac270bb57eb9d1',
  );
  expect(openSecretDrmFile(key, context, id, result)).toEqual(plain);
  expect(key).toEqual(new Uint8Array(32).fill(17));
});
it.each(['direct', 'group'] as const)(
  'still needs K_author after the %s media transport encryption is removed',
  (kind) => {
    const ctx = { ...context, kind };
    const wrapped = sealSecretDrmFile(key, ctx, id, plain);
    const upload = mediaSeal(
      { fileBytes: wrapped, contentType: SECRET_DRM_MIME, messageId: id },
      'attachment',
    );
    const downloaded = mediaOpen(upload.body, upload.ciphertext, id);
    expect(downloaded).toEqual(wrapped);
    expect(downloaded).not.toEqual(plain);
    expect(openSecretDrmFile(key, ctx, id, downloaded)).toEqual(plain);
    expect(() => openSecretDrmFile(new Uint8Array(32), ctx, id, downloaded)).toThrow();
  },
);
it('binds the file to the conversation, author, chat kind and message', () => {
  const wrapped = sealSecretDrmFile(key, context, id, plain);
  for (const wrong of [
    { ...context, conversationId: 'other' },
    { ...context, authorId: 'bob' },
    { ...context, kind: 'group' as const },
  ]) {
    expect(() => openSecretDrmFile(key, wrong, id, wrapped)).toThrow();
  }
  expect(() => openSecretDrmFile(key, context, new Uint8Array(16), wrapped)).toThrow();
});
it.each([0, 8, 24, 36, 60])('rejects tampering at byte %i', (offset) => {
  const wrapped = sealSecretDrmFile(key, context, id, plain);
  wrapped[offset] ^= 1;
  expect(() => openSecretDrmFile(key, context, id, wrapped)).toThrow();
});
it('rejects a raw .binu downgrade or invalid key', () => {
  expect(() => openSecretDrmFile(key, context, id, plain)).toThrow();
  expect(() => sealSecretDrmFile(new Uint8Array(0), context, id, plain)).toThrow();
});
