/**
 * downloadNormalMedia · § 11.3 · full round-trip + fail-closed 경로.
 *
 * 커버리지:
 *   1. 성공 · digest 일치 · plaintext 반환
 *   2. digest tamper · MediaDigestMismatch
 *   3. AEAD 실패 (key tamper) · MediaDecryptFail
 *   4. fetchCiphertext 실패 · propagate
 */

const mockFetchCiphertext = jest.fn();

jest.mock('@/features/media/normal-media-api', () => ({
  fetchCiphertext: (...args: unknown[]) => mockFetchCiphertext(...args),
}));

// eslint-disable-next-line import/first
import { MediaDecryptFail, MediaDigestMismatch, mediaSeal } from '@/crypto/normal/media/media';
// eslint-disable-next-line import/first
import { downloadNormalMedia } from '@/features/media/normal-media-download';

beforeEach(() => {
  mockFetchCiphertext.mockReset();
});

function makeMessageId(): Uint8Array {
  return new Uint8Array(16).fill(0xcd);
}

describe('downloadNormalMedia', () => {
  it('성공 · digest 일치 · plaintext + contentType 반환', async () => {
    const messageId = makeMessageId();
    const original = new Uint8Array([100, 101, 102, 103]);
    const { body, ciphertext } = mediaSeal(
      { fileBytes: original, contentType: 'image/webp', messageId },
      'att-good',
    );
    mockFetchCiphertext.mockResolvedValueOnce(ciphertext);

    const out = await downloadNormalMedia(body, messageId);
    expect(out.contentType).toBe('image/webp');
    expect(Array.from(out.bytes)).toEqual(Array.from(original));
    expect(mockFetchCiphertext).toHaveBeenCalledWith('att-good');
  });

  it('digest tamper · MediaDigestMismatch', async () => {
    const messageId = makeMessageId();
    const original = new Uint8Array([1, 2, 3]);
    const { body, ciphertext } = mediaSeal(
      { fileBytes: original, contentType: 'application/pdf', messageId },
      'att-tamper',
    );
    // Corrupt the fetched ciphertext (one bit flip) → digest 불일치.
    const tampered = new Uint8Array(ciphertext);
    tampered[0] ^= 0x01;
    mockFetchCiphertext.mockResolvedValueOnce(tampered);

    await expect(downloadNormalMedia(body, messageId)).rejects.toBeInstanceOf(MediaDigestMismatch);
  });

  it('mediaKey tamper · MediaDecryptFail (digest 재계산 후)', async () => {
    const messageId = makeMessageId();
    const original = new Uint8Array([9, 8, 7]);
    const { body, ciphertext } = mediaSeal(
      { fileBytes: original, contentType: 'audio/opus', messageId },
      'att-key-tamper',
    );
    // Rebuild body with wrong key. Then re-digest ciphertext so 첫 검증(digest)은 통과 · AEAD 만 실패.
    const bogusKey = new Uint8Array(body.mediaKey);
    bogusKey[0] ^= 0xff;
    const evilBody = { ...body, mediaKey: bogusKey };
    mockFetchCiphertext.mockResolvedValueOnce(ciphertext);
    await expect(downloadNormalMedia(evilBody, messageId)).rejects.toBeInstanceOf(MediaDecryptFail);
  });

  it('fetchCiphertext 실패 · propagate', async () => {
    const messageId = makeMessageId();
    const original = new Uint8Array([1]);
    const { body } = mediaSeal(
      { fileBytes: original, contentType: 'image/png', messageId },
      'att-net-fail',
    );
    mockFetchCiphertext.mockRejectedValueOnce(new Error('network down'));
    await expect(downloadNormalMedia(body, messageId)).rejects.toThrow('network down');
  });
});
