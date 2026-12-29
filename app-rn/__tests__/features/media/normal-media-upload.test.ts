/**
 * uploadNormalMedia · full round-trip · § 11.2.
 *
 * 커버리지:
 *   1. 성공 · seal 결과 · MediaBody 반환 · ciphertext 는 · PUT 으로 · 나감
 *   2. attachment_id 는 · 서버 upload_ticket 이 · 발급 · body 에 · 그대로 · 들어감
 *   3. PUT 실패 → DELETE cleanup · 원 오류 propagate
 *   4. postUploadTicket 실패 → 그대로 propagate (seal · PUT 전에 · 실패)
 */

const mockPostUploadTicket = jest.fn();
const mockPutCiphertext = jest.fn();
const mockDeleteMedia = jest.fn();

jest.mock('@/features/media/normal-media-api', () => ({
  postUploadTicket: (...args: unknown[]) => mockPostUploadTicket(...args),
  putCiphertext: (...args: unknown[]) => mockPutCiphertext(...args),
  deleteMedia: (...args: unknown[]) => mockDeleteMedia(...args),
}));

// eslint-disable-next-line import/first
import { mediaOpen } from '@/crypto/normal/media/media';
// eslint-disable-next-line import/first
import { uploadNormalMedia } from '@/features/media/normal-media-upload';

beforeEach(() => {
  mockPostUploadTicket.mockReset();
  mockPutCiphertext.mockReset();
  mockDeleteMedia.mockReset();
});

function makeMessageId(): Uint8Array {
  return new Uint8Array(16).fill(0xab);
}

describe('uploadNormalMedia', () => {
  it('성공 · MediaBody 반환 · PUT 으로 · 봉인 · 발송 · round-trip open 도 성공', async () => {
    mockPostUploadTicket.mockResolvedValueOnce({
      attachmentId: 'srv-att-1',
      uploadUrl: 'https://cdn.example/put/xyz',
    });
    // capture what was PUT so we can round-trip decrypt in test.
    let putBody: Uint8Array | null = null;
    mockPutCiphertext.mockImplementationOnce(async (_url: string, ct: Uint8Array) => {
      // copy — module may zeroize after send
      putBody = new Uint8Array(ct);
    });

    const messageId = makeMessageId();
    const fileBytes = new Uint8Array([10, 20, 30, 40, 50]);
    const body = await uploadNormalMedia({
      fileBytes,
      contentType: 'image/jpeg',
      messageId,
    });

    expect(body.attachmentId).toBe('srv-att-1');
    expect(body.contentType).toBe('image/jpeg');
    expect(body.originalSize).toBe(fileBytes.length);
    expect(body.mediaKey.length).toBe(32);
    expect(body.mediaNonce.length).toBe(12);
    expect(body.digest.length).toBe(32);

    // Round-trip: mediaOpen with same messageId + PUT'd ciphertext → original bytes.
    expect(putBody).not.toBeNull();
    const plaintext = mediaOpen(body, putBody!, messageId);
    expect(Array.from(plaintext)).toEqual(Array.from(fileBytes));
  });

  it('PUT 실패 → DELETE cleanup · 원 오류 propagate', async () => {
    mockPostUploadTicket.mockResolvedValueOnce({
      attachmentId: 'srv-att-2',
      uploadUrl: 'https://cdn.example/put/2',
    });
    const putErr = new Error('cdn 502');
    mockPutCiphertext.mockRejectedValueOnce(putErr);
    mockDeleteMedia.mockResolvedValueOnce(undefined);

    await expect(
      uploadNormalMedia({
        fileBytes: new Uint8Array([1, 2, 3]),
        contentType: 'application/pdf',
        messageId: makeMessageId(),
      }),
    ).rejects.toBe(putErr);
    expect(mockDeleteMedia).toHaveBeenCalledWith('srv-att-2');
  });

  it('postUploadTicket 실패 → seal · PUT 없이 · propagate', async () => {
    const err = new Error('ticket 503');
    mockPostUploadTicket.mockRejectedValueOnce(err);
    await expect(
      uploadNormalMedia({
        fileBytes: new Uint8Array([9]),
        contentType: 'image/png',
        messageId: makeMessageId(),
      }),
    ).rejects.toBe(err);
    expect(mockPutCiphertext).not.toHaveBeenCalled();
    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it('thumbnail · 그대로 · body 안 · inlineBlob · 크기 유지', async () => {
    mockPostUploadTicket.mockResolvedValueOnce({
      attachmentId: 'srv-att-t',
      uploadUrl: 'https://cdn.example/put/t',
    });
    mockPutCiphertext.mockResolvedValueOnce(undefined);
    const thumbBytes = new Uint8Array(200).fill(0x77);
    const body = await uploadNormalMedia({
      fileBytes: new Uint8Array([1, 2, 3, 4]),
      contentType: 'image/jpeg',
      messageId: makeMessageId(),
      thumbnail: { inlineBlob: thumbBytes, width: 32, height: 32 },
    });
    expect(body.thumbnail).toBeDefined();
    expect(body.thumbnail!.inlineBlob.length).toBe(200);
    expect(body.thumbnail!.width).toBe(32);
    expect(body.thumbnail!.height).toBe(32);
  });
});
