/**
 * 진행률 **소스** 배관 — 링에 흘러 들어가는 값이 실제 파이프라인에서 나오는지.
 *
 * 링 자체(`media-progress-ring`)와 스토어(`media-progress-store`)는 각자 테스트가
 * 있다. 여기서 고정하는 것은 그 사이의 배선이다:
 *   1. 받는 쪽 — `downloadNormalMedia` 가 다운로드 진행률 콜백과 취소 signal 을
 *      `fetchCiphertext` 로 그대로 관통시킨다
 *   2. 받는 쪽 — 복호 단계 전환(`onDecryptStart`)이 **복호 직전**에 정확히 한 번 온다
 *      (여기가 "받는 중 → 푸는 중" 의 유일한 경계다)
 *   3. 보내는 쪽 — `uploadNormalMedia` 가 봉인 전/업로드 전에 각각 단계를 알린다
 *   4. 훅을 안 주면 옵션 인자 자체가 안 붙는다(진행률을 안 쓰는 경로는 종전 그대로)
 *
 * ⚠️ 실측 %는 여기서 검증하지 않는다. 다운로드 %는 `createDownloadResumable` 의
 * 네이티브 콜백에서 오는데, Jest 는 `underJest()` 분기로 fetch 경로를 타므로
 * 그 콜백이 존재하지 않는다(가짜로 만들어 검증하면 검증이 아니다). 대신 콜백이
 * **관통되는지**를 여기서, 스로틀·표시 규칙은 각각의 순수 테스트에서 고정한다.
 */

const mockFetchCiphertext = jest.fn();
const mockPostUploadTicket = jest.fn();
const mockPutCiphertext = jest.fn();
const mockDeleteMedia = jest.fn();

jest.mock('@/features/media/normal-media-api', () => ({
  fetchCiphertext: (...args: unknown[]) => mockFetchCiphertext(...args),
  postUploadTicket: (...args: unknown[]) => mockPostUploadTicket(...args),
  putCiphertext: (...args: unknown[]) => mockPutCiphertext(...args),
  deleteMedia: (...args: unknown[]) => mockDeleteMedia(...args),
}));

// eslint-disable-next-line import/first
import { mediaSeal } from '@/crypto/normal/media/media';
// eslint-disable-next-line import/first
import { downloadNormalMedia } from '@/features/media/normal-media-download';
// eslint-disable-next-line import/first
import { uploadNormalMedia } from '@/features/media/normal-media-upload';

const messageId = new Uint8Array(16).fill(0xcd);

beforeEach(() => {
  mockFetchCiphertext.mockReset();
  mockPostUploadTicket.mockReset();
  mockPutCiphertext.mockReset();
  mockDeleteMedia.mockReset();
});

function sealed() {
  return mediaSeal(
    { fileBytes: new Uint8Array([1, 2, 3, 4]), contentType: 'image/webp', messageId },
    'att-p',
  );
}

describe('downloadNormalMedia · 진행률 배관', () => {
  it('진행률 콜백과 취소 signal 을 fetchCiphertext 로 관통시킨다', async () => {
    const { body, ciphertext } = sealed();
    mockFetchCiphertext.mockResolvedValueOnce(ciphertext);
    const onDownloadProgress = jest.fn();
    const controller = new AbortController();

    await downloadNormalMedia(body, messageId, {
      onDownloadProgress,
      signal: controller.signal,
    });

    expect(mockFetchCiphertext).toHaveBeenCalledWith('att-p', {
      onProgress: onDownloadProgress,
      signal: controller.signal,
    });
  });

  it('복호 단계 전환은 복호 **직전**에 한 번만 온다', async () => {
    const { body, ciphertext } = sealed();
    const order: string[] = [];
    mockFetchCiphertext.mockImplementationOnce(async () => {
      order.push('download');
      return ciphertext;
    });
    const onDecryptStart = jest.fn(() => order.push('decrypt-phase'));

    const out = await downloadNormalMedia(body, messageId, { onDecryptStart });

    expect(onDecryptStart).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['download', 'decrypt-phase']);
    // 단계 알림이 붙어도 결과는 그대로다(평문이 정확히 복원된다).
    expect(Array.from(out.bytes)).toEqual([1, 2, 3, 4]);
    expect(out.contentType).toBe('image/webp');
  });

  it('훅이 없으면 옵션 인자를 붙이지 않는다', async () => {
    const { body, ciphertext } = sealed();
    mockFetchCiphertext.mockResolvedValueOnce(ciphertext);
    await downloadNormalMedia(body, messageId);
    expect(mockFetchCiphertext).toHaveBeenCalledWith('att-p');
  });
});

describe('uploadNormalMedia · 단계 알림', () => {
  it('봉인 전 · 업로드 전 순서로 단계를 알린다', async () => {
    mockPostUploadTicket.mockResolvedValueOnce({
      attachmentId: 'srv-att-1',
      uploadUrl: 'https://cdn.example/put/xyz',
    });
    const order: string[] = [];
    mockPutCiphertext.mockImplementationOnce(async () => {
      order.push('put');
    });

    await uploadNormalMedia(
      {
        fileBytes: new Uint8Array([9, 9, 9]),
        contentType: 'image/jpeg',
        messageId,
      },
      {
        onSealStart: () => order.push('seal-phase'),
        onUploadStart: () => order.push('upload-phase'),
      },
    );

    // 봉인 단계 → 업로드 단계 → 실제 PUT. 두 단계 모두 진행률(%)이 없는 것이
    // 정상이다 — mediaSeal 은 통짜 AES-GCM 1회, putCiphertext 는 fetch PUT 이다.
    expect(order).toEqual(['seal-phase', 'upload-phase', 'put']);
  });

  it('훅이 없어도 종전과 똑같이 동작한다', async () => {
    mockPostUploadTicket.mockResolvedValueOnce({
      attachmentId: 'srv-att-2',
      uploadUrl: '/media/relay/2',
    });
    mockPutCiphertext.mockResolvedValueOnce(undefined);
    const out = await uploadNormalMedia({
      fileBytes: new Uint8Array([7]),
      contentType: 'application/pdf',
      messageId,
    });
    expect(out.attachmentId).toBe('srv-att-2');
    expect(mockPutCiphertext).toHaveBeenCalledTimes(1);
  });
});
